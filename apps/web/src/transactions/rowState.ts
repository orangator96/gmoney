import { PHONE } from "../layout.ts";
import type { SelectionRow, Tx } from "../api.ts";
import { checkPayee } from "../checks.ts";

/** "Transfer to Riverstone Savings": the move a linked transfer is. */
const movePhrase = (t: Tx) => `Transfer ${t.amount < 0 ? "to" : "from"} ${t.transfer_account}`;

/**
 * The payee as shown: a check whose payee is just "Check" shows its number, "Check #1042". A linked transfer shows its
 * payee like any row, so two to the same account can be told apart, and reads as the move only when it has none.
 */
export const payeeName = (t: Tx) => checkPayee(t.payee, t.bank_description) ?? t.payee ?? t.bank_description ?? (t.transfer_peer_id && t.transfer_account ? movePhrase(t) : null);

/** What a linked transfer's category cell says: the other account and which way, unless the payee already does. */
export const transferLabel = (t: Tx) => (!t.transfer_account || payeeName(t)?.toLowerCase() === movePhrase(t).toLowerCase() ? "Transfer" : `${t.amount < 0 ? "To" : "From"} ${t.transfer_account}`);

/** The toast after renaming a payee. `followed` is how many other rows waiting for review took the name. */
export const renamedNote = (bankDescription: string | null | undefined, res?: { followed?: number; split?: boolean }) =>
  !bankDescription || res?.split
    ? "Renamed"
    : res?.followed
      ? `Renamed this and ${res.followed} waiting${window.matchMedia(PHONE).matches ? "" : " for review"}`
      : "Renamed. New ones will follow";

/** How many rows waiting for review a new rule or rename also updated. */
export const alsoNote = (n?: number) => (n ? `; also updated ${n} waiting for review` : "");
export const canCategorize = (t: SelectionRow) => !t.tracking && !t.is_starting_balance && !t.transfer_peer_id;
/** A loaded row as the rules see it (the server gives whole searches the same shape). */
export const ruleRow = (t: Tx, inSuggestion: boolean): SelectionRow => ({
  id: t.id,
  version: t.version,
  approved: t.approved,
  changed_by_bank: t.changed_by_bank,
  needs_review: t.needs_review,
  is_starting_balance: !!t.is_starting_balance,
  transfer_peer_id: t.transfer_peer_id,
  category_id: t.category_id,
  category_source: t.category_source,
  has_splits: t.splits.length > 0,
  in_suggestion: inSuggestion,
  change_id: t.change_id ?? null,
  tracking: !!t.tracking,
});
/** A row a category can be set on without a decision first. */
export const pickable = (t: SelectionRow) => canCategorize(t) && !t.has_splits && !t.needs_review && !t.in_suggestion;
/**
 * Waiting for the user's approval: new, changed by the bank since, or a dropped pending charge kept for review. In a
 * tracking-only account being new isn't enough.
 */
export const needsApprove = (t: SelectionRow) => (!t.approved && !t.tracking) || t.changed_by_bank || t.needs_review === "pending_disappeared";
/** What A and Approve on several rows act on: an approval, or a suggested change, which they answer with Change. */
export const approveAnswers = (t: SelectionRow) => needsApprove(t) || !!t.change_id;
/** The approval A, Approve and bulk Approve send: it takes the suggested change the row shows. */
export const approval = (t: SelectionRow) => ({ type: "approve" as const, id: t.id, version: t.version, ...(t.change_id ? { changeId: t.change_id } : {}) });
/** Can't be approved until something is fixed first (the server refuses and says what). */
export const blocked = (t: SelectionRow) => t.needs_review === "split_mismatch" || t.needs_review === "reconciled_changed";
/** Approved, with nothing waiting: the approval can be taken back. */
export const canUnapprove = (t: SelectionRow) => t.approved && !t.tracking && !t.is_starting_balance && !needsApprove(t) && !blocked(t);
