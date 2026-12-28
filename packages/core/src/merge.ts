import { q, type Row } from "./db.ts";
import { bankRecordCount, hasHistoryRecord } from "./history-records.ts";
import type { Ledger } from "./ledger.ts";
import { settleProposals } from "./proposals.ts";
import { inStartingBalance, recomputeStartingBalance } from "./starting-balance.ts";
import { amountChanged, linkTransfer, retireLinks } from "./transfers.ts";
import { CommandError, ConflictError, type Command } from "./types.ts";

/** Two rows the person says are one transaction, asked about or not. Refused when merging would lose money or a link. */
export function mergeTransactions(ledger: Ledger, cmd: Extract<Command, { type: "mergeTransactions" }>) {
  const db = ledger.db;
  if (cmd.keepId === cmd.dropId) throw new CommandError("Pick two different transactions.");
  const read = (id: string, version: number) => {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", id);
    if (!t) throw new CommandError("Transaction not found", "not_found");
    if (t.version !== version) throw new ConflictError(ledger.getTransaction(id));
    if (t.is_starting_balance) throw new CommandError("A starting balance can't be merged.");
    if (t.needs_review === "reconciled_changed") throw new CommandError("Resolve the bank change on the reconciled one first.");
    return t;
  };
  const keep = read(cmd.keepId, cmd.keepVersion);
  const drop = read(cmd.dropId, cmd.dropVersion);
  if (keep.account_id !== drop.account_id) throw new CommandError("Both transactions have to be in the same account.");
  if (keep.amount !== drop.amount) throw new CommandError("Their amounts differ, so they aren't the same transaction.");
  if (keep.pending && drop.pending) throw new CommandError("Both are still pending at the bank. Wait until one posts.");
  if (drop.cleared === "reconciled") {
    throw new CommandError(keep.cleared === "reconciled" ? "Both are reconciled, so neither can be removed." : "Keep the reconciled one.");
  }
  if (drop.transfer_peer_id) {
    if (keep.transfer_peer_id) throw new CommandError("Both are linked as transfers. Unlink one first.");
    if (keep.category_source === "user" || hasSplits(ledger, keep.id)) throw new CommandError("Keep the one that's a transfer.");
  }
  const ordered = (id: string) => !!q.get(db, "SELECT 1 FROM retail_charges WHERE transaction_id = ? AND state = 'accepted' LIMIT 1", id);
  if (ordered(drop.id)) throw new CommandError(ordered(keep.id) ? "Each has its own store order, so they look like two purchases." : "Keep the one with the store order.");
  for (const t of [keep, drop]) {
    if (t.manual && bankRecordCount(db, t.id) === 0 && inStartingBalance(db, t)) {
      throw new CommandError("You typed one before the account's first import, so it's part of the starting balance and can't be merged.");
    }
  }
  for (const s of q.all(db, "SELECT id FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate' AND transaction_id IN (?, ?) AND other_transaction_id IN (?, ?)", keep.id, drop.id, keep.id, drop.id)) {
    ledger.updateRow("match_suggestions", s.id, { status: "accepted" }, "suggestion.accepted");
  }
  // The kept row's bank facts stand, unless the other one knows better: it came from the bank, or has posted.
  const takeFacts = (bankRecordCount(db, keep.id) === 0 && bankRecordCount(db, drop.id) > 0) || (!!keep.pending && !drop.pending);
  return mergeRows(ledger, keep, drop, takeFacts);
}

