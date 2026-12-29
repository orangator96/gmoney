/** What Today shows of the budget: this month's view, and the answers to its notices. */
import { useEffect, useState } from "react";
import { api, type BudgetLine, type BudgetView } from "../api.ts";
import { localToday } from "../dates.ts";
import { budgetNotices } from "./notices.ts";
import { useBudgetSettings } from "./useBudgetSettings.ts";
import { period } from "./windows.ts";

export function useTodayBudget(seq: number) {
  const { settings, change, loaded } = useBudgetSettings();
  const [view, setView] = useState<BudgetView | null>(null);
  const [failed, setFailed] = useState("");
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let stale = false;
    const today = localToday();
    const { from, to } = period("month", today, 0);
    api.budget(today, from, to).then(
      (v) => {
        if (stale) return;
        setView(v);
        setFailed("");
      },
      // What was showing stays.
      (e: Error) => void (stale || setFailed(e.message)),
    );
    return () => {
      stale = true;
    };
  }, [seq, again]);
  // Without the saved settings nothing says which notices were answered, so none is asked again.
  const { notices, ok } = view && settings && loaded ? budgetNotices(view, settings, change) : { notices: [], ok: () => {} };
  return {
    budget: view?.budgeting ? { view, notices, ok } : null,
    failed: view ? "" : failed,
    retry: () => setAgain((n) => n + 1),
  };
}

export type TodayBudget = ReturnType<typeof useTodayBudget>["budget"];

/** The envelopes bought from often and budgeted, which "Available to spend" lists. */
export const everydayLines = (view: BudgetView): BudgetLine[] => view.lines.filter((l) => l.kind === "envelope" && l.inUse && l.everyday);
