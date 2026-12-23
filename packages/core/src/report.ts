/**
 * Money in and out: the one calculation behind the report, its tiles, the assistants' totals and later the budget
 * (docs/specs/2026-12-23-reports). `walkRows` gives each row's parts their category, amount and side; `moneyReport`
 * and `summarize` (summary.ts) both add up what it gives. Which rows count is SQL beside `TRACKING` in txquery.ts.
 * Read only.
 */
import { listCategories, READY_TO_ASSIGN, subtreeIds } from "./categories.ts";
import { q, type Db } from "./db.ts";
import { BY_CHOICES, DATE_PRESETS, chooseInterval, intervalsIn, periodBefore, presetRange, tableColumns, type DatePresetId, type DayRange, type IntervalChoice, type IntervalId, type ReportBy } from "./report-dates.ts";
import { CommandError, type TransactionQuery } from "./types.ts";
import { POSSIBLE_TRANSFER, REPORTABLE, SETTLED_TRANSFER, transactionWhere } from "./txquery.ts";

export type Side = "in" | "out";

export interface ReportPart {
  /** Null when it has none, and always on a tracking row. */
  categoryId: string | null;
  amount: number;
  side: Side;
}

export interface ReportRow {
  id: string;
  date: string;
  amount: number;
  accountId: string;
  account: string;
  payeeId: string | null;
  payee: string | null;
  tracking: boolean;
  approved: boolean;
  /** `transfer` is settled (linked, or older than history); `leftOut` only looks like one side of a transfer. */
  kind: "counted" | "leftOut" | "transfer";
  parts: ReportPart[];
}

/**
 * Money in is Ready to Assign, and uncategorized money into an account that isn't a card or a loan (into those it
 * lowers money out). Everything else is out, net, so a refund lowers its category. `moneyIn` in txquery.ts is the SQL twin.
 */
const sideOf = (categoryId: string | null, amount: number, owed: boolean, readyToAssign: Set<string>): Side =>
  (categoryId !== null && readyToAssign.has(categoryId)) || (categoryId === null && amount > 0 && !owed) ? "in" : "out";

/**
 * The rows a query holds that a report can take in (no starting balances, no purchases or sales in a tracking-only
 * investment account), each with its parts. A part that isn't counted has its side by sign alone.
 */
export function walkRows(db: Db, query: TransactionQuery, extra: string[] = []): ReportRow[] {
  const w = transactionWhere(query);
  const conditions = [REPORTABLE, ...extra].join(" AND ");
  const rows = q.all(
    db,
    `SELECT t.id, t.date, t.amount, t.category_id, t.payee_id, t.account_id, t.approved, p.name AS payee, a.name AS account, a.on_budget, a.type,
       ${SETTLED_TRANSFER} AS settled, ${POSSIBLE_TRANSFER} AS possible
     FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id JOIN accounts a ON a.id = t.account_id ${w.sql ? `${w.sql} AND ${conditions}` : `WHERE ${conditions}`}`,
    ...w.params,
  );
  if (!rows.length) return [];
  const splits = new Map<string, { category_id: string | null; amount: number }[]>();
  for (const s of q.all(db, "SELECT transaction_id, category_id, amount FROM splits ORDER BY rowid")) {
    const list = splits.get(s.transaction_id as string) ?? [];
    list.push({ category_id: s.category_id as string | null, amount: s.amount as number });
    splits.set(s.transaction_id as string, list);
  }
  const readyToAssign = new Set(q.all(db, "SELECT id FROM categories WHERE role = ?", READY_TO_ASSIGN).map((r) => r.id as string));
  return rows.map((r) => {
    const tracking = !r.on_budget;
    const owed = r.type === "credit" || r.type === "loan";
    const amount = r.amount as number;
    const kind = r.settled ? "transfer" : r.possible ? "leftOut" : "counted";
    const part = (categoryId: string | null, cents: number): ReportPart => ({
      categoryId,
      amount: cents,
      side: kind === "counted" ? sideOf(categoryId, cents, owed, readyToAssign) : cents > 0 ? "in" : "out",
    });
    let list: ReportPart[];
    const own = tracking ? undefined : splits.get(r.id as string);
    if (own) {
      list = own.map((s) => part(s.category_id, s.amount));
      // A bank change can leave the parts short of the row; the rest has no category, so in minus out still adds up.
      const rest = amount - own.reduce((sum, s) => sum + s.amount, 0);
      if (rest !== 0) list.push(part(null, rest));
    } else list = [part(tracking ? null : (r.category_id as string | null), amount)];
    return {
      id: r.id as string,
      date: r.date as string,
      amount,
      accountId: r.account_id as string,
      account: r.account as string,
      payeeId: r.payee_id as string | null,
      payee: r.payee as string | null,
      tracking,
      approved: !!r.approved,
      kind,
      parts: list,
    };
  });
}