/** Fold `drop` into `keep`: its records, what the person wrote on it that `keep` lacks, and its place in a transfer. */
export function mergeRows(ledger: Ledger, keep: Row, drop: Row, takeFacts: boolean) {
  const db = ledger.db;
  // Passing a link on clears the category, so a row the user approved, split or categorized doesn't take one.
  const keepsCategory = !!keep.approved || keep.category_source === "user" || hasSplits(ledger, keep.id);
  for (const r of q.all(db, "SELECT id FROM imported_records WHERE transaction_id = ?", drop.id)) {
    ledger.updateRow("imported_records", r.id, { transaction_id: keep.id, match_kind: "accepted" }, "record.relinked");
  }
  if (takeFacts) {
    const facts: Row = { date: drop.date, amount: drop.amount, bank_description: drop.bank_description, pending: drop.pending };
    if (keep.cleared === "reconciled") {
      // Reconciled facts stay. A different amount is asked about, as when the bank changes such a row.
      const proposed = Object.fromEntries(Object.entries(facts).filter(([c, v]) => keep[c] !== v));
      if ("amount" in proposed) {
        ledger.updateRow("transactions", keep.id, { bank_conflict: JSON.stringify(proposed), needs_review: "reconciled_changed" }, "transaction.bank_conflict", { extra: { proposed } });
      }
    } else {
      if (!drop.pending && keep.cleared === "uncleared") facts.cleared = "cleared";
      // Splits that no longer add up are flagged, as for a bank's change.
      const splits = q.all(db, "SELECT amount FROM splits WHERE transaction_id = ?", keep.id);
      if (splits.length && splits.reduce((n, x) => n + x.amount, 0) !== drop.amount) {
        facts.needs_review = "split_mismatch";
        facts.approved = 0;
      } else if (keep.needs_review === "split_mismatch") facts.needs_review = null;
      ledger.updateRow("transactions", keep.id, facts, "transaction.bank_updated");
      if (keep.amount !== drop.amount) amountChanged(ledger, keep.id);
    }
  }
  // The person checked this amount off against a statement: the copy that stays carries that on.
  const kept = q.get(db, "SELECT * FROM transactions WHERE id = ?", keep.id)!;
  if (drop.cleared === "reconciled" && kept.cleared !== "reconciled" && kept.amount === drop.amount && !kept.pending) {
    ledger.updateRow("transactions", keep.id, { cleared: "reconciled" }, "transaction.bank_updated");
  }
  const filed = fill(ledger, keep.id, drop);
  // The row going away may be one side of a transfer: the kept row takes the link over, or frees the other side.
  const peerId = drop.transfer_peer_id;
  ledger.updateRow("transactions", drop.id, { deleted: 1 }, "transaction.merged", { extra: { into: keep.id } });
  settleProposals(ledger, drop.id, { how: "gone" });
  if (filed) settleProposals(ledger, keep.id, filed);
  // Both rows may have been taken out of the starting balance; only one is left.
  for (const a of new Set([keep.account_id, drop.account_id])) recomputeStartingBalance(ledger, a);
  retireLinks(ledger, drop.id);
  const peer = peerId ? q.get(db, "SELECT * FROM transactions WHERE id = ?", peerId) : null;
  const now = q.get(db, "SELECT amount, transfer_peer_id FROM transactions WHERE id = ?", keep.id)!;
  if (peer && !keepsCategory && !peer.deleted && !peer.transfer_peer_id && !now.transfer_peer_id && peer.account_id !== keep.account_id && peer.amount === -now.amount) {
    for (const s of q.all(db, "SELECT id FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id IN (?, ?) OR other_transaction_id IN (?, ?))", keep.id, peer.id, keep.id, peer.id)) {
      ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
    }
    linkTransfer(ledger, keep.id, peer.id);
  }
  return { kept: keep.id as string, merged: drop.id as string };
}

const hasSplits = (ledger: Ledger, id: string) => !!q.get(ledger.db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", id);

/**
 * Copy onto the kept row what only the row going away has: memo, payee, category or split, and approval. Nothing the
 * person wrote on the kept row is replaced. Returns how the kept row was filed, if it was.
 */
function fill(ledger: Ledger, keepId: string, drop: Row) {
  const db = ledger.db;
  const keep = q.get(db, "SELECT * FROM transactions WHERE id = ?", keepId)!;
  const splitsOf = (id: string) => q.all(db, "SELECT * FROM splits WHERE transaction_id = ?", id);
  const own = (t: Row) => !!t.user_touched || !!t.approved;
  const patch: Row = {};
  if (!keep.memo && drop.memo) patch.memo = drop.memo;
  if (drop.payee_id && drop.payee_id !== keep.payee_id && (!keep.payee_id || (!own(keep) && own(drop)))) patch.payee_id = drop.payee_id;

  const mine = splitsOf(keep.id);
  const theirs = splitsOf(drop.id);
  const chose = (t: Row) => !!t.approved || t.category_source === "user";
  const open = !mine.length && !chose(keep) && !keep.transfer_peer_id && !drop.transfer_peer_id;
  let filed: Parameters<typeof settleProposals>[2] | null = null;
  if (open && theirs.length && theirs.reduce((n, s) => n + s.amount, 0) === keep.amount) {
    for (const s of theirs) ledger.insertRow("splits", { id: ledger.id(), transaction_id: keep.id, category_id: s.category_id, amount: s.amount, memo: s.memo }, "split.added");
    Object.assign(patch, { category_id: null, category_source: "user", category_confidence: null });
    filed = { how: "split", parts: theirs.map((s) => ({ categoryId: s.category_id as string, amount: s.amount as number })) };
  } else if (open && drop.category_id && (!keep.category_id || chose(drop))) {
    Object.assign(patch, { category_id: drop.category_id, category_source: drop.category_source, category_confidence: drop.category_confidence });
    if (chose(drop)) filed = { how: "categorize", categoryId: drop.category_id as string };
  }
  // An approval comes along only when the kept row ends up saying what was approved.
  const category = "category_id" in patch ? patch.category_id : keep.category_id;
  const same = theirs.length ? filed?.how === "split" : !mine.length && category === drop.category_id;
  if (drop.approved && !keep.approved && !keep.needs_review && same) patch.approved = 1;

  if (Object.keys(patch).length || drop.user_touched) {
    ledger.updateRow("transactions", keep.id, { ...patch, user_touched: 1 }, "transaction.bank_updated");
  }
  return filed;
}
