/**
 * What the ring of spending draws, worked out from a report asked for with `detail`
 * (docs/specs/2026-12-23-reports/ring.md): the slices at the level shown, their percentages, the payees around them,
 * and the figures beside a chosen category. Amounts are whole cents, positive for money out.
 */
import type { MoneyReport, ReportLine } from "../api.ts";
import type { ReportList } from "./ReportTable.tsx";

export type Side = "in" | "out";
/** The rows behind a number, apart from the days and, usually, the accounts, which are the report's. */
export type Filter = Pick<ReportList, "categoryIds" | "exactCategory" | "counted" | "payees"> & { accountIds?: string[] };

/** One thing money went to at the level shown. It goes inside a category, or opens a list. */
export interface Item {
  /** The table's row of the same thing has this key. */
  key: string;
  label: string;
  cents: number;
  /** Its amount in each interval the report draws. */
  periods: number[];
  categoryId?: string;
  list?: Filter;
  /** For the payees around it: the category, and whether only its own rows are meant ("Food, other"). */
  payeesOf?: { categoryId: string; own: boolean };
}

export interface Slice extends Item {
  /** Null when it has no slice: more refunds than spending. */
  percent: number | null;
  /** Which of the six colors, or the gray of "Other", or Uncategorized's own. */
  color: number | "other" | "uncategorized";
  /** What "Other" holds. */
  members?: Slice[];
}

export const COLORS = 6;

const item = (key: string, label: string, line: { total: number; periods?: number[] }, rest: Partial<Item>): Item => ({
  key,
  label,
  cents: line.total,
  periods: line.periods ?? [],
  ...rest,
});

/** The things at the level a report shows: the top-level categories, or what is inside the chosen one. */
export function levelItems(report: MoneyReport, side: Side): Item[] {
  const lines = report[side].categories;
  const chosen = report.categoryId;
  const category = (c: ReportLine) => item(c.id!, c.name, c, { categoryId: c.id!, payeesOf: { categoryId: c.id!, own: false } });
  const payee = (p: ReportLine, categoryId: string) =>
    item(`payee:${p.id ?? "none"}`, p.name, p, { list: { categoryIds: [categoryId], payees: [{ id: p.id ?? "none", name: p.name }], counted: side } });
  if (!chosen) {
    const uncategorized = report[side].uncategorized;
    return [
      ...lines.filter((c) => c.parentId === null).map(category),
      ...report[side].tracking.map((t) => item(`${side}:${t.id}`, t.name, t, { list: { accountIds: [t.id!], counted: side } })),
      ...(uncategorized ? [item("uncategorized", "Uncategorized", uncategorized, { list: { categoryIds: ["uncategorized"], counted: side } })] : []),
    ];
  }
  const self = lines.find((c) => c.id === chosen);
  const below = lines.filter((c) => c.parentId === chosen);
  if (!below.length) return (report[side].payees ?? []).map((p) => payee(p, chosen));
  const own = self?.own;
  // Netting to nothing over the range, they may still have moved within it.
  return [
    ...below.map(category),
    ...(own && (own.total !== 0 || own.periods?.some(Boolean))
      ? [item(`${chosen}:own`, `${self.name}, other`, own, { list: { categoryIds: [chosen], exactCategory: true, counted: side }, payeesOf: { categoryId: chosen, own: true } })]
      : []),
  ];
}

