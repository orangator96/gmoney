/**
 * The days behind a report's settings: date presets, the intervals of the time axis, and the period before. The one
 * owner of this arithmetic (docs/specs/2026-12-23-reports); screens send names and get days back. Days are YYYY-MM-DD.
 */

export const DATE_PRESETS = ["this-month", "last-month", "last-3-months", "last-6-months", "last-12-months", "year-to-date", "this-year", "last-year", "all-time"] as const;
export type DatePresetId = (typeof DATE_PRESETS)[number];

export interface DayRange {
  from: string;
  to: string;
}

const utc = (year: number, month: number, day: number) => {
  const d = new Date(0);
  d.setUTCFullYear(year, month, day);
  return d;
};
const parts = (day: string): [number, number, number] => [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))];
const iso = (d: Date) => d.toISOString().slice(0, 10);

export const addDays = (day: string, n: number) => {
  const [y, m, d] = parts(day);
  return iso(utc(y, m, d + n));
};
/** The first day of the month `n` months after the one `day` is in. */
export const monthStart = (day: string, n = 0) => {
  const [y, m] = parts(day);
  return iso(utc(y, m + n, 1));
};
export const monthEnd = (day: string, n = 0) => addDays(monthStart(day, n + 1), -1);

/** How many calendar months the range touches. */
export function monthsTouched({ from, to }: DayRange): number {
  const [fy, fm] = parts(from);
  const [ty, tm] = parts(to);
  return (ty - fy) * 12 + tm - fm + 1;
}

const daysIn = ({ from, to }: DayRange) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

/** The days a preset means today. All time starts at `first`, the first counted row, and ends today. */
export function presetRange(preset: DatePresetId, today: string, first: string | null): DayRange {
  const year = today.slice(0, 4);
  const months = (n: number): DayRange => ({ from: monthStart(today, 1 - n), to: monthEnd(today) });
  switch (preset) {
    case "this-month":
      return months(1);
    case "last-month":
      return { from: monthStart(today, -1), to: monthEnd(today, -1) };
    case "last-3-months":
      return months(3);
    case "last-6-months":
      return months(6);
    case "last-12-months":
      return months(12);
    case "year-to-date":
      return { from: `${year}-01-01`, to: today };
    case "this-year":
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    case "last-year":
      return { from: `${Number(year) - 1}-01-01`, to: `${Number(year) - 1}-12-31` };
    case "all-time":
      return { from: first && first < today ? first : today, to: today };
  }
}

/**
 * The period before a range, which the running total is compared with: the same number of months for a preset, of days
 * for days picked by hand, and none for all time. Year to date is compared with the same days of last year.
 */
export function periodBefore(dates: DatePresetId | DayRange, range: DayRange): DayRange | null {
  if (dates === "all-time") return null;
  if (dates === "year-to-date") {
    // February 29 has no day last year, so it stops on the 28th.
    const same = monthStart(range.to, -12).slice(0, 8) + range.to.slice(8);
    return { from: monthStart(range.from, -12), to: range.to.endsWith("-02-29") ? monthEnd(range.to, -12) : same };
  }
  const to = addDays(range.from, -1);
  return { from: typeof dates === "string" ? monthStart(range.from, -monthsTouched(range)) : addDays(range.from, -daysIn(range)), to };
}

/**
 * The time axis. Each entry steps from one interval's start to the next one's; weeks count from the range's first day,
 * the rest follow the calendar. Adding an interval is an entry here and a label in the web app.
 */
export const INTERVALS = [
  { id: "day", next: (start: string) => addDays(start, 1) },
  { id: "week", next: (start: string) => addDays(start, 7) },
  { id: "2-weeks", next: (start: string) => addDays(start, 14) },
  { id: "month", next: (start: string) => monthStart(start, 1) },
  { id: "quarter", next: (start: string) => monthStart(start, 3 - (parts(start)[1] % 3)) },
  { id: "year", next: (start: string) => `${String(Number(start.slice(0, 4)) + 1).padStart(4, "0")}-01-01` },
] as const;
export type IntervalId = (typeof INTERVALS)[number]["id"];
export const BY_CHOICES = ["auto", ...INTERVALS.map((i) => i.id)] as const;
export type ReportBy = "auto" | IntervalId;

/** At most this many intervals are drawn: a pair of bars each, or points on a running total. */
export const MAX_BARS = 62;
export const MAX_POINTS = 400;

