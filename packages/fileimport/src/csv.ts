// CSV from any bank: find the header, work out which column is which, how dates are written and which
// sign means money out. Every guess comes with a reason, and anything uncertain asks for a review.
import type { ImportTx } from "@gmoney/core";
import { guessAccountType } from "./account-type.ts";
import type { FileStatement, ParsedFile, Review } from "./types.ts";
import { type DateFormat, type Decimal, dateFormatsFor, detectDecimal, last4Of, looksLikeAmount, parseAmount, parseDateAs, sha } from "./values.ts";

export type AmountMapping =
  | { mode: "signed"; column: number; outflow: "negative" | "positive" }
  | { mode: "split"; debit: number; credit: number }
  | { mode: "typed"; column: number; typeColumn: number; debitValues: string[] };

export interface CsvMapping {
  delimiter: string;
  /** Index of the header row in the file, or -1 when the file has none. */
  headerRow: number;
  headers: string[];
  date: { column: number; format: DateFormat };
  amount: AmountMapping;
  decimal: Decimal;
  /** Joined with spaces, in this order */
  description: number[];
  memo?: number;
  /** Splits one file into several accounts (Empower, eMoney and similar exports) */
  account?: number;
  id?: number;
  status?: number;
  balance?: number;
  /**
   * A brokerage export's share quantity. A row with a quantity trades cash for shares (or back) inside the
   * account, which doesn't change its total, so it's left out until holdings are imported.
   */
  quantity?: number;
  /**
   * The source's own category for each row (Empower and others). undefined: a mapping saved before this existed (filled
   * from detection at preview); null: the user turned it off; a number: the column.
   */
  category?: number | null;
}

export interface CsvDetection {
  mapping: CsvMapping;
  /** sha of the header layout: the same bank's export always has the same one */
  fingerprint: string;
  review: Review;
  /** One line per decision, for the preview ("Date: Posting Date, month/day/year") */
  explain: string[];
  /** Date formats that read the chosen date column. More than one means it's ambiguous. */
  dateOptions: DateFormat[];
  rows: string[][];
  /** Digits near "account" in lines above the header, or in the file name */
  last4?: string;
}

// ---------- reading ----------

/** RFC 4180 with the usual deviations: any of , ; tab |, CRLF or LF, quotes doubled inside quotes. */
export function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let blank = true; // nothing but spaces in the cell so far, so a quote still opens it
  let quoted = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      // Taken as one slice: adding a character at a time costs some 40 bytes of memory for each one in a long cell.
      let end = text.indexOf('"', i);
      while (end >= 0 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
      if (end < 0 || !closes(text, i, end, delimiter)) {
        // A stray quote, or the rows after it would be its cell: an ordinary character. Reading stays linear, as the
        // next quote that can open a cell and reach past its own run of quotes is at `end` or later.
        cell = '"';
        quoted = false;
        continue;
      }
      cell += text.slice(i, end).replaceAll('""', '"');
      blank = !cell.trim();
      quoted = false;
      i = end + 1;
      continue;
    }
    if (ch === '"' && blank) {
      quoted = true;
      blank = false;
      cell = "";
      i++;
      continue;
    }
    if (ch === delimiter) {
      row.push(cell);
      cell = "";
      blank = true;
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      blank = true;
      if (ch === "\r" && text[i + 1] === "\n") i++;
      i++;
      continue;
    }
    // The run up to the next separator, taken as one slice too. Spaces stop at a quote, which may open the cell.
    const spaces = blank && !ch.trim();
    let j = i + 1;
    while (j < n && text[j] !== delimiter && text[j] !== "\r" && text[j] !== "\n" && (!spaces || !text[j].trim())) j++;
    cell += text.slice(i, j);
    blank = spaces;
    i = j;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

/** Whether the quote at `end` can close the cell from `start`: one that holds a line break must end the cell. */
function closes(text: string, start: number, end: number, delimiter: string) {
  if (!/[\r\n]/.test(text.slice(start, end))) return true;
  let i = end + 1;
  while (i < text.length && text[i] !== delimiter && text[i] !== "\r" && text[i] !== "\n" && !text[i].trim()) i++;
  return i >= text.length || text[i] === delimiter || text[i] === "\r" || text[i] === "\n";
}

