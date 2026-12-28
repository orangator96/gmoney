/**
 * The Distribute step: the suggested amounts filled into the list, changed by the person, and saved as one action.
 * Nothing is saved before that. The amounts are kept as what is added to each envelope or card.
 */
import { useRef, useState } from "react";
import { api, type BudgetSuggestion, type BudgetView, type SuggestedAmount } from "../api.ts";
import { localToday } from "../dates.ts";
import type { Run } from "./parts.tsx";

/** "c:" and a category, or "a:" and a card's account. */
export const planKey = (to: { categoryId: string | null; accountId?: string | null }) => (to.accountId ? `a:${to.accountId}` : `c:${to.categoryId}`);

export interface Plan {
  suggestion: BudgetSuggestion;
  add: Record<string, number>;
  /** The suggestion an amount came from, for the reason under its name. */
  items: Record<string, SuggestedAmount>;
}

/**
 * How much of To distribute an amount put in takes: what only fills a negative one takes nothing, and putting a category
 * in use also takes what was refunded to it.
 */
export function takes(available: number, inUse: boolean, add: number) {
  if (add <= 0) return 0;
  return Math.max(available + add, 0) - (inUse ? Math.max(available, 0) : 0);
}

export function planTotal(view: BudgetView, add: Record<string, number>) {
  const lines = view.lines.filter((l) => l.kind === "envelope").reduce((n, l) => n + takes(l.available ?? 0, l.inUse, add[`c:${l.categoryId}`] ?? 0), 0);
  return view.cards.reduce((n, c) => n + takes(c.available, true, add[`a:${c.accountId}`] ?? 0), lines);
}

export function useDistribute(view: BudgetView | null, run: Run) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the latest answer counts, and none after Clear.
  const asked = useRef(0);

  const suggest = async (until?: string) => {
    const mine = ++asked.current;
    setError(null);
    try {
      const suggestion = await api.budgetSuggestion(localToday(), until);
      if (mine !== asked.current) return;
      const items = Object.fromEntries(suggestion.items.map((i) => [planKey(i), i]));
      setPlan({ suggestion, items, add: Object.fromEntries(Object.entries(items).map(([key, i]) => [key, i.amount])) });
    } catch (e) {
      if (mine === asked.current) setError((e as Error).message);
    }
  };
  const clear = () => {
    asked.current++;
    setPlan(null);
    setError(null);
  };
  const set = (key: string, cents: number) => setPlan((p) => p && { ...p, add: { ...p.add, [key]: Math.max(cents, 0) } });
  const amounts = plan
    ? Object.entries(plan.add).flatMap(([key, amount]) => (amount > 0 ? [{ to: key.startsWith("a:") ? { accountId: key.slice(2) } : { categoryId: key.slice(2) }, amount }] : []))
    : [];
  const save = async () => {
    if (!view || !amounts.length || busy) return;
    setBusy(true);
    const done = await run({ type: "distribute", amounts, date: localToday(), lastMoveId: view.lastMoveId });
    setBusy(false);
    if (done !== undefined) clear();
  };

  return { plan, error, suggest, clear, set, save, canSave: amounts.length > 0 && !busy };
}
