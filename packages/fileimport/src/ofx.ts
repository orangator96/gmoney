// OFX 1.x (SGML), OFX 2.x (XML), and the same data under other names: Quicken (QFX), QuickBooks (QBO)
// and Microsoft Money files. Read from the published OFX specification, tolerant of what banks get wrong.
import type { ImportTx } from "@gmoney/core";
import type { FileStatement, ParsedFile } from "./types.ts";
import { last4Of, parseAmount, parseOfxDate, sha } from "./values.ts";

interface Node {
  name: string;
  value?: string;
  children: Node[];
}

export function looksLikeOfx(text: string) {
  const head = text.slice(0, 2000);
  return /OFXHEADER\s*[:=]/i.test(head) || /<OFX>/i.test(head) || /<\?OFX\b/i.test(head);
}

/** Build a tree from OFX tags. SGML leaves have no closing tag; aggregates always do. */
export function parseOfxTree(text: string): Node {
  const start = text.search(/<OFX>/i);
  if (start < 0) throw new Error("This doesn't look like an OFX file: there's no <OFX> section.");
  const body = text.slice(start).replace(/<!--[\s\S]*?-->/g, "");
  const root: Node = { name: "#root", children: [] };
  const stack: Node[] = [root];
  const re = /<(\/?)([A-Za-z0-9_.]+)\s*>([^<]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const [, closing, rawName, rawText] = m;
    const name = rawName.toUpperCase();
    if (closing) {
      let i = stack.length - 1;
      while (i > 0 && stack[i].name !== name) i--;
      if (i === 0) continue; // closing a leaf (XML) or a stray tag
      // Anything still open above it was an empty leaf that swallowed its siblings: give them back.
      while (stack.length - 1 > i) {
        const n = stack.pop()!;
        const parent = stack[stack.length - 1];
        parent.children.push(...n.children);
        n.children = [];
        n.value ??= "";
      }
      stack.pop();
      continue;
    }
    const value = decodeEntities(rawText.trim());
    const node: Node = { name, children: [] };
    stack[stack.length - 1].children.push(node);
    if (value) node.value = value;
    else stack.push(node);
  }
  return root;
}

function decodeEntities(s: string) {
  return s
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/gi, "&");
}

function child(n: Node | undefined, name: string) {
  return n?.children.find((c) => c.name === name);
}
function val(n: Node | undefined, ...path: string[]): string | undefined {
  let cur = n;
  for (const p of path) cur = child(cur, p);
  return cur?.value?.trim() || undefined;
}
function all(n: Node, name: string, out: Node[] = []): Node[] {
  for (const c of n.children) {
    if (c.name === name) out.push(c);
    all(c, name, out);
  }
  return out;
}

const DEBIT_TYPES = new Set(["DEBIT", "PAYMENT", "CHECK", "FEE", "SRVCHG", "ATM", "POS", "DIRECTDEBIT", "WITHDRAWAL", "REPEATPMT"]);
/** An amount in OFX, where some banks write a decimal comma. */
const ofxAmount = (text: string) => parseAmount(text, /,\d{1,2}$/.test(text) && !text.includes(".") ? "," : ".");

/** NAME values that say what kind of row it is, not who it was with: the MEMO carries the rest. */
const GENERIC_NAME = /^(POS|ACH|DEBIT|CREDIT|CHECKCARD|CHECK CARD|PURCHASE|WITHDRAWAL|DEPOSIT|TRANSFER|PAYMENT|ONLINE|POINT OF SALE|DEBIT CARD|VISA|ATM)\b[\w\s/-]{0,20}$/i;