/** The range cut into intervals, the first and last cut off at its ends. Stops after `limit`. */
export function intervalsIn(range: DayRange, id: IntervalId, limit = Infinity): DayRange[] {
  const { next } = INTERVALS.find((i) => i.id === id)!;
  const out: DayRange[] = [];
  for (let start = range.from; start <= range.to && out.length < limit; ) {
    const following = next(start);
    // Days are compared as text, which breaks past year 9999: a step that doesn't move forward ends the range.
    const last = following <= start || following > range.to;
    out.push({ from: start, to: last ? range.to : addDays(following, -1) });
    if (last) break;
    start = following;
  }
  return out;
}

const automatic = (range: DayRange): IntervalId => {
  if (daysIn(range) <= 31) return "week";
  const months = monthsTouched(range);
  return months <= 12 ? "month" : months <= 60 ? "quarter" : "year";
};

export interface IntervalChoice {
  id: IntervalId;
  allowed: boolean;
  /** Why not, to show on the disabled choice. */
  reason?: string;
}

/**
 * The interval to draw for what was asked, and which ones the range allows. A choice over the limit draws the next
 * longer one; the stored choice isn't changed.
 */
export function chooseInterval(range: DayRange, by: ReportBy, running = false): { interval: IntervalId; intervals: IntervalChoice[] } {
  const max = running ? MAX_POINTS : MAX_BARS;
  const intervals: IntervalChoice[] = INTERVALS.map(({ id }) =>
    intervalsIn(range, id, max + 1).length <= max ? { id, allowed: true } : { id, allowed: false, reason: running ? `More than ${max} points` : `More than ${max} bars` },
  );
  let at = intervals.findIndex((i) => i.id === (by === "auto" ? automatic(range) : by));
  while (!intervals[at]!.allowed && at < intervals.length - 1) at++;
  return { interval: intervals[at]!.id, intervals };
}


/** What "What changed" compares the report's dates with: a name, or two days picked by hand. */
export const AGAINST_CHOICES = ["before", "last-year", "average-3", "average-12"] as const;
export type AgainstId = (typeof AGAINST_CHOICES)[number];
export type Against = AgainstId | DayRange;

export interface Comparison {
  /** The report's days cut off at today; null when all of them are after it. */
  now: DayRange | null;
  /** The earlier ranges, the nearest first: one, or the 3 or 12 of an average. */
  earlier: DayRange[];
}

/** A day `months` months on (or back), the month's last where it is shorter. */
const sameDay = (day: string, months: number) => {
  const end = monthEnd(day, months);
  const same = monthStart(day, months).slice(0, 8) + day.slice(8);
  return same > end ? end : same;
};

/**
 * The ranges of "What changed" (docs/specs/2026-12-23-reports/what-changed.md). All has nothing before it, so Year to
 * date stands in. A range of whole months is as many months long, any other as many days as are left after cutting it at
 * today. Each earlier range of an average is counted from the report's days, never from the one after it. This is not
 * `periodBefore`, which draws the running total's line by other rules.
 */
export function comparisonRanges(dates: DatePresetId | DayRange, against: Against, today: string): Comparison {
  const preset = dates === "all-time" ? "year-to-date" : dates;
  const full = typeof preset === "string" ? presetRange(preset, today, null) : preset;
  if (full.from > today) return { now: null, earlier: [] };
  const now = { from: full.from, to: full.to > today ? today : full.to };
  let months: number | null = null;
  if (typeof preset === "string") months = preset === "this-month" || preset === "last-month" ? 1 : preset.startsWith("last-") && preset.endsWith("-months") ? Number(preset.split("-")[1]) : 12;
  else if (full.from === monthStart(full.from) && full.to === monthEnd(full.to)) months = monthsTouched(full);
  // A range that ends on a month's last day ends on the last day there too.
  const monthsBack = (n: number): DayRange => ({ from: sameDay(now.from, -n), to: now.to === monthEnd(now.to) ? monthEnd(now.to, -n) : sameDay(now.to, -n) });
  if (typeof against !== "string") return { now, earlier: [against] };
  if (against === "last-year") return { now, earlier: [monthsBack(12)] };
  const step = (k: number): DayRange => {
    if (months !== null) return monthsBack(months * k);
    const days = daysIn(now) * k;
    return { from: addDays(now.from, -days), to: addDays(now.to, -days) };
  };
  const count = against === "average-3" ? 3 : against === "average-12" ? 12 : 1;
  return { now, earlier: Array.from({ length: count }, (_, i) => step(i + 1)) };
}
