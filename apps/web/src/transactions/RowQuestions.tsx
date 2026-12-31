import { useEffect, useState, type ReactNode } from "react";
import { api, money, type HistoryEntry, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { showDate } from "../dates.ts";
import { Button } from "../ui/button.tsx";
import { SourceMark } from "./SourceMark.tsx";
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

/** "✦ Rename to City Water?": an assistant's change to a row. Change takes it, Keep turns it down for good. */
export function ChangeQuestion({ proposal, run }: { proposal: ReviewProposal; run: Run }) {
  const by = proposal.origin.model || proposal.origin.name;
  return (
    <QuestionLine>
      <SourceMark source="model" label={[proposal.reason, `Suggested by ${by}`].filter(Boolean).join(" · ")} />
      <span>{changeWords(proposal)}?</span>
      <Button variant="primary" size="inline" onClick={() => run({ type: "acceptProposal", id: proposal.id, version: proposal.version }, "Changed")}>
        Change
      </Button>
      <Button variant="outline" size="inline" onClick={() => run({ type: "dismissProposals", ids: [proposal.id] }, "Kept as it was")}>
        Keep
      </Button>
    </QuestionLine>
  );
}

/** "Rename to City Water and move to Bills: Water": everything a change would do, as one sentence. */
function changeWords({ name, categoryPath, memo, parts }: ReviewProposal) {
  const words = [
    name && `rename to ${name}`,
    categoryPath && `move to ${categoryPath}`,
    memo && (memo.to ? `set the memo to “${memo.to}”` : "clear the memo"),
    parts && `split into ${parts.map((x) => `${x.categoryPath} ${money(x.amount)}`).join(", ")}`,
  ]
    .filter(Boolean)
    .join(" and ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A transfer whose other side hasn't turned up. */
const waiting = (t: Tx) => !t.transfer_peer_id && ["awaiting", "expected", "before_history"].includes(t.transfer_state);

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
  if (t.changed_by_bank && !saidByDecision) notes.push({ label: "Changed by bank", title: "The bank changed this after it was approved" });
  if (t.transfer_state === "suggested" && !t.transfer_peer_id && !asked && pointedAt?.kind !== "transfer") notes.push({ label: "Transfer pair?", title: "A possible other side was found" });
  if (pointedAt)
    notes.push({
      label: pointedAt.kind === "duplicate" ? `Possible duplicate of ${showDate(pointedAt.transaction.date)}` : `Other side of ${pointedAt.transaction.account}?`,
      title: `Answered on the ${showDate(pointedAt.transaction.date)} ${pointedAt.transaction.payee ?? pointedAt.transaction.bank_description} row${pointedAt.reasons.length ? `: ${pointedAt.reasons.join(", ")}` : ""}`,
    });
  return notes;
}

/** Notes, and "Transfer? waiting" with the ways to answer it. */
export function RowNotes({ t, notes, run, onFind }: { t: Tx; notes: Note[]; run: Run; onFind: () => void }) {
  const canEdit = useCanEdit();
  return (
    <>
      {waiting(t) && (
        <QuestionLine>
          {t.transfer_state === "before_history" ? (
            <span title="The other side is older than gmoney's history for that account; it pairs if that history is imported">Transfer, before history</span>
          ) : (
            <span title="Reads like a transfer; it pairs on its own when the other account shows the matching amount">Transfer? waiting</span>
          )}
          {canEdit && (
            <Button variant="outline" size="inline" title="Find the other side of this transfer" onClick={onFind}>
              Find it
            </Button>
          )}
          {canEdit && t.transfer_state !== "before_history" && (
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

/** What goes under a row, in the table and in the phone's list: its questions and notes, and what needs deciding. */
export function rowAsks(p: {
  t: Tx;
  canEdit: boolean;
  suggestion?: Suggestion;
  pointedAt?: Suggestion;
  lookalike?: ReviewProposal;
  change?: ReviewProposal;
  run: Run;
  h: { split: (id: string) => void; find: (t: Tx) => void };
}): { questions: ReactNode; decision: ReactNode } {
  const { t, run, canEdit } = p;
  // Under the row: what it asks, what only needs saying, and what needs deciding because the bank changed something.
  const s = p.suggestion;
  const asks = canEdit && !t.is_starting_balance && !t.transfer_peer_id && s;
  // Asked on both rows of a pair, each naming the other one; either answer settles it for both.
  const other = s && (s.transaction.id === t.id ? s.other : s.transaction);
  const decision = canEdit ? decisionFor(t, run, () => p.h.split(t.id)) : null;
  const notes = rowNotes(t, !!s, s ? undefined : p.pointedAt, !!decision && !t.needs_review);
  const lookalike = canEdit && p.lookalike && !t.approved ? p.lookalike : null;
  const change = canEdit ? p.change : null;
  if (!asks && !lookalike && !change && !waiting(t) && !notes.length) return { questions: null, decision };
  return {
    decision,
    questions: (
      <>
        {asks && (s.kind === "transfer" ? <TransferQuestion s={s} other={other!} run={run} /> : <DuplicateQuestion s={s} other={other!} run={run} />)}
        {lookalike && <LookalikeQuestion proposal={lookalike} run={run} />}
        {change && <ChangeQuestion proposal={change} run={run} />}
        <RowNotes t={t} notes={notes} run={run} onFind={() => p.h.find(t)} />
      </>
    ),
  };
}

/** What a row needs decided: a bank change to a reconciled row, a dropped pending charge, a broken split. */
function decisionFor(t: Tx, run: Run, onSplit: () => void): ReactNode {
  const answer = (label: string, onClick: () => void, main = false) => (
    <Button variant={main ? "primary" : "outline"} size="inline" onClick={onClick}>
      {label}
    </Button>
  );
  if (t.needs_review === "reconciled_changed")
    return (
      <>
        <span>The bank changed this reconciled transaction: {describeConflict(t.bank_conflict)}.</span>
        {answer("Use the bank's version", () => run({ type: "resolveConflict", id: t.id, version: t.version, acceptBank: true }, "Took the bank's version"), true)}
        {answer("Keep mine", () => run({ type: "resolveConflict", id: t.id, version: t.version, acceptBank: false }, "Kept your version"))}
      </>
    );
  if (t.needs_review === "pending_disappeared")
    return (
      <>
        <span>The bank dropped this pending charge. It was kept because you edited it.</span>
        {answer("Keep it", () => run({ type: "approve", id: t.id, version: t.version }, "Kept"))}
      </>
    );
  // A tracking row takes no split, so the one stored from before can only be removed.
  if (t.needs_review === "split_mismatch")
    return (
      <>
        <span>The amount changed, so the split no longer adds up.</span>
        {t.tracking ? answer("Remove split", () => run({ type: "categorize", id: t.id, version: t.version, categoryId: null }, "Removed the split")) : answer("Fix the split", onSplit)}
      </>
    );
  if (t.changed_by_bank)
    return (
      <>
        <BankChange t={t} />
        {answer("Approve", () => run({ type: "approve", id: t.id, version: t.version }, "Approved"), true)}
        {t.date_before_bank && t.cleared !== "reconciled" && answer("Keep old date", () => run({ type: "keepDate", id: t.id, version: t.version }, "Kept the old date"))}
      </>
    );
  return null;
}

/** What the bank changed since the last approval, from the row's history: "Bank changed the amount from $1 to $2". */
function BankChange({ t }: { t: Tx }) {
  const [text, setText] = useState("Bank changed this");
  useEffect(() => {
    let live = true;
    api.transactionDetail(t.id).then(
      (d) => {
        if (live && d.history) setText(describeBankChange(t, d.history));
      },
      () => {}, // the short line stands
    );
    return () => {
      live = false;
    };
  }, [t.id, t.version]); // eslint-disable-line react-hooks/exhaustive-deps
  return <span>{text}</span>;
}

function describeBankChange(t: Tx, history: HistoryEntry[]) {
  const since = history.slice(history.map((e) => e.kind).lastIndexOf("approved") + 1);
  const changes = since.flatMap((e) => (e.kind === "bank_changed" ? e.changes : []));
  const parts = (["amount", "date"] as const).flatMap((field) => {
    const before = changes.find((c) => c.field === field)?.before;
    const show = field === "amount" ? (v: unknown) => money(Number(v)) : (v: unknown) => showDate(String(v));
    return before == null || before === t[field] ? [] : [`the ${field} from ${show(before)} to ${show(t[field])}`];
  });
  return parts.length ? `Bank changed ${parts.join(", ")}` : "Bank changed this";
}

function describeConflict(c: Record<string, unknown> | null) {
  if (!c) return "details unavailable";
  return Object.entries(c)
    .map(([k, v]) => `${k} is now ${typeof v === "number" && k === "amount" ? money(v) : String(v)}`)
    .join(", ");
}
