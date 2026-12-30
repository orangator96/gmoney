/**
 * What changed: money out in the report's days against an earlier stretch, by category and payee, and why
 * (docs/specs/2026-12-23-reports/what-changed.md). The reasons come from the rows, never from a model, on the same walk
 * as `moneyReport`. They add up: a payee's to its change, payees to their category, categories to the whole. Read only.
 */
import { listCategories } from "./categories.ts";
import { type Db } from "./db.ts";
import { comparisonRanges, type Against, type DayRange } from "./report-dates.ts";
import { accountsFor, reportRows, type ReportAccounts, type ReportRow, type ReportSettings, type Waiting } from "./report.ts";

/** In the order a tie goes by. `more` and `less` stand for how often and how much each time, against an average. */
export const CHANGE_REASONS = ["new", "notLastTime", "notThisTime", "moreOften", "lessOften", "more", "less", "costsMore", "costsLess", "refund"] as const;
export type ChangeReason = (typeof CHANGE_REASONS)[number];

export interface ChangeFigures {
  /** Transactions with a charge. In an average, of all its ranges together. */
  times: number;
  /** What the charges add up to, and the refunds (zero or below). In an average, each the average to a cent. */
  charges: number;
  refunds: number;
}

export interface ChangePayee {
  /** Null for no payee. */
  id: string | null;
  name: string;
  before: ChangeFigures;
  now: ChangeFigures;
  /** Money out now less before. */
  change: number;
  /** Signed like `change`, and adding up to it. Those at zero are left out. */
  reasons: Partial<Record<ChangeReason, number>>;
  /** The largest reason without signs; null when nothing changed. */
  tag: ChangeReason | null;
}

export interface ChangeCategory {
  /** A top category's id, an account's for a tracking line, null for uncategorized. */
  id: string | null;
  name: string;
  kind: "category" | "uncategorized" | "tracking";
  before: number;
  now: number;
  change: number;
  /** The payee with the largest change the way the category went; null when it didn't change. */
  biggest: { payeeId: string | null; payee: string; tag: ChangeReason; change: number } | null;
  /** Most added first. */
  payees: ChangePayee[];
}

export interface WhatChanged {
  /** The report's days cut off at today; null when all of them are after it. */
  now: DayRange | null;
  against: Against;
  /** The earlier ranges compared with, the nearest first. An average has only those the history covers. */
  earlier: DayRange[];
  accounts: ReportAccounts;
  accountIds: string[];
  /** The first counted row's day, when an earlier range starts before it. */
  nothingBefore: string | null;
  /** Money out. `before` and `change` are null when there is nothing to compare with, and then there are no categories. */
  totals: { now: number; before: number | null; change: number | null };
  /** Most added first, most saved last, those that didn't change among them. */
  categories: ChangeCategory[];
  /** Of the days now: rows not approved, which count as uncategorized, and possible transfers left out. */
  unapproved: Waiting;
  leftOut: Waiting;
}

/** Whole cents, halves away from zero. */
const round = (value: number) => Math.sign(value) * Math.round(Math.abs(value)) + 0;

const figures = (): ChangeFigures => ({ times: 0, charges: 0, refunds: 0 });

interface Group {
  id: string | null;
  name: string;
  kind: ChangeCategory["kind"];
  payees: Map<string | null, { id: string | null; name: string; now: ChangeFigures; earlier: ChangeFigures[] }>;
}

/** Why one payee's money out in one category changed. `isNew`: never counted before the days now start. */
function reasonsFor(before: ChangeFigures, now: ChangeFigures, average: boolean, isNew: boolean): Partial<Record<ChangeReason, number>> {
  const out: Partial<Record<ChangeReason, number>> = {};
  const add = (reason: ChangeReason, cents: number) => {
    if (cents !== 0) out[reason] = cents;
  };
  if (before.times === 0 && now.times > 0) add(isNew ? "new" : "notLastTime", now.charges);
  else if (now.times === 0 && before.times > 0) add("notThisTime", -before.charges);
  else if (now.times > 0) {
    const all = now.charges - before.charges;
    if (average) add(all > 0 ? "more" : "less", all);
    else {
      const often = round(((now.times - before.times) * before.charges) / before.times);
      add(often > 0 ? "moreOften" : "lessOften", often);
      add(all - often > 0 ? "costsMore" : "costsLess", all - often);
    }
  }
  add("refund", now.refunds - before.refunds);
  return out;
}

const tagOf = (reasons: Partial<Record<ChangeReason, number>>): ChangeReason | null => {
  let tag: ChangeReason | null = null;
  for (const reason of CHANGE_REASONS) if (reasons[reason] !== undefined && (tag === null || Math.abs(reasons[reason]) > Math.abs(reasons[tag]!))) tag = reason;
  return tag;
};

const mostAddedFirst = (a: { change: number; name: string }, b: { change: number; name: string }) => b.change - a.change || a.name.localeCompare(b.name);