export type ReportAccounts = "on-budget" | "all" | "tracking" | string[];

export interface ReportSettings {
  /** A preset, which moves with the calendar, or the days picked by hand. This month when left out. */
  dates?: DatePresetId | DayRange;
  /** On budget when left out, or when none of the listed accounts is left. */
  accounts?: ReportAccounts;
  by?: ReportBy;
  /** The report for this category and those under it. */
  categoryId?: string;
}

const bad = (message: string) => new CommandError(message, "bad_query");

/** Days from outside stay in these years, so a range can't be cut into endless columns. */
const FIRST_DAY = "1900-01-01";
const LAST_DAY = "2199-12-31";
const isDay = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= FIRST_DAY && v <= LAST_DAY && !Number.isNaN(Date.parse(v)) && new Date(Date.parse(v)).toISOString().startsWith(v);

/** A day sent from outside, such as the person's today. */
export function reportDay(value: unknown, name: string): string {
  if (typeof value !== "string" || !isDay(value)) throw bad(`${name} must be a date like 2026-12-31, from 1900 to 2199`);
  return value;
}

/** Settings as an address holds them: `dates=last-6-months` or `2026-07-01..2026-09-15`, `accounts=all` or `id,id`, `by`, `category`. */
export function parseReportSettings(raw: Record<string, string | undefined>): ReportSettings {
  const out: ReportSettings = {};
  if (raw.dates) {
    const days = raw.dates.split("..");
    if (days.length === 2) {
      const [from, to] = days.map((d) => reportDay(d, "dates")) as [string, string];
      if (from > to) throw bad("dates can't start after they end");
      out.dates = { from, to };
    } else if (DATE_PRESETS.includes(raw.dates as DatePresetId)) out.dates = raw.dates as DatePresetId;
    else throw bad(`dates must be ${DATE_PRESETS.join(", ")} or two dates joined by ".."`);
  }
  if (raw.accounts) {
    const a = raw.accounts;
    if (a === "on-budget" || a === "all" || a === "tracking") out.accounts = a;
    else {
      const ids = a.split(",").filter(Boolean);
      if (ids.length > 500) throw bad("accounts can hold at most 500 ids");
      out.accounts = ids;
    }
  }
  if (raw.by) {
    if (!(BY_CHOICES as readonly string[]).includes(raw.by)) throw bad(`by must be ${BY_CHOICES.join(", ")}`);
    out.by = raw.by as ReportBy;
  }
  if (raw.category) out.categoryId = raw.category;
  return out;
}

/** Signed so that money in is positive on the in side, and money out on the out side. One entry per table column. */
export interface ReportLine {
  /** A category id, or an account id for a tracking line; null for uncategorized. */
  id: string | null;
  name: string;
  parentId: string | null;
  /** With everything under it. */
  amounts: number[];
  total: number;
  /** Its own rows alone, when it has categories under it in this report ("Food, other"). */
  own?: { amounts: number[]; total: number };
}

export interface ReportSide {
  total: number;
  amounts: number[];
  uncategorized: ReportLine | null;
  /** In the person's own order, each parent before its children. */
  categories: ReportLine[];
  /** One line for each tracking account. */
  tracking: ReportLine[];
}

