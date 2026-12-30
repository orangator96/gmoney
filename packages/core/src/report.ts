/**
 * Money in and out: the one calculation behind the report, its tiles, the assistants' totals and later the budget
 * (docs/specs/2026-12-23-reports). `walkRows` gives each row's parts their category, amount and side; `moneyReport`
 * and `summarize` (summary.ts) both add up what it gives. Which rows count is SQL beside `TRACKING` in txquery.ts.
 * Read only.
 */
import { listCategories, READY_TO_ASSIGN, subtreeIds } from "./categories.ts";
import { q, type Db } from "./db.ts";
import { AGAINST_CHOICES, BY_CHOICES, DATE_PRESETS, chooseInterval, intervalsIn, periodBefore, presetRange, type Against, type AgainstId, type DatePresetId, type DayRange, type IntervalChoice, type IntervalId, type ReportBy } from "./report-dates.ts";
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
  /** What totals add up. A row not yet approved is one part without a category. */
  parts: ReportPart[];
  /** The parts as saved, approved or not. */
  stored: { categoryId: string | null; amount: number }[];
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
  const w = transactionWhere(query, undefined, true);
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
    let stored: ReportRow["stored"];
    const own = tracking ? undefined : splits.get(r.id as string);
    if (own) {
      stored = own.map((s) => ({ categoryId: s.category_id, amount: s.amount }));
      // A bank change can leave the parts short of the row; the rest has no category, so in minus out still adds up.
      const rest = amount - own.reduce((sum, s) => sum + s.amount, 0);
      if (rest !== 0) stored.push({ categoryId: null, amount: rest });
    } else stored = [{ categoryId: tracking ? null : (r.category_id as string | null), amount }];
    // Only an approved category counts (docs/specs/2026-12-28-unapproved-uncategorized).
    const list = r.approved || tracking ? stored.map((s) => part(s.categoryId, s.amount)) : [part(null, amount)];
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
      stored,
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
  /** How screens draw it: payees around the ring and as Money flow's last column. The numbers are the same. */
  payees?: boolean;
  /** How screens draw Money flow: every level of categories at once. The numbers are the same. */
  levels?: boolean;
  /** How screens draw In and out: stacked spending bars in place of the pairs. The numbers are the same. */
  chart?: "spending";
  /** What changed only: what the dates are compared with. The range before when left out. */
  against?: Against;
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

/** `from..to` as two days, or null when the value isn't two. */
function dayRange(value: string, name: string): DayRange | null {
  const days = value.split("..");
  if (days.length !== 2) return null;
  const [from, to] = days.map((d) => reportDay(d, name)) as [string, string];
  if (from > to) throw bad(`${name} can't start after it ends`);
  return { from, to };
}

