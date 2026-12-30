/**
 * Playing a report's own dates (docs/specs/2026-12-23-reports/play.md): one position runs from 0 to the number of
 * intervals, and every amount on screen is worked out from it. Plain functions; amounts are whole cents.
 */
import type { DayRange, IntervalId, MoneyReport } from "../api.ts";
import { rangeText, periodName, dayName } from "./labels.ts";

export type PlayMode = "add" | "one";

const DAY = 86_400_000;
/** One interval at a time holds for this part of its time, then glides into the next. */
const HOLD = 1 / 3;
const smooth = (t: number) => t * t * (3 - 2 * t);

/** The intervals that have begun by today. */
export const begun = <T extends DayRange>(periods: T[], today: string) => periods.filter((x) => x.from <= today);

/**
 * The interval a report is played by: the one drawn, or with fewer than 4 of them so far, days (weeks past 62 days).
 * Null where there is nothing to play: a single day.
 */
export function playBy(report: Pick<MoneyReport, "from" | "to" | "interval" | "periods">, today: string): IntervalId | null {
  const end = report.to < today ? report.to : today;
  const days = Math.round((Date.parse(end) - Date.parse(report.from)) / DAY) + 1;
  if (days < 2) return null;
  if (begun(report.periods, today).length >= 4) return report.interval;
  return days <= 62 ? "day" : "week";
}

/**
 * What a series of amounts, one per interval, comes to at a position. Adding up: the finished intervals and the matching
 * part of the next one. One at a time: an interval, gliding into the next over the last two thirds of its time.
 */
export function amountAt(series: number[], p: number, mode: PlayMode): number {
  const n = series.length;
  if (!n) return 0;
  const i = Math.min(n - 1, Math.max(0, Math.floor(p)));
  const f = Math.max(0, p - i);
  if (mode === "add") {
    let sum = 0;
    for (let k = 0; k < i; k++) sum += series[k]!;
    return Math.round(sum + series[i]! * Math.min(1, f));
  }
  if (i >= n - 1) return series[i]!;
  return Math.round(series[i]! + (series[i + 1]! - series[i]!) * smooth(Math.max(0, f - HOLD) / (1 - HOLD)));
}

/** How solid each interval's bar is (0 pale, 1 solid): filled so far when adding up, else the one being shown. */
export function fillAt(n: number, p: number, mode: PlayMode): number[] {
  if (mode === "add") return Array.from({ length: n }, (_, i) => Math.min(1, Math.max(0, p - i)));
  const i = Math.min(n - 1, Math.max(0, Math.floor(p)));
  const t = i >= n - 1 ? 0 : smooth(Math.max(0, p - i - HOLD) / (1 - HOLD));
  return Array.from({ length: n }, (_, k) => (k === i ? 1 - t : k === i + 1 ? t : 0));
}

/** Where a position comes to rest: on a whole interval, so that every number shown is a real one. */
export function settle(p: number, mode: PlayMode, n: number): number {
  if (mode === "add") return Math.min(n, Math.max(1, Math.round(p)));
  return Math.min(n - 1, Math.max(0, Math.floor(p) + (p - Math.floor(p) > (1 + HOLD) / 2 ? 1 : 0)));
}

/** The same place when switching between the two ways: the interval last filled is the one shown, and back. */
export const switched = (p: number, to: PlayMode, n: number) => (to === "one" ? settle(p - 1, "one", n) : settle(Math.floor(p) + 1, "add", n));

export const SPEEDS = [1, 2, 4, 0.25, 0.5];
export const nextSpeed = (speed: number) => SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
export const speedName = (speed: number) => `${speed === 0.25 ? "¼" : speed === 0.5 ? "½" : speed}×`;

/** How long the whole of it takes at normal speed. */
export const seconds = (n: number, mode: PlayMode) => Math.max(6, Math.min(16, n * (mode === "one" ? 1.1 : 0.9)));

/** The days shown at a position: "to Aug 31" adding up, the interval's own one at a time. */
export function playLabel(periods: DayRange[], interval: IntervalId, p: number, mode: PlayMode): string {
  const n = periods.length;
  if (mode === "one") {
    const i = settle(p, "one", n);
    return periodName(periods[i]!, interval);
  }
  const all = { from: periods[0]!.from, to: periods[n - 1]!.to };
  if (p >= n) return rangeText(all);
  const at = periods[Math.max(0, Math.min(n - 1, Math.ceil(p) - 1))]!;
  return `to ${dayName(at.to, all)}`;
}