export interface ReportPeriod extends DayRange {
  in: number;
  out: number;
  /** Money out added up from the range's start through this interval. */
  running: number;
}

export interface MoneyReport {
  from: string;
  to: string;
  accounts: ReportAccounts;
  /** The accounts those settings mean now: what the list behind a number is filtered to. */
  accountIds: string[];
  categoryId: string | null;
  by: ReportBy;
  /** The interval drawn, which differs from `by` when that is over the limit. */
  interval: IntervalId;
  intervals: IntervalChoice[];
  totals: { in: number; out: number; net: number };
  periods: ReportPeriod[];
  columns: DayRange[];
  in: ReportSide;
  out: ReportSide;
  /** Rows counted, and how many of them aren't approved (tracking rows need no approval). */
  counted: number;
  unapproved: number;
  /** Possible transfers left out: rows, and their amounts added without signs. */
  leftOut: { count: number; amount: number };
  /** The period before, when asked for; null for all time. */
  before?: (DayRange & { periods: ReportPeriod[] }) | null;
}

function accountsFor(db: Db, wanted: ReportAccounts): { accounts: ReportAccounts; accountIds: string[] } {
  const all = q.all(db, "SELECT id, on_budget FROM accounts").map((a) => ({ id: a.id as string, onBudget: !!a.on_budget }));
  let accounts = wanted;
  if (Array.isArray(accounts)) {
    const picked = new Set(accounts);
    const left = all.filter((a) => picked.has(a.id)).map((a) => a.id);
    if (left.length) return { accounts: left, accountIds: left };
    accounts = "on-budget";
  }
  const preset = accounts;
  return { accounts, accountIds: all.filter((a) => preset === "all" || a.onBudget === (preset === "on-budget")).map((a) => a.id) };
}

/** The walk over a report's accounts and days, with only the parts in its category. */
function reportRows(db: Db, accountIds: string[], range: Partial<DayRange>, category: Set<string> | null): ReportRow[] {
  const rows = walkRows(db, { accountIds, dateFrom: range.from, dateTo: range.to }, accountIds.length ? [] : ["0"]);
  const out: ReportRow[] = [];
  for (const r of rows) {
    if (r.kind === "transfer") continue;
    const parts = category ? r.parts.filter((p) => p.categoryId !== null && category.has(p.categoryId)) : r.parts;
    if (parts.length) out.push({ ...r, parts });
  }
  return out;
}

function addPeriods(intervals: DayRange[], rows: ReportRow[]): ReportPeriod[] {
  const periods = intervals.map((i) => ({ ...i, in: 0, out: 0, running: 0 }));
  for (const r of rows) {
    if (r.kind !== "counted") continue;
    const period = periods[indexOf(periods, r.date)]!;
    for (const p of r.parts) {
      if (p.side === "in") period.in += p.amount;
      else period.out -= p.amount;
    }
  }
  let running = 0;
  for (const p of periods) p.running = running += p.out;
  return periods;
}

