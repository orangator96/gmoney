/**
 * Money flow while it plays (docs/specs/2026-12-23-reports/play.md): which streams there can be, and what each comes to
 * at a position. The order and what is in "Other" are those of the whole range. Both sides always add up to the same.
 */
import type { MoneyReport } from "../api.ts";
import { allFlow, branch, incomingItems, insideFlow, payeeColumn, topFlow, total, type Branch, type Stream } from "./flow.ts";
import { amountAt, type PlayMode } from "./play.ts";
import { levelItems, type Side } from "./ring.ts";

export interface PlayFlow {
  left: Stream[];
  right: Stream[];
  payees: Stream[];
  /** With every level: `right` as branches. */
  tree?: Branch[];
  /** With every level of money out: a category below zero at a moment comes in on the left, and the rest are drawn. */
  crosses?: boolean;
  /** The whole report (who paid and where it went), or what is inside one category. */
  whole: boolean;
}

/** A stream's signed amount at a position: a group's is what its members have above zero. */
function signed(s: Stream, p: number, mode: PlayMode): number {
  if (s.members) return s.members.reduce((sum, m) => sum + Math.max(0, signed(m, p, mode)), 0);
  return amountAt(s.periods ?? [], p, mode);
}

/** Every position at which amounts are at their ends: whole intervals. */
const stops = (n: number) => Array.from({ length: n + 1 }, (_, i) => i);
/** At any whole position of either way of playing. */
const ever = (n: number, test: (p: number, mode: PlayMode) => boolean) => stops(n).some((p) => test(p, "add") || test(p, "one"));

/** The whole report's streams: those of the range in their order, with what only some intervals need. */
function wholeStreams(report: MoneyReport, n: number): { left: Stream[]; right: Stream[] } {
  const top = topFlow(report);
  // A line below zero over the whole range crossed to the other side, maybe into "Other". While playing it has no
  // stream there: what is below zero at a position is worked out then.
  const crossed = (s: Stream) => /:(refunded|returned)$/.test(s.key);
  const uncrossed = (side: Stream[]) =>
    side.flatMap((s): Stream[] => {
      if (!s.members) return crossed(s) ? [] : [s];
      const members = s.members.filter((m) => !crossed(m));
      return members.length ? [{ ...s, label: `Other (${members.length})`, members }] : [];
    });
  const flow = { left: uncrossed(top.left), right: uncrossed(top.right) };
  const out = levelItems({ ...report, categoryId: null }, "out");
  const incoming = flow.left.filter((s) => s.kind === "in");
  // A payer whose money came and went back within the range has no stream over the whole of it.
  const listed = new Set(incoming.flatMap((s) => s.members ?? [s]).map((s) => s.key));
  const passed = incomingItems(report)
    .filter((i) => !listed.has(i.key) && i.periods.some(Boolean))
    .map((i): Stream => ({ key: i.key, label: i.label, cents: 0, kind: "in", list: i.list, periods: i.periods }));
  const payers = [...incoming.flatMap((s) => s.members ?? [s]), ...passed];
  // Something below zero over the whole range stood on the left; it has its own line with the categories.
  const known = new Set(flow.right.flatMap((s) => s.members ?? [s]).map((s) => s.key));
  const rest = out
    .filter((i) => !known.has(i.key))
    .map((i): Stream => ({ key: i.key, label: i.label, cents: 0, kind: "out", categoryId: i.categoryId, list: i.list, payeesOf: i.payeesOf, periods: i.periods }));
  const categories = [...flow.right.filter((s) => s.kind === "out"), ...rest];
  const returned = payers
    .filter((s) => ever(n, (p, mode) => signed(s, p, mode) < 0))
    .map((s): Stream => ({ ...s, key: `${s.key}:returned`, label: `${s.label.replace(/, returned$/, "")}, returned`, kind: "out", categoryId: undefined, payeesOf: undefined }));
  const everyOut = categories.flatMap((s) => s.members ?? [s]);
  const left = [...incoming, ...passed];
  const right = [...categories, ...returned];
  if (ever(n, (p, mode) => everyOut.some((s) => signed(s, p, mode) < 0))) left.push({ key: "refunded", label: "Refunded", cents: 0, kind: "in" });
  const came = (p: number, mode: PlayMode) => sum(payers, p, mode) + everyOut.reduce((a, s) => a + Math.max(0, -signed(s, p, mode)), 0);
  const went = (p: number, mode: PlayMode) => everyOut.reduce((a, s) => a + Math.max(0, signed(s, p, mode)), 0) + returned.reduce((a, s) => a + Math.max(0, -signed(s, p, mode)), 0);
  if (ever(n, (p, mode) => went(p, mode) > came(p, mode))) left.push({ key: "gap", label: "More out than in", cents: 0, kind: "gap" });
  if (ever(n, (p, mode) => came(p, mode) > went(p, mode))) right.unshift({ key: "spare", label: "Not spent", cents: 0, kind: "spare" });
  return { left, right };
}

