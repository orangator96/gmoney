/** What Today shows of the budget: this month's view, and the answers to its notices. */
import { useEffect, useState } from "react";
import { api, type BudgetLine, type BudgetView } from "../api.ts";
import { localToday } from "../dates.ts";
import { budgetNotices } from "./notices.ts";
import { useBudgetSettings } from "./useBudgetSettings.ts";
import { period } from "./windows.ts";

export function useTodayBudget(seq: number) {
  const { settings, change } = useBudgetSettings();
  const [view, setView] = useState<BudgetView | null>(null);
  useEffect(() => {
    let stale = false;
    // Today is whole without it, so a failure only leaves the budget's parts out.
    const today = localToday();
    const { from, to } = period("month", today, 0);
    api.budget(today, from, to).then(
      (v) => void (stale || setView(v)),
      () => void (stale || setView(null)),
    );
    return () => {
      stale = true;
    };
  }, [seq]);
  if (!view?.budgeting) return null;
  // Without the settings nothing says which notices were answered, so none is asked again.
  const { notices, ok } = settings ? budgetNotices(view, settings, change) : { notices: [], ok: () => {} };
  return { view, notices, ok };
}

export type TodayBudget = ReturnType<typeof useTodayBudget>;

/** The envelopes bought from often and budgeted, which "Available to spend" lists. */
export const everydayLines = (view: BudgetView): BudgetLine[] => view.lines.filter((l) => l.kind === "envelope" && l.inUse && l.everyday);
