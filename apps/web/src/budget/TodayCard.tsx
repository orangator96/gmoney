/** "Available to spend" on Today (docs/mockups/BudgetToday.dc.html): what is left in the everyday envelopes. */
import type { ReactNode } from "react";
import { money } from "../api.ts";
import { linkProps, type Navigate, type Route } from "../route.ts";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { AHEAD_NOTE, availableTone, Bar, lineBar, lineName } from "./parts.tsx";
import { everydayLines, type TodayBudget } from "./today.ts";

export function AvailableCard({ budget, navigate, className, children }: { budget: NonNullable<TodayBudget>; navigate: Navigate; className?: string; /** The button in its corner. */ children?: ReactNode }) {
  const lines = everydayLines(budget.view);
  const total = lines.reduce((n, l) => n + (l.available ?? 0), 0);
  const route: Route = { kind: "budget" };
  return (
    <Card role="group" aria-label="Available to spend" className={cn("tw:gap-3 tw:p-4", className)}>
      <div className="tw:flex tw:items-start tw:gap-2">
        <h2 className="tw:m-0 tw:min-w-0 tw:flex-1 tw:text-[16px] tw:font-semibold">Available to spend</h2>
        {children}
      </div>
      {lines.length ? (
        <>
          <div className={cn("tw:font-display tw:text-[40px] tw:leading-none tw:font-extrabold tw:tabular-nums", total < 0 && "tw:text-destructive")}>{money(total)}</div>
          <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:p-0 tw:text-sm">
            {lines.map((l) => (
              <li key={`${l.categoryId}${l.other}`} className="tw:flex tw:flex-wrap tw:items-center tw:gap-x-4 tw:border-0 tw:border-b tw:border-solid tw:border-border tw:py-[5px] tw:leading-5 tw:last:border-b-0">
                <span className="tw:w-24 tw:flex-none tw:truncate" title={lineName(l)}>{lineName(l)}</span>
                <span className="tw:min-w-0 tw:flex-1">
                  <Bar {...lineBar(l)} />
                </span>
                <span className={cn("tw:flex-none tw:text-right tw:font-semibold tw:tabular-nums", availableTone(l))}>{money(l.available ?? 0)}</span>
                {l.ahead && <span className="tw:w-full tw:text-right tw:text-xs tw:text-warning">{AHEAD_NOTE}</span>}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">No everyday categories budgeted yet</p>
      )}
      <a {...linkProps(route, () => navigate(route))} className="tw:self-start tw:text-sm tw:font-semibold tw:text-primary tw:no-underline tw:hover:underline">Open budget</a>
    </Card>
  );
}
