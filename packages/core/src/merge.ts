import { readsLikeTransfer } from "./payee.ts";
import { exportOf, takesText } from "./bank-text.ts";
import { q, type Row } from "./db.ts";
import { bankRecordCount, hasHistoryRecord } from "./history-records.ts";
import type { Ledger } from "./ledger.ts";
import { settleProposals } from "./proposals.ts";
import { countedInStartingBalance, inStartingBalance, recomputeStartingBalance } from "./starting-balance.ts";
import { isWaiting } from "./transfer-wait.ts";
import { amountChanged, linkTransfer, resting, retireLinks } from "./transfers.ts";
import { isTracking } from "./txquery.ts";
import { payeeChosenByUser } from "./undo.ts";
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
    if (holdsFiling(ledger, keep)) throw new CommandError("Keep the one that's a transfer.");
  }
  if (keep.transfer_peer_id && (drop.category_source === "user" || (drop.approved && drop.category_id) || hasSplits(ledger, drop.id))) {
    throw new CommandError("A transfer takes no category, so the other one's would be lost. Unlink the transfer first.");
  }
  // A typed row doesn't stand in for the bank's in the account's balance.
  const fromBank = bankRecordCount(db, drop.id) > 0;
  if (fromBank && bankRecordCount(db, keep.id) === 0) throw new CommandError("Keep the one from your bank.");
  // A typed row is never taken out of the starting balance, even once a file matched it, so it can't replace one that was.
  if (keep.manual && replacedInStartingBalance(ledger, drop)) throw new CommandError("Keep the other one: the account's starting balance was worked out from it.");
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
  // The kept row's bank facts stand, unless it is pending and the bank says the other has posted.
  return mergeRows(ledger, keep, drop, fromBank && !!keep.pending && !drop.pending);
}

/** Fold `drop` into `keep`: its records, what the person wrote on it that `keep` lacks, and its place in a transfer. */
export function mergeRows(ledger: Ledger, keep: Row, drop: Row, takeFacts: boolean) {
  const db = ledger.db;
  // Passing a link on clears the category, so a row the user approved, split or categorized doesn't take one.
  const keepsCategory = holdsFiling(ledger, keep);
  // Read before the records move: a history record counts as the person naming the payee.
  const named = { keep: payeeChosenByUser(ledger, keep.id), drop: payeeChosenByUser(ledger, drop.id) };
  // Asked before the records move: the dropped row's export is what says its text.
  const said = takeFacts ? q.get(db, "SELECT source, raw FROM imported_records WHERE transaction_id = ? AND description = ? AND source NOT LIKE 'history:%' ORDER BY first_seen_at DESC, rowid DESC", drop.id, drop.bank_description) : undefined;
  const takesDropText =
    takeFacts &&
    !!drop.bank_description &&
    takesText(db, { transactionId: keep.id, held: keep.bank_description, said: drop.bank_description, from: said ? exportOf(said.source, said.raw) : "", amount: drop.amount, accountType: ledger.getAccount(keep.account_id)?.type ?? null });
  for (const r of q.all(db, "SELECT id FROM imported_records WHERE transaction_id = ?", drop.id)) {
    ledger.updateRow("imported_records", r.id, { transaction_id: keep.id, match_kind: "accepted" }, "record.relinked");
  }
  if (takeFacts) {
    const facts: Row = { date: drop.date, amount: drop.amount, bank_description: takesDropText ? drop.bank_description : keep.bank_description, pending: drop.pending };
    if (keep.cleared === "reconciled") {
      // Reconciled facts stay. A different amount is asked about, as when the bank changes such a row.
      const proposed = Object.fromEntries(Object.entries(facts).filter(([c, v]) => keep[c] !== v));
      if ("amount" in proposed) {
        ledger.updateRow("transactions", keep.id, { bank_conflict: JSON.stringify(proposed), needs_review: "reconciled_changed" }, "transaction.bank_conflict", { extra: { proposed } });
      }
    } else {
      if (!drop.pending && keep.cleared === "uncleared") facts.cleared = "cleared";
      // Not part of a reconciled row's question above, which lists bank facts only.
      if (takesDropText) facts.transfer_like = readsLikeTransfer(drop.bank_description, drop.amount, ledger.getAccount(keep.account_id)?.type) ? 1 : 0;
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
  const filed = fill(ledger, keep.id, drop, named);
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
    for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id IN (?, ?) OR other_transaction_id IN (?, ?))", keep.id, peer.id, keep.id, peer.id)) {
      ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
      // A third row the question was about has nothing open any more.
      for (const id of [s.transaction_id, s.other_transaction_id]) {
        if (id === keep.id || id === peer.id) continue;
        const third = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
        if (third?.transfer_state === "suggested") ledger.updateRow("transactions", third.id, resting(db, third), "transfer.state_reset");
      }
    }
    linkTransfer(ledger, keep.id, peer.id);
  }
  return { kept: keep.id as string, merged: drop.id as string };
}

