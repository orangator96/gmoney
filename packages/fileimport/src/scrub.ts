// Make a real bank file safe to share as a test case: same format, same quirks, nothing personal.
// Account numbers, ids and long numbers become random digits; names and merchants become made-up words
// (generic banking words like POS, ACH and PAYMENT stay, since they're part of what's being tested);
// dates move back by a whole number of weeks; amounts are scaled by one random factor.
import { createHash, randomBytes } from "node:crypto";
import { detectCsv, mendOverflow, parseCsvRows } from "./csv.ts";
import { looksLikeOfx } from "./ofx.ts";
import { DATE_FORMATS, type DateFormat, type Decimal, decodeText, parseAmount, parseDateAs, shiftDate } from "./values.ts";
import { money as ynabMoney, parseYnab, ynabDecimal, ynabTable } from "./ynab.ts";

const KEEP = new Set(
  `POS PURCHASE PURCH DEBIT CREDIT CARD CHECKCARD ACH PAYMENT PMT PAYMENTS THANK YOU DEPOSIT DEP WITHDRAWAL TRANSFER XFER ONLINE FROM TO CHECK
   ATM FEE FEES INTEREST DIVIDEND DIVIDENDS EARNED PAID PAYROLL DIRECT REFUND RETURN AUTOPAY AUTO MOBILE RECURRING PENDING ID PPD WEB CCD TEL
   SAVINGS CHECKING SHARE DRAFT LOAN SERVICE CHARGE MONTHLY BALANCE INQUIRY OVERDRAFT REVERSAL ADJUSTMENT CASH BACK CASHBACK BILL PAY
   INTERNAL EXTERNAL WIRE INCOMING OUTGOING ELECTRONIC FUNDS EFT RCVD RECEIVED SENT POINT OF SALE VISA MASTERCARD AMEX DISCOVER ZELLE VENMO
   PAYPAL CASHOUT INST SQ TST PP DD SP AND THE FOR WITH ON AT IN OF A AN BY NO REF CONF TRANS TRANSACTION OTHER STATEMENT
   SALE RETURN CATEGORY TYPE STATUS POSTED DATE DESCRIPTION AMOUNT MEMO NAME TOTAL ACCOUNT ACCT NUMBER RANGE BEGINNING ENDING STARTING
   PERIOD AVAILABLE CURRENT LEDGER PREVIOUS NEW OPENING CLOSING SUMMARY EXPORTED DOWNLOADED GENERATED
   AUTH PREAUTH CHECKCARD DOORDASH UBER EATS LYFT GRUBHUB POSTMATES INSTACART GOOGLE APPLE COM BILL AMZN MKTP MKTPLACE MARKETPLACE`
    .split(/\s+/)
    .filter(Boolean),
);

/** Banking words that stay as they are: they say what kind of row it is, not who it was with. */
export function isGenericWord(w: string) {
  return KEEP.has(w.toUpperCase());
}

export interface ScrubOptions {
  /** For repeatable tests; random by default */
  seed?: string;
  /** Leave amounts exactly as they are (when a problem depends on exact cents) */
  keepAmounts?: boolean;
}

export interface ScrubResult {
  text: string;
  format: "ofx" | "csv";
  /** What changed, for the person contributing the file to check */
  report: string[];
}

export function scrubFile(bytes: Uint8Array, fileName = "", opts: ScrubOptions = {}): ScrubResult {
  const seed = opts.seed ?? randomBytes(16).toString("hex");
  const s = new Scrubber(seed, opts);
  const text = decodeText(bytes);
  if (looksLikeOfx(text) || /\.(ofx|qfx|qbo)$/i.test(fileName)) return { text: s.ofx(text), format: "ofx", report: s.report() };
  return { text: s.csv(text, fileName), format: "csv", report: s.report() };
}

/**
 * The scrubbing rules, shared by file scrubbing and the debug bundle. The same input always gets the same
 * replacement within one Scrubber, so links between values survive (a payee and its alias, both sides of a transfer).
 */
