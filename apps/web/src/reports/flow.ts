/**
 * What Money flow draws, worked out from a report asked for with `detail`, and where each stream goes
 * (docs/specs/2026-12-23-reports/money-flow.md). Plain functions: amounts are whole cents, and every stream's is above
 * zero, since a line below zero crosses to the other side.
 */
import { money, type MoneyReport } from "../api.ts";
import { levelItems, payeePieces, type Filter, type Item, type Piece, type Side, type Slice } from "./ring.ts";

export interface Stream {
  key: string;
  label: string;
  cents: number;
  /** Money in (green), money out, what wasn't spent, or what went out beyond what came in (red). */
  kind: "in" | "out" | "spare" | "gap";
  categoryId?: string;
  list?: Filter;
  /** What "Other (3)" or "2 more" holds. */
  members?: Stream[];
  /** The stream it comes off: a payee's category, or with every level drawn, a category's parent. */
  parent?: string;
  /** On a category: whose payees it has. */
  payeesOf?: Item["payeesOf"];
  /** With every level, what refunds under it add to `cents`: the report's own figure is `cents` less this. */
  refunded?: number;
  /** Its amount in each interval, for playing; signed as the report has it. */
  periods?: number[];
}

/** Both sides add up to the same cents. Inside a category the left is empty: the category itself stands there. */
export interface Flow {
  left: Stream[];
  right: Stream[];
}

/** Under this share of everything together, a stream is small. */
const SMALL = 0.035;
/** The most streams drawn by name: who paid, categories, and what is inside one. */
export const MOST = { payers: 6, categories: 10, inside: 6 };

export const total = (streams: Stream[]) => streams.reduce((sum, s) => sum + s.cents, 0);
const bySize = (a: Stream, b: Stream) => b.cents - a.cents || a.label.localeCompare(b.label);

/**
 * The largest first, and two or more small ones (under `under` cents), or what goes over `most`, together as "Other".
 * One alone keeps its name.
 */
function group(streams: Stream[], most: number, under: number, key: string): Stream[] {
  const sorted = [...streams].sort(bySize);
  // With nothing counting as small, a line below zero (only there while playing) keeps its name too.
  const big = sorted.filter((s) => !under || s.cents >= under);
  const named = big.slice(0, most);
  const rest = sorted.filter((s) => !named.includes(s));
  if (rest.length === 1) {
    if (sorted.length <= most) return sorted;
    rest.unshift(named.pop()!);
  }
  if (!rest.length) return named;
  return [...named, { key, label: `Other (${rest.length})`, cents: total(rest), kind: rest[0]!.kind, members: rest }];
}

/** Who money came from: payers, what tracking accounts gave, and what has no category. */
export function incomingItems(report: MoneyReport): Item[] {
  const inIds = report.in.categories.map((c) => c.id!);
  return [
    ...(report.in.payees ?? []).map((p) => ({ key: `payer:${p.id ?? "none"}`, label: p.name, cents: p.total, periods: p.periods ?? [], list: { categoryIds: inIds, payees: [{ id: p.id ?? "none", name: p.name }], counted: "in" as const } })),
    ...levelItems(report, "in").filter((i) => i.key.startsWith("in:")),
    ...(report.in.uncategorized ? [{ key: "uncategorized:in", label: "Uncategorized", cents: report.in.uncategorized.total, periods: report.in.uncategorized.periods ?? [], list: { categoryIds: ["uncategorized"], counted: "in" as const } }] : []),
  ];
}

/** Every line that isn't zero, on the side it flows: below zero it crosses over, as "refunded" or "returned". */
function sides(report: MoneyReport) {
  const incoming = incomingItems(report);
  const outgoing = levelItems({ ...report, categoryId: null }, "out");
  const stream = (i: Item, kind: Stream["kind"], label = i.label): Stream => ({ key: i.key, label, cents: Math.abs(i.cents), kind, categoryId: i.categoryId, list: i.list ?? (i.categoryId ? { categoryIds: [i.categoryId], counted: "out" } : undefined), payeesOf: i.payeesOf, periods: i.periods });
  // Something below zero opens its transactions: there is no stream out of it to go inside.
  const crossed = (i: Item, word: string, kind: Stream["kind"]) => ({ ...stream(i, kind, `${i.label}, ${word}`), key: `${i.key}:${word}`, categoryId: undefined, payeesOf: undefined });
  return {
    left: [...incoming.filter((i) => i.cents > 0).map((i) => stream(i, "in")), ...outgoing.filter((i) => i.cents < 0).map((i) => crossed(i, "refunded", "in"))],
    right: [...outgoing.filter((i) => i.cents > 0).map((i) => stream(i, "out")), ...incoming.filter((i) => i.cents < 0).map((i) => crossed(i, "returned", "out"))],
  };
}