export function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 40);
  let best = ",";
  let bestScore = -1;
  for (const d of [",", ";", "\t", "|"]) {
    const counts = parseCsvRows(lines.join("\n"), d).map((r) => r.length);
    const tail = counts.slice(Math.floor(counts.length / 3));
    if (!tail.length) continue;
    const mode = modeOf(tail);
    if (mode < 2) continue;
    const consistent = tail.filter((c) => c === mode).length / tail.length;
    const score = consistent * 10 + Math.min(mode, 8);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

function modeOf(xs: number[]) {
  const m = new Map<number, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9/]+/g, " ").trim();

export function headerFingerprint(headers: string[], headerRow: number, colKinds?: string) {
  return sha(headerRow < 0 ? `noheader|${headers.length}|${colKinds ?? ""}` : `csv|${headers.map(norm).join("|")}`);
}

// ---------- detection ----------

/** A shop's name may start with "Total" or "Balance", so what follows counts. */
const TOTAL_CELL = /^(grand |sub[- ]?)?totals?\s*(:\s*)?($|(for|of|as of|debits?|credits?|withdrawals?|deposits?|payments?|purchases?|charges?|fees?|amount|balance|transactions?)\b)/i;
// A named balance ("Ending balance") is all the cell says, or a colon, figure, date or "as of", "on", "for" follows: "Statement Balance Autopay" is a payment.
// "Balance" by itself starts shop names ("Balance 360", "Balance On Demand"), so only the end, a colon and figure or "as of" follow it.
const MONTH = String.raw`(?:(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[.,]?|january|february|march|april|august|september|october|november|december) \d`;
// Two \s* must never stand side by side: a long run of spaces would take quadratic time.
const FIGURE = String.raw`(?:[-+($€£]+\s*)?\d`;
const AS_OF = String.raw`\(?as (?:of|at)\b`;
const CELL_END = String.raw`(?:[.*:]+\s*)?$`;
const NAMED_BALANCE = "(?:(?:ending|beginning|opening|closing|available|current|statement|previous|running|account|ledger|starting) balance(?: forward)?|balance forward)";
const AFTER_NAMED = String.raw`\s*(?:${CELL_END}|:|${FIGURE}|${AS_OF}|(?:on|for)\b|${MONTH})`;
const AFTER_BARE = String.raw`\s*(?:${CELL_END}|:\s*${FIGURE}|(?::\s*)?${AS_OF})`;
const BALANCE_CELL = new RegExp(`^(?:${NAMED_BALANCE}(?=${AFTER_NAMED})|balance(?=${AFTER_BARE}))`, "i");

/** Whether a cell says its line is a total or a balance. */
const isSummary = (c: string) => TOTAL_CELL.test(c) || BALANCE_CELL.test(c);

/**
 * Whether a line under the header is a footer rather than a transaction: it says so in its first cell, it has no date and
 * is short of cells or starts with "Total", or it is short and says so anywhere. Some banks leave empty trailing cells
 * out, so a short row alone isn't enough.
 */
function leftOut(r: string[], width: number) {
  if (isSummary(r[0] ?? "")) return true;
  const short = r.length < width - 1;
  if (!r.some((c) => dateFormatsFor([c]).length > 0) && (short || /^totals?\b/i.test(r[0] ?? ""))) return true;
  return short && r.some(isSummary);
}

interface Col {
  index: number;
  header: string;
  h: string;
  values: string[];
  filled: string[];
  dateFormats: DateFormat[];
  amountShare: number;
  distinct: number;
  avgLen: number;
}

