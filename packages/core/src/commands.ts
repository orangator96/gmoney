import { beforeBankChange } from "./bank-date.ts";
import { cardJoin, distribute, forgetAccountMoves, keepingEnvelopes, moveMoney, setAllocated, setEnvelopeLevel, setGoal, settleRows, stopBudget } from "./budget-commands.ts";
import { undoImport } from "./import-undo.ts";
import { lastReporterPosted } from "./bank-balances.ts";
import { q, type Db, type Row } from "./db.ts";
import { prepareRetailUndo } from "./retail-orders.ts";
import { matchRetail } from "./retail-match.ts";
import { deletedByPerson, putBackRefusal } from "./delete.ts";
import { deleteRefusal, heldByHistory } from "./row-holds.ts";
import { fileByItem } from "./retail-split.ts";
import { checkGiftCardUndo, matchOrderByHand, setOrderGiftCard } from "./retail-hand.ts";
import { attachOrderCharge, crowded, dismissOrderCharge, dropDoubles, dropStrandedOrderGuesses, releaseTransaction, restoreReleased } from "./retail-settle.ts";
import { reguessWaiting } from "./categorize.ts";
import { MATCH, shift } from "./match.ts";
import { mergeRows, mergeTransactions } from "./merge.ts";
import { ensureStartingBalance, recomputeStartingBalance, startingBalanceCategory, inStartingBalance } from "./starting-balance.ts";
import { amountChanged, linkTransfer, resting, TRANSFER_SIDE_ADDED, retireLinks } from "./transfers.ts";
import type { Ledger } from "./ledger.ts";
import { readsLikeTransfer } from "./payee.ts";
import { isWaiting, WAITING_SQL } from "./transfer-wait.ts";
import { undoAction } from "./undo.ts";
import { bankRecordCount, hasHistoryRecord, isHistorySource, notUndone } from "./history-records.ts";
import { payeeAsTyped, setPayeeOn } from "./set-payee.ts";
import { isTracking, onBudgetByDefault, TRACKING_NO_CATEGORY } from "./txquery.ts";
import { applyCategoryScheme, createCategory, deleteCategory, moveCategory, renameCategory, setCategoryHidden } from "./categories.ts";
import { applyAiCommand } from "./ai.ts";
import { setImportCategories } from "./import-categories.ts";
import { mergePayees } from "./payee-merge.ts";
import { renamePayee } from "./payee-rename.ts";
import { setPayeesHidden } from "./payee-hidden.ts";
import { keepPayeesApart } from "./lookalike.ts";
import { applyChanges } from "./bulk-edit.ts";
import { keptByUndo } from "./history-import.ts";
import { moveTransactions } from "./move.ts";
import { adjustToStatement, RECONCILE_CHANGED, reconcileStatement } from "./reconcile.ts";
import { applyCategoryChanges } from "./category-changes.ts";
import { applySuggestions } from "./assistant-suggestions.ts";
import { acceptProposal, dismissProposals, proposeItems, refuseUnfilled, settleProposals, staleReason } from "./proposals.ts";
import { applyChange, waitingChange } from "./changes.ts";
import { linkTransfers } from "./transfer-plan.ts";
import { CommandError, ConflictError, type Command } from "./types.ts";

/**
 * The row has bank records and no import that brought one still stands, nor does a history hold it: undoing that import
 * kept it for the lock. The same reading as `strandedRows` in undo.ts.
 */
function onlyLockHolds(db: Db, id: string): boolean {
  const records = (where: string) => !!q.get(db, `SELECT 1 FROM imported_records WHERE transaction_id = ? AND source NOT LIKE 'history:%' AND ${where}`, id);
  return records("1") && !records("EXISTS (SELECT 1 FROM import_batches b WHERE b.id = imported_records.batch_id AND b.undone = 0)") && !heldByHistory(db, id);
}

