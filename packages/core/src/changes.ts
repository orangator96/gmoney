import { createHash } from "node:crypto";
import { payeeIdByName } from "./categorize.ts";
import { categoryVisible } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CHANGE_LIVE, isTracking, TRACKING_NO_CATEGORY } from "./txquery.ts";
import { CommandError, type Command, type ProposalItem, type ProposalSkipCode } from "./types.ts";

/**
 * Proposal kind `change`: another payee or category for a row that is already approved (or another payee for a waiting one).
 * Nothing is written on the row. The values it would replace are kept in `parts`, and it is live only while the row still
 * holds them (`CHANGE_LIVE` in txquery.ts), which is what puts the row in To review.
 */

export type ChangeItem = Extract<ProposalItem, { kind: "change" }>;

export interface PlannedChange {
  transactionId: string;
  name: string | null;
  categoryId: string | null;
  was: { payee_id: string | null; category_id: string | null };
}

const skip = (code: ProposalSkipCode, message: string) => ({ code, message });

const nameOf = (db: Db, payeeId: unknown) => (payeeId ? ((q.get(db, "SELECT name FROM payees WHERE id = ?", payeeId)?.name as string | undefined) ?? "") : "");

/** A payee already known under this name keeps its own capitals: naming one row must not respell it everywhere. */
function storedName(db: Db, name: string): string {
  const id = payeeIdByName(db, name);
  return id ? nameOf(db, id) || name : name;
}

/** Whether what the person kept (dismissed) on this row already said no to this value. */
function refused(db: Db, txId: string, field: "name" | "category_id", value: string): boolean {
  return !!q.get(db, `SELECT 1 FROM proposals WHERE kind = 'change' AND transaction_id = ? AND status = 'dismissed' AND ${field} = ? COLLATE NOCASE LIMIT 1`, txId, value);
}

/** What the suggestion would change, with the parts that are no change left out, or why there is nothing to suggest. */
export function planChange(db: Db, item: ChangeItem, payee: string | null): PlannedChange | { code: ProposalSkipCode; message: string } {
  if (typeof item.transactionId !== "string") return skip("invalid", "Say which transaction to change.");
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", item.transactionId);
  if (!t) return skip("not_found", "There's no transaction with that id.");
  if (t.is_starting_balance) return skip("starting_balance", "A starting balance isn't changed by suggestion.");
  const wantedCategory = typeof item.categoryId === "string" && item.categoryId ? item.categoryId : null;
  if (!payee && !wantedCategory) return skip("invalid", "Suggest a payee, a category, or both.");

  // A payee that differs only in capitals would respell the payee everywhere, so it is no change.
  let name = payee && payee.toLowerCase() !== nameOf(db, t.payee_id).toLowerCase() ? storedName(db, payee) : null;
  let categoryId = wantedCategory && wantedCategory !== t.category_id ? wantedCategory : null;
  if (categoryId) {
    if (isTracking(db, t.account_id)) return skip("tracking_account", TRACKING_NO_CATEGORY);
    if (!t.approved) return skip("use_suggest_categories", "This row is still waiting for review: suggest its category with suggest_categories. A payee can be suggested here.");
    if (t.transfer_peer_id) return skip("transfer", "A transfer between your accounts takes no category.");
    if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id)) return skip("has_splits", "This transaction is split.");
    if (!categoryVisible(db, categoryId)) return skip("bad_category", "That category doesn't exist or is hidden.");
  }
  if (!name && !categoryId) return skip("no_difference", "The transaction already reads that way.");
  if (name && refused(db, t.id, "name", name)) name = null;
  if (categoryId && refused(db, t.id, "category_id", categoryId)) categoryId = null;
  if (!name && !categoryId) return skip("dismissed_before", "The user kept this transaction as it is.");
  return { transactionId: t.id, name, categoryId, was: { payee_id: t.payee_id ?? null, category_id: t.category_id ?? null } };
}

export const changeKey = (c: PlannedChange) => createHash("sha256").update(["change", c.transactionId, (c.name ?? "").toLowerCase(), c.categoryId ?? ""].join("\n")).digest("hex");

/** The row still holds what the change would replace. */
export const changeLive = (db: Db, id: string): boolean =>
  !!q.get(db, `SELECT 1 FROM proposals p JOIN transactions x ON x.id = p.transaction_id WHERE p.id = ? AND ${CHANGE_LIVE}`, id);

export const staleChange = (db: Db, p: Row): string | null => (changeLive(db, p.id) ? null : "the transaction changed");

/**
 * The person's Change: marked accepted first (the categorize inside would otherwise supersede it), then applied as the
 * one row in a list, teaching nothing to the bank's description or payee. A row left out refuses the whole change.
 */
export function applyChange(ledger: Ledger, p: Row, run: (cmd: Command) => unknown) {
  const db = ledger.db;
  const t = q.get(db, "SELECT payee_id, category_id FROM transactions WHERE id = ?", p.transaction_id)!;
  ledger.updateRow("proposals", p.id, { status: "accepted", resolved_at: ledger.now() }, "proposal.accepted");
  const change = {
    id: p.transaction_id as string,
    ...(p.name ? { payee: { from: nameOf(db, t.payee_id) || null, to: storedName(db, p.name) } } : {}),
    ...(p.category_id ? { categoryId: { from: (t.category_id as string | null) ?? null, to: p.category_id as string } } : {}),
  };
  const done = run({ type: "applyChanges", changes: [change], learn: false }) as { skipped: { reason: string }[] };
  if (done.skipped.length) throw new CommandError(done.skipped[0]!.reason);
}

/** The open, live change waiting on a row, if any. */
export const waitingChange = (db: Db, txId: string): Row | undefined =>
  q.get(db, `SELECT p.* FROM proposals p JOIN transactions x ON x.id = p.transaction_id WHERE p.transaction_id = ? AND p.status = 'open' AND p.kind = 'change' AND ${CHANGE_LIVE} LIMIT 1`, txId) as Row | undefined;
