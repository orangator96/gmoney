/** What needs the person about the budget, at the top of Budget and Today: the red banner, then overages on cards. */
import { money, type BudgetView } from "../api.ts";
import { Button } from "../ui/button.tsx";
import type { Notice } from "./notices.ts";
import { overNote } from "./parts.tsx";

/** What Cover was pressed on: `c:` and a category, or `a:` and a card's account. */
export type CoverKey = `c:${string}` | `a:${string}`;

export function Alerts(p: { view: BudgetView; notices: Notice[]; canEdit: boolean; onCover: (key: CoverKey) => void; onOk: (notice: Notice) => void }) {
  return (
    <>
      {p.view.negative.length > 0 && (
        <div role="alert" className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:bg-destructive tw:p-3 tw:font-bold tw:text-primary-foreground">
          {p.view.negative.map((n) => (
            <div key={n.categoryId ?? n.accountId} className="tw:flex tw:items-center tw:justify-between tw:gap-3">
              <span>⚠ {n.name} {money(-Math.abs(n.amount))}</span>
              {p.canEdit && (
                <Button variant="outline" size="inline" aria-label={`Cover ${n.name}`} onClick={() => p.onCover(n.categoryId ? `c:${n.categoryId}` : `a:${n.accountId!}`)}>
                  Cover
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {p.notices.map((w) => (
        <div key={w.categoryId} className="tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:p-3 tw:text-sm">
          <span>{w.name} went {overNote(w.amount, w.cards.map((c) => c.accountId), p.view.cards)}</span>
          <span className="tw:flex tw:gap-2">
            {p.canEdit && (
              <Button variant="outline" size="inline" aria-label={`Cover ${w.name}`} onClick={() => p.onCover(`c:${w.categoryId}`)}>
                Cover
              </Button>
            )}
            <Button variant="ghost" size="inline" aria-label={`OK, ${w.name}`} onClick={() => p.onOk(w)}>OK</Button>
          </span>
        </div>
      ))}
    </>
  );
}
