import { useState } from "react";
import { money, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { showDate } from "../dates.ts";
import type { Run } from "./types.ts";

export const reasonsTitle = (s: Suggestion) => [...s.reasons, `confidence ${Math.round(s.score * 100)}%`].join(" · ");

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
    <div className="inline-q">
      <span title={reasonsTitle(s)}>
        Same as {showDate(other.date)} · {money(other.amount)}?
      </span>
      <button className="primary small" disabled={!!busy} onClick={() => answer("merge")}>
        {busy === "merge" ? "Merging…" : "Merge"}
      </button>
      <button className="small" disabled={!!busy} onClick={() => answer("keep")}>
        Keep both
      </button>
    </div>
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
    <div className="lookalike" title={why}>
      <span className="chip warn">Same as {other}?</span>
      <button className="small chip-btn" onClick={() => run({ type: "acceptProposal", id: proposal.id, version: proposal.version }, `Merged into ${other}. Future rows will use it.`)}>
        Merge
      </button>
      <button className="small link" onClick={() => run({ type: "dismissProposals", ids: [proposal.id] }, "Kept separate")}>
        Keep separate
      </button>
    </div>
  );
}

/**
 * `asked`: the row already shows its suggestion, so the "Transfer pair?" chip would repeat it.
 * `pointedAt`: another row asks whether it's this one's duplicate or other side.
 */
export function Chips({ t, asked, pointedAt, run }: { t: Tx; asked: boolean; pointedAt?: Suggestion; run: Run }) {
  const canEdit = useCanEdit();
  const chips: [string, string, string?][] = [];
  if (t.changed_by_bank) chips.push(["warn", "Changed by bank", "The bank changed this after you approved it"]);
  if (t.transfer_state === "awaiting") chips.push(["info", "Transfer? waiting", "Reads like a transfer; it pairs on its own when the other account shows the matching amount"]);
  if (t.transfer_state === "suggested" && !t.transfer_peer_id && !asked && pointedAt?.kind !== "transfer") chips.push(["info", "Transfer pair?", "A possible other side was found"]);
  if (pointedAt)
    chips.push([
      "info",
      pointedAt.kind === "duplicate" ? `Possible duplicate of ${showDate(pointedAt.transaction.date)}` : `Other side of ${pointedAt.transaction.account}?`,
      `Answered on the ${showDate(pointedAt.transaction.date)} ${pointedAt.transaction.payee ?? pointedAt.transaction.bank_description} row${pointedAt.reasons.length ? `: ${pointedAt.reasons.join(", ")}` : ""}`,
    ]);
  if (!chips.length) return null;
  return (
    <div className="chips">
      {chips.map(([k, label, title]) => (
        <span key={label} className={`chip ${k}`} title={title}>
          {label}
        </span>
      ))}
      {canEdit && t.transfer_state === "awaiting" && (
        <button
          className="small chip-btn"
          title={t.payee ? `Stops waiting, here and on other ${t.payee} rows in this account, and new ones won't wait` : "Stops waiting for the other side"}
          onClick={() =>
            run({ type: "notTransfer", id: t.id, version: t.version }, (r) =>
              r?.declined > 1 ? `Not a transfer: ${r.declined} ${t.payee ?? ""} rows. New ones won't wait.` : "Not a transfer",
            )
          }
        >
          Not a transfer
        </button>
      )}
    </div>
  );
}