export const isUncategorized = (s: Stream) => s.key.startsWith("uncategorized");

/** The whole report: who the money came from, and the top-level categories it went to. */
export function topFlow(report: MoneyReport, most: { payers: number; categories: number } = MOST): Flow {
  const { left, right } = sides(report);
  const came = total(left);
  const went = total(right);
  const under = Math.max(came, went) * SMALL;
  const column = (streams: Stream[], n: number, key: string) => [...group(streams.filter((s) => !isUncategorized(s)), n, under, key), ...streams.filter(isUncategorized)];
  const l = column(left, most.payers, "other:left");
  const r = column(right, most.categories, "other");
  if (came > went) r.unshift({ key: "spare", label: "Not spent", cents: came - went, kind: "spare" });
  if (went > came) l.push({ key: "gap", label: "More out than in", cents: went - came, kind: "gap" });
  return { left: l, right: r };
}

/** A tile's room: the three largest, and everything else together. One alone keeps its name: "Other (1)" says nothing. */
function threeAndOther(streams: Stream[]): Stream[] {
  const all = streams.flatMap((s) => s.members ?? [s]);
  const groupable = all.filter((s) => !isUncategorized(s)).sort(bySize);
  const named = groupable.slice(0, all.length === 4 && groupable.length === 4 ? 4 : 3);
  const rest = all.filter((s) => !named.includes(s));
  return [...named, ...(rest.length ? [{ key: "other", label: `Other (${rest.length})`, cents: total(rest), kind: rest[0]!.kind, members: rest }] : [])];
}

/** The tile: not spent, the three largest categories, and everything else together. */
export function tileFlow(report: MoneyReport): Flow {
  const { left, right } = topFlow(report, { payers: 3, categories: Infinity });
  return { left, right: [...right.filter((s) => s.kind === "spare"), ...threeAndOther(right.filter((s) => s.kind !== "spare"))] };
}

/** A tile from inside a category, with its three largest. With a line below zero there are only `lines` to list. */
export function tileInside(report: MoneyReport, side: Side): { flow: Flow | null; lines: Stream[] } {
  const { flow, lines } = insideFlow(report, side, Infinity);
  return { flow: flow && { left: [], right: threeAndOther(flow.right) }, lines };
}

/**
 * What is inside the chosen category: the categories directly in it, or its payees. With a line below zero there are no
 * streams to draw, and `lines` holds them all for a list.
 */
export function insideFlow(report: MoneyReport, side: Side, most = MOST.inside, playing = false): { flow: Flow | null; lines: Stream[] } {
  const lines = levelItems(report, side)
    .filter((i) => i.cents !== 0 || (playing && i.periods.some(Boolean)))
    .map((i): Stream => ({ key: i.key, label: i.label, cents: i.cents, kind: side === "out" ? "out" : "in", categoryId: i.categoryId, list: i.list, payeesOf: i.payeesOf, periods: i.periods }))
    .sort(bySize);
  if (!playing && lines.some((l) => l.cents < 0)) return { flow: null, lines };
  return { flow: { left: [], right: group(lines, most, 0, "other") }, lines };
}

/**
 * The last column: up to three payees for each category, or none for it (below zero somewhere, or not a category).
 * When there are more than `most` lines, the categories with the least go without until the rest fit.
 */