const sum = (streams: Stream[], p: number, mode: PlayMode) => streams.reduce((a, s) => a + Math.max(0, signed(s, p, mode)), 0);

/** Every stream there can be while this report plays. Null where Money flow draws a list instead. */
export function playStreams(report: MoneyReport, o: { side: Side; chosen: boolean; levels: boolean; payees: boolean; room: number }): PlayFlow | null {
  const n = report.periods.length;
  // Where Money flow draws a list in place of streams, there is nothing to play.
  if (o.chosen && !(o.levels ? allFlow(report, o.side, true) : insideFlow(report, o.side).flow)) return null;
  const top = o.chosen ? insideFlow(report, o.side, undefined, true).flow! : wholeStreams(report, n);
  let right = top.right;
  let tree: Branch[] | undefined;
  if (o.levels) {
    // Every level: nothing is grouped, so "Other" is its members again.
    tree = top.right.flatMap((s) => s.members ?? [s]).map((s) => branch(report, o.side, s, true));
    right = tree.map((b) => b.stream);
  }
  const ends: Stream[] = tree ? leaves(tree) : right;
  const payees = o.payees ? payeeColumn(report, o.side, ends, o.levels ? Infinity : o.room, true) : [];
  const flow: PlayFlow = { left: o.chosen ? [] : top.left, right, payees, tree, whole: !o.chosen, crosses: o.levels && o.side === "out" };
  // A category's parts below zero come in on the left too, which may need the stream for it.
  if (flow.crosses && !flow.left.some((s) => s.key === "refunded") && stops(n).some((p) => (["add", "one"] as const).some((mode) => frameAt(flow, p, mode).refunded > 0))) {
    const refunded: Stream = { key: "refunded", label: "Refunded", cents: 0, kind: "in" };
    const gap = flow.left.findIndex((s) => s.key === "gap");
    flow.left = gap < 0 ? [...flow.left, refunded] : [...flow.left.slice(0, gap), refunded, ...flow.left.slice(gap)];
  }
  return flow;
}

const leaves = (tree: Branch[]): Stream[] => tree.flatMap((b) => (b.children.length ? leaves(b.children) : [b.stream]));

/** What a stream under another comes to: nothing for them all where any of them is below zero. */
function under(streams: Stream[], p: number, mode: PlayMode): number[] {
  const amounts = streams.map((s) => signed(s, p, mode));
  const negative = streams.some((s, i) => amounts[i]! < 0 || s.members?.some((m) => signed(m, p, mode) < 0));
  return negative ? streams.map(() => 0) : amounts;
}

export interface Frame {
  left: Stream[];
  right: Stream[];
  payees: Stream[];
  tree?: Branch[];
  /** What each stream's label says: signed, so a category below zero keeps its minus. */
  says: Map<string, number>;
  /** What comes in on the left from categories below zero. */
  refunded: number;
}