/** Settings as an address holds them: `dates=last-6-months` or `2026-07-01..2026-09-15`, `accounts=all` or `id,id`, `by`, `category`, `payees=1`, `levels=1`, `chart=spending`, `against=last-year` or two days. */
export function parseReportSettings(raw: Record<string, string | undefined>): ReportSettings {
  const out: ReportSettings = {};
  if (raw.dates) {
    const range = dayRange(raw.dates, "dates");
    if (range) out.dates = range;
    else if (DATE_PRESETS.includes(raw.dates as DatePresetId)) out.dates = raw.dates as DatePresetId;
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
  if (raw.payees) {
    if (raw.payees !== "1") throw bad("payees must be 1");
    out.payees = true;
  }
  if (raw.levels) {
    if (raw.levels !== "1") throw bad("levels must be 1");
    out.levels = true;
  }
  if (raw.chart) {
    if (raw.chart !== "spending") throw bad("chart must be spending");
    out.chart = "spending";
  }
  if (raw.against) {
    const range = dayRange(raw.against, "against");
    if (range) out.against = range;
    else if (AGAINST_CHOICES.includes(raw.against as AgainstId)) out.against = raw.against as AgainstId;
    else throw bad(`against must be ${AGAINST_CHOICES.join(", ")} or two dates joined by ".."`);
  }
  return out;
}

/** Rows that wait for approval, and their amounts added without signs. */
export interface Waiting {
  count: number;
  amount: number;
}

/**
 * What waits in the query's rows: the list `counted: "unapproved"` shows, added up. With categories named, it is what
 * waits for them, by the category saved on each row and only the parts in them.
 */
export function waitingFor(db: Db, query: TransactionQuery): Waiting {
  const named = (query.categoryIds ?? []).filter((id) => id !== "uncategorized" && !id.startsWith("transfer:"));
  const wanted = new Set(query.exactCategory ? named : named.flatMap((id) => subtreeIds(db, id)));
  const none = !!query.categoryIds?.includes("uncategorized");
  const out = { count: 0, amount: 0 };
  for (const r of walkRows(db, { ...query, counted: "unapproved" })) {
    const parts = query.categoryIds?.length ? r.stored.filter((p) => (p.categoryId === null ? none : wanted.has(p.categoryId))) : r.stored;
    out.count++;
    out.amount += Math.abs(parts.reduce((sum, p) => sum + p.amount, 0));
  }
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
  own?: { amounts: number[]; total: number; periods?: number[] };
  /** With `detail`: its amount in each interval drawn (`periods` of the report). */
  periods?: number[];
  /** With `detail`, on a category: its own rows by payee, not those of categories under it. */
  payees?: ReportLine[];
}

export interface ReportSide {
  total: number;
  amounts: number[];
  uncategorized: ReportLine | null;
  /** In the person's own order, each parent before its children. */
  categories: ReportLine[];
  /** One line for each tracking account. */
  tracking: ReportLine[];
  /**
   * With `detail`: the categorized money of accounts on budget by payee (the id is null for none), largest first, so
   * payees + uncategorized + tracking = total.
   */
  payees?: ReportLine[];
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
  /** The table's columns: the same intervals as `periods`. */
  columns: DayRange[];
  in: ReportSide;
  out: ReportSide;
  /** Rows counted. */
  counted: number;
  /** Those not approved (tracking rows need no approval); with a category chosen, what waits for it. */
  unapproved: Waiting;
  /** Possible transfers left out: rows, and their amounts added without signs. */
  leftOut: { count: number; amount: number };
  /** With `detail` and a category chosen: the whole report's money in and out, all categories. */
  whole?: { in: number; out: number };
  /** The period before, when asked for; null for all time. */
  before?: (DayRange & { periods: ReportPeriod[] }) | null;
}

export function accountsFor(db: Db, wanted: ReportAccounts): { accounts: ReportAccounts; accountIds: string[] } {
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
export function reportRows(db: Db, accountIds: string[], range: Partial<DayRange>, category: Set<string> | null): ReportRow[] {
  const rows = walkRows(db, { accountIds, dateFrom: range.from, dateTo: range.to }, accountIds.length ? [] : ["0"]);
  const counted = rows.filter((r) => r.kind !== "transfer");
  return category ? inCategory(counted, category) : counted;
}

/** The rows with a part in these categories, each with those parts alone. */
function inCategory(rows: ReportRow[], category: Set<string>): ReportRow[] {
  const out: ReportRow[] = [];
  for (const r of rows) {
    const parts = r.parts.filter((p) => p.categoryId !== null && category.has(p.categoryId));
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

/** What a line has added up so far; the interval amounts are only kept with `detail`. */
type Sum = { amounts: number[]; total: number; periods?: number[] };
type Line = ReportLine & Sum;
type CategoryLine = Line & { own: Sum; below: boolean; byPayee: Map<string | null, Line> };

/**
 * `today` is the person's local day. `before` asks for the running total, with the period before it. `detail` adds what
 * the charts that go inside a category draw: payees, each line's amount per interval, and the whole report's totals.
 */
export function moneyReport(db: Db, settings: ReportSettings, opts: { today: string; before?: boolean; detail?: boolean }): MoneyReport {
  const { accounts, accountIds } = accountsFor(db, settings.accounts ?? "on-budget");
  const dates = settings.dates ?? "this-month";
  let category: Set<string> | null = null;
  if (settings.categoryId) {
    category = new Set(subtreeIds(db, settings.categoryId));
    if (!category.size) throw new CommandError("There's no category with that id.", "not_found");
  }
  let first: string | null = null;
  if (dates === "all-time") {
    const days = reportRows(db, accountIds, {}, category).filter((r) => r.kind === "counted");
    // What waits for the category isn't counted in it yet, and the note about it shouldn't miss any.
    if (category && accountIds.length) days.push(...walkRows(db, { accountIds, categoryIds: [settings.categoryId!], counted: "unapproved" }));
    for (const r of days) if (first === null || r.date < first) first = r.date;
  }
  const range = typeof dates === "string" ? presetRange(dates, opts.today, first) : dates;
  const by = settings.by ?? "auto";
  const { interval, intervals } = chooseInterval(range, by, !!opts.before);
  // The whole report's totals are beside a chosen category's, so the walk is then over every category.
  const every = reportRows(db, accountIds, range, opts.detail && category ? null : category);
  const rows = opts.detail && category ? inCategory(every, category) : every;
  const drawn = intervalsIn(range, interval);
  // The table's columns are the chart's intervals, so both group the same way.
  const columns = drawn;

  const zero = () => columns.map(() => 0);
  const tree = listCategories(db);
  const nodes = new Map(tree.map((c) => [c.id, c]));
  const sides = { in: newSide(), out: newSide() };
  function newSide() {
    return { amounts: zero(), uncategorized: null as Line | null, categories: new Map<string, CategoryLine>(), tracking: new Map<string, Line>(), payees: new Map<string | null, Line>() };
  }
  const sum = (): Sum => ({ amounts: zero(), total: 0, ...(opts.detail ? { periods: drawn.map(() => 0) } : {}) });
  const newLine = (id: string | null, name: string, parentId: string | null = null): Line => ({ id, name, parentId, ...sum() });
  const add = (line: Sum, column: number, period: number, cents: number) => {
    line.amounts[column]! += cents;
    line.total += cents;
    if (line.periods) line.periods[period]! += cents;
  };
  const payeeLine = (map: Map<string | null, Line>, r: ReportRow) => {
    let line = map.get(r.payeeId);
    if (!line) map.set(r.payeeId, (line = newLine(r.payeeId, r.payee ?? "No payee")));
    return line;
  };
  let counted = 0;
  const leftOut = { count: 0, amount: 0 };
  for (const r of rows) {
    if (r.kind === "leftOut") {
      leftOut.count++;
      leftOut.amount += Math.abs(r.parts.reduce((total, p) => total + p.amount, 0));
      continue;
    }
    counted++;
    const column = indexOf(columns, r.date);
    const period = opts.detail ? indexOf(drawn, r.date) : 0;
    for (const p of r.parts) {
      const side = sides[p.side];
      const cents = p.side === "in" ? p.amount : -p.amount;
      side.amounts[column]! += cents;
      if (r.tracking) {
        let line = side.tracking.get(r.accountId);
        if (!line) side.tracking.set(r.accountId, (line = newLine(r.accountId, r.account)));
        add(line, column, period, cents);
      } else if (p.categoryId === null || !nodes.has(p.categoryId)) {
        side.uncategorized ??= newLine(null, "Uncategorized");
        add(side.uncategorized, column, period, cents);
      } else {
        if (opts.detail) add(payeeLine(side.payees, r), column, period, cents);
        // Money out rolls up into each category above; money in has only Ready to Assign, which stands alone.
        for (let id: string | null = p.categoryId, depth = 0; id && depth < 50; id = p.side === "out" ? (nodes.get(id)?.parent_id ?? null) : null, depth++) {
          let line = side.categories.get(id);
          if (!line) {
            const node = nodes.get(id)!;
            side.categories.set(id, (line = { ...newLine(id, node.name, p.side === "out" ? node.parent_id : null), own: sum(), below: false, byPayee: new Map() }));
          }
          add(line, column, period, cents);
          if (id === p.categoryId) {
            add(line.own, column, period, cents);
            if (opts.detail) add(payeeLine(line.byPayee, r), column, period, cents);
          } else line.below = true;
        }
      }
    }
  }
  const largestFirst = (lines: Map<string | null, Line>) => [...lines.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const finish = (s: ReturnType<typeof newSide>): ReportSide => {
    const categories: ReportLine[] = [];
    for (const c of tree) {
      const line = s.categories.get(c.id);
      if (!line) continue;
      const { own, below, byPayee, ...rest } = line;
      categories.push({ ...rest, ...(below ? { own } : {}), ...(opts.detail ? { payees: largestFirst(byPayee) } : {}) });
    }
    const order = new Map(accountIds.map((id, i) => [id, i]));
    return {
      total: s.amounts.reduce((a, b) => a + b, 0),
      amounts: s.amounts,
      uncategorized: s.uncategorized,
      categories,
      tracking: [...s.tracking.values()].sort((a, b) => order.get(a.id!)! - order.get(b.id!)!),
      ...(opts.detail ? { payees: largestFirst(s.payees) } : {}),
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
    periods: addPeriods(drawn, rows),
    columns,
    in: inSide,
    out: outSide,
    counted,
    unapproved: accountIds.length
      ? waitingFor(db, { accountIds, dateFrom: range.from, dateTo: range.to, ...(settings.categoryId ? { categoryIds: [settings.categoryId] } : {}) })
      : { count: 0, amount: 0 },
    leftOut,
  };
  if (opts.detail && category) {
    const [whole] = addPeriods([range], every);
    out.whole = { in: whole!.in, out: whole!.out };
  }
  if (opts.before) {
    const earlier = periodBefore(dates, range);
    out.before = earlier && { ...earlier, periods: addPeriods(intervalsIn(earlier, interval), reportRows(db, accountIds, earlier, category)) };
  }
  return out;
}