export function whatChanged(db: Db, settings: ReportSettings, opts: { today: string }): WhatChanged {
  const { accounts, accountIds } = accountsFor(db, settings.accounts ?? "on-budget");
  const against = settings.against ?? "before";
  const ranges = comparisonRanges(settings.dates ?? "this-month", against, opts.today);
  const nothing: WhatChanged = { now: ranges.now, against, earlier: [], accounts, accountIds, nothingBefore: null, totals: { now: 0, before: null, change: null }, categories: [], unapproved: { count: 0, amount: 0 }, leftOut: { count: 0, amount: 0 } };
  const now = ranges.now;
  if (!now) return nothing;

  // The whole history at once: the first counted row, and who is new, need more than the ranges compared.
  const rows = reportRows(db, accountIds, {}, null);
  let first: string | null = null;
  const seenBefore = new Set<string | null>();
  for (const r of rows) {
    if (r.kind !== "counted") continue;
    if (first === null || r.date < first) first = r.date;
    if (r.date < now.from) seenBefore.add(r.payeeId);
  }
  const average = typeof against === "string" && against.startsWith("average-");
  // An average takes only the ranges the history covers from their start; one range needs just a part of it covered.
  const earlier = ranges.earlier.filter((range) => first !== null && (average ? range.from >= first : range.to >= first));
  const comparable = earlier.length > 0;
  const nothingBefore = first !== null && ranges.earlier.some((range) => first! > range.from) ? first : null;

  const tree = new Map(listCategories(db).map((c) => [c.id, c]));
  const top = (id: string) => {
    let node = tree.get(id)!;
    for (let depth = 0; node.parent_id && tree.has(node.parent_id) && depth < 50; depth++) node = tree.get(node.parent_id)!;
    return node;
  };
  const groups = new Map<string, Group>();
  const groupFor = (r: ReportRow, categoryId: string | null) => {
    const node = !r.tracking && categoryId !== null && tree.has(categoryId) ? top(categoryId) : null;
    const [key, id, name, kind]: [string, string | null, string, Group["kind"]] = r.tracking
      ? [`t:${r.accountId}`, r.accountId, r.account, "tracking"]
      : node
        ? [`c:${node.id}`, node.id, node.name, "category"]
        : ["u", null, "Uncategorized", "uncategorized"];
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { id, name, kind, payees: new Map() }));
    return group;
  };
  /** One range's money out, into the figures `pick` gives for each group and payee. */
  const collect = (range: DayRange, pick: (payee: Group["payees"] extends Map<unknown, infer P> ? P : never) => ChangeFigures) => {
    for (const r of rows) {
      if (r.kind !== "counted" || r.date < range.from || r.date > range.to) continue;
      const charged = new Set<ChangeFigures>();
      for (const p of r.parts) {
        if (p.side !== "out") continue;
        const group = groupFor(r, p.categoryId);
        let payee = group.payees.get(r.payeeId);
        if (!payee) group.payees.set(r.payeeId, (payee = { id: r.payeeId, name: r.payee ?? "No payee", now: figures(), earlier: earlier.map(figures) }));
        const into = pick(payee);
        const cents = -p.amount;
        if (cents > 0) {
          into.charges += cents;
          // A split with two parts in one category is still one transaction.
          if (!charged.has(into)) into.times++;
          charged.add(into);
        } else into.refunds += cents;
      }
    }
  };
  collect(now, (p) => p.now);
  earlier.forEach((range, i) => collect(range, (p) => p.earlier[i]!));

  const unapproved = { count: 0, amount: 0 };
  const leftOut = { count: 0, amount: 0 };
  for (const r of rows) {
    if (r.date < now.from || r.date > now.to) continue;
    const into = r.kind === "leftOut" ? leftOut : !r.approved && !r.tracking ? unapproved : null;
    if (!into) continue;
    into.count++;
    into.amount += Math.abs(r.amount);
  }

  let totalNow = 0;
  let totalBefore = 0;
  const categories: ChangeCategory[] = [];
  for (const group of groups.values()) {
    const payees: ChangePayee[] = [...group.payees.values()].map((p) => {
      const mean = (of: (f: ChangeFigures) => number) => (p.earlier.length ? round(p.earlier.reduce((sum, f) => sum + of(f), 0) / p.earlier.length) : 0);
      const before = { times: p.earlier.reduce((sum, f) => sum + f.times, 0), charges: mean((f) => f.charges), refunds: mean((f) => f.refunds) };
      const reasons = comparable ? reasonsFor(before, p.now, average, !seenBefore.has(p.id)) : {};
      return { id: p.id, name: p.name, before, now: p.now, change: p.now.charges + p.now.refunds - before.charges - before.refunds, reasons, tag: tagOf(reasons) };
    });
    payees.sort(mostAddedFirst);
    const sum = (of: (p: ChangePayee) => number) => payees.reduce((total, p) => total + of(p), 0);
    const nowTotal = sum((p) => p.now.charges + p.now.refunds);
    const beforeTotal = sum((p) => p.before.charges + p.before.refunds);
    totalNow += nowTotal;
    totalBefore += beforeTotal;
    const change = nowTotal - beforeTotal;
    // The largest the way the category went; an equal one keeps the earlier name.
    let biggest: ChangePayee | null = null;
    for (const p of payees) if (p.change * change > 0 && (!biggest || Math.abs(p.change) > Math.abs(biggest.change))) biggest = p;
    categories.push({
      id: group.id,
      name: group.name,
      kind: group.kind,
      before: beforeTotal,
      now: nowTotal,
      change,
      biggest: biggest && { payeeId: biggest.id, payee: biggest.name, tag: biggest.tag!, change: biggest.change },
      payees,
    });
  }
  if (!comparable) return { ...nothing, nothingBefore, totals: { now: totalNow, before: null, change: null }, unapproved, leftOut };
  categories.sort(mostAddedFirst);
  return { ...nothing, earlier, nothingBefore, totals: { now: totalNow, before: totalBefore, change: totalNow - totalBefore }, categories, unapproved, leftOut };
}