export function detectCsv(text: string, fileName = ""): CsvDetection {
  const delimiter = detectDelimiter(text);
  const all = parseCsvRows(text, delimiter);
  if (all.length < 1) throw new Error("This file is empty.");
  const width = modeOf(all.slice(Math.floor(all.length / 3)).map((r) => r.length));
  if (width < 2) throw new Error("This file doesn't have columns gmoney can read. Is it a CSV export of transactions?");

  // The header is the last row before the data that has the data's width and reads as labels.
  let headerRow = -1;
  let dataStart = 0;
  for (let i = 0; i < Math.min(all.length, 30); i++) {
    const r = all[i];
    if (r.length < width - 1) continue;
    const labels = r.filter((c) => c && !looksLikeAmount(c) && !dateFormatsFor([c]).length).length;
    const next = all.slice(i + 1, i + 6);
    const nextHasData = next.length > 0 && next.some((x) => x.some((c) => dateFormatsFor([c]).length > 0));
    if (labels >= Math.max(2, Math.ceil(r.filter(Boolean).length * 0.8)) && nextHasData) {
      headerRow = i;
      dataStart = i + 1;
      break;
    }
    if (r.some((c) => dateFormatsFor([c]).length > 0) && r.some((c) => looksLikeAmount(c) && !dateFormatsFor([c]).length)) {
      // Data before any header row: the file has no header.
      dataStart = i;
      break;
    }
  }
  const preamble = all.slice(0, headerRow >= 0 ? headerRow : dataStart).map((r) => r.join(" "));
  const rows = all.slice(dataStart).filter((r) => !leftOut(r, width));
  // Columns are judged on whole rows, so a short or total line can't throw detection off.
  const whole = rows.filter((r) => r.length >= width - 1 && !/^totals?\b/i.test(r[0] ?? ""));
  const judged = whole.length ? whole : rows;
  const headers = headerRow >= 0 ? padTo(all[headerRow], width).map((h, i) => h || `Column ${i + 1}`) : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);

  const cols: Col[] = headers.map((header, index) => {
    const values = judged.map((r) => r[index] ?? "");
    const filled = values.filter((v) => v !== "");
    const sample = filled.slice(0, 400);
    return {
      index,
      header,
      h: norm(header),
      values,
      filled,
      dateFormats: filled.length ? dateFormatsFor(sample) : [],
      amountShare: filled.length ? sample.filter(looksLikeAmount).length / sample.length : 0,
      distinct: new Set(filled).size,
      avgLen: filled.length ? filled.reduce((s, v) => s + v.length, 0) / filled.length : 0,
    };
  });

  const reasons: string[] = [];
  const explain: string[] = [];

  // Date: prefer the posted date, since that's what bank feeds report.
  const dateCols = cols.filter((c) => c.dateFormats.length && c.filled.length >= judged.length * 0.9);
  if (!dateCols.length) throw new Error("gmoney couldn't find a date column in this file.");
  const dateRank = (c: Col) => (/post/.test(c.h) ? 3 : /^date$|^trans(action)? date$|^date\b/.test(c.h) ? 2 : /date/.test(c.h) ? 1 : 0);
  const dateCol = [...dateCols].sort((a, b) => dateRank(b) - dateRank(a) || a.index - b.index)[0];
  let dateOptions = dateCol.dateFormats;
  let dateFormat = dateOptions[0];
  if (dateOptions.includes("MDY") && dateOptions.includes("DMY")) {
    // Every day is 12 or less. An export covers a stretch of time, so the reading that packs the
    // dates into a much shorter span is the right one; when the spans are alike, ask.
    const span = (f: DateFormat) => {
      const ds = dateCol.filled.map((v) => parseDateAs(v, f)!).sort();
      return (Date.parse(ds[ds.length - 1]) - Date.parse(ds[0])) / 86_400_000;
    };
    const mdy = span("MDY");
    const dmy = span("DMY");
    if (dmy >= Math.max(5 * mdy, 30)) dateFormat = "MDY";
    else if (mdy >= Math.max(5 * dmy, 30)) dateFormat = "DMY";
    else {
      dateFormat = "MDY";
      reasons.push("Every day in the dates is 12 or less, so 03/04 could be March 4 or April 3. Check the dates.");
    }
  }
  dateOptions = dateOptions.length ? dateOptions : ["MDY"];
  explain.push(`Date: ${dateCol.header}`);

  const isAmountCol = (c: Col) => c !== dateCol && c.filled.length > 0 && c.amountShare >= 0.9 && !c.dateFormats.length;
  const notAmountHeader = /balance|running|available|check|cheque|ref|number|no$|id$|zip|card|category|year|days/;
  const amountish = cols.filter((c) => isAmountCol(c) && !notAmountHeader.test(c.h));
  const balanceCol = cols.find((c) => isAmountCol(c) && /balance/.test(c.h) && !/available/.test(c.h));
  const decimalOf = (cs: Col[]) => detectDecimal(cs.flatMap((c) => c.filled.slice(0, 200)));

  let amount: AmountMapping;
  let decimal: Decimal;
  const debitCol = amountish.find((c) => /debit|withdraw|money out|paid out|outflow|spent|charge/.test(c.h) && !/credit/.test(c.h));
  const creditCol = amountish.find((c) => /credit|deposit|money in|paid in|inflow|received/.test(c.h) && !/debit/.test(c.h));
  const quantityCol = amountish.find((c) => QUANTITY_HEADER.test(c.h));
  const signedCol =
    amountish.find((c) => /^amount\b|\bamount$|^amt$|transaction amount|net amount|^value$/.test(c.h) && c.filled.length >= judged.length * 0.9) ??
    amountish.find((c) => c.filled.length >= judged.length * 0.95 && c !== debitCol && c !== creditCol && !QUANTITY_HEADER.test(c.h) && !/price|commission|fees?$/.test(c.h));
  const description = pickDescription(cols, [dateCol, ...amountish, ...(balanceCol ? [balanceCol] : [])]);
  // A brokerage's Activity or Action column ("Dividend", "Bought") goes in front: the description alone is often just the fund's name.
  const actionCol = cols.find((c) => /^(activity|action)$/.test(c.h) && c.filled.length >= judged.length * 0.9 && c.amountShare < 0.5 && c.distinct <= 30 && !c.filled.every((v) => DIRECTION_WORDS.test(v)) && !description.includes(c.index));
  if (actionCol && description.length) description.unshift(actionCol.index);
  const memoCol = cols.find((c) => /^memo$|^notes?$|^details$|^reference$/.test(c.h) && !description.includes(c.index) && c.distinct > 1);
  // For telling money in from money out, every text cell counts: "Return" or "Payment" is often in a Type column.
  const amountIdx = new Set([dateCol.index, ...amountish.map((c) => c.index), ...(balanceCol ? [balanceCol.index] : [])]);
  const descValues = judged.map((r) => r.filter((_, i) => !amountIdx.has(i)).join(" "));

  if (debitCol && creditCol && (!signedCol || signedCol === debitCol || signedCol === creditCol)) {
    amount = { mode: "split", debit: debitCol.index, credit: creditCol.index };
    decimal = decimalOf([debitCol, creditCol]);
    explain.push(`Money out: ${debitCol.header}; money in: ${creditCol.header}`);
  } else if (signedCol) {
    decimal = decimalOf([signedCol]);
    const amounts = signedCol.values.map((v) => parseAmount(v, decimal) ?? 0);
    // A column of only debit/credit words (in any of a few languages) says which way each row went.
    const typeCol = cols.find((c) => c !== signedCol && c.filled.length >= judged.length * 0.9 && c.distinct <= 3 && c.filled.every((v) => DIRECTION_WORDS.test(v)) && c.filled.some((v) => DEBIT_WORDS.test(v)));
    if (typeCol && amounts.every((a) => a >= 0)) {
      const debitValues = [...new Set(typeCol.filled.filter((v) => DEBIT_WORDS.test(v)))];
      amount = { mode: "typed", column: signedCol.index, typeColumn: typeCol.index, debitValues };
      explain.push(`Amount: ${signedCol.header}, with ${typeCol.header} saying which way the money went`);
    } else {
      // Trades come in pairs of opposite signs whatever the export's convention, so only the rows that stay decide.
      const stays = (i: number) => !quantityCol || quantityCol === signedCol || !parseAmount(quantityCol.values[i] ?? "", decimal);
      const kept = amounts.map((_, i) => i).filter(stays);
      const sign = outflowSign(kept.map((i) => amounts[i]), kept.map((i) => descValues[i]));
      if (sign.unsure) reasons.push(sign.unsure);
      amount = { mode: "signed", column: signedCol.index, outflow: sign.outflow };
      explain.push(`Amount: ${signedCol.header}; ${sign.outflow === "negative" ? "negative" : "positive"} amounts are money out (${sign.why})`);
    }
  } else if (debitCol || creditCol) {
    const c = (debitCol ?? creditCol)!;
    decimal = decimalOf([c]);
    amount = { mode: "signed", column: c.index, outflow: "negative" };
    reasons.push(`Only one amount column (${c.header}) was found. Check which way the money goes.`);
  } else {
    throw new Error("gmoney couldn't find an amount column in this file.");
  }

  // A description column that only says what kind of row it is ("Withdrawal POS #604112") gets the memo added.
  if (description.length === 1 && memoCol) {
    const d = cols[description[0]];
    if (d.filled.filter((v) => GENERIC_DESCRIPTION.test(v)).length >= d.filled.length * 0.5) description.push(memoCol.index);
  }
  if (!description.length) reasons.push("No description column stood out. Pick the column that says who the money went to.");
  else explain.push(`Description: ${description.map((i) => headers[i]).join(" + ")}`);

  const accountCol = cols.find((c) => /^account( name| number)?$|^acct|account$/.test(c.h) && !/type/.test(c.h) && c.distinct >= 1 && c.distinct <= 30);
  const idCol = cols.find((c) => /transaction id|^id$|fitid|reference (no|number|#)|^ref(erence)?( no| number| #)?$/.test(c.h) && c.filled.length === judged.length && c.distinct === judged.length);
  const statusCol = cols.find((c) => /status|pending/.test(c.h) && c.filled.some((v) => NOT_POSTED.test(v) || DECLINED.test(v)));
  if (accountCol) explain.push(`Account: ${accountCol.header} (${accountCol.distinct} account${accountCol.distinct === 1 ? "" : "s"})`);
  if (statusCol) explain.push(`Pending, scheduled and declined rows are skipped (${statusCol.header}); pending and scheduled ones come in once they post`);
  if (quantityCol && quantityCol !== signedCol) explain.push(`Rows with a quantity in ${quantityCol.header} are trades inside the account and are left out until holdings are imported`);

  // The source's own category column, by its header alone (no bank special case); Tags and the like are not categories.
  const takenIdx = new Set<number>([dateCol.index, ...description, ...(accountCol ? [accountCol.index] : []), ...(memoCol ? [memoCol.index] : [])]);
  if (signedCol) takenIdx.add(signedCol.index);
  if (debitCol) takenIdx.add(debitCol.index);
  if (creditCol) takenIdx.add(creditCol.index);
  const categoryCol = cols.find((c) => CATEGORY_HEADER.test(c.h) && !takenIdx.has(c.index) && c.filled.length > 0 && c.amountShare < 0.5 && !c.dateFormats.length);
  if (categoryCol) explain.push(`Category: ${categoryCol.header}`);

  const fileDigits = /(?:^|\D)(\d{4})(?=\D*\.\w+$|\D*$)/.exec(fileName.replace(/(19|20)\d{2}[-_]?\d{2}[-_]?\d{2}/g, ""))?.[1];
  const preambleDigits = preamble.map((l) => (/acc(oun)?t|card|number/i.test(l) ? last4Of(l.replace(/(19|20)\d{2}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}/g, "")) : undefined)).find(Boolean);
  const last4 = preambleDigits ?? (fileDigits && !/^(19|20)\d\d$/.test(fileDigits) ? fileDigits : undefined);

  const mapping: CsvMapping = {
    delimiter,
    headerRow,
    headers,
    date: { column: dateCol.index, format: dateFormat },
    amount,
    decimal,
    description,
    memo: memoCol && !description.includes(memoCol.index) ? memoCol.index : undefined,
    account: accountCol?.index,
    id: idCol?.index,
    status: statusCol?.index,
    balance: balanceCol?.index,
    quantity: quantityCol && quantityCol !== signedCol ? quantityCol.index : undefined,
    category: categoryCol?.index,
  };
  const kinds = cols.map((c) => (c === dateCol ? "d" : isAmountCol(c) ? "a" : "t")).join("");
  return {
    mapping,
    fingerprint: headerFingerprint(headers, headerRow, kinds),
    review: { needed: reasons.length > 0, reasons },
    explain,
    dateOptions,
    rows,
    last4,
  };
}

