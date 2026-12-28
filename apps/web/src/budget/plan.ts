/** The sums and lines of a Distribute that isn't saved yet. Plain functions, so they can be tested against the core. */
import type { BudgetLine, BudgetView, SuggestedAmount } from "../api.ts";

/**
 * The view with a line for every suggested envelope. A group's "other" line is listed only while it has rows or money in
 * the period or a goal, so a bill due on one can be without a line, and nothing may be saved that isn't shown. A line that
 * isn't listed has no money, and lacks what the suggestion says is missing.
 */
export function withSuggested(view: BudgetView, items: SuggestedAmount[]): BudgetView {
  let lines = view.lines;
  for (const item of items) {
    if (!item.categoryId || lines.some((l) => l.kind === "envelope" && l.categoryId === item.categoryId)) continue;
    const at = lines.findIndex((l) => l.kind === "group" && l.categoryId === item.categoryId);
    if (at < 0) continue;
    const group = lines[at]!;
    const other: BudgetLine = {
      ...group, kind: "envelope", other: true, depth: group.depth + 1, inUse: false, had: 0, putIn: 0, allocated: 0, changed: 0, spent: 0, earlier: 0, toCard: 0,
      available: 0 - item.missing, onDebt: 0, debtCards: [], ownSpent: 0, since: null, usual: null, everyday: false, days: null, goal: null, aboveEnvelopes: [],
    };
    lines = [...lines.slice(0, at + 1), other, ...lines.slice(at + 1)];
  }
  return lines === view.lines ? view : { ...view, lines };
}

/**
 * How much of To distribute an amount put in takes: what only fills a negative one takes nothing, and putting a category
 * in use also takes what was refunded to it.
 */
export function takes(available: number, inUse: boolean, add: number) {
  if (add <= 0) return 0;
  return Math.max(available + add, 0) - (inUse ? Math.max(available, 0) : 0);
}

/** "c:" and a category, or "a:" and a card's account. */
export const planKey = (to: { categoryId: string | null; accountId?: string | null }) => (to.accountId ? `a:${to.accountId}` : `c:${to.categoryId}`);

/** What would be saved: only what the list shows. */
export function planAmounts(view: BudgetView, add: Record<string, number>) {
  return [
    ...view.lines.filter((l) => l.kind === "envelope").map((l) => ({ to: { categoryId: l.categoryId }, amount: add[`c:${l.categoryId}`] ?? 0, available: l.available ?? 0, inUse: l.inUse })),
    ...view.cards.map((c) => ({ to: { accountId: c.accountId }, amount: add[`a:${c.accountId}`] ?? 0, available: c.available, inUse: true })),
  ].filter((a) => a.amount > 0);
}

export const planTotal = (view: BudgetView, add: Record<string, number>) => planAmounts(view, add).reduce((n, a) => n + takes(a.available, a.inUse, a.amount), 0);
