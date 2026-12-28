/** How a report's settings and periods read on screen. The arithmetic behind them is the server's (core's report-dates.ts). */
import type { Account, ClosedAccount, DatePresetId, DayRange, IntervalId, ReportAccounts } from "../api.ts";
import { showDate } from "../dates.ts";

export const PRESET_LABELS: Record<DatePresetId, string> = {
  "this-month": "This month",
  "last-month": "Last month",
  "last-3-months": "Last 3 months",
  "last-6-months": "Last 6 months",
  "last-12-months": "Last 12 months",
  "year-to-date": "Year to date",
  "this-year": "This year",
  "last-year": "Last year",
  "all-time": "All",
};

export const INTERVAL_LABELS: Record<IntervalId, string> = { day: "Day", week: "Week", "2-weeks": "2 weeks", month: "Month", quarter: "Quarter", year: "Year" };

export const rangeText = (r: DayRange) => `${showDate(r.from)} – ${showDate(r.to)}`;

export function accountsText(accounts: ReportAccounts, all: Account[], closed: ClosedAccount[]): string {
  if (accounts === "on-budget") return "On budget";
  if (accounts === "all") return "All accounts";
  if (accounts === "tracking") return "Tracking only";
  if (accounts.length !== 1) return `${accounts.length} accounts`;
  return all.find((a) => a.id === accounts[0])?.name ?? closed.find((a) => a.id === accounts[0])?.name ?? "1 account";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const month = (day: string) => MONTHS[Number(day.slice(5, 7)) - 1]!;
const year = (day: string) => day.slice(0, 4);

/** A table column: its month, quarter or year, else its first day, with the year when the columns cross one. */
export function columnLabel(c: DayRange, columns: DayRange[], interval: IntervalId): string {
  if (interval === "year") return year(c.from);
  const name = interval === "month" ? month(c.from) : interval === "quarter" ? `Q${Math.floor((Number(c.from.slice(5, 7)) - 1) / 3) + 1}` : `${month(c.from)} ${Number(c.from.slice(8, 10))}`;
  return year(columns[0]!.from) === year(columns[columns.length - 1]!.from) ? name : `${name} ${year(c.from)}`;
}

/** An end of a range under a chart: the day within two months, else its month, with the year where the range crosses one. */
export function dayName(day: string, range: DayRange): string {
  if (Date.parse(range.to) - Date.parse(range.from) <= 62 * 86_400_000) return `${month(day)} ${Number(day.slice(8, 10))}`;
  return year(range.from) === year(range.to) ? month(day) : `${month(day)} ${year(day)}`;
}

/** One interval in words: its month, quarter or year where it is one, else its days. */
export function periodName(p: DayRange, interval: IntervalId): string {
  if (interval === "month") return `${month(p.from)} ${year(p.from)}`;
  if (interval === "quarter") return `Q${Math.floor((Number(p.from.slice(5, 7)) - 1) / 3) + 1} ${year(p.from)}`;
  if (interval === "year") return year(p.from);
  return p.from === p.to ? showDate(p.from) : rangeText(p);
}

/** The most labels under a chart before every few are dropped. */
const MAX_LABELS = 12;
/** A label character's width at the small text size, and the least room between two labels (px). */
const CHAR = 7;
const GAP = 6;

/**
 * What is written under each interval of a chart; "" for none. `width` is the chart's, in px: where it's known, labels
 * are thinned until they don't run into each other.
 */
export function axisLabels(periods: DayRange[], interval: IntervalId, width = 0): string[] {
  let labels: string[];
  /** A label that stays when others are dropped, so that the year can still be told */
  let anchor = -1;
  if (interval === "quarter") {
    labels = periods.map((p) => `Q${Math.floor((Number(p.from.slice(5, 7)) - 1) / 3) + 1} ’${p.from.slice(2, 4)}`);
    anchor = periods.findIndex((p) => p.from.slice(5, 7) === "01");
  } else if (interval === "year") labels = periods.map((p) => year(p.from));
  else if (interval === "month") {
    labels = periods.map((p, i) => (i > 0 && p.from.slice(5, 7) === "01" ? year(p.from) : month(p.from)));
    anchor = periods.findIndex((p, i) => i > 0 && p.from.slice(5, 7) === "01");
  } else {
    const days = periods.length ? (Date.parse(periods[periods.length - 1]!.to) - Date.parse(periods[0]!.from)) / 86_400_000 : 0;
    // Within a month each interval is named by its first day; over longer ranges only the months are marked.
    labels =
      days <= 31
        ? periods.map((p) => `${month(p.from)} ${Number(p.from.slice(8, 10))}`)
        : periods.map((p, i) => (i === 0 || p.from.slice(0, 7) !== periods[i - 1]!.from.slice(0, 7) ? month(p.from) : ""));
  }
  // Which labels there are, by interval, and how far apart two of them must be, in intervals.
  const named = labels.flatMap((l, i) => (l ? [i] : []));
  const apart = width > 0 ? (Math.max(0, ...labels.map((l) => l.length)) * CHAR + GAP) / (width / periods.length) : 0;
  // With no year to keep, the second label stays: where only months are marked, the first may be a stub of one.
  const from = Math.max(0, named.indexOf(anchor >= 0 ? anchor : named[1]!));
  // Outward from that one, each label far enough from the last one kept.
  const fits = [named[from]!];
  for (const at of named.slice(from + 1)) if (at - fits[fits.length - 1]! >= apart) fits.push(at);
  for (const at of named.slice(0, from).reverse()) if (fits[0]! - at >= apart) fits.unshift(at);
  const step = Math.ceil(fits.length / MAX_LABELS);
  if (step <= 1 && fits.length === named.length) return labels;
  const first = fits.indexOf(named[from]!) % step;
  const kept = new Set(fits.filter((_, n) => n % step === first));
  return labels.map((l, i) => (kept.has(i) ? l : ""));
}