export class Scrubber {
  private words = new Map<string, string>();
  private numbers = new Map<string, string>();
  readonly days: number;
  readonly factor: number;
  private counts = { words: 0, numbers: 0, dates: 0, amounts: 0 };

  constructor(
    private seed: string,
    opts: { keepAmounts?: boolean } = {},
  ) {
    const h = this.hash("shift");
    this.days = -7 * (5 + (parseInt(h.slice(0, 4), 16) % 60));
    // Never close to 1, so amounts always change: 0.55–0.89 or 1.11–1.45.
    const f = parseInt(h.slice(4, 8), 16) % 70;
    this.factor = opts.keepAmounts ? 1 : f < 35 ? 0.55 + f / 100 : 1.11 + (f - 35) / 100;
  }

  private hash(s: string) {
    return createHash("sha256").update(this.seed + "|" + s).digest("hex");
  }

  report() {
    return [
      `Dates moved back ${-this.days / 7} weeks (${this.counts.dates} values).`,
      `Amounts scaled by ${this.factor.toFixed(2)} (${this.counts.amounts} values); running balances may be off by a few cents.`,
      `${this.counts.words} words replaced with made-up ones; generic banking words kept.`,
      `${this.counts.numbers} account numbers, ids and long numbers replaced with random digits.`,
      "Bank names and file layout kept. Read the result before sharing it: anything personal left in is on you to remove.",
    ];
  }

  /** Digits replaced, same length, same for the same input. */
  digits(s: string) {
    let out = this.numbers.get(s);
    if (!out) {
      const h = this.hash("n" + s);
      out = s.replace(/\d/g, (_, i) => String(parseInt(h[i % h.length], 16) % 10));
      this.numbers.set(s, out);
      this.counts.numbers++;
    }
    return out;
  }

  word(w: string) {
    if (KEEP.has(w.toUpperCase()) || w.length <= 2) return w;
    let out = this.words.get(w.toUpperCase());
    if (!out) {
      const h = this.hash("w" + w.toUpperCase());
      const cons = "BCDFGHJKLMNPRSTVWZ";
      const vow = "AEIOU";
      let r = "";
      for (let i = 0; r.length < w.length; i++) {
        const n = parseInt(h.slice((i * 2) % 60, ((i * 2) % 60) + 2), 16);
        r += i % 2 ? vow[n % vow.length] : cons[n % cons.length];
      }
      out = r;
      this.words.set(w.toUpperCase(), out);
      this.counts.words++;
    }
    // keep the original's case pattern
    return [...out].map((c, i) => (w[i] && w[i] === w[i].toLowerCase() && w[i] !== w[i].toUpperCase() ? c.toLowerCase() : c)).join("");
  }

  /**
   * Free text: dates moved, masked numbers keep their mask, long numbers replaced, words replaced;
   * punctuation, short numbers and two-letter codes kept.
   */
  text(s: string, dateFormat?: DateFormat | DateFormat[]): string {
    // A learned bank payee's alias key: the prefix is gmoney's own word and has to survive (core `bankAliasKey`).
    if (s.startsWith("bank:")) return `bank:${this.text(s.slice(5), dateFormat)}`;
    const dates: string[] = [];
    const formats = dateFormat == null ? [] : Array.isArray(dateFormat) ? dateFormat : [dateFormat];
    if (formats.length) {
      s = s.replace(/\b\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b/g, (tok) => {
        const f = formats.find((x) => parseDateAs(tok, x));
        const d = f && parseDateAs(tok, f);
        if (!f || !d) return tok;
        this.counts.dates++;
        dates.push(renderDateLike(tok, shiftDate(d, this.days), f));
        return `\u0000${dates.length - 1}\u0000`;
      });
    }
    s = s.replace(/\b([Xx*]{2,})(\d+)\b/g, (_, mask: string, d: string) => `${"\u0001".repeat(mask.length)}${this.digits(d)}`);
    // Phone numbers lose every digit group, not just the long ones.
    s = s.replace(/\b\d{3}[-.]\d{3}(?=[-.]|\b)/g, (d) => this.digits(d));
    // Each run of letters on its own, so "STREAMBOX.COM" keeps its ".COM" the way payee keys expect.
    s = s.replace(/\d{4,}/g, (d) => this.digits(d)).replace(/[A-Za-z]+/g, (w) => this.word(w));
    return s.replace(/\u0001/g, "X").replace(/\u0000(\d+)\u0000/g, (_, i) => dates[Number(i)]);
  }