export function parseOfx(text: string): ParsedFile {
  const root = parseOfxTree(text);
  const notes: string[] = [];
  const fi = child(child(child(root.children[0], "SIGNONMSGSRSV1"), "SONRS"), "FI") ?? all(root, "FI")[0];
  const institution = val(fi, "ORG");
  const statements: FileStatement[] = [];

  for (const kind of ["STMTRS", "CCSTMTRS", "INVSTMTRS"] as const) {
    for (const st of all(root, kind)) {
      const from = child(st, "BANKACCTFROM") ?? child(st, "CCACCTFROM") ?? child(st, "INVACCTFROM");
      const acctId = val(from, "ACCTID") ?? "";
      const bankId = val(from, "BANKID") ?? val(from, "BROKERID") ?? "";
      const acctType = kind === "CCSTMTRS" ? "credit" : kind === "INVSTMTRS" ? "investment" : mapAcctType(val(from, "ACCTTYPE"));
      const list = child(st, "BANKTRANLIST") ?? child(st, "INVTRANLIST");
      let rows: Node[] = [];
      let trades = 0;
      if (kind === "INVSTMTRS") {
        for (const c of list?.children ?? []) {
          if (c.name === "INVBANKTRAN") {
            const t = child(c, "STMTTRN");
            if (t) rows.push(t);
          } else if (c.name !== "DTSTART" && c.name !== "DTEND") trades++;
        }
      } else rows = (list?.children ?? []).filter((c) => c.name === "STMTTRN");

      const skipped: FileStatement["skipped"] = [];
      if (trades) skipped.push({ reason: "investment trades (holdings aren't imported yet)", count: trades });
      const txs: ImportTx[] = [];
      let zero = 0;
      let unreadable = 0;
      for (const r of rows) {
        const date = parseOfxDate(val(r, "DTPOSTED")) ?? parseOfxDate(val(r, "DTUSER"));
        const amtText = val(r, "TRNAMT") ?? "";
        const amount = ofxAmount(amtText);
        if (!date || amount == null) {
          unreadable++;
          continue;
        }
        if (amount === 0) {
          zero++;
          continue;
        }
        const name = val(r, "NAME") ?? val(r, "PAYEE", "NAME") ?? "";
        const memo = val(r, "MEMO") ?? "";
        const check = val(r, "CHECKNUM");
        let description = name;
        if (memo && (!name || (GENERIC_NAME.test(name) && !name.toUpperCase().includes(memo.toUpperCase())))) description = name ? `${name} ${memo}` : memo;
        if (!description && check) description = `Check ${check}`;
        if (!description) description = val(r, "TRNTYPE") ?? "Transaction";
        txs.push({
          externalId: val(r, "FITID") ?? null,
          date,
          amount,
          description: description.replace(/\s+/g, " ").trim(),
          pending: false,
          raw: { type: val(r, "TRNTYPE"), name, memo: memo || undefined, check, fitid: val(r, "FITID"), amount: amtText, posted: val(r, "DTPOSTED"), user: val(r, "DTUSER") },
        });
      }
      if (zero) skipped.push({ reason: "zero amounts", count: zero });
      if (unreadable) skipped.push({ reason: "rows without a readable date or amount", count: unreadable });

      // Some banks write every amount as positive and put the direction only in TRNTYPE.
      if (txs.length && txs.every((t) => t.amount > 0) && txs.some((t) => DEBIT_TYPES.has(String((t.raw as any).type).toUpperCase()))) {
        for (const t of txs) if (DEBIT_TYPES.has(String((t.raw as any).type).toUpperCase())) t.amount = -t.amount;
        notes.push("This file wrote every amount as positive; money out was taken from each row's type.");
      }
      // FITIDs must be unique in a statement; when a bank repeats them, match by content instead.
      const ids = txs.map((t) => t.externalId).filter(Boolean);
      if (new Set(ids).size !== ids.length) {
        for (const t of txs) t.externalId = null;
        notes.push("Transaction ids repeat in this file, so rows are matched by date, amount and description instead.");
      }

      const balAmt = val(st, "LEDGERBAL", "BALAMT");
      const balance = balAmt != null ? ofxAmount(balAmt) ?? undefined : undefined;
      const start = parseOfxDate(val(list, "DTSTART"));
      const end = parseOfxDate(val(list, "DTEND"));
      const dates = txs.map((t) => t.date).sort();
      statements.push({
        account: {
          key: sha(`ofx|${kind === "CCSTMTRS" ? "cc" : kind === "INVSTMTRS" ? "inv" : "bank"}|${bankId.replace(/\D/g, "")}|${acctId.replace(/\s/g, "").toUpperCase()}`),
          institution,
          type: acctType,
          last4: last4Of(acctId),
        },
        transactions: txs,
        range: start && end ? { start, end } : dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null,
        balance: kind === "INVSTMTRS" ? undefined : balance,
        balanceDate: parseOfxDate(val(st, "LEDGERBAL", "DTASOF")) ?? undefined,
        skipped,
      });
    }
  }
  if (!statements.length) {
    if (all(root, "LOANSTMTRS").length) throw new Error("This OFX file holds a loan statement, which gmoney can't import yet.");
    throw new Error("This OFX file has no bank, credit card or investment statement in it.");
  }
  return { format: "ofx", statements, notes };
}

function mapAcctType(t: string | undefined) {
  switch ((t ?? "").toUpperCase()) {
    case "SAVINGS":
    case "MONEYMRKT":
    case "CD":
      return "savings";
    case "CREDITLINE":
      return "credit";
    default:
      return "checking";
  }
}
