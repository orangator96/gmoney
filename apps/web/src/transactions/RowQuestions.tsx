import { useState, type ReactNode } from "react";
import { money, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { showDate } from "../dates.ts";
import { Button } from "../ui/button.tsx";
import type { Run } from "./types.ts";

export const reasonsTitle = (s: Suggestion) => [...s.reasons, `confidence ${Math.round(s.score * 100)}%`].join(" · ");

/** One question or note on the line under a row, followed by its answers. */
export function QuestionLine({ children }: { children: ReactNode }) {
  return <div className="tw:flex tw:min-h-7 tw:flex-wrap tw:items-center tw:gap-2 tw:text-sm tw:text-secondary-foreground">{children}</div>;
}

/** "Same as Mar 5 · $12.00?": the buttons answer at once and stay disabled until the list has caught up. */
export function DuplicateQuestion({ s, other, run }: { s: Suggestion; other: Tx; run: Run }) {
  const [busy, setBusy] = useState<"merge" | "keep" | null>(null);
  const answer = async (how: "merge" | "keep") => {
    setBusy(how);
    try {
      await (how === "merge" ? run({ type: "acceptSuggestion", suggestionId: s.id }, "Merged") : run({ type: "rejectSuggestion", suggestionId: s.id }, "Kept both"));
    } finally {
      setBusy(null);
    }
  };
  return (
    <QuestionLine>
      <span title={reasonsTitle(s)}>
        Same as {showDate(other.date)} · {money(other.amount)}?
      </span>
      <Button variant="primary" size="inline" disabled={!!busy} onClick={() => answer("merge")}>
        {busy === "merge" ? "Merging…" : "Merge"}
      </Button>
      <Button variant="outline" size="inline" disabled={!!busy} onClick={() => answer("keep")}>
        Keep both
      </Button>
    </QuestionLine>
  );
}

/** "Matches $12.00 in Savings": the two halves of a transfer. */
export function TransferQuestion({ s, other, run }: { s: Suggestion; other: Tx; run: Run }) {
  return (
    <QuestionLine>
      <span title={reasonsTitle(s)}>
        Matches {money(other.amount)} in {other.account}
      </span>
      <Button variant="primary" size="inline" onClick={() => run({ type: "acceptSuggestion", suggestionId: s.id }, "Linked as a transfer. Similar ones will link automatically.")}>
        Confirm
      </Button>
      <Button variant="outline" size="inline" onClick={() => run({ type: "rejectSuggestion", suggestionId: s.id }, "Not a transfer")}>
        Not a transfer
      </Button>
    </QuestionLine>
  );
}

const LOOKALIKE_WHY = {
  same: "Same name once store numbers and places are dropped",
  prefix: (other: string) => `Both start with ${other}`,
  fuzzy: "Spelled almost the same",
} as const;

/** "Same as Starbucks?" under a new payee that looks like one you have: Merge moves everything, Keep separate stops the question. */
export function LookalikeQuestion({ proposal, run }: { proposal: ReviewProposal; run: Run }) {
  const other = proposal.otherPayee ?? "";
  const why = proposal.matchType === "prefix" ? LOOKALIKE_WHY.prefix(other) : proposal.matchType === "fuzzy" ? LOOKALIKE_WHY.fuzzy : LOOKALIKE_WHY.same;
  return (
    <QuestionLine>
      <span title={why}>Same as {other}?</span>
      <Button variant="primary" size="inline" onClick={() => run({ type: "acceptProposal", id: proposal.id, version: proposal.version }, `Merged into ${other}. Future rows will use it.`)}>
        Merge
      </Button>
      <Button variant="outline" size="inline" onClick={() => run({ type: "dismissProposals", ids: [proposal.id] }, "Kept separate")}>
        Keep separate
      </Button>
    </QuestionLine>
  );
}

/** A note that asks nothing: what it says, and what it means (in the title). */
export interface Note {
  label: string;
  title: string;
}

/**
 * The notes under a row. `asked`: the row already shows its suggestion, so "Transfer pair?" would repeat it.
 * `pointedAt`: another row asks whether it's this one's duplicate or other side. `saidByDecision`: the bank's change is
 * already spelled out under the row.
 */
export function rowNotes(t: Tx, asked: boolean, pointedAt: Suggestion | undefined, saidByDecision: boolean): Note[] {
  const notes: Note[] = [];
  if (t.changed_by_bank && !saidByDecision) notes.push({ label: "Changed by bank", title: "The bank changed this after you approved it" });
  if (t.transfer_state === "suggested" && !t.transfer_peer_id && !asked && pointedAt?.kind !== "transfer") notes.push({ label: "Transfer pair?", title: "A possible other side was found" });
  if (pointedAt)
    notes.push({
      label: pointedAt.kind === "duplicate" ? `Possible duplicate of ${showDate(pointedAt.transaction.date)}` : `Other side of ${pointedAt.transaction.account}?`,
      title: `Answered on the ${showDate(pointedAt.transaction.date)} ${pointedAt.transaction.payee ?? pointedAt.transaction.bank_description} row${pointedAt.reasons.length ? `: ${pointedAt.reasons.join(", ")}` : ""}`,
    });
  return notes;
}

/** Notes, and "Transfer? waiting" with the answer that stops the waiting. */
export function RowNotes({ t, notes, run }: { t: Tx; notes: Note[]; run: Run }) {
  const canEdit = useCanEdit();
  return (
    <>
      {t.transfer_state === "awaiting" && (
        <QuestionLine>
          <span title="Reads like a transfer; it pairs on its own when the other account shows the matching amount">Transfer? waiting</span>
          {canEdit && (
            <Button
              variant="outline"
              size="inline"
              title={t.payee ? `Stops waiting, here and on other ${t.payee} rows in this account, and new ones won't wait` : "Stops waiting for the other side"}
              onClick={() =>
                run({ type: "notTransfer", id: t.id, version: t.version }, (r) =>
                  r?.declined > 1 ? `Not a transfer: ${r.declined} ${t.payee ?? ""} rows. New ones won't wait.` : "Not a transfer",
                )
              }
            >
              Not a transfer
            </Button>
          )}
        </QuestionLine>
      )}
      {notes.map((n) => (
        <div key={n.label} className="tw:text-sm tw:text-muted-foreground" title={n.title}>
          {n.label}
        </div>
      ))}
    </>
  );
}