  /** Rounded the same way for both signs, so the two sides of a transfer stay exact opposites. */
  money(cents: number) {
    this.counts.amounts++;
    return Math.sign(cents) * Math.round(Math.abs(cents) * this.factor);
  }

  /** An ISO day or timestamp moved by the same whole number of weeks; anything else is left alone. */
  stamp(v: string) {
    const m = /^(\d{4}-\d{2}-\d{2})(.*)$/.exec(v);
    const d = m && parseDateAs(m[1], "YMD");
    if (!m || !d) return v;
    this.counts.dates++;
    return shiftDate(d, this.days) + m[2];
  }

  // ---------- OFX ----------

  ofx(text: string) {
    return text.replace(/<([A-Za-z0-9_.]+)>([^<\r\n]*)/g, (all, tag: string, value: string) => {
      const v = value.trim();
      if (!v) return all;
      const T = tag.toUpperCase();
      const keep = (nv: string) => `<${tag}>${value.replace(v, nv)}`;
      if (/^(ACCTID|BANKID|BROKERID|FITID|SRVRTID|TRNUID|CORRECTFITID|PAYEEID|CHECKNUM|REFNUM|SIC|UNIQUEID|INTU\.USERID|USERID|CLTCOOKIE)$/.test(T)) return keep(this.id(v));
      if (/^(NAME|MEMO|ADDR\d|CITY|PAYEE|PHONE|POSTALCODE|ACCTKEY|MKTGINFO|EXTDNAME)$/.test(T)) return keep(this.text(v));
      if (/^DT/.test(T)) {
        const m = /^(\d{8})(.*)$/.exec(v);
        if (!m) return all;
        const d = parseDateAs(m[1], "YMD");
        if (!d) return all;
        this.counts.dates++;
        return keep(shiftDate(d, this.days).replace(/-/g, "") + m[2]);
      }
      if (/^(TRNAMT|BALAMT|TOTAL|AVAILCASH|MARGINBALANCE|SHORTBALANCE|BUYPOWER|UNITPRICE|MKTVAL)$/.test(T)) {
        const dec = /,\d{1,2}$/.test(v) && !v.includes(".") ? "," : ".";
        const c = parseAmount(v, dec);
        if (c == null) return all;
        return keep(formatLike(v, this.money(c), dec));
      }
      return all;
    });
  }

  /** An id or account number: digits stay digits, masks stay masks, same length. */
  id(v: string) {
    if (/^[\d\s-]+$/.test(v)) return this.digits(v);
    // Masked numbers keep their mask ("XXXX1234" -> "XXXX8812"); other ids get a stable hash of the same length.
    if (/^[Xx*]+\d+$/.test(v)) return v.replace(/\d+$/, (d) => this.digits(d));
    const h = this.hash("id" + v).toUpperCase();
    return v.replace(/[A-Za-z0-9]/g, (c, i) => (/\d/.test(c) ? String(parseInt(h[i % 64], 16) % 10) : h[(i + 7) % 64].replace(/\d/, "A")));
  }

  // ---------- YNAB's register ----------

  private ynab(text: string, table: NonNullable<ReturnType<typeof ynabTable>>) {
    const format = parseYnab(text)?.dateFormat ?? "MDY";
    const at = (h: string) => table.headers.indexOf(h);
    const decimal = ynabDecimal(table.rows.flatMap((r) => [r[at("Outflow")], r[at("Inflow")]]));
    const rows = [table.headers, ...table.rows.map((r) => r.map((cell, i) => this.ynabCell(table.headers[i] ?? "", cell, decimal, format)))];
    return rows.map((r) => r.map((c) => quote(c, table.delimiter)).join(table.delimiter)).join("\r\n") + "\r\n";
  }

