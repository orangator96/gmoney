/** What "What changed" draws, worked out as plain functions. Every amount is the server's; only the chart's layout is here. */
import { dollars, num, type AgainstId, type ChangeCategory, type ChangePayee, type ChangeReason, type DayRange, type ReportSettings, type WhatChanged } from "../api.ts";
import { showDate } from "../dates.ts";

export const REASON_LABELS: Record<ChangeReason, string> = {
  new: "New",
  notLastTime: "Not last time",
  notThisTime: "Not this time",
  moreOften: "More often",
  lessOften: "Less often",
  more: "More",
  less: "Less",
  costsMore: "Costs more",
  costsLess: "Costs less",
  refund: "Refund",
};

export const AGAINST_LABELS: Record<AgainstId, string> = {
  before: "Period before",
  "last-year": "Same dates last year",
  "average-3": "Average of the 3 before",
  "average-12": "Average of the 12 before",
};

/** A category's or line's key: in the address (`inside`), and to light its step and row together. */
export const changeKey = (c: Pick<ChangeCategory, "id">) => c.id ?? "uncategorized";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const month = (day: string) => MONTHS[Number(day.slice(5, 7)) - 1]!;
const date = (day: string) => Number(day.slice(8, 10));

/** A range in a few words: "Dec 1–23". The full dates when it crosses a year. */
export function shortRange({ from, to }: DayRange): string {
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${showDate(from)} – ${showDate(to)}`;
  if (from === to) return `${month(from)} ${date(from)}`;
  return from.slice(0, 7) === to.slice(0, 7) ? `${month(from)} ${date(from)}–${date(to)}` : `${month(from)} ${date(from)} – ${month(to)} ${date(to)}`;
}

/** Two ranges told apart: with their years where both would otherwise read the same. */
export function rangeNames(now: DayRange, earlier: DayRange): { now: string; earlier: string } {
  const names = { now: shortRange(now), earlier: shortRange(earlier) };
  if (names.now !== names.earlier) return names;
  return { now: `${names.now}, ${now.from.slice(0, 4)}`, earlier: `${names.earlier}, ${earlier.from.slice(0, 4)}` };
}

/** What the earlier figures are called: their days, or the average they are. */
export function earlierName(r: Pick<WhatChanged, "against" | "earlier" | "now">): string {
  if (typeof r.against === "string" && r.against.startsWith("average-")) return `Average of ${r.earlier.length}`;
  return r.earlier[0] && r.now ? rangeNames(r.now, r.earlier[0]).earlier : "";
}

/** The choice as its button names it. */
export function againstLabel(settings: ReportSettings, result?: Pick<WhatChanged, "earlier">): string {
  const against = settings.against ?? "before";
  if (typeof against !== "string") return "These dates";
  if (against === "average-3" || against === "average-12") return result?.earlier.length ? `Average of ${result.earlier.length}` : AGAINST_LABELS[against];
  if (against === "before") {
    const dates = settings.dates ?? "this-month";
    if (dates === "this-month") return "Last month";
    if (dates === "this-year" || dates === "year-to-date" || dates === "all-time") return "Last year";
  }
  return AGAINST_LABELS[against];
}

/** The same in the middle of a sentence, for a tile: "This month against last month". */
export function againstWords(settings: ReportSettings): string {
  const against = settings.against ?? "before";
  if (typeof against !== "string") return `${showDate(against.from)} – ${showDate(against.to)}`;
  const label = againstLabel(settings);
  return label.charAt(0).toLowerCase() + label.slice(1);
}

const times = (n: number) => `${num(n)} ${n === 1 ? "time" : "times"}`;
const change = (from: string, to: string) => (from === to ? to : `${from} → ${to}`);

/** "2 → 4 times, $41 each". Against an average counts don't divide, so only the amounts show. */
export function payeeDetail(p: ChangePayee, average: boolean): string {
  const { before, now } = p;
  if (!before.times && !now.times) return "Refund";
  if (average) return before.times && now.times ? change(dollars(before.charges), dollars(now.charges)) : dollars(now.times ? now.charges : before.charges);
  const each = (f: ChangePayee["now"]) => dollars(Math.round(f.charges / f.times));
  if (!before.times || !now.times) {
    const f = now.times ? now : before;
    return `${times(f.times)}, ${each(f)}${f.times > 1 ? " each" : ""}`;
  }
  const count = before.times === now.times ? times(now.times) : `${num(before.times)} → ${times(now.times)}`;
  return `${count}, ${change(each(before), each(now))}${before.times > 1 || now.times > 1 ? " each" : ""}`;
}

export interface Step {
  key: string;
  label: string;
  change: number;
  /** The level it starts from and the one it ends on. */
  from: number;
  to: number;
  /** The smallest changes together. */
  other?: boolean;
}

export const MAX_STEPS = 8;

/** A step per category that changed, most added first; past eight the smallest go together, where their sum puts them. */
export function steps(before: number, categories: Pick<ChangeCategory, "id" | "name" | "change">[]): Step[] {
  let list = categories.filter((c) => c.change !== 0).map((c) => ({ key: changeKey(c), label: c.name, change: c.change, other: false }));
  if (list.length > MAX_STEPS) {
    const kept = new Set([...list].sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, MAX_STEPS - 1));
    const rest = list.filter((s) => !kept.has(s));
    list = [...list.filter((s) => kept.has(s)), { key: "other", label: `Other (${rest.length})`, change: rest.reduce((sum, s) => sum + s.change, 0), other: true }];
  }
  list.sort((a, b) => b.change - a.change);
  let level = before;
  return list.map(({ other, ...s }) => ({ ...s, ...(other ? { other } : {}), from: level, to: (level += s.change) }));
}

/**
 * Where the chart's scale starts and ends. It starts above zero, and the two total bars show a break, when both totals are
 * above zero and the steps are small beside them; never above the lowest level drawn.
 */
export function scale(before: number, now: number, list: Step[]): { bottom: number; top: number; broken: boolean } {
  const levels = [before, now, ...list.flatMap((s) => [s.from, s.to])];
  const low = Math.min(...levels);
  const high = Math.max(...levels);
  const spread = high - low;
  if (before > 0 && now > 0 && low > 0 && spread < high / 3) {
    const bottom = Math.max(0, Math.floor(low - spread / 2));
    return { bottom, top: high, broken: bottom > 0 };
  }
  return { bottom: Math.min(0, low), top: Math.max(0, high), broken: false };
}