/** The streams at a position. A stream's `cents` is its thickness, never below zero. */
export function frameAt(flow: PlayFlow, p: number, mode: PlayMode): Frame {
  const says = new Map<string, number>();
  const set = (s: Stream, cents: number, label = cents): Stream => {
    says.set(s.key, label);
    return { ...s, cents: Math.max(0, cents) };
  };
  const categories = flow.right.filter((s) => s.kind === "out" && !s.key.endsWith(":returned"));
  const inside = !flow.whole && !flow.crosses ? under(flow.right, p, mode) : undefined;
  let right = flow.right.map((s, i) => {
    if (s.key === "spare") return s;
    const value = signed(s, p, mode);
    if (inside) return set(s, inside[i]!, value);
    return s.key.endsWith(":returned") ? set(s, -value) : set(s, value);
  });
  // With every level of money out, a parent is as thick as its parts above zero, and those below come in on the left.
  // One below zero itself has no parts drawn. At the top of the whole report, `back` below already counts it.
  const framed = new Map<string, Stream>();
  let nested = 0;
  const drawn = (b: Branch, alive: boolean, top: boolean): Branch => {
    const value = signed(b.stream, p, mode);
    if (alive && value < 0 && !(top && flow.whole)) nested -= value;
    const children = b.children.map((c) => drawn(c, alive && value > 0, false));
    const cents = !alive || value <= 0 ? 0 : children.length ? total(children.map((c) => c.stream)) : value;
    const stream = set(b.stream, cents, children.length && value > 0 && alive ? cents : value);
    framed.set(stream.key, stream);
    return { stream, children };
  };
  const crossing = flow.crosses ? flow.tree!.map((b) => (b.stream.kind === "out" && !b.stream.key.endsWith(":returned") ? drawn(b, true, true) : b)) : undefined;
  if (crossing) right = right.map((s) => framed.get(s.key) ?? s);
  const back = flow.whole ? categories.flatMap((s) => s.members ?? [s]).reduce((a, s) => a + Math.max(0, -signed(s, p, mode)), 0) : 0;
  const refunded = back + nested;
  let left = flow.left.map((s) => (s.key === "refunded" ? set(s, refunded) : s.key === "gap" ? s : set(s, signed(s, p, mode))));
  if (flow.whole) {
    const came = total(left.filter((s) => s.key !== "gap"));
    const went = total(right.filter((s) => s.key !== "spare"));
    left = left.map((s) => (s.key === "gap" ? set(s, Math.max(0, went - came)) : s));
    const spare = right.findIndex((s) => s.key === "spare");
    if (spare >= 0) right[spare] = set(right[spare]!, Math.max(0, came - went));
  }
  // What "Other" and "2 more" list says its own amount too, signed like any label.
  const members = (s: Stream): Stream[] | undefined => s.members?.map((m) => ({ ...set(m, signed(m, p, mode)), members: members(m) }));
  for (const s of right) framed.set(s.key, { ...s, members: members(s) });
  const branch = (b: Branch, stream: Stream): Branch => {
    const amounts = under(b.children.map((c) => c.stream), p, mode);
    return {
      stream,
      children: b.children.map((c, i) => {
        const own = set(c.stream, stream.cents ? amounts[i]! : 0, signed(c.stream, p, mode));
        framed.set(own.key, own);
        return branch(c, own);
      }),
    };
  };
  const tree = crossing ? crossing.map((b) => ({ ...b, stream: framed.get(b.stream.key)! })) : flow.tree?.map((b) => branch(b, framed.get(b.stream.key)!));
  const byParent = new Map<string, Stream[]>();
  for (const s of flow.payees) byParent.set(s.parent!, [...(byParent.get(s.parent!) ?? []), s]);
  const amounts = new Map<string, number>();
  for (const [parent, group] of byParent) {
    const has = framed.get(parent)?.cents ?? 0;
    under(group, p, mode).forEach((v, i) => amounts.set(group[i]!.key, has ? v : 0));
  }
  const payees = flow.payees.map((s) => set(s, amounts.get(s.key)!, signed(s, p, mode)));
  const listed = (s: Stream) => ({ ...s, members: members(s) });
  return { left: left.map(listed), right: right.map(listed), payees: payees.map(listed), tree, says, refunded };
}

/** The position with the most to draw: its scale is the one every position uses. */
export function largest(flow: PlayFlow, n: number, mode: PlayMode): number {
  let at = 0;
  let most = -1;
  for (const p of stops(n)) {
    const f = frameAt(flow, p, mode);
    const size = Math.max(total(f.left), total(f.right));
    if (size > most) [most, at] = [size, p];
  }
  return at;
}

/** A report with its amounts per interval cut to the intervals that have begun. */
export function cutTo(report: MoneyReport, n: number): MoneyReport {
  const line = <T extends { periods?: number[]; own?: { periods?: number[] }; payees?: T[] }>(l: T): T => ({
    ...l,
    periods: l.periods?.slice(0, n),
    ...(l.own ? { own: { ...l.own, periods: l.own.periods?.slice(0, n) } } : {}),
    ...(l.payees ? { payees: l.payees.map(line) } : {}),
  });
  const side = (s: MoneyReport["in"]) => ({
    ...s,
    uncategorized: s.uncategorized && line(s.uncategorized),
    categories: s.categories.map(line),
    tracking: s.tracking.map(line),
    ...(s.payees ? { payees: s.payees.map(line) } : {}),
  });
  return { ...report, periods: report.periods.slice(0, n), in: side(report.in), out: side(report.out) };
}