  /**
   * One cell of a YNAB register, by its column. What the reader goes by stays readable: `Split (1/2)`,
   * `Starting Balance`, the Inflow categories, and a transfer's account keeps the name it has in the Account column.
   */
  ynabCell(header: string, cell: string, decimal?: Decimal, format?: DateFormat): string {
    // YNAB's flags are colors; anything else under Flag is the user's own words.
    if (!cell || header === "Cleared" || (header === "Flag" && /^(red|orange|yellow|green|blue|purple)$/i.test(cell))) return cell;
    if (header === "Date") {
      const f = format ?? DATE_FORMATS.find((x) => parseDateAs(cell, x));
      const d = f && parseDateAs(cell, f);
      if (!f || !d) return this.text(cell);
      this.counts.dates++;
      return renderDateLike(cell, shiftDate(d, this.days), f);
    }
    if (header === "Outflow" || header === "Inflow") {
      const dec = decimal ?? ynabDecimal([cell]);
      const cents = ynabMoney(cell, dec);
      // An amount that can't be read doesn't travel.
      return cents === null ? "" : formatLike(cell, this.money(cents), dec);
    }
    if (header === "Payee") {
      if (cell === "Starting Balance") return cell;
      const transfer = /^(Transfer : )(.+)$/.exec(cell);
      return transfer ? transfer[1] + this.text(transfer[2]) : this.text(cell);
    }
    if (header === "Memo") {
      const split = /^(Split \(\d+\/\d+\)\s*)([\s\S]*)$/.exec(cell);
      return split ? split[1] + this.text(split[2]) : this.text(cell);
    }
    if (header === "Category Group/Category" && cell.startsWith("Inflow: ")) return cell;
    if (header === "Category Group/Category" && cell.startsWith("Hidden Categories: ")) return "Hidden Categories: " + this.text(cell.slice(19));
    if (cell === "Inflow" || cell === "Hidden Categories" || cell === "Ready to Assign" || cell === "To be Budgeted") return cell;
    return this.text(cell);
  }

  // ---------- CSV ----------

  csv(text: string, fileName: string) {
    const register = ynabTable(text);
    if (register) return this.ynab(text, register);
    const d = detectCsv(text, fileName);
    const m = d.mapping;
    const all = parseCsvRows(text, m.delimiter);
    const firstRow = JSON.stringify(d.rows[0]);
    const dataStart = m.headerRow >= 0 ? m.headerRow + 1 : Math.max(0, all.findIndex((r) => JSON.stringify(r) === firstRow));
    const amountCols = new Set<number>();
    const a = m.amount;
    if (a.mode === "split") [a.debit, a.credit].forEach((c) => amountCols.add(c));
    else amountCols.add(a.column);
    if (m.balance != null) amountCols.add(m.balance);
    const textCols = new Set<number>([...m.description, ...(m.memo != null ? [m.memo] : []), ...(m.account != null ? [m.account] : [])]);
    const decimal = m.decimal;

    // Columns of dates other than the chosen one ("Transaction Date" next to "Post Date") move too.
    const dateCols = new Map<number, DateFormat>();
    for (let c = 0; c < m.headers.length; c++) {
      const vals = d.rows.map((r) => r[c] ?? "").filter(Boolean);
      if (!vals.length) continue;
      const f = c === m.date.column ? m.date.format : DATE_FORMATS.find((x) => vals.every((v) => parseDateAs(v, x)));
      if (f) dateCols.set(c, f);
    }

    const out = all.map((row, i) => {
      if (i < dataStart) {
        return i === m.headerRow ? row : row.map((c) => this.text(c, m.date.format));
      }
      // A description split by an unescaped quote is joined back first (as the importer reads it), so its pieces
      // don't land in the amount column unscrubbed. Cells past the header are scrubbed as text, whatever they hold.
      const r = mendOverflow(row, m);
      return r.map((cell, c) => {
        if (c >= m.headers.length && m.headerRow >= 0) return cell ? this.text(cell) : cell;
        if (!cell) return cell;
        const f = dateCols.get(c);
        if (f) {
          const dd = parseDateAs(cell, f);
          if (dd) {
            this.counts.dates++;
            return renderDateLike(cell, shiftDate(dd, this.days), f);
          }
        }
        if (amountCols.has(c)) {
          const v = parseAmount(cell, decimal);
          return v == null ? cell : formatLike(cell, this.money(v), decimal);
        }
        if (c === m.id) return this.id(cell);
        if (textCols.has(c)) return this.text(cell);
        if (/\d{4,}/.test(cell)) return cell.replace(/\d{4,}/g, (x) => this.digits(x));
        return cell;
      });
    });
    return out.map((r) => r.map((c) => quote(c, m.delimiter)).join(m.delimiter)).join("\r\n") + "\r\n";
  }
}

