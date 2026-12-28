// YNAB's register export (docs/specs/2026-12-22-ynab-import). Pure: text in, accounts and rows out.
// YNAB documents neither the columns nor what a row looks like, so a file that breaks an assumption is reported
// in a note or left to the ordinary CSV import, never guessed at.
import type { HistoryRow } from "@gmoney/core";
import { detectDelimiter, parseCsvRows } from "./csv.ts";
import { dateFormatsFor, detectDecimal, parseAmount, parseDateAs, type DateFormat, type Decimal } from "./values.ts";

export interface YnabSplit {
  amount: number;
  memo: string | null;
  category: string | null;
  /** The other account's name, for a transfer part */
  transferAccount: string | null;
}

export interface YnabRow {
  date: string;
  amount: number;
  payee: string;
  memo: string | null;
  cleared: HistoryRow["cleared"];
  category: string | null;
  splits?: YnabSplit[];
  transferAccount: string | null;
  /** What the file held, kept on the imported record */
  raw: { account: string; lines: Record<string, string>[] };
}

export interface YnabAccount {
  name: string;
  /** In the file's order */
  rows: YnabRow[];
  startingBalance?: { date: string; amount: number };
  /** Every line added up, the opening balance included */
  balance: number;
  lastDate: string;
  hasCategory: boolean;
}

export interface YnabCategory {
  /** As the file writes it, "Group: Name" */
  text: string;
  group: string;
  name: string;
  count: number;
}

export interface YnabFile {
  accounts: YnabAccount[];
  categories: YnabCategory[];
  dateOptions: DateFormat[];
  dateFormat: DateFormat;
  range: { start: string; end: string };
  notes: string[];
}

export const YNAB_PLAN = "This is YNAB's plan. Drop in the file that ends in “Register” instead.";
export const YNAB_ZIP = "This zip has no YNAB “Register” file or Amazon order files in it.";
/** Where the register is in the zip YNAB's export downloads as; the plan beside it isn't read. */
export const isRegisterEntry = (path: string) => !path.startsWith("__MACOSX/") && /(^|\W)Register\.(csv|tsv)$/i.test(path);

const COMBINED = "Category Group/Category";
const REQUIRED = ["Account", "Date", "Payee", "Outflow", "Inflow", COMBINED];
const SPLIT = /^Split \((\d+)\/(\d+)\)\s*(.*)$/s;
const TRANSFER = /^Transfer : (.+)$/;

/** The register's header and lines, or null when the file is something else. */
export function ynabTable(text: string): { delimiter: string; headers: string[]; rows: string[][] } | null {
  const first = text.slice(0, text.indexOf("\n") + 1 || text.length);
  const delimiter = first.includes("\t") ? "\t" : detectDelimiter(first);
  const headers = parseCsvRows(first, delimiter)[0] ?? [];
  if (!REQUIRED.every((h) => headers.includes(h))) return null;
  return { delimiter, headers, rows: parseCsvRows(text, delimiter).slice(1) };
}

interface Line {
  cells: Record<string, string>;
  account: string;
  date: string;
  amount: number;
  payee: string;
  memo: string;
  category: string | null;
  cleared: HistoryRow["cleared"];
  split: { at: number; of: number } | null;
}

/**
 * Read a register. Null when the file isn't one; throws for the other file of the export and for a zip.
 * `dateFormat` is the user's answer when two formats fit.
 */