function padTo(r: string[], n: number) {
  return Array.from({ length: n }, (_, i) => r[i] ?? "");
}

function pickDescription(cols: Col[], exclude: Col[]): number[] {
  const text = cols.filter((c) => !exclude.includes(c) && c.filled.length > 0 && c.amountShare < 0.5 && !c.dateFormats.length);
  const skip = /category|type|status|account|card|check|cheque|^id$|transaction id|reference|currency|tags?$|labels?$|time|state|city|zip|country/;
  const score = (c: Col) => {
    let s = 0;
    if (/original description|original statement|bank description|full description/.test(c.h)) s += 6;
    else if (/description|desc|narrative|details/.test(c.h)) s += 5;
    else if (/payee|merchant|^name$|counterparty|beneficiary|transaction$/.test(c.h)) s += 4;
    else if (/memo/.test(c.h)) s += 1;
    if (skip.test(c.h)) s -= 5;
    s += Math.min(c.distinct / Math.max(1, c.filled.length), 1) * 2 + Math.min(c.avgLen / 20, 1);
    return s;
  };
  // "Extended details" sits beside a description and pads it with receipt lines, ids and categories. Left out by rule:
  // a score would let its longer, more varied text win over short descriptions that repeat.
  const extended = (c: Col) => /extended details/.test(c.h);
  const plain = text.some((c) => !extended(c) && /description|narrative/.test(c.h) && !skip.test(c.h));
  const ranked = text.filter((c) => !(plain && extended(c))).sort((a, b) => score(b) - score(a));
  if (!ranked.length || score(ranked[0]) < 1) return ranked.length ? [ranked[0].index] : [];
  return [ranked[0].index];
}

