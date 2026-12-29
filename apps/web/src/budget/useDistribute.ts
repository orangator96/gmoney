/**
 * The Distribute step: the suggested amounts filled into the list, changed by the person, and saved as one action.
 * Nothing is saved before that. The amounts are kept as what is added to each envelope or card.
 */
import { useEffect, useRef, useState } from "react";
import { api, type BudgetSuggestion, type BudgetView, type SuggestedAmount } from "../api.ts";
import { localToday } from "../dates.ts";
import type { Run } from "./parts.tsx";
import { planAmounts, planKey, withSuggested } from "./plan.ts";

export interface Plan {
  suggestion: BudgetSuggestion;
  add: Record<string, number>;
  /** The suggestion an amount came from, for the reason under its name. */
  items: Record<string, SuggestedAmount>;
  /** The newest move when the amounts were worked out. Saving after another one would give out the same money twice. */
  lastMoveId: string | null;
}

export function useDistribute(view: BudgetView | null, run: Run) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the latest answer counts, and none after Clear.
  const asked = useRef(0);

  const suggest = async (until?: string) => {
    if (!view) return;
    const mine = ++asked.current;
    const lastMoveId = view.lastMoveId;
    setError(null);
    try {
      const suggestion = await api.budgetSuggestion(localToday(), until);
      if (mine !== asked.current) return;
      const items = Object.fromEntries(suggestion.items.map((i) => [planKey(i), i]));
      setPlan({ suggestion, items, lastMoveId, add: Object.fromEntries(Object.entries(items).map(([key, i]) => [key, i.amount])) });
    } catch (e) {
      if (mine === asked.current) setError(`Couldn't suggest amounts. ${(e as Error).message}`);
    }
  };
  const clear = () => {
    asked.current++;
    setPlan(null);
    setError(null);
  };
  const moved = !!plan && !!view && !busy && view.lastMoveId !== plan.lastMoveId;
  useEffect(() => {
    if (!moved) return;
    clear();
    setError("Money moved since these amounts were worked out. Press Distribute again.");
  }, [moved]);

  const set = (key: string, cents: number) => setPlan((p) => p && { ...p, add: { ...p.add, [key]: Math.max(cents, 0) } });
  const shown = plan && view ? withSuggested(view, plan.suggestion.items) : view;
  const amounts = plan && shown ? planAmounts(shown, plan.add).map(({ to, amount }) => ({ to, amount })) : [];
  const save = async () => {
    if (!plan || !amounts.length || busy) return;
    setBusy(true);
    const done = await run({ type: "distribute", amounts, date: localToday(), lastMoveId: plan.lastMoveId });
    setBusy(false);
    if (done !== undefined) clear();
  };

  return { plan, shown, error, suggest, clear, set, save, canSave: amounts.length > 0 && !busy };
}
