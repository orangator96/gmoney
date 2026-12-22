import { q, type Db } from "./db.ts";
import { CommandError } from "./types.ts";

export type BalanceGranularity = "day" | "month";

export interface BalancePoint {
  /** The period's last day (the last point is cut at `to`). */
  date: string;
  /** Every row, pending included (`listAccounts().balance`). */
  balance: number;
  /** Rows that are not uncleared (`cleared_balance`). */
  cleared: number;
  /** Rows that are not pending (`posted_balance`). */
  posted: number;
  /** Money in during the period (positive amounts), and out (negative, as a magnitude). */
  inflow: number;
  outflow: number;
}

export interface BalanceSeries {
  /** The sums just before `from`, dated the day before. */
  opening: { date: string; balance: number; cleared: number; posted: number };
  points: BalancePoint[];
}

export const SERIES_MAX_DAYS = 366;
export const SERIES_MAX_MONTHS = 120;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (m: string) => new CommandError(m, "bad_query");

function parse(label: string, v: string): Date {
  const d = DATE.test(v) ? new Date(`${v}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad(`${label} must be a real date, YYYY-MM-DD`);
  return d;
}
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/**
 * An account's running balance over a period, from the same three definitions `listAccounts` uses. One query for the
 * sums before `from`, one grouped by day or month inside the range. Deleted rows never count; a row counts on its date.
 */
export function accountBalanceSeries(db: Db, accountId: string, opts: { from: string; to: string; granularity?: BalanceGranularity }): BalanceSeries {
  const granularity = opts.granularity ?? "day";
  if (granularity !== "day" && granularity !== "month") throw bad("granularity must be day or month");
  if (!q.get(db, "SELECT 1 AS x FROM accounts WHERE id = ?", accountId)) throw new CommandError("There's no account with that id.", "not_found");
  const from = parse("dateFrom", opts.from);
  const to = parse("dateTo", opts.to);
  if (from > to) throw bad("dateFrom can't be after dateTo");
  if (granularity === "day") {
    const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
    if (days > SERIES_MAX_DAYS) throw bad(`A daily series spans at most ${SERIES_MAX_DAYS} days; use month for longer.`);
  } else {
    const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() + 1;
    if (months > SERIES_MAX_MONTHS) throw bad(`A monthly series spans at most ${SERIES_MAX_MONTHS} months.`);
  }

  const sums = (where: string) =>
    `COALESCE(SUM(amount), 0) AS balance,
     COALESCE(SUM(CASE WHEN cleared != 'uncleared' THEN amount ELSE 0 END), 0) AS cleared,
     COALESCE(SUM(CASE WHEN pending = 0 THEN amount ELSE 0 END), 0) AS posted
     FROM transactions WHERE account_id = ? AND deleted = 0 AND ${where}`;
  const before = q.get(db, `SELECT ${sums("date < ?")}`, accountId, opts.from)!;
  const bucket = granularity === "day" ? "date" : "substr(date, 1, 7)";
  const grouped = q.all(
    db,
    `SELECT ${bucket} AS period,
       SUM(amount) AS balance,
       SUM(CASE WHEN cleared != 'uncleared' THEN amount ELSE 0 END) AS cleared,
       SUM(CASE WHEN pending = 0 THEN amount ELSE 0 END) AS posted,
       SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS inflow,
       SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END) AS outflow
     FROM transactions WHERE account_id = ? AND deleted = 0 AND date >= ? AND date <= ?
     GROUP BY period`,
    accountId,
    opts.from,
    opts.to,
  );
  const byPeriod = new Map(grouped.map((r) => [r.period as string, r]));

  const periods: { key: string; date: string }[] = [];
  if (granularity === "day") {
    for (let d = from; d <= to; d = addDays(d, 1)) periods.push({ key: iso(d), date: iso(d) });
  } else {
    let y = from.getUTCFullYear();
    let m = from.getUTCMonth();
    while (y < to.getUTCFullYear() || (y === to.getUTCFullYear() && m <= to.getUTCMonth())) {
      const end = iso(new Date(Date.UTC(y, m + 1, 0)));
      periods.push({ key: `${y}-${String(m + 1).padStart(2, "0")}`, date: end > opts.to ? opts.to : end });
      if (++m > 11) (m = 0), y++;
    }
  }

  let balance = before.balance as number;
  let cleared = before.cleared as number;
  let posted = before.posted as number;
  const points = periods.map(({ key, date }) => {
    const r = byPeriod.get(key);
    balance += (r?.balance as number) ?? 0;
    cleared += (r?.cleared as number) ?? 0;
    posted += (r?.posted as number) ?? 0;
    return { date, balance, cleared, posted, inflow: (r?.inflow as number) ?? 0, outflow: (r?.outflow as number) ?? 0 };
  });
  return { opening: { date: iso(addDays(from, -1)), balance: before.balance as number, cleared: before.cleared as number, posted: before.posted as number }, points };
}