const CATEGORY_HEADER = /^(category|categories|transaction category)$/;

/** For a mapping saved before the category column existed: find it from the saved headers alone. */
export function categoryColumnFromHeaders(headers: string[]): number | null {
  const i = headers.findIndex((h) => CATEGORY_HEADER.test(h.trim().toLowerCase()));
  return i >= 0 ? i : null;
}
const QUANTITY_HEADER = /^(qty|quantity|shares|units)$/;
const DIRECTION_WORDS = /^(debit|credit|dr|cr|d|c|withdrawal|deposit|out|in|af|bij|s|h|soll|haben|d[ée]bit|cr[ée]dit|cargo|abono)$/i;
const DEBIT_WORDS = /^(debit|dr|d|withdrawal|out|af|s|soll|d[ée]bit|cargo)$/i;
/** A status that says the row hasn't posted: pending, or a scheduled payment that hasn't happened yet. */
const NOT_POSTED = /pending|scheduled/i;
/** A status that says the card refused the charge: no money moved, and none will. */
const DECLINED = /\bdeclined\b/i;

const GENERIC_DESCRIPTION = /^(withdrawal|deposit|pos|ach|debit|credit|transfer|purchase|payment|check|atm|fee|point of sale|card)\b/i;

const INFLOW_WORDS = /\b(payment|thank you|deposit|payroll|direct dep|dir dep|refund|return|credit|interest paid|interest earned|salary|dividend|reversal|cashback|cash back|rebate|transfer from|from savings|from checking|zelle from|venmo cashout)\b/i;