/** Whole numbers that add up to 100: rounded down, and the points left over go to the largest remainders. */
export function percentages(amounts: number[]): number[] {
  const total = amounts.reduce((a, b) => a + b, 0);
  if (total <= 0) return amounts.map(() => 0);
  const exact = amounts.map((a) => (a * 100) / total);
  const out = exact.map(Math.floor);
  const order = exact.map((e, i) => [e - out[i]!, i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let n = 100 - out.reduce((a, b) => a + b, 0), i = 0; i < n; i++) out[order[i]![1]]!++;
  return out;
}

const addUp = (lists: number[][]) => lists.reduce((sum, list) => list.map((v, i) => v + (sum[i] ?? 0)), [] as number[]);

/**
 * The ring's list, in order: the largest first, up to seven by name (with more, six and "Other"), then what has no slice,
 * and Uncategorized last. Percentages are of the slices.
 */
export function slices(items: Item[]): Slice[] {
  const uncategorized = items.find((i) => i.key === "uncategorized" && i.cents !== 0);
  const rest = items.filter((i) => i.key !== "uncategorized");
  const spent = rest.filter((i) => i.cents > 0).sort((a, b) => b.cents - a.cents);
  const named = spent.length > COLORS + 1 ? spent.slice(0, COLORS) : spent;
  const members = spent.slice(named.length).map<Slice>((i) => ({ ...i, percent: null, color: "other" }));
  const out: Slice[] = named.map((i, n) => ({ ...i, percent: null, color: n < COLORS ? n : "other" }));
  if (members.length)
    out.push({
      key: "other",
      label: `Other (${members.length})`,
      cents: members.reduce((a, b) => a + b.cents, 0),
      periods: addUp(members.map((m) => m.periods)),
      percent: null,
      color: "other",
      members,
    });
  out.push(...rest.filter((i) => i.cents < 0).map<Slice>((i) => ({ ...i, percent: null, color: "other" })));
  if (uncategorized) out.push({ ...uncategorized, percent: null, color: "uncategorized" });
  const drawn = out.filter((s) => s.cents > 0);
  percentages(drawn.map((s) => s.cents)).forEach((p, i) => (drawn[i]!.percent = p));
  return out;
}

/** A payee's piece around a category's slice. */
export interface Piece {
  key: string;
  label: string;
  cents: number;
  /** Its amount in each interval the report draws. */
  periods: number[];
  list?: Filter;
  /** What "2 more" holds. */
  members?: Piece[];
}

const PIECES = 3;

/**
 * The payees around a category's slice, added up over the category and all under it (its own rows alone for "Food,
 * other"): all of them up to three, or the two largest and the rest together. Null where there are none to draw: not a
 * category, or a payee is below zero.
 */
export function payeePieces(report: MoneyReport, side: Side, slice: Slice, playing = false): Piece[] | null {
  const of = slice.payeesOf;
  if (!of || (slice.cents <= 0 && !playing)) return null;
  const lines = report[side].categories;
  const under = new Set([of.categoryId]);
  // The lines come parents first.
  if (!of.own) for (const c of lines) if (c.parentId && under.has(c.parentId)) under.add(c.id!);
  const byPayee = new Map<string | null, { name: string; cents: number; periods: number[] }>();
  for (const c of lines) {
    if (!under.has(c.id!)) continue;
    for (const p of c.payees ?? []) {
      const sum = byPayee.get(p.id) ?? { name: p.name, cents: 0, periods: [] as number[] };
      sum.cents += p.total;
      sum.periods = addUp([sum.periods, p.periods ?? []]);
      byPayee.set(p.id, sum);
    }
  }
  const all = [...byPayee].filter(([, p]) => p.cents !== 0 || (playing && p.periods.some(Boolean))).sort((a, b) => b[1].cents - a[1].cents || a[1].name.localeCompare(b[1].name));
  // While playing, a payee below zero is dealt with at each position.
  if (!all.length || (!playing && all.some(([, p]) => p.cents < 0))) return null;
  const pieces = all.map<Piece>(([id, p]) => ({
    key: `${slice.key}:payee:${id ?? "none"}`,
    label: p.name,
    cents: p.cents,
    periods: p.periods,
    list: { categoryIds: [of.categoryId], ...(of.own ? { exactCategory: true } : {}), payees: [{ id: id ?? "none", name: p.name }], counted: side },
  }));
  if (pieces.length <= PIECES) return pieces;
  const more = pieces.slice(PIECES - 1);
  return [...pieces.slice(0, PIECES - 1), { key: `${slice.key}:more`, label: `${more.length} more`, cents: more.reduce((a, b) => a + b.cents, 0), periods: addUp(more.map((m) => m.periods)), members: more }];
}

const DAY = 86_400_000;

/**
 * How many months a total covers, from the range's first day to its last or today, whichever is earlier. A month counts
 * by its days in that span: 23 days of December are 23/31.
 */
export function monthsCounted(from: string, to: string, today: string): number {
  const end = Date.parse(to < today ? to : today);
  let months = 0;
  for (let at = Date.parse(from); at <= end; ) {
    const d = new Date(at);
    const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    months += (Math.min(end + DAY, next) - at) / (next - first);
    at = next;
  }
  return months;
}

/**
 * The pieces of a stacked bar, from the bottom up: the ring's slices with their colors and "Other", then what has no
 * slice (below zero, or nothing over the whole range though not in every interval) in gray, and Uncategorized on top.
 * Worked out once for the range, so a category keeps its place in every bar, and each bar adds up to its interval.
 */
export function stackPieces(items: Item[], list: Slice[]): Slice[] {
  const listed = new Set(list.map((s) => s.key));
  // Netting to nothing over the range, a thing isn't in the list, yet it may have moved money within an interval.
  const level = items.filter((i) => !listed.has(i.key) && i.cents === 0 && i.periods.some(Boolean)).map<Slice>((i) => ({ ...i, percent: null, color: i.key === "uncategorized" ? "uncategorized" : "other" }));
  const all = [...list, ...level];
  return [...all.filter((s) => s.key !== "uncategorized"), ...all.filter((s) => s.key === "uncategorized")];
}