/** Which of consecutive ranges holds the day. */
function indexOf(ranges: DayRange[], day: string): number {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (day > ranges[mid]!.to) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** `today` is the person's local day. `before` asks for the running total, with the period before it. */
export function moneyReport(db: Db, settings: ReportSettings, opts: { today: string; before?: boolean }): MoneyReport {
  const { accounts, accountIds } = accountsFor(db, settings.accounts ?? "on-budget");
  const dates = settings.dates ?? "this-month";
  let category: Set<string> | null = null;
  if (settings.categoryId) {
    category = new Set(subtreeIds(db, settings.categoryId));
    if (!category.size) throw new CommandError("There's no category with that id.", "not_found");
  }
  let first: string | null = null;
  if (dates === "all-time") {
    for (const r of reportRows(db, accountIds, {}, category)) if (r.kind === "counted" && (first === null || r.date < first)) first = r.date;
  }
  const range = typeof dates === "string" ? presetRange(dates, opts.today, first) : dates;
  const by = settings.by ?? "auto";
  const { interval, intervals } = chooseInterval(range, by, !!opts.before);
  const columns = tableColumns(range);
  const rows = reportRows(db, accountIds, range, category);

  const zero = () => columns.map(() => 0);
  const tree = listCategories(db);
  const parentOf = new Map(tree.map((c) => [c.id, c.parent_id]));
  const sides = { in: newSide(), out: newSide() };
  function newSide() {
    return { amounts: zero(), uncategorized: null as ReportLine | null, categories: new Map<string, ReportLine & { own: { amounts: number[]; total: number }; below: boolean }>(), tracking: new Map<string, ReportLine>() };
  }
  const add = (line: { amounts: number[]; total: number }, column: number, cents: number) => {
    line.amounts[column]! += cents;
    line.total += cents;
  };
  let counted = 0;
  let unapproved = 0;
  const leftOut = { count: 0, amount: 0 };
  for (const r of rows) {
    if (r.kind === "leftOut") {
      leftOut.count++;
      leftOut.amount += Math.abs(r.parts.reduce((sum, p) => sum + p.amount, 0));
      continue;
    }
    counted++;
    if (!r.approved && !r.tracking) unapproved++;
    const column = indexOf(columns, r.date);
    for (const p of r.parts) {
      const side = sides[p.side];
      const cents = p.side === "in" ? p.amount : -p.amount;
      side.amounts[column]! += cents;
      if (r.tracking) {
        let line = side.tracking.get(r.accountId);
        if (!line) side.tracking.set(r.accountId, (line = { id: r.accountId, name: r.account, parentId: null, amounts: zero(), total: 0 }));
        add(line, column, cents);
      } else if (p.categoryId === null || !parentOf.has(p.categoryId)) {
        side.uncategorized ??= { id: null, name: "Uncategorized", parentId: null, amounts: zero(), total: 0 };
        add(side.uncategorized, column, cents);
      } else {
        // Money out rolls up into each category above; money in has only Ready to Assign, which stands alone.
        for (let id: string | null = p.categoryId, depth = 0; id && depth < 50; id = p.side === "out" ? (parentOf.get(id) ?? null) : null, depth++) {
          let line = side.categories.get(id);
          if (!line) {
            const node = tree.find((c) => c.id === id)!;
            side.categories.set(id, (line = { id, name: node.name, parentId: p.side === "out" ? node.parent_id : null, amounts: zero(), total: 0, own: { amounts: zero(), total: 0 }, below: false }));
          }
          add(line, column, cents);
          if (id === p.categoryId) add(line.own, column, cents);
          else line.below = true;
        }
      }
    }
  }
  const finish = (s: ReturnType<typeof newSide>): ReportSide => {
    const categories: ReportLine[] = [];
    for (const c of tree) {
      const line = s.categories.get(c.id);
      if (!line) continue;
      const { own, below, ...rest } = line;
      categories.push(below ? { ...rest, own } : rest);
    }
    const order = new Map(accountIds.map((id, i) => [id, i]));
    return {
      total: s.amounts.reduce((a, b) => a + b, 0),
      amounts: s.amounts,
      uncategorized: s.uncategorized,
      categories,
      tracking: [...s.tracking.values()].sort((a, b) => order.get(a.id!)! - order.get(b.id!)!),
    };
  };
  const inSide = finish(sides.in);
  const outSide = finish(sides.out);

  const out: MoneyReport = {
    ...range,
    accounts,
    accountIds,
    categoryId: settings.categoryId ?? null,
    by,
    interval,
    intervals,
    totals: { in: inSide.total, out: outSide.total, net: inSide.total - outSide.total },
    periods: addPeriods(intervalsIn(range, interval), rows),
    columns,
    in: inSide,
    out: outSide,
    counted,
    unapproved,
    leftOut,
  };
  if (opts.before) {
    const earlier = periodBefore(dates, range);
    out.before = earlier && { ...earlier, periods: addPeriods(intervalsIn(earlier, interval), reportRows(db, accountIds, earlier, category)) };
  }
  return out;
}