/**
 * Which sign means money out. Rows that read like money in (payments, deposits, refunds) decide it when
 * there are enough of them; otherwise the more common sign is spending, which holds for nearly every account.
 */
export function outflowSign(amounts: number[], descriptions: string[]): { outflow: "negative" | "positive"; why: string; unsure?: string } {
  const neg = amounts.filter((a) => a < 0).length;
  const pos = amounts.filter((a) => a > 0).length;
  let inNeg = 0;
  let inPos = 0;
  amounts.forEach((a, i) => {
    if (!INFLOW_WORDS.test(descriptions[i] ?? "")) return;
    if (a < 0) inNeg++;
    else if (a > 0) inPos++;
  });
  const evidence = inNeg + inPos;
  if (evidence >= 2 && Math.max(inNeg, inPos) / evidence >= 0.75) {
    const outflow = inPos >= inNeg ? "negative" : "positive";
    return { outflow, why: "payments and deposits have the other sign" };
  }
  if (neg === 0 && pos === 0) return { outflow: "negative", why: "no amounts", unsure: "There are no amounts to check the signs against." };
  if (neg === 0) return { outflow: "positive", why: "every amount is positive", unsure: "Every amount is positive, so gmoney can't tell money in from money out. Check the signs." };
  if (pos === 0) return { outflow: "negative", why: "every amount is negative" };
  const outflow = neg >= pos ? "negative" : "positive";
  const share = Math.max(neg, pos) / (neg + pos);
  if (share < 0.7) return { outflow, why: "the more common sign is spending", unsure: "Money in and money out are close in number, so the signs are a guess. Check them." };
  return { outflow, why: "the more common sign is spending" };
}