/** Apply one command. Runs inside the ledger's transaction; throws to abort. */
export function applyCommand(ledger: Ledger, cmd: Command): unknown {
  const db = ledger.db;
  const tx = (id: string) => {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", id);
    if (!t) throw new CommandError("Transaction not found", "not_found");
    return t;
  };
  const categoryExists = (id: string | null | undefined) => {
    if (id && !q.get(db, "SELECT 1 FROM categories WHERE id = ?", id)) throw new CommandError("Unknown category");
  };

  const refuseTracking = (accountId: string) => {
    if (isTracking(db, accountId)) throw new CommandError(TRACKING_NO_CATEGORY);
  };

  const refuseUnapproveTracking = (accountId: string) => {
    if (isTracking(db, accountId)) throw new CommandError("Tracking-only accounts don't need approval.");
  };

  switch (cmd.type) {
    case "approve": {
      const t = tx(cmd.id);
      if (t.needs_review === "split_mismatch") throw new CommandError("The splits no longer add up to the amount. Fix the split first.");
      if (t.needs_review === "reconciled_changed") throw new CommandError("Resolve the bank change on this reconciled transaction first.");
      // A, Approve and bulk Approve also take the suggested change they were shown (changes.ts); nothing else does.
      let version = cmd.version;
      if (cmd.changeId) {
        const change = waitingChange(db, t.id);
        if (t.version !== cmd.version || change?.id !== cmd.changeId) throw new ConflictError(ledger.getTransaction(t.id));
        applyChange(ledger, change, (c) => applyCommand(ledger, c));
        version = tx(t.id).version as number;
      }
      // An open, current split proposal is accepted by approving: split first, then approve, in this one action.
      const sp = q.get(db, "SELECT * FROM proposals WHERE transaction_id = ? AND kind = 'split' AND status = 'open'", t.id);
      if (sp && !t.approved && !staleReason(ledger, sp)) {
        if (tx(t.id).version !== version) throw new ConflictError(ledger.getTransaction(t.id));
        refuseUnfilled(sp);
        const splits = JSON.parse(String(sp.parts)).map((x: any) => ({ categoryId: x.category_id, amount: x.amount, ...(x.memo ? { memo: x.memo } : {}) }));
        version = (applyCommand(ledger, { type: "split", id: t.id, version, splits }) as { version: number }).version;
      }
      ledger.updateRow("transactions", t.id, { approved: 1, changed_by_bank: 0, needs_review: null }, "transaction.approved", { expectedVersion: version });
      settleProposals(ledger, t.id, { how: "approve" });
      return ledger.getTransaction(t.id);
    }

    case "keepDate": {
      const t = tx(cmd.id);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      if (t.cleared === "reconciled") throw new CommandError("This transaction is reconciled. Unlock it first.");
      const was = beforeBankChange(db, t);
      if (!was.date) throw new CommandError("The bank hasn't changed this date");
      // A changed amount still waits for approval.
      ledger.updateRow("transactions", t.id, { date: was.date, ...(was.amount === null ? { changed_by_bank: 0 } : {}) }, "transaction.date_kept", { expectedVersion: cmd.version });
      const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", t.account_id)?.f as string | null | undefined;
      if (!t.manual && from && (t.date < from || was.date < from)) recomputeStartingBalance(ledger, t.account_id);
      return ledger.getTransaction(t.id);
    }

    case "unapprove": {
      const t = tx(cmd.id);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      if (t.is_starting_balance) throw new CommandError("A starting balance stays approved.");
      refuseUnapproveTracking(t.account_id);
      if (!t.approved) return ledger.getTransaction(t.id);
      // Not user_touched: that would keep the row when its import is undone. Proposals the approval settled stay settled.
      ledger.updateRow("transactions", t.id, { approved: 0 }, "transaction.unapproved", { expectedVersion: cmd.version });
      return ledger.getTransaction(t.id);
    }

    case "categorize": {
      const t = tx(cmd.id);
      categoryExists(cmd.categoryId);
      // Clearing one stored from before stays allowed.
      if (cmd.categoryId) refuseTracking(t.account_id);
      if (t.transfer_peer_id) throw new CommandError(LINKED_NO_CATEGORY);
      for (const s of q.all(db, "SELECT id FROM splits WHERE transaction_id = ?", t.id)) ledger.deleteRow("splits", s.id, "split.removed");
      // Choosing a category for a row waiting for its other side answers that it isn't a transfer.
      const answers = cmd.categoryId && isWaiting(t.transfer_state) ? { transfer_state: "declined" } : {};
      // The splits are gone, so they can no longer fail to add up.
      const mismatch = t.needs_review === "split_mismatch" ? { needs_review: null } : {};
      ledger.updateRow(
        "transactions",
        t.id,
        { category_id: cmd.categoryId, category_source: cmd.categoryId ? "user" : null, category_confidence: null, user_touched: 1, ...answers, ...mismatch },
        "transaction.categorized",
        { expectedVersion: cmd.version, extra: { payeeId: t.payee_id, ...("transfer_state" in answers ? { answered: true } : {}) } },
      );
      settleProposals(ledger, t.id, { how: "categorize", categoryId: cmd.categoryId });
      return ledger.getTransaction(t.id);
    }

    case "setPayee":
      return setPayeeOn(ledger, tx(cmd.id), cmd.payee, cmd.version);

    case "setMemo": {
      const t = tx(cmd.id);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      if (cmd.memo != null && typeof cmd.memo !== "string") throw new CommandError("A memo is text");
      const memo = cmd.memo == null ? null : cmd.memo.trim() || null;
      if (memo && memo.length > 500) throw new CommandError("Keep memos to 500 characters");
      if (memo === (t.memo ?? null)) return ledger.getTransaction(t.id);
      ledger.updateRow("transactions", t.id, { memo, user_touched: 1 }, "transaction.memo_set", { expectedVersion: cmd.version });
      return ledger.getTransaction(t.id);
    }

    case "split": {
      const t = tx(cmd.id);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      refuseTracking(t.account_id);
      if (t.transfer_peer_id) throw new CommandError(LINKED_NO_CATEGORY);
      if (cmd.splits.length < 2) throw new CommandError("A split needs at least two parts");
      const sum = cmd.splits.reduce((s, x) => s + x.amount, 0);
      if (sum !== t.amount) throw new CommandError(`Split parts add up to ${sum}, not ${t.amount}`);
      for (const s of cmd.splits) categoryExists(s.categoryId);
      for (const s of q.all(db, "SELECT id FROM splits WHERE transaction_id = ?", t.id)) ledger.deleteRow("splits", s.id, "split.removed");
      for (const s of cmd.splits) {
        ledger.insertRow("splits", { id: ledger.id(), transaction_id: t.id, category_id: s.categoryId, amount: s.amount, memo: s.memo ?? null }, "split.added");
      }
      ledger.updateRow(
        "transactions",
        t.id,
        {
          category_id: null,
          category_source: "user",
          user_touched: 1,
          needs_review: t.needs_review === "split_mismatch" ? null : t.needs_review,
          // Like choosing a category, splitting a row that waits for its other side answers that it isn't a transfer.
          ...(isWaiting(t.transfer_state) ? { transfer_state: "declined" } : {}),
        },
        "transaction.split",
        { extra: { parts: cmd.splits.length, ...(isWaiting(t.transfer_state) ? { answered: true } : {}) } },
      );
      settleProposals(ledger, t.id, { how: "split", parts: cmd.splits });
      return ledger.getTransaction(t.id);
    }

    case "moveTransactions":
      return moveTransactions(ledger, cmd);

    case "splitByItem": {
      const t = tx(cmd.id);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      refuseTracking(t.account_id);
      const parts = fileByItem(ledger, t, cmd.chargeId, cmd.chargeVersion, cmd.items);
      // Releasing a rival match may have touched the row.
      const { version } = tx(t.id);
      if (parts.length === 1) return applyCommand(ledger, { type: "categorize", id: t.id, version, categoryId: parts[0].categoryId });
      return applyCommand(ledger, { type: "split", id: t.id, version, splits: parts });
    }

    case "acceptSuggestion": {
      const s = q.get(db, "SELECT * FROM match_suggestions WHERE id = ? AND status = 'open'", cmd.suggestionId);
      if (!s) throw new CommandError("Suggestion not found or already handled", "not_found");
      // Merging rows of two accounts would take money out of one of them.
      if (s.kind === "duplicate" && tx(s.transaction_id).account_id !== tx(s.other_transaction_id).account_id) {
        throw new CommandError("These are in different accounts now, so they can't be merged.");
      }
      ledger.updateRow("match_suggestions", s.id, { status: "accepted" }, "suggestion.accepted");
      if (s.kind === "transfer") {
        const a = tx(s.transaction_id);
        const b = tx(s.other_transaction_id);
        if (a.account_id === b.account_id) throw new CommandError("A transfer needs two different accounts");
        if (a.transfer_peer_id || b.transfer_peer_id) throw new CommandError("One side is already linked to another transfer");
        if (a.amount !== -b.amount) throw new CommandError(UNEQUAL_SIDES);
        clearForTransfer(ledger, [a, b]);
        linkTransfer(ledger, a.id, b.id);
        return { linked: [a.id, b.id] };
      }
      // Duplicate: keep the older transaction (it may carry the user's edits) and fold the new one into it. A copy
      // that only another app knows never changes what a bank says; when the other way round or neither is from a
      // bank, the newer row's facts are copied.
      const keep = tx(s.other_transaction_id);
      const drop = tx(s.transaction_id);
      // Read before the records move.
      const dropHistory = hasHistoryRecord(db, drop.id) && bankRecordCount(db, drop.id) === 0;
      return mergeRows(ledger, keep, drop, !(dropHistory && bankRecordCount(db, keep.id) > 0));
    }

    case "mergeTransactions":
      return mergeTransactions(ledger, cmd);

    case "rejectSuggestion": {
      const s = q.get(db, "SELECT * FROM match_suggestions WHERE id = ? AND status = 'open'", cmd.suggestionId);
      if (!s) throw new CommandError("Suggestion not found or already handled", "not_found");
      ledger.updateRow("match_suggestions", s.id, { status: "rejected" }, "suggestion.rejected");
      if (s.kind === "transfer") {
        for (const id of [s.transaction_id, s.other_transaction_id]) {
          const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
          if (t && t.transfer_state === "suggested") ledger.updateRow("transactions", id, resting(db, t), "transfer.state_reset");
        }
      }
      return { rejected: s.id };
    }

    case "linkTransfer": {
      const a = tx(cmd.id);
      const b = tx(cmd.otherId);
      for (const [t, version] of [[a, cmd.version], [b, cmd.otherVersion]] as const) {
        if (version !== undefined && t.version !== version) throw new ConflictError(ledger.getTransaction(t.id));
        if (t.is_starting_balance) throw new CommandError("A starting balance can't be a transfer.");
        if (t.needs_review === "reconciled_changed") throw new CommandError("Resolve the bank change on this reconciled transaction first.");
      }
      if (a.account_id === b.account_id) throw new CommandError("A transfer needs two different accounts");
      if (a.amount !== -b.amount) throw new CommandError(UNEQUAL_SIDES);
      if (a.transfer_peer_id || b.transfer_peer_id) throw new CommandError("One side is already linked");
      closeTransferQuestions(ledger, [a.id, b.id]);
      // The row the user chose a side for is theirs now, as with markTransfer.
      ledger.updateRow("transactions", a.id, { user_touched: 1 }, "transaction.marked_transfer");
      clearForTransfer(ledger, [a, b]);
      linkTransfer(ledger, a.id, b.id);
      return { linked: [a.id, b.id] };
    }

    case "linkTransfers":
      return linkTransfers(ledger, cmd, (c) => applyCommand(ledger, c));

    case "setTransferWait": {
      const t = tx(cmd.id);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      if (t.transfer_peer_id) throw new CommandError("This is already linked as a transfer. Unlink it first.");
      if (!isWaiting(t.transfer_state)) throw new CommandError("This isn't waiting for its other side.");
      if (cmd.until !== "account" && cmd.until !== "history") throw new CommandError("until must be account or history");
      const [state, event] = cmd.until === "account" ? ["expected", "transfer.expected"] : ["before_history", "transfer.before_history"];
      // A transfer older than history takes no category; a rule may have given it one.
      const cleared = cmd.until === "history" && t.category_source !== "user" ? { category_id: null, category_source: null, category_confidence: null } : {};
      ledger.updateRow("transactions", t.id, { transfer_state: state, user_touched: 1, ...cleared }, event);
      return ledger.getTransaction(t.id);
    }

    case "markTransfer":
      return markTransfer(ledger, cmd, tx(cmd.id));

    case "notTransfer": {
      // The user says a row waiting for its other side isn't a transfer. Every row of the same payee in that account still
      // waiting goes with it, and later rows of that payee there don't wait (transfers.ts, declinedPayee).
      const t = tx(cmd.id);
      if (t.transfer_peer_id) throw new CommandError("This is linked as a transfer. Unlink it instead.");
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      const rows = t.payee_id
        ? q.all(db, `SELECT * FROM transactions WHERE deleted = 0 AND payee_id = ? AND account_id = ? AND transfer_state IN ${WAITING_SQL} AND id != ?`, t.payee_id, t.account_id, t.id)
        : [];
      declineTransfer(ledger, t, true);
      for (const r of rows) declineTransfer(ledger, r, false);
      return { declined: 1 + rows.length };
    }

    case "unlinkTransfer": {
      const a = tx(cmd.id);
      if (!a.transfer_peer_id) throw new CommandError("Not a linked transfer");
      const b = q.get(db, "SELECT * FROM transactions WHERE id = ?", a.transfer_peer_id);
      for (const t of [a, b].filter(Boolean) as Row[]) {
        ledger.updateRow("transactions", t.id, { transfer_peer_id: null, transfer_state: "none", user_touched: 1 }, "transfer.unlinked", { extra: { by_user: true } });
      }
      return { unlinked: [a.id, b?.id] };
    }

    case "unmatch": {
      const rec = q.get(db, `SELECT * FROM imported_records WHERE id = ? AND ${notUndone("imported_records")}`, cmd.recordId);
      if (!rec || !rec.transaction_id) throw new CommandError("Record not found", "not_found");
      // Another app's copy split off would become a second row for the same money.
      if (isHistorySource(rec.source)) throw new CommandError("This came from your imported history, not your bank. Undo that import instead.");
      if (bankRecordCount(db, rec.transaction_id, rec.id) === 0) throw new CommandError("This transaction has only one bank record; there is nothing to unmatch");
      const id = ledger.id();
      const now = ledger.now();
      ledger.insertRow(
        "transactions",
        {
          id,
          account_id: rec.account_id,
          date: rec.date,
          amount: rec.amount,
          bank_description: rec.description,
          pending: rec.pending,
          cleared: rec.pending ? "uncleared" : "cleared",
          transfer_like: readsLikeTransfer(rec.description ?? "", rec.amount, ledger.getAccount(rec.account_id)?.type) ? 1 : 0,
          // Its import was undone, so no import holds the row: only this separation does.
          user_touched: q.get(db, "SELECT undone FROM import_batches WHERE id = ?", rec.batch_id)?.undone ? 1 : 0,
          created_at: now,
          updated_at: now,
        },
        "transaction.unmatched",
      );
      ledger.updateRow("imported_records", rec.id, { transaction_id: id, match_kind: "unmatched" }, "record.relinked");
      recomputeStartingBalance(ledger, rec.account_id);
      return ledger.getTransaction(id);
    }

    case "resolveConflict": {
      const t = tx(cmd.id);
      if (!t.bank_conflict) throw new CommandError("No bank change to resolve");
      const proposed = JSON.parse(t.bank_conflict);
      const patch: Row = { bank_conflict: null, needs_review: null };
      if (cmd.acceptBank) Object.assign(patch, proposed, { cleared: "cleared" });
      // Splits that don't add up are flagged whichever the answer: the question may have taken the place of that mark.
      const splits = q.all(db, "SELECT amount FROM splits WHERE transaction_id = ?", t.id);
      if (splits.length && splits.reduce((n, x) => n + x.amount, 0) !== (patch.amount ?? t.amount)) Object.assign(patch, { needs_review: "split_mismatch", approved: 0 });
      ledger.updateRow("transactions", t.id, patch, "transaction.conflict_resolved", { expectedVersion: cmd.version, extra: { acceptBank: cmd.acceptBank } });
      if ("amount" in patch) {
        amountChanged(ledger, t.id);
        // An order suggested for the old amount no longer fits.
        dropDoubles(ledger, q.all(db, "SELECT id FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'candidate')", t.id).map((c) => c.id as string));
      }
      return ledger.getTransaction(t.id);
    }

    case "reconcile": {
      const total = q.get(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0 AND cleared != 'uncleared' AND date <= ?", cmd.accountId, cmd.throughDate)!.s;
      const bank = ledger.getAccount(cmd.accountId)?.bank_balance as number | null | undefined;
      if (total !== cmd.balance || (bank != null && total !== bank)) throw new CommandError(RECONCILE_CHANGED, "changed");
      const rows = q.all(db, "SELECT id FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0 AND cleared = 'cleared' AND date <= ?", cmd.accountId, cmd.throughDate);
      for (const r of rows) ledger.updateRow("transactions", r.id, { cleared: "reconciled" }, "transaction.reconciled");
      return { reconciled: rows.length };
    }

    case "reconcileStatement":
      return reconcileStatement(ledger, cmd);

    case "adjustToStatement":
      return adjustToStatement(ledger, cmd, (c) => applyCommand(ledger, c));

    case "useBankAmount":
      return useBankAmount(ledger, cmd);

    case "setImportCategories":
      return setImportCategories(ledger, cmd);

    case "createRule": {
      if (!cmd.pattern.trim()) throw new CommandError("A rule needs a pattern");
      categoryExists(cmd.categoryId);
      const id = ledger.id();
      ledger.insertRow(
        "rules",
        { id, match_type: cmd.matchType ?? "contains", pattern: cmd.pattern.trim(), set_payee: cmd.payee ?? null, set_category_id: cmd.categoryId ?? null, created_at: ledger.now() },
        "rule.created",
      );
      // Rows waiting for review pick up the new rule now, not only at the next import.
      return { id, applied: reguessWaiting(ledger) };
    }

    case "addTransaction": {
      if (!ledger.getAccount(cmd.accountId)) throw new CommandError("Unknown account");
      categoryExists(cmd.categoryId);
      if (cmd.categoryId) refuseTracking(cmd.accountId);
      if (!isDay(cmd.date)) throw new CommandError("That isn't a real date");
      checkCents(cmd.amount, true);
      const payee = typeof cmd.payee === "string" ? cmd.payee.trim() : "";
      if (!payee || payee.length > 100) throw new CommandError("A payee is 1 to 100 characters");
      if (cmd.memo != null && typeof cmd.memo !== "string") throw new CommandError("A memo is text");
      const memo = cmd.memo?.trim() || null;
      if (memo && memo.length > 500) throw new CommandError("Keep memos to 500 characters");
      const cleared = cmd.cleared ?? "uncleared";
      if (cleared !== "cleared" && cleared !== "uncleared") throw new CommandError("Cleared is cleared or uncleared");
      if (cmd.approved !== undefined && typeof cmd.approved !== "boolean") throw new CommandError("approved is true or false");
      const id = ledger.id();
      const now = ledger.now();
      ledger.insertRow(
        "transactions",
        {
          id,
          account_id: cmd.accountId,
          date: cmd.date,
          amount: cmd.amount,
          payee_id: payeeAsTyped(ledger, payee),
          category_id: cmd.categoryId ?? null,
          category_source: cmd.categoryId ? "user" : null,
          memo,
          cleared,
          approved: cmd.approved === false ? 0 : 1,
          manual: 1,
          user_touched: 1,
          created_at: now,
          updated_at: now,
        },
        "transaction.added",
      );
      return ledger.getTransaction(id);
    }

    case "setCleared": {
      const t = tx(cmd.id);
      if (cmd.cleared !== "cleared" && cmd.cleared !== "uncleared") throw new CommandError("Cleared is cleared or uncleared");
      if (t.is_starting_balance) throw new CommandError("A starting balance is always reconciled.");
      if (t.cleared === "reconciled") throw new CommandError("Reconciled transactions are locked.");
      if (t.pending) throw new CommandError("Still pending at the bank; it clears when it posts.");
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      if (t.cleared === cmd.cleared) return ledger.getTransaction(t.id);
      ledger.updateRow("transactions", t.id, { cleared: cmd.cleared }, "transaction.cleared_set", { expectedVersion: cmd.version });
      return ledger.getTransaction(t.id);
    }

    case "unlockTransaction": {
      const t = tx(cmd.id);
      if (t.is_starting_balance) throw new CommandError("A starting balance is always reconciled.");
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      if (t.cleared !== "reconciled") return ledger.getTransaction(t.id);
      // The question is about a locked row: unlocking would leave it on an open one.
      if (t.needs_review === "reconciled_changed") throw new CommandError("Resolve the bank change on this reconciled transaction first.");
      // Where the lock alone held a row whose import was undone, the person's unlock must not leave it with no hold.
      const onlyLock = !t.manual && !t.user_touched && onlyLockHolds(db, t.id);
      ledger.updateRow("transactions", t.id, { cleared: "cleared", ...(onlyLock && { user_touched: 1 }) }, "transaction.unlocked", { expectedVersion: cmd.version });
      return ledger.getTransaction(t.id);
    }

    case "editManualTransaction": {
      const t = tx(cmd.id);
      requireHandEntered(db, t);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      const patch: Row = {};
      if (cmd.date !== undefined) {
        if (!isDay(cmd.date)) throw new CommandError("That isn't a real date");
        if (cmd.date !== t.date) patch.date = cmd.date;
      }
      if (cmd.amount !== undefined) {
        checkCents(cmd.amount, true);
        if (cmd.amount !== t.amount) {
          if (t.transfer_peer_id) throw new CommandError("Unlink the transfer first.");
          const splits = q.all(db, "SELECT amount FROM splits WHERE transaction_id = ?", t.id);
          if (splits.length && splits.reduce((s, x) => s + x.amount, 0) !== cmd.amount) throw new CommandError("Change the split first.");
          patch.amount = cmd.amount;
        }
      }
      if (!Object.keys(patch).length) return ledger.getTransaction(t.id);
      ledger.updateRow("transactions", t.id, patch, "transaction.manual_edited", { expectedVersion: cmd.version });
      if (patch.amount !== undefined) amountChanged(ledger, t.id);
      if ((patch.date || patch.amount !== undefined) && isTransferSide(db, t.id)) recomputeStartingBalance(ledger, t.account_id);
      return ledger.getTransaction(t.id);
    }

    case "deleteManualTransaction": {
      const t = tx(cmd.id);
      requireHandEntered(db, t);
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      ledger.updateRow("transactions", t.id, { deleted: 1 }, "transaction.manual_deleted", { expectedVersion: cmd.version });
      settleProposals(ledger, t.id, { how: "gone" });
      retireLinks(ledger, t.id);
      // A transfer side gmoney added inside the starting balance counted against it; gone, it no longer does.
      if (isTransferSide(db, t.id)) recomputeStartingBalance(ledger, t.account_id);
      return { deleted: 1 };
    }

    case "deleteTransactions":
      return deleteTransactions(ledger, cmd);

    case "restoreTransaction": {
      const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 1", cmd.id);
      if (!t || !deletedByPerson(db, t.id)) throw new CommandError("This transaction wasn't deleted.", "not_found");
      if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
      const refusal = putBackRefusal(db, t);
      if (refusal) throw new CommandError(refusal);
      ledger.updateRow("transactions", t.id, { deleted: 0, approved: 0 }, "transaction.put_back", { expectedVersion: cmd.version });
      recomputeStartingBalance(ledger, t.account_id);
      // A store order let go when it was deleted can be offered to it again.
      matchRetail(ledger);
      return ledger.getTransaction(t.id);
    }

    case "createAccount": {
      const name = typeof cmd.name === "string" ? cmd.name.trim() : "";
      if (!name) throw new CommandError("An account needs a name");
      checkAccountFields(name, cmd.accountType);
      const type = cmd.accountType ?? "checking";
      const balance = cmd.startingBalance ?? 0;
      checkCents(balance, false);
      if (cmd.startingDate !== undefined && !isDay(cmd.startingDate)) throw new CommandError("That isn't a real date");
      const day = cmd.startingDate ?? new Date().toISOString().slice(0, 10);
      const onBudget = cmd.onBudget ?? onBudgetByDefault(type);
      const id = ledger.id();
      // The balance is "at the end of that day", the importer's coverage rule: coverage starts the next day.
      ledger.insertRow(
        "accounts",
        {
          id,
          name,
          type,
          last4: cleanLast4(cmd.last4),
          on_budget: onBudget ? 1 : 0,
          ...cardJoin(ledger, null, { type, onBudget }),
          ...(balance !== 0 ? { starting_balance_from: shift(day, 1) } : {}),
          created_at: ledger.now(),
          updated_at: ledger.now(),
        },
        "account.created",
      );
      if (balance !== 0) {
        ledger.insertRow(
          "transactions",
          {
            id: ledger.id(),
            account_id: id,
            date: day,
            amount: balance,
            payee_id: ledger.ensurePayee("Starting Balance"),
            category_id: startingBalanceCategory(db, ledger.getAccount(id)!),
            category_source: "system",
            approved: 1,
            cleared: "reconciled",
            is_starting_balance: 1,
            created_at: ledger.now(),
            updated_at: ledger.now(),
          },
          "transaction.starting_balance",
          { accountId: id, amount: balance },
        );
      }
      return ledger.getAccount(id);
    }

    case "updateAccount": {
      const patch: Row = {};
      checkAccountFields(cmd.name, cmd.accountType);
      const current = ledger.getAccount(cmd.id);
      if (!current) throw new CommandError("Account not found", "not_found");
      if (cmd.name != null) {
        if (!cmd.name.trim()) throw new CommandError("An account needs a name");
        patch.name = cmd.name.trim();
      }
      if (cmd.last4 !== undefined) patch.last4 = cleanLast4(cmd.last4);
      if (cmd.accountType != null) patch.type = cmd.accountType;
      if (cmd.onBudget != null) patch.on_budget = cmd.onBudget ? 1 : 0;
      if (cmd.institution !== undefined) patch.institution = cleanText(cmd.institution, 80, "Keep the bank's name to 80 characters");
      if (cmd.notes !== undefined) patch.notes = cleanText(cmd.notes, 2000, "Keep notes to 2,000 characters", true);
      const type = (patch.type ?? current.type) as string;
      if (cmd.subtype !== undefined) {
        if (cmd.subtype != null && cmd.subtype !== "" && !(ACCOUNT_SUBTYPES[type] ?? []).includes(cmd.subtype)) throw new CommandError(`That kind doesn't fit a ${type} account`);
        patch.subtype = cmd.subtype || null;
      } else if (patch.type && current.subtype && !(ACCOUNT_SUBTYPES[type] ?? []).includes(current.subtype)) {
        // A new type drops a kind that only fit the old one (a Roth IRA isn't a kind of checking).
        patch.subtype = null;
      }
      if (cmd.openedOn !== undefined) {
        if (cmd.openedOn && !isDay(cmd.openedOn)) throw new CommandError("That isn't a real date");
        patch.opened_on = cmd.openedOn || null;
      }
      if (cmd.closed != null) {
        patch.closed = cmd.closed ? 1 : 0;
        if (!cmd.closed) patch.closed_on = null;
        else if (!current.closed) patch.closed_on = cmd.closedOn ?? new Date().toISOString().slice(0, 10);
      }
      if (cmd.closedOn !== undefined && (cmd.closed ?? !!current.closed)) {
        if (cmd.closedOn && !isDay(cmd.closedOn)) throw new CommandError("That isn't a real date");
        patch.closed_on = cmd.closedOn || (patch.closed_on as string | undefined) || null;
      }
      const opened = (patch.opened_on !== undefined ? patch.opened_on : current.opened_on) as string | null;
      const closedOn = (patch.closed_on !== undefined ? patch.closed_on : current.closed_on) as string | null;
      if (opened && closedOn && closedOn < opened) throw new CommandError("An account can't close before it opened");
      if (cmd.creditLimit !== undefined) {
        if (cmd.creditLimit != null) {
          checkCents(cmd.creditLimit, false);
          if (cmd.creditLimit < 0) throw new CommandError("Enter the credit limit without a minus sign");
        }
        patch.credit_limit = cmd.creditLimit ?? null;
      }
      if (cmd.interestRate !== undefined) {
        // Thousandths of a percent: 24.99% is 24990. Up to 100%.
        if (cmd.interestRate != null && (!Number.isInteger(cmd.interestRate) || cmd.interestRate < 0 || cmd.interestRate > 100_000)) throw new CommandError("Enter the interest rate as a percentage from 0 to 100");
        patch.interest_rate = cmd.interestRate ?? null;
      }
      if (cmd.paymentDueDay !== undefined) {
        if (cmd.paymentDueDay != null && (!Number.isInteger(cmd.paymentDueDay) || cmd.paymentDueDay < 1 || cmd.paymentDueDay > 31)) throw new CommandError("The payment due day is a day of the month, 1 to 31");
        patch.payment_due_day = cmd.paymentDueDay ?? null;
      }
      if (!Object.keys(patch).length) return current;
      const before = current;
      const write = () => {
      const joining = cardJoin(ledger, before, { type, onBudget: !!(patch.on_budget ?? before.on_budget) });
      Object.assign(patch, joining);
      ledger.updateRow("accounts", cmd.id, patch, "account.updated", { expectedVersion: cmd.version });
      const after = ledger.getAccount(cmd.id)!;
      // A starting balance still in the category its account's old settings gave it follows the new ones (Ready to
      // Assign only for an on-budget account that isn't a card); one the user recategorized stays where they put it.
      const was = startingBalanceCategory(db, before);
      const now = startingBalanceCategory(db, after);
      if (was !== now) {
        for (const sb of q.all(db, "SELECT id, category_id FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", cmd.id)) {
          if ((sb.category_id ?? null) === was) ledger.updateRow("transactions", sb.id, { category_id: now }, "transaction.categorized", { extra: { reason: "account settings" } });
        }
      }
      // Rows that arrived while the account was tracking only have no guess yet.
      if (!before.on_budget && after.on_budget) reguessWaiting(ledger, { onlyAccountId: cmd.id });
      return after;
      };
      // A new type or a switch on or off budget changes which money the envelopes count.
      const counted = (patch.type ?? before.type) !== before.type || (patch.on_budget ?? before.on_budget) !== before.on_budget;
      return counted ? keepingEnvelopes(ledger, write) : write();
    }

    case "deleteAccount":
      return keepingEnvelopes(ledger, () => deleteAccount(ledger, cmd));

    case "reorderAccounts": {
      if (!Array.isArray(cmd.ids) || new Set(cmd.ids).size !== cmd.ids.length) throw new CommandError("List each account once");
      cmd.ids.forEach((id, i) => {
        const a = ledger.getAccount(id);
        if (!a) throw new CommandError("Account not found", "not_found");
        if (a.sort_order !== i) ledger.updateRow("accounts", id, { sort_order: i }, "account.reordered");
      });
      return { ids: cmd.ids };
    }

    case "createCategory":
      return createCategory(ledger, cmd);
    case "renameCategory":
      return renameCategory(ledger, cmd);
    case "moveCategory": {
      // Reordering among siblings leaves every envelope as it was.
      const parent = q.get(db, "SELECT parent_id FROM categories WHERE id = ?", cmd.id)?.parent_id ?? null;
      return parent === (cmd.parentId ?? null) ? moveCategory(ledger, cmd) : keepingEnvelopes(ledger, () => moveCategory(ledger, cmd));
    }
    case "setCategoryHidden":
      return keepingEnvelopes(ledger, () => setCategoryHidden(ledger, cmd));
    case "deleteCategory":
      return keepingEnvelopes(ledger, () => deleteCategory(ledger, cmd), { mergedInto: cmd.mergeInto });
    case "applyCategoryScheme":
      return keepingEnvelopes(ledger, () => applyCategoryScheme(ledger, cmd));

    case "stopBudget":
      return stopBudget(ledger);
    case "setEnvelopeLevel":
      return setEnvelopeLevel(ledger, cmd);
    case "moveMoney":
      return moveMoney(ledger, cmd);
    case "setAllocated":
      return setAllocated(ledger, cmd);
    case "settleRows":
      return settleRows(ledger, cmd, (row, from, to) => {
        const t = tx(row.id);
        const parts = q.all(db, "SELECT category_id, amount, memo FROM splits WHERE transaction_id = ? ORDER BY rowid", t.id);
        if (parts.some((p) => p.category_id === from)) {
          const splits = parts.map((p) => ({ categoryId: (p.category_id === from ? to : p.category_id) as string | null, amount: p.amount as number, ...(p.memo ? { memo: p.memo as string } : {}) }));
          applyCommand(ledger, { type: "split", id: t.id, version: row.version, splits });
        } else if (t.category_id === from) applyCommand(ledger, { type: "categorize", id: t.id, version: row.version, categoryId: to });
        else throw new ConflictError(ledger.getTransaction(t.id));
      });
    case "setGoal":
      return setGoal(ledger, cmd);
    case "distribute":
      return distribute(ledger, cmd);

    case "setAiFeature":
    case "setAiSetting":
      return applyAiCommand(ledger, cmd);

    case "proposeSuggestions":
      return proposeItems(ledger, cmd.origin, cmd.items);
    case "applyChanges":
      return applyChanges(ledger, cmd, (c) => applyCommand(ledger, c));
    case "mergePayees":
      return mergePayees(ledger, cmd);

    case "renamePayee":
      return renamePayee(ledger, cmd);

    case "setPayeesHidden":
      return setPayeesHidden(ledger, cmd);

    case "keepPayeesApart":
      return keepPayeesApart(ledger, cmd);
    case "acceptProposal":
      return acceptProposal(ledger, cmd, (c) => applyCommand(ledger, c));
    case "applyCategoryChanges":
      return applyCategoryChanges(ledger, cmd, (c) => applyCommand(ledger, c));
    case "applySuggestions":
      return applySuggestions(ledger, cmd, (c) => applyCommand(ledger, c));
    case "dismissProposals": {
      const r = dismissProposals(ledger, cmd);
      matchRetail(ledger); // a dismissed order suggestion frees its charge, as below
      return r;
    }
    case "attachOrder": {
      const r = attachOrderCharge(ledger, cmd.chargeId, cmd.version);
      // The order is paid now, so what else was offered for it changes.
      matchRetail(ledger);
      return r;
    }
    case "matchOrder": {
      const r = matchOrderByHand(ledger, cmd.orderId, cmd.transactionId, cmd.version);
      // What was let go for this is free for another.
      matchRetail(ledger);
      return r;
    }
    case "setOrderGiftCard": {
      const r = setOrderGiftCard(ledger, cmd.orderId, cmd.amount, cmd.version);
      // What's left for the card may now have one explanation, or none.
      matchRetail(ledger);
      return r;
    }
    case "dismissOrderMatch": {
      const r = dismissOrderCharge(ledger, cmd.chargeId, cmd.version);
      // The charge and the order are free again: either may now have one other explanation.
      matchRetail(ledger);
      return r;
    }

    case "undoBatch":
      return undoBatch(ledger, cmd.batchId);

    case "undoAction": {
      const { movedAccounts, ...r } = undoAction(ledger, cmd.actionId);
      // As after moves, and wherever a row came, went or changed its amount: an import since may have worked the balance
      // out from the rows as they were.
      const moneyMoved = q.all(
        db,
        `SELECT DISTINCT COALESCE(t.account_id, json_extract(e.data, '$.undo.row.account_id')) AS id FROM events e LEFT JOIN transactions t ON t.id = e.entity_id
          WHERE e.action_id = ? AND e.entity = 'transactions' AND e.type = 'undo.applied' AND (json_extract(e.data, '$.undo.op') != 'update'
            OR json_type(e.data, '$.undo.before.deleted') IS NOT NULL OR json_type(e.data, '$.undo.before.amount') IS NOT NULL)`,
        ledger.actionId,
      );
      for (const id of new Set([...movedAccounts, ...moneyMoved.map((r) => r.id as string)])) if (id) recomputeStartingBalance(ledger, id, { amountOnly: true });
      closeOneAccountQuestions(ledger);
      closeStaleQuestions(ledger);
      // Order matches the undo brought back may now pay something twice, or stand beside a suggestion made since; and a
      // category brought back changes what the undecided ones suggest. All of it is part of this action, so a redo takes
      // it back too.
      const restored = q.all(db, "SELECT DISTINCT entity_id AS id FROM events WHERE action_id = ? AND entity = 'retail_charges'", ledger.actionId).map((e) => e.id as string);
      // A charge matched since stands on a row whose amount this may have changed back.
      const standing = q.all(
        db,
        `SELECT DISTINCT c.id FROM events e JOIN retail_charges c ON c.transaction_id = e.entity_id
          WHERE e.action_id = ? AND e.entity = 'transactions' AND c.state IN ('suggested', 'candidate')`,
        ledger.actionId,
      ).map((c) => c.id as string);
      dropDoubles(ledger, [...restored, ...standing]);
      dropStrandedOrderGuesses(ledger, ledger.actionId!);
      // A gift card amount put back changes what the card paid, also for what has synced since.
      const gifted = q.all(
        db,
        `SELECT DISTINCT entity_id AS id FROM events WHERE action_id = ? AND entity = 'retail_orders' AND json_type(data, '$.undo.before.gift_card_user') IS NOT NULL`,
        ledger.actionId,
      ).map((e) => e.id as string);
      checkGiftCardUndo(db, gifted, restored);
      if (gifted.length || crowded(db, restored) || q.get(db, "SELECT 1 FROM events WHERE action_id = ? AND entity = 'categories' LIMIT 1", cmd.actionId)) matchRetail(ledger);
      return r;
    }

    default: {
      // The type says this is unreachable (a new command without a case fails to compile); a request can still send it.
      const unknown: never = cmd;
      throw new CommandError(`Unknown command: ${(unknown as Command).type}`);
    }
  }
}

const LINKED_NO_CATEGORY = "Transfers between your accounts don't take a category. Unlink it first.";
const UNEQUAL_SIDES = "The two sides of a transfer must have equal and opposite amounts";

/** Two rows about to be linked as a transfer lose what a transfer can't hold: a split and suggestions of a category. */
function clearForTransfer(ledger: Ledger, rows: Row[]) {
  for (const t of rows) {
    for (const s of q.all(ledger.db, "SELECT id FROM splits WHERE transaction_id = ?", t.id)) ledger.deleteRow("splits", s.id, "split.removed");
    if (t.needs_review === "split_mismatch") ledger.updateRow("transactions", t.id, { needs_review: null }, "transaction.marked_transfer");
  }
  for (const t of rows) settleProposals(ledger, t.id, { how: "categorize", categoryId: null });
}

export const ACCOUNT_TYPES = ["checking", "savings", "credit", "cash", "investment", "loan", "other"] as const;

/**
 * The kinds of each account type, for the account details panel. The investment kinds say how an account is taxed
 * (for the investments and retirement phases); the loan kinds what it's secured by. Slugs are stored; labels live in
 * the app.
 */
export const ACCOUNT_SUBTYPES: Record<string, string[]> = {
  checking: [],
  savings: ["savings", "money_market", "cd", "hsa_cash"],
  credit: ["credit_card", "line_of_credit"],
  cash: [],
  investment: ["brokerage", "401k", "roth_401k", "403b", "457b", "traditional_ira", "roth_ira", "sep_ira", "simple_ira", "hsa", "529", "ugma_utma", "custodial_ira", "trump_account", "daf", "pension", "other"],
  loan: ["mortgage", "heloc", "auto", "student", "personal", "other"],
  other: ["property", "vehicle", "other_asset", "other_liability"],
};

const MAX_CENTS = 100_000_000_000;

/** A real calendar day, YYYY-MM-DD. */
function isDay(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
}

/** Whole cents within the bound; `nonzero` for a transaction's amount. */
function checkCents(v: unknown, nonzero: boolean) {
  if (typeof v !== "number" || !Number.isInteger(v)) throw new CommandError("An amount is a whole number of cents");
  if (Math.abs(v) > MAX_CENTS) throw new CommandError("That amount is too large");
  if (nonzero && v === 0) throw new CommandError("An amount can't be zero");
}

/**
 * A row typed by hand and the bank's row are the same purchase with different amounts: keep the bank's row, give it what
 * the user wrote where the user hasn't written on it, and retire the hand row. The bank's record and imported fields are
 * left as they are.
 */
function useBankAmount(ledger: Ledger, cmd: Extract<Command, { type: "useBankAmount" }>) {
  const db = ledger.db;
  const read = (id: string, version: number) => {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0 AND is_starting_balance = 0", id);
    if (!t) throw new CommandError("Transaction not found", "not_found");
    if (t.version !== version) throw new ConflictError(ledger.getTransaction(id));
    if (t.cleared === "reconciled") throw new CommandError("Reconciled transactions are locked.");
    if (t.pending) throw new CommandError("Still pending at the bank; wait until it posts.");
    return t;
  };
  const hand = read(cmd.handId, cmd.handVersion);
  const bank = read(cmd.bankId, cmd.bankVersion);
  requireHandEntered(db, hand);
  if (bankRecordCount(db, bank.id) === 0) throw new CommandError("The other transaction didn't come from your bank.");
  if (hand.account_id !== bank.account_id) throw new CommandError("Both transactions have to be in the same account.");
  if (inStartingBalance(db, hand)) throw new CommandError("You typed this before the account's first import, so it's part of the starting balance and can't be merged.");
  if (hand.transfer_peer_id) throw new CommandError("Unlink the transfer on the one you typed first.");

  // Approving doesn't set user_touched, but what was approved is the user's too.
  const own = !!bank.user_touched || !!bank.approved;
  // A linked transfer takes no category.
  const takesCategory = !bank.transfer_peer_id;
  const patch: Row = { user_touched: 1 };
  if (hand.payee_id && (!own || !bank.payee_id)) patch.payee_id = hand.payee_id;
  if (!bank.memo && hand.memo) patch.memo = hand.memo;
  const splitsOf = (id: string) => q.all(db, "SELECT * FROM splits WHERE transaction_id = ?", id);
  const parts = splitsOf(hand.id);
  const fill = takesCategory && !splitsOf(bank.id).length && (!own || !bank.category_id);
  if (fill && parts.length) {
    for (const s of parts) ledger.insertRow("splits", { id: ledger.id(), transaction_id: bank.id, category_id: s.category_id, amount: s.amount, memo: s.memo }, "split.added");
    patch.category_id = null;
    patch.category_source = "user";
    // Parts that add up to the typed amount don't add up to the bank's: the user settles that.
    if (parts.reduce((n, s) => n + s.amount, 0) !== bank.amount) {
      patch.needs_review = "split_mismatch";
      patch.approved = 0;
    }
  } else if (fill && hand.category_id) {
    patch.category_id = hand.category_id;
    patch.category_source = hand.category_source;
  }
  // A question still open on the bank's row is answered first, as `approve` requires.
  if (hand.approved && !bank.needs_review && !patch.needs_review) patch.approved = 1;
  for (const r of q.all(db, "SELECT id FROM imported_records WHERE transaction_id = ?", hand.id)) {
    ledger.updateRow("imported_records", r.id, { transaction_id: bank.id, match_kind: "accepted" }, "record.relinked");
  }
  ledger.updateRow("transactions", bank.id, patch, "transaction.bank_updated");
  releaseTransaction(ledger, hand.id);
  ledger.updateRow("transactions", hand.id, { deleted: 1 }, "transaction.merged", { extra: { into: bank.id } });
  settleProposals(ledger, hand.id, { how: "gone" });
  if (patch.category_source) {
    settleProposals(ledger, bank.id, parts.length ? { how: "split", parts: parts.map((s) => ({ categoryId: s.category_id, amount: s.amount })) } : { how: "categorize", categoryId: patch.category_id });
  }
  recomputeStartingBalance(ledger, bank.account_id);
  retireLinks(ledger, hand.id);
  return ledger.getTransaction(bank.id);
}

/** Delete what can be deleted, and say why the rest stays. */
function deleteTransactions(ledger: Ledger, cmd: Extract<Command, { type: "deleteTransactions" }>) {
  const db = ledger.db;
  const rows = cmd.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new CommandError("Choose between 1 and 500 transactions.");
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw new CommandError("The same transaction is listed twice.");
  const refused: { id: string; reason: string }[] = [];
  const accounts = new Set<string>();
  let deleted = 0;
  let ordered = false;
  let stale: string | undefined;
  // Every row is checked before any is written: deleting one side of a transfer changes the other.
  const going: Row[] = [];
  for (const { id, version } of rows) {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", id);
    // An earlier part of this same delete may have written to the row; anyone else's change still counts.
    const ours = () => q.get(db, "SELECT COUNT(*) AS n FROM events WHERE entity_id = ? AND action_id = ? AND json_extract(data, '$.undo.op') = 'update'", id, ledger.actionId)!.n as number;
    const changed = !!t && t.version !== version && t.version !== version + ours();
    const reason = !t ? "Transaction not found" : changed ? "It changed since you looked." : deleteRefusal(t);
    if (!t || reason) {
      if (changed) stale = id;
      refused.push({ id, reason: reason! });
    } else going.push(t);
  }
  for (const t of going) {
    const id = t.id as string;
    const typed = !!t.manual && bankRecordCount(db, id) === 0;
    // A typed row is in no starting balance, except the other side of a transfer gmoney added inside one.
    if (!typed || isTransferSide(db, id)) accounts.add(t.account_id);
    ordered ||= !!q.get(db, "SELECT 1 FROM retail_charges WHERE transaction_id = ?", id);
    ledger.updateRow("transactions", id, { deleted: 1 }, typed ? "transaction.manual_deleted" : "transaction.deleted");
    settleProposals(ledger, id, { how: "gone" });
    retireLinks(ledger, id);
    // Its question is closed: put back later, the row mustn't read as still asked about.
    const hidden = q.get(db, "SELECT * FROM transactions WHERE id = ?", id)!;
    if (hidden.transfer_state === "suggested") ledger.updateRow("transactions", id, resting(db, hidden), "transfer.state_reset");
    deleted++;
  }
  if (!deleted) {
    if (stale) throw new ConflictError(ledger.getTransaction(stale));
    throw new CommandError(refused[0]!.reason);
  }
  for (const a of accounts) recomputeStartingBalance(ledger, a);
  // A freed store order may belong to the row's twin.
  if (ordered) matchRetail(ledger);
  return { deleted, refused };
}

/** Typed in by hand and no bank record has matched it: the only rows whose date and amount the user owns. */
function requireHandEntered(db: Db, t: Row) {
  if (!t.manual || bankRecordCount(db, t.id) > 0) throw new CommandError("This came from your bank, so the bank owns its date and amount.");
  if (t.cleared === "reconciled") throw new CommandError("Reconciled transactions are locked.");
}

/** Last four digits: exactly four digits, or nothing. A longer number keeps only its last four, never the rest. */
function cleanLast4(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v !== "string") throw new CommandError("Last four digits must be text");
  const digits = v.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length < 4) throw new CommandError("Enter the last four digits of the account number");
  return digits.slice(-4);
}

