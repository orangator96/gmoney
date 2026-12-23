// An order offered for a charge that was already decided: it is no match until the user attaches it.
import { useState } from "react";
import type { ClosestCharge } from "../api.ts";
import type { Run } from "../transactions/index.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Charge } from "./Charge.tsx";

/**
 * Attach and Not this one. They stay off while the command runs and, when it worked, until the screen has the new
 * data, so a double click can't send twice. `onFailed` asks for the current data.
 */
export function CandidateActions({ chargeId, version, run, onFailed }: { chargeId: string; version: number; run: Run; onFailed: () => void }) {
  const [busy, setBusy] = useState(false);
  const send = async (type: "attachOrder" | "dismissOrderMatch", done: string) => {
    setBusy(true);
    if (await run({ type, chargeId, version }, done)) return;
    setBusy(false);
    onFailed();
  };
  return (
    <div className="tw:flex tw:flex-wrap tw:gap-2">
      <Button variant="primary" size="control" disabled={busy} onClick={() => send("attachOrder", "Order attached")}>
        Attach
      </Button>
      <Button variant="outline" size="control" disabled={busy} onClick={() => send("dismissOrderMatch", "Won't be suggested again")}>
        Not this one
      </Button>
    </div>
  );
}

/** Where an order's charge goes in the list: the charge it might have been, and the two answers. */
export function ClosestMatch({ match, open, run, onFailed, canEdit, boxed, digitsOnly }: { match: ClosestCharge; digitsOnly?: boolean; open: (id: string) => void; run: Run; onFailed: () => void; canEdit: boolean; /** A dashed border around it, on a phone */ boxed?: boolean }) {
  return (
    <div role="group" aria-label="Closest match" className={cn("tw:flex tw:min-w-0 tw:flex-col", boxed ? "tw:gap-0.5 tw:rounded-lg tw:border tw:border-dashed tw:border-input tw:p-2" : "tw:gap-0.5")}>
      <span className="tw:text-xs tw:text-muted-foreground">Closest match{match.approved && " · already approved"}</span>
      <Charge charge={match} open={open} stacked={boxed} digitsOnly={digitsOnly} className={boxed ? "tw:min-h-11" : undefined} />
      {canEdit && <CandidateActions key={`${match.chargeId}:${match.version}`} chargeId={match.chargeId} version={match.version} run={run} onFailed={onFailed} />}
    </div>
  );
}