export function payeeColumn(report: MoneyReport, side: Side, right: Stream[], most: number, playing = false): Stream[] {
  const found = right.map((s) => {
    const pieces = payeePieces(report, side, s as unknown as Slice, playing);
    return { stream: s, pieces };
  });
  const have = found.filter((f): f is { stream: Stream; pieces: Piece[] } => !!f.pieces);
  let lines = have.reduce((n, f) => n + f.pieces.length, 0);
  const without = new Set<string>();
  for (const f of [...have].sort((a, b) => a.stream.cents - b.stream.cents)) {
    if (lines <= most) break;
    without.add(f.stream.key);
    lines -= f.pieces.length;
  }
  const stream = (p: Piece, parent: string): Stream => ({ key: p.key, label: p.label, cents: p.cents, periods: p.periods, kind: side === "out" ? "out" : "in", list: p.list, parent, members: p.members?.map((m) => stream(m, parent)) });
  return have.filter((f) => !without.has(f.stream.key)).flatMap((f) => f.pieces.map((p) => stream(p, f.stream.key)));
}

/** A stream's bar at one end: its top and height in px. */
export interface Bar {
  y: number;
  h: number;
}

/** A label keeps this much height, and no stream is thinner than `THIN` (px). */
export const SLOT = 20;
export const THIN = 1.5;
/** Between the bars of a column; the payees sit closer, a line per 24px. */
export const GAP = 14;
export const PAYEE_GAP = 4;

/** The most px a cent can take for a column to fit the height, each bar keeping its label's room. */
function scaleFor(cents: number[], gap: number, height: number): number {
  const small = new Set<number>();
  for (;;) {
    const sum = cents.reduce((a, c, i) => a + (small.has(i) ? 0 : c), 0);
    if (!sum) return Infinity;
    const k = (height - gap * (cents.length - 1) - SLOT * small.size) / sum;
    const before = small.size;
    cents.forEach((c, i) => c * k < SLOT && small.add(i));
    if (small.size === before) return k;
  }
}

/** Bars in order, each as near its wished middle as fits in the height, their labels' rooms never overlapping. */
function place(bars: { h: number; mid: number }[], gap: number, height: number): Bar[] {
  const room = bars.map((b) => Math.max(b.h, SLOT));
  const tops: number[] = [];
  let end = 0;
  bars.forEach((b, i) => {
    tops.push(Math.max(end, b.mid - room[i]! / 2));
    end = tops[i]! + room[i]! + gap;
  });
  for (let i = bars.length - 1, limit = height; i >= 0; i--) {
    tops[i] = Math.min(tops[i]!, limit - room[i]!);
    limit = tops[i]! - gap;
  }
  return bars.map((b, i) => ({ y: tops[i]! + (room[i]! - b.h) / 2, h: b.h }));
}

export interface Layout {
  /** At least what was asked: more where the labels need it. */
  height: number;
  middle: Bar;
  /** A stream's bar, and where it meets the column before (`from`, the top of its share of that bar). */
  left: (Bar & { at: number })[];
  right: (Bar & { from: number })[];
  payees: (Bar & { from: number })[];
  /** Px a cent takes. */
  k: number;
}

/** Every column on one scale, `middle` being everything together. */
export function layout(p: { left: Stream[]; right: Stream[]; payees?: Stream[] }, wanted: number, gap = GAP, fixed?: number): Layout {
  const payees = p.payees ?? [];
  const columns: [Stream[], number][] = [[p.left, gap], [p.right, gap], [payees, PAYEE_GAP]];
  const height = Math.max(wanted, ...columns.map(([c, gap]) => c.length * (SLOT + gap) - gap));
  const all = total(p.right);
  const k = fixed ?? Math.min(height / (all || 1), ...columns.filter(([c]) => c.length).map(([c, gap]) => scaleFor(c.map((s) => s.cents), gap, height)));
  const thick = (s: Stream) => Math.max(THIN, s.cents * k);
  const stack = (streams: Stream[]) => {
    const used = streams.reduce((sum, s) => sum + Math.max(thick(s), SLOT), 0) + gap * Math.max(0, streams.length - 1);
    let y = (height - used) / 2;
    return streams.map((s): Bar => {
      const h = thick(s);
      const room = Math.max(h, SLOT);
      const bar = { y: y + (room - h) / 2, h };
      y += room + gap;
      return bar;
    });
  };
  const middle = { y: (height - all * k) / 2, h: Math.max(THIN, all * k) };
  /** Where each stream's share of the bar it joins starts, stacked from that bar's top. */
  const shares = (streams: Stream[], top: number) => streams.map((s) => ((top += s.cents * k), top - s.cents * k));
  const left = stack(p.left);
  const intoMiddle = shares(p.left, middle.y);
  const right = stack(p.right);
  const outOfMiddle = shares(p.right, middle.y);
  const starts: number[] = [];
  const used = new Map<string, number>();
  for (const s of payees) {
    const parent = p.right.findIndex((r) => r.key === s.parent);
    const done = used.get(s.parent!) ?? 0;
    starts.push(right[parent]!.y + done);
    used.set(s.parent!, done + s.cents * k);
  }
  const placed = place(payees.map((s, i) => ({ h: thick(s), mid: starts[i]! + thick(s) / 2 })), PAYEE_GAP, height);
  return {
    height,
    middle,
    left: left.map((b, i) => ({ ...b, at: intoMiddle[i]! })),
    right: right.map((b, i) => ({ ...b, from: outOfMiddle[i]! })),
    payees: placed.map((b, i) => ({ ...b, from: starts[i]! })),
    k,
  };
}