/** Optional free text: trimmed, empty becomes null. `multiline` keeps line breaks (notes). */
function cleanText(v: unknown, max: number, tooLong: string, multiline = false): string | null {
  if (v == null) return null;
  if (typeof v !== "string") throw new CommandError("Expected text");
  const t = (multiline ? v.replace(/\r\n?/g, "\n") : v.replace(/\s+/g, " ")).trim();
  if (t.length > max) throw new CommandError(tooLong);
  return t || null;
}

function checkAccountFields(name: string | undefined, type: string | undefined) {
  if (name != null && name.trim().length > 80) throw new CommandError("Keep account names to 80 characters");
  if (type != null && !(ACCOUNT_TYPES as readonly string[]).includes(type)) throw new CommandError(`Account type must be one of: ${ACCOUNT_TYPES.join(", ")}`);
}

const sameName = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Remove an account and everything that belongs to it, children first so the foreign keys hold, every row through
 * deleteRow so one Undo restores it all. Links into other accounts are undone, not deleted: a transfer's other side
 * is marked as having no other side here (`expected`), and a transfer question with a row elsewhere closes (after resetting that row's state).
 */
function deleteAccount(ledger: Ledger, cmd: Extract<Command, { type: "deleteAccount" }>) {
  const db = ledger.db;
  const a = ledger.getAccount(cmd.id);
  if (!a) throw new CommandError("Account not found", "not_found");
  if (a.version !== cmd.version) throw new ConflictError(a);
  if (typeof cmd.confirm !== "string" || !sameName(cmd.confirm, a.name as string)) throw new CommandError(`Type the account's name, ${a.name}, to delete it`);
  const links = q.all(db, "SELECT data_source_id, external_account_id FROM source_accounts WHERE account_id = ?", a.id);
  for (const l of links) {
    // deleteRow keys on one column; a bank account id shared by two connections would take the other link with it.
    const n = (q.get(db, "SELECT COUNT(*) AS n FROM source_accounts WHERE external_account_id = ?", l.external_account_id) as Row).n as number;
    if (n > 1) throw new CommandError("Two bank connections report this account. Remove the extra connection in Settings first.");
  }
  const inAccount = "SELECT id FROM transactions WHERE account_id = ?";
  forgetAccountMoves(ledger, a.id as string);

  // The other side of a transfer, in another account, is left with no other side in gmoney.
  for (const peer of q.all(db, `SELECT * FROM transactions WHERE transfer_peer_id IN (${inAccount}) AND account_id != ? AND deleted = 0`, a.id, a.id)) {
    const rest = resting(db, peer);
    // Its other account is gone, so the money has left: `expected` is never held out of the budget as on its way.
    ledger.updateRow("transactions", peer.id, { transfer_peer_id: null, ...rest }, "transfer.unlinked", { extra: { reason: "account deleted" } });
    // Written as its own change, so undoing the delete takes back what the event says too.
    if (rest.transfer_state === "awaiting") ledger.updateRow("transactions", peer.id, { transfer_state: "expected" }, "transfer.expected");
  }
  // Suggestions that involve one of its rows (from either end) go; a row elsewhere they had marked stops waiting on them.
  for (const s of q.all(db, `SELECT * FROM match_suggestions WHERE transaction_id IN (${inAccount}) OR other_transaction_id IN (${inAccount})`, a.id, a.id)) {
    if (s.status === "open" && s.kind === "transfer") {
      for (const otherId of [s.transaction_id, s.other_transaction_id]) {
        const o = q.get(db, "SELECT * FROM transactions WHERE id = ? AND account_id != ?", otherId, a.id);
        if (o && o.transfer_state === "suggested") ledger.updateRow("transactions", o.id, resting(db, o), "transfer.state_reset");
      }
    }
    ledger.deleteRow("match_suggestions", s.id, "suggestion.deleted_with_account");
  }
  for (const t of q.all(db, inAccount, a.id)) releaseTransaction(ledger, t.id);
  for (const p of q.all(db, `SELECT id FROM proposals WHERE transaction_id IN (${inAccount}) OR other_transaction_id IN (${inAccount}) OR (kind = 'add' AND json_extract(parts, '$.add.accountId') = ?)`, a.id, a.id, a.id)) ledger.deleteRow("proposals", p.id, "proposal.deleted_with_account");
  for (const s of q.all(db, `SELECT id FROM splits WHERE transaction_id IN (${inAccount})`, a.id)) ledger.deleteRow("splits", s.id, "split.deleted_with_account");
  // Records of this account, and any record elsewhere that a row here had absorbed (none expected; the FK needs it gone).
  for (const r of q.all(db, `SELECT id FROM imported_records WHERE account_id = ? OR transaction_id IN (${inAccount})`, a.id, a.id)) ledger.deleteRow("imported_records", r.id, "record.deleted_with_account");
  // Rows pointing at each other within the account are fine: transfer_peer_id has no foreign key.
  const txs = q.all(db, "SELECT id, deleted FROM transactions WHERE account_id = ?", a.id);
  for (const t of txs) ledger.deleteRow("transactions", t.id, "transaction.deleted_with_account");
  for (const p of q.all(db, "SELECT id FROM import_profiles WHERE account_id = ?", a.id)) ledger.deleteRow("import_profiles", p.id, "import_profile.deleted_with_account");
  for (const b of q.all(db, "SELECT id FROM bank_balances WHERE account_id = ?", a.id)) ledger.deleteRow("bank_balances", b.id, "bank_balance.deleted_with_account");
  for (const l of links) ledger.deleteRow("source_accounts", l.external_account_id, "source_account.unlinked", { pk: "external_account_id" });
  ledger.deleteRow("accounts", a.id, "account.deleted", { extra: { transactions: txs.filter((t) => !t.deleted).length } });
  return { deleted: true, transactions: txs.filter((t) => !t.deleted).length, wasLinked: links.length > 0 };
}

/**
 * Revert everything a batch did, newest first, except what the user has since made their own. A history import keeps
 * those rows whole (history-import.ts, keptByUndo); a bank or file import has its own undo (import-undo.ts).
 */
function undoBatch(ledger: Ledger, batchId: string) {
  const db = ledger.db;
  const batch = q.get(db, "SELECT * FROM import_batches WHERE id = ?", batchId);
  if (!batch) throw new CommandError("Batch not found", "not_found");
  if (batch.undone) throw new CommandError("This import was already undone");
  prepareRetailUndo(ledger, batchId);
  const events = q.all(db, "SELECT * FROM events WHERE batch_id = ? ORDER BY seq DESC", batchId);
  const fromStore = String(batch.source).startsWith("retail:");
  const history = isHistorySource(batch.source);
  if (!history && !fromStore) return undoImport(ledger, batchId, events);
  const isKept = history ? keptByUndo(db, batch, events) : null;
  // Read before the records go, so accounts where the batch only matched rows are put right too.
  const accounts = q
    .all(db, "SELECT DISTINCT account_id FROM transactions WHERE created_batch_id = ? OR id IN (SELECT transaction_id FROM imported_records WHERE batch_id = ?)", batchId, batchId)
    .map((a) => a.account_id as string);
  const openedHere = history
    ? q.all(db, "SELECT id, account_id FROM transactions WHERE created_batch_id = ? AND is_starting_balance = 1 AND deleted = 0", batchId)
    : [];
  let reverted = 0;
  const keptTx = new Set<string>();
  const removedTx: string[] = [];
  for (const e of events) {
    const data = e.data ? JSON.parse(e.data) : null;
    const u = data?.undo;
    if (!u) continue;
    const pk: string = u.pk ?? "id";
    // A bank import's order matches are put back afterwards, with checks (restoreReleased).
    if (!fromStore && (u.table === "retail_charges" || u.table === "retail_charge_items")) continue;
    // Payees are harmless to keep and may be referenced, and one the import showed again stays shown.
    if (u.table === "payees") continue;
    if (isKept) {
      const tx = transactionOf(db, u);
      if (tx && isKept(tx)) {
        keptTx.add(tx);
        continue;
      }
      // The day a kept starting balance covers from stays with it.
      if (u.table === "accounts" && openedHere.some((sb) => sb.account_id === u.id && isKept(sb.id as string))) continue;
      // A name the user has since pointed elsewhere, or split, is theirs now.
      if (u.table === "payee_aliases" && u.op === "insert") {
        const now = q.get(db, "SELECT payee_id, split_at FROM payee_aliases WHERE key = ?", u.id);
        if (now?.payee_id !== data.payee_id || now?.split_at) continue;
      }
    } else if (u.table === "transactions") {
      const cur = q.get(db, "SELECT * FROM transactions WHERE id = ?", u.id);
      if (cur?.user_touched) {
        keptTx.add(u.id);
        continue;
      }
    }
    if (u.op === "insert") {
      if (u.table === "transactions") {
        q.run(db, "UPDATE transactions SET deleted = 1, version = version + 1 WHERE id = ?", u.id);
        removedTx.push(u.id);
      }
      else if (u.table === "proposals") q.run(db, "DELETE FROM proposals WHERE id = ? AND status = 'open'", u.id); // a Keep separate outlives the import
      else q.run(db, `DELETE FROM ${u.table} WHERE ${pk} = ?`, u.id);
    } else if (u.op === "update") {
      const cols = Object.keys(u.before);
      const bump = history && u.table === "transactions" ? ", version = version + 1" : "";
      if (cols.length) q.run(db, `UPDATE ${u.table} SET ${cols.map((c) => `${c} = ?`).join(", ")}${bump} WHERE ${pk} = ?`, ...cols.map((c) => u.before[c]), u.id);
    } else if (u.op === "delete") {
      const cols = Object.keys(u.row);
      q.run(db, `INSERT INTO ${u.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => u.row[c]));
    }
    reverted++;
  }
  const kept = keptTx.size;
  // Another app's note on a row this takes away would call it already imported, and it would never come back.
  if (!history) for (const id of removedTx) q.run(db, "DELETE FROM imported_records WHERE transaction_id = ? AND source LIKE 'history:%'", id);
  // Marked before the starting balances are put right, which look at what has been undone.
  q.run(db, "UPDATE import_batches SET undone = 1 WHERE id = ?", batchId);
  ledger.appendEvent("batch.undone", "import_batches", batchId, { reverted, kept });
  // Links made after the import (by the user, or by a later sync) aren't in this batch's events:
  // free the other side of any transfer, and close suggestions, that point at a row the undo removed.
  for (const id of removedTx) {
    retireLinks(ledger, id);
    releaseTransaction(ledger, id);
  }
  // Rows the undo kept (the user had touched them) still count, so the restored starting balances may be off.
  for (const a of accounts) recomputeStartingBalance(ledger, a);
  // An account that lost the history's opening balance and has a bank's balance gets one from that. No batch, so it
  // isn't taken for the history's.
  for (const sb of openedHere) {
    const account = ledger.getAccount(sb.account_id as string);
    // The reporting source's posted rows say how far that balance reaches: a bank can date one after its balance.
    if (account?.bank_balance != null) ensureStartingBalance(ledger, null, account.id, account.bank_balance, undefined, account.bank_balance_date ?? undefined, [], lastReporterPosted(db, account.id));
  }
  if (!fromStore) restoreReleased(ledger, [...events].reverse());
  return { reverted, kept };
}

/** The transaction a recorded change belongs to: the row itself, or the one its split, record or question hangs on. */
function transactionOf(db: Db, u: Row): string | null {
  if (u.table === "transactions") return u.id;
  if (u.table !== "splits" && u.table !== "imported_records" && u.table !== "proposals" && u.table !== "match_suggestions") return null;
  const row = q.get(db, `SELECT transaction_id FROM ${u.table} WHERE id = ?`, u.id);
  return (row?.transaction_id as string | undefined) ?? null;
}

/**
 * The user says a row is a transfer with another of their accounts. The other side is the unlinked row there with the
 * equal and opposite amount closest in date (within the transfer window); without one, gmoney adds it by hand, dated
 * the same day, and a bank row that arrives for it later matches it (as any hand-entered row) and clears it. A side
 * added before the other account's starting balance was already in that balance, so the starting balance is put
 * right (recomputeStartingBalance counts such rows). One action: Undo takes back the link, the added row and any
 * starting balance change together.
 */
function markTransfer(ledger: Ledger, cmd: Extract<Command, { type: "markTransfer" }>, t: Row) {
  const db = ledger.db;
  if (t.version !== cmd.version) throw new ConflictError(ledger.getTransaction(t.id));
  if (t.is_starting_balance) throw new CommandError("A starting balance can't be a transfer.");
  if (t.transfer_peer_id) throw new CommandError("This is already linked as a transfer. Unlink it first.");
  if (t.needs_review === "reconciled_changed") throw new CommandError("Resolve the bank change on this reconciled transaction first.");
  const other = ledger.getAccount(cmd.accountId);
  if (!other) throw new CommandError("Unknown account", "not_found");
  if (other.id === t.account_id) throw new CommandError("A transfer needs two different accounts");
  if (other.closed) throw new CommandError(`${other.name} is closed. Reopen it in Settings first.`);

  // Questions about this row's other side are answered now.
  for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", t.id, t.id)) {
    ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
    const otherId = s.transaction_id === t.id ? s.other_transaction_id : s.transaction_id;
    const o = q.get(db, "SELECT * FROM transactions WHERE id = ?", otherId);
    if (o && o.transfer_state === "suggested") ledger.updateRow("transactions", o.id, resting(db, o), "transfer.state_reset");
  }
  for (const s of q.all(db, "SELECT id FROM splits WHERE transaction_id = ?", t.id)) ledger.deleteRow("splits", s.id, "split.removed");
  ledger.updateRow("transactions", t.id, { user_touched: 1, ...(t.needs_review === "split_mismatch" ? { needs_review: null } : {}) }, "transaction.marked_transfer", {
    extra: { other_account_id: other.id },
  });
  settleProposals(ledger, t.id, { how: "categorize", categoryId: null });

  const candidates = q.all(
    db,
    `SELECT * FROM transactions WHERE deleted = 0 AND is_starting_balance = 0 AND account_id = ? AND amount = ? AND transfer_peer_id IS NULL
       AND date BETWEEN ? AND ?`,
    other.id,
    -t.amount,
    shift(t.date, -MATCH.transferWindow),
    shift(t.date, MATCH.transferWindow),
  );
  // Closest in date; on a tie, one already waiting for its other side, then the older row.
  const days = (d: string) => Math.abs(Date.parse(d + "T12:00:00Z") - Date.parse(t.date + "T12:00:00Z"));
  candidates.sort((a, b) => days(a.date) - days(b.date) || (b.transfer_like - a.transfer_like) || String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
  let peer = candidates[0];
  let added = false;
  if (peer) {
    for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", peer.id, peer.id)) {
      ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
      const otherId = s.transaction_id === peer.id ? s.other_transaction_id : s.transaction_id;
      const o = q.get(db, "SELECT * FROM transactions WHERE id = ?", otherId);
      if (o && o.transfer_state === "suggested") ledger.updateRow("transactions", o.id, resting(db, o), "transfer.state_reset");
    }
    for (const s of q.all(db, "SELECT id FROM splits WHERE transaction_id = ?", peer.id)) ledger.deleteRow("splits", s.id, "split.removed");
  } else {
    const id = ledger.id();
    const now = ledger.now();
    const mine = ledger.getAccount(t.account_id);
    ledger.insertRow(
      "transactions",
      {
        id,
        account_id: other.id,
        date: t.date,
        amount: -t.amount,
        payee_id: t.payee_id ?? ledger.ensurePayee(String(mine?.name ?? "Transfer")),
        memo: null,
        cleared: "uncleared",
        approved: 1,
        manual: 1,
        user_touched: 1,
        created_at: now,
        updated_at: now,
      },
      TRANSFER_SIDE_ADDED,
      { other_account_id: t.account_id },
    );
    peer = q.get(db, "SELECT * FROM transactions WHERE id = ?", id)!;
    added = true;
  }
  linkTransfer(ledger, t.id, peer.id);
  if (added) recomputeStartingBalance(ledger, other.id);
  return { ...ledger.getTransaction(t.id), otherId: peer.id, added };
}

/** A row gmoney added as the other side of a transfer the user marked (see markTransfer). */
function isTransferSide(db: Db, id: string): boolean {
  return (q.get(db, "SELECT type FROM events WHERE entity_id = ? ORDER BY seq LIMIT 1", id)?.type as string | undefined) === TRANSFER_SIDE_ADDED;
}

/**
 * An undo can leave a transfer question between two rows of one account: a move taken back after a sync asked it, or an
 * answer taken back after one of the two moved. It is closed, and both rows rest.
 */
function closeOneAccountQuestions(ledger: Ledger) {
  const db = ledger.db;
  const asked = q.all(
    db,
    `SELECT s.id, s.transaction_id AS a, s.other_transaction_id AS b FROM match_suggestions s
       JOIN transactions x ON x.id = s.transaction_id JOIN transactions y ON y.id = s.other_transaction_id
      WHERE s.status = 'open' AND s.kind = 'transfer' AND x.account_id = y.account_id`,
  );
  for (const s of asked) {
    ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
    for (const id of [s.a, s.b]) {
      const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id)!;
      if (t.transfer_state === "suggested") ledger.updateRow("transactions", t.id, resting(db, t), "transfer.state_reset");
    }
  }
}

/**
 * An undo can also reopen, or leave open, a question about amounts that are no longer opposite, or, when it hides a row
 * again, one asked about that row since. A store order matched since to a row that is hidden or linked again is let go.
 * Looks at the rows this action wrote, both rows of each question and the rows of its order charges: either end of what
 * came back may have changed since.
 */
function closeStaleQuestions(ledger: Ledger) {
  const rows = q.all(
    ledger.db,
    `SELECT entity_id AS id FROM events WHERE action_id = ? AND entity = 'transactions'
     UNION SELECT s.transaction_id FROM events e JOIN match_suggestions s ON s.id = e.entity_id WHERE e.action_id = ? AND e.entity = 'match_suggestions'
     UNION SELECT s.other_transaction_id FROM events e JOIN match_suggestions s ON s.id = e.entity_id WHERE e.action_id = ? AND e.entity = 'match_suggestions'
     UNION SELECT c.transaction_id FROM events e JOIN retail_charges c ON c.id = e.entity_id WHERE e.action_id = ? AND e.entity = 'retail_charges' AND c.transaction_id IS NOT NULL`,
    ledger.actionId,
    ledger.actionId,
    ledger.actionId,
    ledger.actionId,
  );
  for (const { id } of rows) {
    const t = q.get(ledger.db, "SELECT deleted, transfer_peer_id FROM transactions WHERE id = ?", id);
    if (t?.deleted) retireLinks(ledger, id as string);
    else amountChanged(ledger, id as string);
    if (t?.deleted || t?.transfer_peer_id) releaseTransaction(ledger, id as string, { keepDismissed: !t.deleted });
  }
}

/** Open transfer questions about these rows are answered: close them, and free the row on the other end of each. */
function closeTransferQuestions(ledger: Ledger, ids: string[]) {
  const db = ledger.db;
  for (const id of ids) {
    for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", id, id)) {
      ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
      const otherId = s.transaction_id === id ? s.other_transaction_id : s.transaction_id;
      const o = q.get(db, "SELECT * FROM transactions WHERE id = ?", otherId);
      if (o && !ids.includes(o.id as string) && o.transfer_state === "suggested") {
        ledger.updateRow("transactions", o.id, resting(db, o), "transfer.state_reset");
      }
    }
  }
}

/** Not a transfer, on the user's word: it stops waiting, its open transfer questions close, and it never pairs. */
function declineTransfer(ledger: Ledger, t: Row, clicked: boolean) {
  const db = ledger.db;
  for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", t.id, t.id)) {
    ledger.updateRow("match_suggestions", s.id, { status: "rejected" }, "suggestion.rejected");
    const otherId = s.transaction_id === t.id ? s.other_transaction_id : s.transaction_id;
    const o = q.get(db, "SELECT * FROM transactions WHERE id = ?", otherId);
    if (o && o.transfer_state === "suggested") ledger.updateRow("transactions", o.id, resting(db, o), "transfer.state_reset");
  }
  // Only the row the user answered on counts as touched; the others keep following the bank's descriptions.
  ledger.updateRow("transactions", t.id, { transfer_state: "declined", ...(clicked ? { user_touched: 1 } : {}) }, "transfer.declined");
}