// ---------- applying a mapping ----------

export function applyCsvMapping(rows: string[][], m: CsvMapping, last4?: string, layout = ""): ParsedFile {
  const groups = new Map<string, { txs: ImportTx[]; skipped: Map<string, number>; balances: { i: number; date: string; amount: number; balance: number }[] }>();
  const notes: string[] = [];
  const skip = (g: { skipped: Map<string, number> }, why: string) => g.skipped.set(why, (g.skipped.get(why) ?? 0) + 1);
  const groupOf = (acct: string) => {
    let g = groups.get(acct);
    if (!g) groups.set(acct, (g = { txs: [], skipped: new Map(), balances: [] }));
    return g;
  };
  // Counted once every account is known: a line that can't be read (a footer, say) doesn't make an account.
  const unread: { acct: string; why: string }[] = [];
  rows.forEach((cells) => {
    const r = mendOverflow(cells, m);
    const acct = m.account != null ? r[m.account] || "(no account)" : "";
    const date = parseDateAs(r[m.date.column] ?? "", m.date.format);
    const amount = amountOf(r, m);
    const pending = m.status != null && NOT_POSTED.test(r[m.status] ?? "") ? "pending and scheduled rows (they come in once they post)" : null;
    const declined = m.status != null && DECLINED.test(r[m.status] ?? "") ? "declined charges" : null;
    if (!date || amount == null) return void unread.push({ acct, why: declined ?? pending ?? "rows without a readable date or amount" });
    const g = groupOf(acct);
    if (declined ?? pending) return skip(g, (declined ?? pending)!);
    if (amount === 0) return skip(g, "zero amounts");
    if (isTrade(r, m)) return skip(g, "trades inside the account (cash for shares; holdings aren't imported yet)");
    const category = categoryOf(r, m, layout);
    g.txs.push({ externalId: m.id != null ? r[m.id] || null : null, date, amount, description: descriptionOf(r, m), pending: false, raw: { cells: r, layout }, ...(category ? { category } : {}) });
    if (m.balance != null) {
      const b = parseAmount(r[m.balance] ?? "", m.decimal);
      if (b != null) g.balances.push({ i: g.txs.length - 1, date, amount, balance: b });
    }
  });

  const first = groups.values().next().value;
  for (const { acct, why } of unread) skip(groups.get(acct) ?? first ?? groupOf(acct), why);

  const statements: FileStatement[] = [];
  for (const [acct, g] of groups) {
    if (!g.txs.length && !g.skipped.size) continue;
    const ids = g.txs.map((t) => t.externalId).filter(Boolean);
    if (new Set(ids).size !== ids.length) for (const t of g.txs) t.externalId = null;
    const dates = g.txs.map((t) => t.date).sort();
    const bal = runningBalance(g.balances);
    const guess = m.quantity != null ? { type: "investment", why: `it has a ${m.headers[m.quantity] ?? "quantity"} column` } : guessAccountType(acct || undefined, g.txs);
    statements.push({
      account: {
        key: acct ? `name:${sha(acct.toLowerCase())}` : last4 ? `last4:${last4}` : "",
        name: acct || undefined,
        last4: (acct && last4Of(acct)) || last4,
        type: guess?.type,
        typeWhy: guess?.why,
      },
      transactions: g.txs,
      range: dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null,
      balance: bal?.balance,
      balanceDate: bal?.date,
      skipped: [...g.skipped].map(([reason, count]) => ({ reason, count })),
    });
  }
  return { format: "csv", statements, notes };
}