/** A category's stream and what is inside it, for the view with every level. */
export interface Branch {
  stream: Stream;
  children: Branch[];
}

/** An amount as read out. A parent drawn with its refunds put back says all three figures. */
export const spokenAmount = (s: Stream) =>
  s.refunded ? `spent ${money(s.cents)}, refunded ${money(s.refunded)}, net ${money(s.cents - s.refunded)}` : money(s.cents);

/** A name and amount as read out or shown on hover. */
export const spoken = (s: Stream) => `${s.label}${s.refunded ? ":" : ","} ${spokenAmount(s)}`;

/** A line below zero among a category's parts, as a stream in from the left. */
function refund(s: Stream): Stream {
  const label = s.key.endsWith(":own") ? `${s.label} refunds` : `${s.label}, refunded`;
  return { key: `${s.key}:refunded`, label, cents: -s.cents, kind: "in", list: s.list ?? { categoryIds: [s.categoryId!], counted: "out" } };
}

/**
 * The streams of a category's parts. In money out, one below zero is left out of them and added to `refunds`, not
 * opened further. While playing all are kept: which are below zero depends on the moment (playFlow.ts).
 */
function parts(report: MoneyReport, side: Side, lines: Stream[], parent: string | undefined, playing: boolean, refunds: Stream[]): Branch[] {
  const crosses = (l: Stream) => !playing && side === "out" && l.cents < 0;
  refunds.push(...lines.filter(crosses).map(refund));
  return lines.filter((l) => !crosses(l)).map((l) => branch(report, side, parent ? { ...l, parent } : l, playing, refunds));
}

/**
 * A stream and everything under it, the largest first. With a refund under it, it is as thick as the parts drawn, and
 * `refunded` says by how much that is over its own figure. Money in with a line below zero directly in it stops there.
 */
export function branch(report: MoneyReport, side: Side, stream: Stream, playing = false, refunds: Stream[] = []): Branch {
  const id = stream.categoryId;
  if (!id || !report[side].categories.some((c) => c.parentId === id)) return { stream, children: [] };
  const { lines } = insideFlow({ ...report, categoryId: id }, side, Infinity, playing);
  if (!playing && side === "in" && lines.some((l) => l.cents < 0)) return { stream, children: [] };
  const children = parts(report, side, lines, stream.key, playing, refunds);
  if (playing) return { stream, children };
  children.sort((a, b) => bySize(a.stream, b.stream));
  const drawn = total(children.map((c) => c.stream));
  return { stream: drawn === stream.cents ? stream : { ...stream, cents: drawn, refunded: drawn - stream.cents }, children };
}

/**
 * Every level at once: the whole report, or what is inside the chosen category. No category is grouped into "Other".
 * Refunds under a category come in on the left. Null where there are no streams to draw: the chosen category is below
 * zero itself, or it is money in with a line below zero directly in it.
 */
export function allFlow(report: MoneyReport, side: Side, chosen: boolean): { left: Stream[]; tree: Branch[] } | null {
  const refunds: Stream[] = [];
  if (chosen) {
    const { lines } = insideFlow(report, side, Infinity);
    if (lines.some((l) => l.cents < 0) && (side === "in" || total(lines) <= 0)) return null;
    const tree = parts(report, side, lines, undefined, false, refunds);
    return { left: refunds, tree: tree.sort((a, b) => bySize(a.stream, b.stream)) };
  }
  const { left } = topFlow(report);
  const { right } = topFlow(report, { payers: MOST.payers, categories: Infinity });
  // The top flow still groups the small ones: open it up again.
  const tree = right.flatMap((s) => s.members ?? [s]).map((s) => branch(report, side, s, false, refunds));
  const rank = (s: Stream) => (s.kind === "spare" ? 0 : isUncategorized(s) ? 2 : 1);
  tree.sort((a, b) => rank(a.stream) - rank(b.stream) || bySize(a.stream, b.stream));
  const gap = left.filter((s) => s.kind === "gap");
  return { left: [...left.filter((s) => s.kind !== "gap"), ...refunds, ...gap], tree };
}