export function parseYnab(text: string, dateFormat?: DateFormat): YnabFile | null {
  if (text.startsWith("PK\u0003\u0004")) throw new Error(YNAB_ZIP);
  const table = ynabTable(text);
  if (!table) {
    const head = text.slice(0, 400);
    if (/(^|["\t,])Month["\t,]/.test(head) && head.includes(COMBINED)) throw new Error(YNAB_PLAN);
    return null;
  }
  const records = table.rows.map((r) => Object.fromEntries(table.headers.map((h, i) => [h, r[i] ?? ""])) as Record<string, string>);

  const dates = records.map((r) => r.Date).filter((d) => dateFormatsFor([d]).length);
  if (!dates.length) throw new Error("There are no transactions in this YNAB file.");
  const { format, options } = pickDateFormat(dates, dateFormat);
  const decimal = ynabDecimal(records.flatMap((r) => [r.Outflow, r.Inflow]));

  let unreadable = 0;
  const lines: (Line | null)[] = records.map((cells) => {
    const date = parseDateAs(cells.Date, format);
    const out = money(cells.Outflow, decimal);
    const into = money(cells.Inflow, decimal);
    if (!cells.Account || !date || out === null || into === null) {
      unreadable++;
      return null;
    }
    const split = SPLIT.exec(cells.Memo ?? "");
    return {
      cells,
      account: cells.Account,
      date,
      amount: into - out,
      payee: cells.Payee,
      memo: (split ? split[3] : (cells.Memo ?? "")).trim(),
      category: cells[COMBINED].trim() || null,
      cleared: /^reconciled$/i.test(cells.Cleared ?? "") ? "reconciled" : /^cleared$/i.test(cells.Cleared ?? "") ? "cleared" : "uncleared",
      split: split ? { at: Number(split[1]), of: Number(split[2]) } : null,
    };
  });

  const accounts = new Map<string, YnabAccount>();
  const categories = new Map<string, YnabCategory>();
  let broken = 0;
  let zero = 0;
  const account = (name: string, date: string) => {
    let a = accounts.get(name);
    if (!a) accounts.set(name, (a = { name, rows: [], balance: 0, lastDate: date, hasCategory: false }));
    if (date > a.lastDate) a.lastDate = date;
    return a;
  };
  const count = (a: YnabAccount, l: Line) => {
    if (!l.category) return;
    a.hasCategory = true;
    const at = l.category.indexOf(": ");
    const c = categories.get(l.category) ?? {
      text: l.category,
      group: l.cells["Category Group"]?.trim() || (at < 0 ? "" : l.category.slice(0, at)),
      name: l.cells.Category?.trim() || (at < 0 ? l.category : l.category.slice(at + 2)),
      count: 0,
    };
    c.count++;
    categories.set(l.category, c);
  };

  const add = (group: Line[]) => {
    const first = group[0];
    const amount = group.reduce((n, l) => n + l.amount, 0);
    const a = account(first.account, first.date);
    a.balance += amount;
    if (group.length === 1 && first.payee === "Starting Balance" && !a.startingBalance) {
      a.startingBalance = { date: first.date, amount };
      return;
    }
    const parts = group.filter((l) => l.amount !== 0);
    if (amount === 0 || !parts.length) {
      zero++;
      return;
    }
    const raw = { account: first.account, lines: group.map((l) => l.cells) };
    const other = (l: Line) => TRANSFER.exec(l.payee)?.[1] ?? null;
    const base = { date: first.date, amount, cleared: first.cleared, raw };
    if (parts.length === 1) {
      const l = parts[0];
      count(a, l);
      a.rows.push({ ...base, payee: l.payee, memo: l.memo || null, category: l.category, transferAccount: other(l) });
      return;
    }
    for (const l of parts) count(a, l);
    a.rows.push({
      ...base,
      payee: (parts.find((l) => !other(l)) ?? parts[0]).payee,
      memo: null,
      category: null,
      transferAccount: null,
      splits: parts.map((l) => ({ amount: l.amount, memo: l.memo || null, category: l.category, transferAccount: other(l) })),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    if (!l.split) {
      add([l]);
      continue;
    }
    const group = lines.slice(i, i + l.split.of);
    const whole =
      l.split.at === 1 &&
      group.length === l.split.of &&
      group.every((g, n) => g?.split?.at === n + 1 && g.split.of === l.split!.of && g.account === l.account && g.date === l.date);
    if (whole) {
      add(group as Line[]);
      i += l.split.of - 1;
    } else {
      broken++;
      add([l]);
    }
  }

  const notes: string[] = [];
  const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
  if (broken) notes.push(`${plural(broken, "line of a split comes", "lines of splits come")} in as ${broken === 1 ? "its own transaction" : "separate transactions"}: the rest of the split isn't beside ${broken === 1 ? "it" : "them"}.`);
  if (unreadable) notes.push(`${plural(unreadable, "line", "lines")} without a readable account, date or amount ${unreadable === 1 ? "was" : "were"} left out.`);
  if (zero) notes.push(`${plural(zero, "transaction", "transactions")} of zero ${zero === 1 ? "was" : "were"} left out.`);

  const all = lines.filter((l): l is Line => !!l).map((l) => l.date).sort();
  if (!all.length) throw new Error("gmoney couldn't read any transaction in this YNAB file.");
  return {
    accounts: [...accounts.values()],
    categories: [...categories.values()],
    dateOptions: options,
    dateFormat: format,
    range: { start: all[0], end: all[all.length - 1] },
    notes,
  };
}

/** The number without the currency sign or code, on whichever side and however spaced. */
const bareAmount = (text: string) => text.replace(/\p{L}+\.?/gu, " ").replace(/[^\d.,\-+()]+/g, " ").trim().replace(/^[.,] /, "").replace(/ [.,]$/, "");

/**
 * The plan's decimal mark. The sign is taken off first: after the number it would hide the decimals, and a comma
 * read as a thousands mark makes every amount a hundred times too large.
 */
export function ynabDecimal(cells: (string | undefined)[]): Decimal {
  const bare = cells.map((c) => bareAmount(c ?? "")).filter(Boolean);
  const found = detectDecimal(bare);
  // A currency without decimals ("1.000") shows only its thousands mark.
  // "0.000" can't be thousands: that is a currency with three decimals.
  const dotted = bare.some((v) => /\.\d{1,2}\D*$/.test(v) || /(^|\D)0\.\d{3}\D*$/.test(v));
  if (dotted || found !== ".") return found;
  if (bare.some((v) => /(^|\D)0,\d{3}\D*$/.test(v))) return ",";
  return bare.some((v) => /\.\d{3}\D*$/.test(v)) ? "," : ".";
}

/** An amount with whatever currency sign or code the plan uses. An empty cell is zero; unreadable is null. */
export function money(text: string | undefined, decimal: Decimal): number | null {
  if (!text?.trim()) return 0;
  // A slash as the decimal mark isn't read: dropping it would make the amount a hundred times too large.
  if (/\d\s*\/\s*\d/.test(text)) return null;
  const direct = parseAmount(text, decimal);
  if (direct !== null) return direct;
  const bare = bareAmount(text);
  return /\d/.test(bare) ? parseAmount(bare, decimal) : null;
}

/** The one format the dates are written in. Two that fit (every day 12 or less) is the user's call. */
function pickDateFormat(dates: string[], chosen?: DateFormat): { format: DateFormat; options: DateFormat[] } {
  // A line or two with a broken date mustn't rule every format out.
  const fits = dateFormatsFor(dates);
  const options = fits.length ? fits : dateFormatsFor(dates.slice(0, 1));
  if (chosen && options.includes(chosen)) return { format: chosen, options };
  if (!(options.includes("MDY") && options.includes("DMY"))) return { format: options[0], options };
  // An export covers years, so the reading that spreads the dates over a far shorter span is the right one.
  const span = (f: DateFormat) => {
    const ds = dates.map((v) => parseDateAs(v, f)!).sort();
    return Date.parse(ds[ds.length - 1]) - Date.parse(ds[0]);
  };
  const [mdy, dmy] = [span("MDY"), span("DMY")];
  if (dmy >= Math.max(5 * mdy, 30 * 86_400_000)) return { format: "MDY", options: ["MDY"] };
  if (mdy >= Math.max(5 * dmy, 30 * 86_400_000)) return { format: "DMY", options: ["DMY"] };
  return { format: "MDY", options };
}