function quote(c: string, delim: string) {
  return /["\r\n]/.test(c) || c.includes(delim) || c !== c.trim() ? `"${c.replace(/"/g, '""')}"` : c;
}

/** Write cents the way the original value was written: sign style, currency symbol, separators, decimals. */
function formatLike(orig: string, cents: number, decimal: "." | ","): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const thousands = decimal === "." ? "," : ".";
  const usesThousands = orig.includes(thousands) && new RegExp(`\\d\\${thousands}\\d{3}`).test(orig);
  const places = (new RegExp(`\\${decimal}(\\d+)`).exec(orig)?.[1].length ?? (/\d/.test(orig) ? 0 : 2)) || 0;
  let whole = String(Math.floor(abs / 100));
  if (usesThousands) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
  const frac = String(abs % 100).padStart(2, "0");
  let num = places === 0 && abs % 100 === 0 ? whole : `${whole}${decimal}${(frac + "00").slice(0, Math.max(places, 2))}`;
  const sym = /[$€£]/.exec(orig)?.[0];
  if (sym) num = sym + num;
  const origNeg = /^\s*-|\(|-\s*$|\bDR\b/i.test(orig);
  if (!neg && !origNeg) return /^\s*\+/.test(orig) ? "+" + num : num;
  if (/\(/.test(orig)) return `(${num})`;
  if (/-\s*$/.test(orig)) return num + "-";
  if (/\b(DR|CR)\b/i.test(orig)) return `${num} ${neg ? "DR" : "CR"}`;
  return (neg ? "-" : "") + num;
}

function renderDateLike(orig: string, iso: string, f: DateFormat): string {
  const [y, mo, d] = iso.split("-");
  const time = /([T ]\d{1,2}:\d{2}.*)$/.exec(orig.trim())?.[1] ?? "";
  const core = orig.trim().slice(0, orig.trim().length - time.length);
  const sep = /[-/.]/.exec(core.replace(/^\d{4}/, ""))?.[0] ?? "/";
  const pad = (s: string, like: string) => (like.length === 1 ? String(Number(s)) : s);
  const parts = core.split(/[-/.\s,]+/);
  const yy = (like: string) => (like.length === 2 ? y.slice(2) : y);
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  switch (f) {
    case "YMD":
      return (/^\d{8}$/.test(core) ? `${y}${mo}${d}` : `${y}${sep}${pad(mo, parts[1] ?? "00")}${sep}${pad(d, parts[2] ?? "00")}`) + time;
    case "MDY":
      return `${pad(mo, parts[0])}${sep}${pad(d, parts[1])}${sep}${yy(parts[2])}` + time;
    case "DMY":
      return `${pad(d, parts[0])}${sep}${pad(mo, parts[1])}${sep}${yy(parts[2])}` + time;
    case "MON_D_Y":
      return `${MON[Number(mo) - 1]} ${Number(d)}, ${yy(parts[2] ?? y)}` + time;
    case "D_MON_Y":
      return `${Number(d)}${core.includes("-") ? "-" : " "}${MON[Number(mo) - 1]}${core.includes("-") ? "-" : " "}${yy(parts[2] ?? y)}` + time;
  }
}