/** Every category's stream, parents before their children. */
export const branchStreams = (tree: Branch[]): Stream[] => tree.flatMap((b) => [b.stream, ...branchStreams(b.children)]);

/** Between top-level branches, and between the streams inside one (px). */
const BRANCH_GAP = 12;
const CHILD_GAP = 8;

export interface Placed {
  stream: Stream;
  /** 0 is the top level; payees are all in the last column. */
  column: number;
  bar: Bar;
  /** The top of its share of the bar it comes off. */
  from: number;
}

export interface TreeLayout {
  height: number;
  middle: Bar;
  left: (Bar & { at: number })[];
  placed: Placed[];
  /** How many columns stand right of everything together, the payees' among them. */
  columns: number;
}

/**
 * Every level, on one scale: `tall` px is everything together. A branch keeps its own band of the height, so no two
 * streams cross or share a label's room, and the chart is as high as that takes.
 */
export function layoutTree(p: { left: Stream[]; tree: Branch[]; payees: Stream[] }, tall: number): TreeLayout {
  const all = total(p.tree.map((b) => b.stream));
  const k = tall / (all || 1);
  const thick = (s: Stream) => Math.max(THIN, s.cents * k);
  const room = (s: Stream) => Math.max(thick(s), SLOT);
  const payeesOf = new Map<string, Stream[]>();
  for (const s of p.payees) payeesOf.set(s.parent!, [...(payeesOf.get(s.parent!) ?? []), s]);
  const depth = (b: Branch): number => 1 + Math.max(0, ...b.children.map(depth));
  const levels = Math.max(0, ...p.tree.map(depth));
  const stacked = (heights: number[], gap: number) => heights.reduce((a, h) => a + h, 0) + gap * Math.max(0, heights.length - 1);
  const band = (b: Branch): number =>
    Math.max(room(b.stream), b.children.length ? stacked(b.children.map(band), CHILD_GAP) : stacked((payeesOf.get(b.stream.key) ?? []).map(room), PAYEE_GAP));

  const placed: Placed[] = [];
  const put = (b: Branch, column: number, top: number, from: number) => {
    const high = band(b);
    const h = thick(b.stream);
    const bar = { y: top + (high - h) / 2, h };
    placed.push({ stream: b.stream, column, bar, from });
    let share = bar.y;
    if (b.children.length) {
      let y = top + (high - stacked(b.children.map(band), CHILD_GAP)) / 2;
      for (const child of b.children) {
        put(child, column + 1, y, share);
        share += child.stream.cents * k;
        y += band(child) + CHILD_GAP;
      }
      return;
    }
    const payees = payeesOf.get(b.stream.key) ?? [];
    let y = top + (high - stacked(payees.map(room), PAYEE_GAP)) / 2;
    for (const s of payees) {
      placed.push({ stream: s, column: levels, bar: { y: y + (room(s) - thick(s)) / 2, h: thick(s) }, from: share });
      share += s.cents * k;
      y += room(s) + PAYEE_GAP;
    }
  };

  const middle = { y: 0, h: Math.max(THIN, all * k) };
  let top = 0;
  let share = 0;
  for (const b of p.tree) {
    put(b, 0, top, share);
    share += b.stream.cents * k;
    top += band(b) + BRANCH_GAP;
  }
  let y = 0;
  let at = 0;
  const left = p.left.map((s) => {
    const h = thick(s);
    const bar = { y: y + (room(s) - h) / 2, h, at };
    y += room(s) + GAP;
    at += s.cents * k;
    return bar;
  });
  const height = Math.max(middle.h, top - BRANCH_GAP, y - GAP);
  return { height, middle, left, placed, columns: levels + (p.payees.length ? 1 : 0) };
}