/**
 * A row with more cells than the header, from a delimiter inside a description that wasn't quoted properly (a quote
 * mark inside a quoted field, left unescaped: 12" x 12", ...). When the file has one description column, the extra
 * cells belong to it: join them back, when that makes the row read. Anything else is left as it is.
 */
export function mendOverflow(r: string[], m: CsvMapping): string[] {
  if (m.headerRow < 0 || r.length <= m.headers.length || m.description.length !== 1) return r;
  // A trailing delimiter on every row (empty cells past the header) isn't an overflow.
  let end = r.length;
  while (end > m.headers.length && r[end - 1] === "") end--;
  if (end < r.length) r = r.slice(0, end);
  const extra = r.length - m.headers.length;
  if (extra <= 0) return r;
  // Only a row that doesn't read as it stands, and does once mended: an extra column some bank adds stays ignored.
  const reads = (x: string[]) => !!parseDateAs(x[m.date.column] ?? "", m.date.format) && amountOf(x, m) != null;
  if (reads(r)) return r;
  const d = m.description[0];
  const mended = [...r.slice(0, d), r.slice(d, d + extra + 1).join(m.delimiter), ...r.slice(d + extra + 1)];
  return reads(mended) ? mended : r;
}

function descriptionOf(r: string[], m: CsvMapping) {
  return m.description.map((c) => r[c] ?? "").filter(Boolean).join(" ").replace(/\s+/g, " ").trim() || (m.memo != null ? r[m.memo] : "") || "Transaction";
}

/** One stored row read again with a (possibly corrected) mapping. Null when it no longer reads. */
export function csvRowToTx(cells: string[], m: CsvMapping, layout = ""): { date: string; amount: number; description: string; category?: { key: string; text: string } } | null {
  const date = parseDateAs(cells[m.date.column] ?? "", m.date.format);
  const amount = amountOf(cells, m);
  if (!date || amount == null || amount === 0 || isTrade(cells, m)) return null;
  const category = categoryOf(cells, m, layout);
  return { date, amount, description: descriptionOf(cells, m), ...(category ? { category } : {}) };
}

/** The setting key for a layout's own categories: one setting per export layout. */
export const categoryKeyFor = (layout: string) => `csv:${layout}`;

function categoryOf(r: string[], m: CsvMapping, layout: string): { key: string; text: string } | null {
  if (m.category == null) return null;
  const text = (r[m.category] ?? "").replace(/\s+/g, " ").trim();
  return text ? { key: categoryKeyFor(layout), text } : null;
}

function isTrade(r: string[], m: CsvMapping) {
  if (m.quantity == null) return false;
  const q = parseAmount(r[m.quantity] ?? "", m.decimal);
  return q != null && q !== 0;
}

function amountOf(r: string[], m: CsvMapping): number | null {
  const a = m.amount;
  if (a.mode === "split") {
    const d = parseAmount(r[a.debit] ?? "", m.decimal);
    const c = parseAmount(r[a.credit] ?? "", m.decimal);
    if (d == null && c == null) return null;
    return (c ? Math.abs(c) : 0) - (d ? Math.abs(d) : 0);
  }
  const v = parseAmount(r[a.column] ?? "", m.decimal);
  if (v == null) return null;
  if (a.mode === "typed") return a.debitValues.some((x) => x.toLowerCase() === (r[a.typeColumn] ?? "").toLowerCase()) ? -Math.abs(v) : Math.abs(v);
  return a.outflow === "negative" ? v : -v;
}

/**
 * A balance column is only trusted when it adds up: each row's balance is the previous one plus its amount,
 * read in file order or reversed. Then the newest row's balance is the account balance on that day.
 */
function runningBalance(rows: { date: string; amount: number; balance: number }[]) {
  if (rows.length < 3) return null;
  const fits = (xs: typeof rows) => xs.slice(1).every((x, i) => x.balance === xs[i].balance + x.amount);
  if (fits(rows)) return { balance: rows[rows.length - 1].balance, date: rows[rows.length - 1].date };
  const rev = [...rows].reverse();
  if (fits(rev)) return { balance: rev[rev.length - 1].balance, date: rev[rev.length - 1].date };
  return null;
}
