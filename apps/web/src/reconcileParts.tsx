// What the Reconcile panel and the statement check inside it both draw.
import type { ReactNode } from "react";
import { money, type ReconcileRow } from "./api.ts";
import { showDate } from "./dates.ts";
import { Button } from "./ui/button.tsx";

export const Heading = (p: { children: ReactNode }) => <h2 className="tw:m-0 tw:text-xs tw:font-bold tw:uppercase tw:tracking-wide tw:text-muted-foreground">{p.children}</h2>;

/** A row, opening its transaction. */
export function Line({ t, open, note }: { t: ReconcileRow; open?: (id: string) => void; note?: string }) {
  const body = (
    <>
      <span className="tw:flex tw:w-full tw:justify-between tw:gap-3 tw:text-sm">
        <b className="tw:min-w-0 tw:truncate">
          {t.payee ?? "No payee"} · {showDate(t.date)}
        </b>
        <span className="tw:flex-none tw:tabular-nums">{money(t.amount)}</span>
      </span>
      {note && <span className="tw:text-xs tw:break-words tw:text-muted-foreground">{note}</span>}
    </>
  );
  return open ? (
    <Button variant="ghost" className="tw:w-full tw:flex-col tw:items-start tw:gap-0.5 tw:px-1 tw:pointer-coarse:min-h-11" title="Open the transaction" onClick={() => open(t.id)}>
      {body}
    </Button>
  ) : (
    <span className="tw:flex tw:flex-col tw:gap-0.5 tw:px-1">{body}</span>
  );
}