const hasSplits = (ledger: Ledger, id: string) => !!q.get(ledger.db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", id);

/** Whether the account's starting balance allows for this row, by counting it or by its date before the bank's coverage. */
function replacedInStartingBalance(ledger: Ledger, t: Row) {
  const db = ledger.db;
  const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", t.account_id)?.f as string | null;
  if (!from || !q.get(db, "SELECT 1 FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", t.account_id)) return false;
  return countedInStartingBalance(db, t) || t.date < from;
}

/** Approved, categorized or split by the person: linking it as a transfer would take that off. */
const holdsFiling = (ledger: Ledger, t: Row) => !!t.approved || t.category_source === "user" || hasSplits(ledger, t.id);

/**
 * Copy onto the kept row what only the row going away has: memo, payee, category or split, and approval, each written as
 * the event a person's own change writes, so it holds as theirs did. Nothing the person wrote on the kept row is
 * replaced, and only what was theirs marks the row as theirs. Returns how the kept row was filed, if it was.
 */
function fill(ledger: Ledger, keepId: string, drop: Row, named: { keep: boolean; drop: boolean }) {
  const db = ledger.db;
  const row = () => q.get(db, "SELECT * FROM transactions WHERE id = ?", keepId)!;
  const write = (patch: Row, event: string, extra: Row = {}) => ledger.updateRow("transactions", keepId, patch, event, { extra });
  const splitsOf = (id: string) => q.all(db, "SELECT * FROM splits WHERE transaction_id = ?", id);
  const keep = row();

  if (!keep.memo && drop.memo) write({ memo: drop.memo, user_touched: 1 }, "transaction.memo_set");
  // The kept row's payee stands if the person typed or approved it. Otherwise the one they typed or approved on the
  // other row replaces it.
  const mayName = !named.keep && !keep.approved && (named.drop || !!drop.approved);
  if (drop.payee_id && (!keep.payee_id || mayName || (named.drop && !named.keep && drop.payee_id === keep.payee_id))) {
    if (named.drop) write({ payee_id: drop.payee_id, user_touched: 1 }, "transaction.payee_set");
    else write({ payee_id: drop.payee_id }, "transaction.bank_updated");
  }

  const mine = splitsOf(keep.id);
  const theirs = splitsOf(drop.id);
  const chose = (t: Row) => !!t.approved || t.category_source === "user";
  const open = !mine.length && !chose(keep) && !keep.transfer_peer_id && !drop.transfer_peer_id && !isTracking(db, keep.account_id);
  // As choosing a category does: a row waiting for its other side is answered as no transfer.
  const waiting = isWaiting(keep.transfer_state);
  const answers: Row = waiting ? { transfer_state: "declined" } : {};
  const answered: Row = waiting ? { answered: true } : {};
  let filed: Parameters<typeof settleProposals>[2] | null = null;
  if (open && theirs.length && theirs.reduce((n, s) => n + s.amount, 0) === keep.amount) {
    for (const s of theirs) ledger.insertRow("splits", { id: ledger.id(), transaction_id: keep.id, category_id: s.category_id, amount: s.amount, memo: s.memo }, "split.added");
    write({ category_id: null, category_source: "user", category_confidence: null, user_touched: 1, ...answers }, "transaction.split", { parts: theirs.length, ...answered });
    filed = { how: "split", parts: theirs.map((s) => ({ categoryId: s.category_id as string, amount: s.amount as number })) };
  } else if (open && drop.category_id) {
    const patch = { category_id: drop.category_id, category_source: drop.category_source, category_confidence: drop.category_confidence };
    if (chose(drop)) {
      write({ ...patch, ...answers, ...(drop.category_source === "user" ? { user_touched: 1 } : {}) }, "transaction.categorized", { payeeId: row().payee_id, ...answered });
      filed = { how: "categorize", categoryId: drop.category_id as string };
    } else if (!keep.category_id && (keep.transfer_state === "none" || keep.transfer_state === "declined")) {
      // A guess stays a guess, and never lands on a row that waits or may be a transfer.
      write(patch, "transaction.reguessed");
    }
  }

  // An approval comes along only when the kept row ends up saying what was approved, with nothing left to settle on it.
  const now = row();
  const same = theirs.length ? filed?.how === "split" : !mine.length && now.category_id === drop.category_id;
  const asked = !filed && q.get(db, "SELECT 1 FROM proposals WHERE transaction_id = ? AND kind IN ('category', 'split') AND status = 'open' LIMIT 1", keep.id);
  // An approval covers the payee too.
  if (drop.approved && !now.approved && !now.needs_review && same && !asked && now.payee_id === drop.payee_id) write({ approved: 1 }, "transaction.approved");
  if (drop.user_touched && !row().user_touched) write({ user_touched: 1 }, "transaction.bank_updated");
  return filed;
}
