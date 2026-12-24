import { restoreBankBalances } from "./bank-balances.ts";
import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { heldByHistory } from "./row-holds.ts";
import { notUndone } from "./history-records.ts";
import { readsLikeTransfer } from "./payee.ts";
import { releaseTransaction, restoreReleased } from "./retail-settle.ts";
import { recomputeStartingBalance } from "./starting-balance.ts";
import { amountChanged, restorePair, retireLinks, type Left } from "./transfers.ts";

/** Changes that tie two rows together. They are taken back only when one of the two goes. */
const TIES = new Set(["transaction.transfer_set", "transfer.suggested", "suggestion.auto_accepted"]);

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/**
 * Undo a bank or file import. A row exists while an import that hasn't been undone reports it, or a person edited it.
 * Undoing hides a row and keeps its identity (its records, marked gone), so importing it again brings back the same
 * row (importer.ts). `events` are the batch's, newest first.
 */
export function undoImport(ledger: Ledger, batchId: string, events: Row[]): { reverted: number; kept: number } {
  const db = ledger.db;
  const row = (id: string) => q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
  // A row the user edited, or reconciled, is theirs to keep. A starting balance is always "reconciled", so not that one.
  const byPerson = (t: Row | undefined) => !!t && (!!t.user_touched || (t.cleared === "reconciled" && !t.is_starting_balance));
  const kept = new Set<string>();
  const touched = new Set<string>();
  const accounts = new Set<string>();
  const openings: string[] = [];
  const ties: { u: Row; after: Row }[] = [];
  const partners = new Map<string, string[]>();
  // Transfer links and questions this import took apart.
  const apart: { a: string; b: string; suggestionId?: string }[] = [];
  const left = new Map<string, Left>();
  let reverted = 0;

  /** Put back what this import wrote, column by column, where it is still there. */
  const revert = (u: Row, after: Row) => {
    const pk: string = u.pk ?? "id";
    const cur = q.get(db, `SELECT * FROM ${u.table} WHERE ${pk} = ?`, u.id);
    if (!cur) return;
    const patch: Row = {};
    for (const [c, v] of Object.entries(u.before as Row)) if (c in after && c !== "version" && c !== "updated_at" && same(cur[c], after[c])) patch[c] = v;
    const cols = Object.keys(patch);
    if (!cols.length) return;
    if (u.table === "transactions") ledger.updateRow("transactions", u.id, patch, "transaction.import_undone");
    else q.run(db, `UPDATE ${u.table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE ${pk} = ?`, ...cols.map((c) => patch[c]), u.id);
    reverted++;
  };

  for (const e of events) {
    const data = e.data ? JSON.parse(e.data) : null;
    const u = data?.undo;
    if (!u) continue;
    // Order matches are put back afterwards, with checks (restoreReleased).
    if (u.table === "retail_charges" || u.table === "retail_charge_items") continue;
    if (u.table === "transactions") touched.add(u.id);
    if (u.table === "imported_records") {
      const now = q.get(db, "SELECT transaction_id FROM imported_records WHERE id = ?", u.id)?.transaction_id;
      for (const id of [now, u.before?.transaction_id]) if (id) touched.add(id as string);
    }
    if (u.table === "match_suggestions" && u.op === "insert" && u.row?.kind === "transfer") {
      const { transaction_id: a, other_transaction_id: b } = u.row;
      partners.set(a, [...(partners.get(a) ?? []), b]);
      partners.set(b, [...(partners.get(b) ?? []), a]);
    }
    // Put back at the end, as pairs: one side may be kept as the person's while the other is reverted.
    const question = e.type === "suggestion.superseded" ? q.get(db, "SELECT kind, transaction_id AS a, other_transaction_id AS b FROM match_suggestions WHERE id = ?", u.id) : undefined;
    if (e.type === "transfer.unlinked" || e.type === "transfer.state_reset" || question?.kind === "transfer") {
      // Newest first, so the first one seen is how the row was left.
      if (u.table === "transactions" && data.after?.transfer_state && !left.has(u.id)) left.set(u.id, { state: data.after.transfer_state, seq: Number(e.seq) });
      if (e.type === "transfer.unlinked" && u.before?.transfer_peer_id) apart.push({ a: u.id, b: u.before.transfer_peer_id });
      if (question) apart.push({ a: question.a as string, b: question.b as string, suggestionId: u.id });
      continue;
    }
    // Bringing a row back is settled below, like a row the import created.
    if (e.type === "transaction.reimported" || e.type === "record.reimported") continue;
    // Payees are harmless to keep and may be referenced, and one the import showed again stays shown.
    if (u.table === "payees") continue;

    if (u.op === "insert") {
      // Rows and their records are settled below; a suggestion that loses a row is closed there.
      if (u.table === "transactions") {
        if (row(u.id)?.is_starting_balance) openings.push(u.id);
      } else if (u.table === "proposals") q.run(db, "DELETE FROM proposals WHERE id = ? AND status = 'open'", u.id); // a Keep separate outlives the import
      else if (u.table !== "imported_records" && u.table !== "match_suggestions") {
        q.run(db, `DELETE FROM ${u.table} WHERE ${u.pk ?? "id"} = ?`, u.id);
        reverted++;
      }
    } else if (u.op === "update") {
      const t = u.table === "transactions" ? row(u.id) : undefined;
      if (byPerson(t) && t!.cleared === "reconciled") {
        // The row stays as it was reconciled, but a question this import raised on it goes with the import.
        kept.add(u.id);
        const { bank_conflict, needs_review } = (data.after ?? {}) as Row;
        revert(u, { ...(bank_conflict !== undefined && { bank_conflict }), ...(needs_review !== undefined && { needs_review }) });
      } else if (t?.user_touched) kept.add(u.id);
      else if (TIES.has(e.type)) ties.push({ u, after: data.after ?? {} });
      else revert(u, data.after ?? {});
    } else if (u.op === "delete") {
      const cols = Object.keys(u.row);
      q.run(db, `INSERT INTO ${u.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => u.row[c]));
      reverted++;
    }
  }
  for (const r of q.all(db, "SELECT DISTINCT transaction_id AS id FROM imported_records WHERE batch_id = ? AND transaction_id IS NOT NULL", batchId)) touched.add(r.id);

  // Marked before the rows are settled and the starting balances put right, which look at what has been undone.
  q.run(db, "UPDATE import_batches SET undone = 1 WHERE id = ?", batchId);
  restoreBankBalances(db, batchId);

  const hidden: string[] = [];
  const goneRecords = (id: string) =>
    q.run(
      db,
      `UPDATE imported_records SET gone = 1 WHERE transaction_id = ? AND source NOT LIKE 'history:%'
         AND batch_id IN (SELECT id FROM import_batches WHERE undone = 1)`,
      id,
    );
  for (const id of touched) {
    const t = row(id);
    if (!t) continue;
    accounts.add(t.account_id as string);
    if (t.is_starting_balance) continue;
    const reported = !!q.get(
      db,
      `SELECT 1 FROM imported_records r JOIN import_batches b ON b.id = r.batch_id
        WHERE r.transaction_id = ? AND r.gone = 0 AND b.undone = 0 AND r.source NOT LIKE 'history:%'`,
      id,
    );
    if (byPerson(t)) kept.add(id);
    if (reported) {
      if (t.deleted) ledger.updateRow("transactions", id, { deleted: 0 }, "transaction.import_undone");
      goneRecords(id);
    // A row an imported history added stays: only the bank's records go.
    } else if (t.manual || heldByHistory(db, id)) goneRecords(id);
    else if (!byPerson(t)) {
      // Only a row a bank or a file reported can go: one with no such record isn't this undo's to judge.
      if (!q.get(db, "SELECT 1 FROM imported_records WHERE transaction_id = ? AND source NOT LIKE 'history:%'", id)) continue;
      goneRecords(id);
      if (!t.deleted) hidden.push(id);
    }
  }
  // Undoing a history keeps a transfer's two sides together, so a side nothing else holds goes when the other one does.
  for (const id of [...hidden]) {
    const t = row(row(id)!.transfer_peer_id as string);
    if (!t || t.deleted || t.manual || byPerson(t) || hidden.includes(t.id) || heldByHistory(db, t.id)) continue;
    if (q.get(db, "SELECT 1 FROM imported_records r JOIN import_batches b ON b.id = r.batch_id WHERE r.transaction_id = ? AND r.gone = 0 AND b.undone = 0", t.id)) continue;
    accounts.add(t.account_id as string);
    goneRecords(t.id);
    hidden.push(t.id);
  }
  for (const id of openings) if (!row(id)!.deleted) hidden.push(id);
  for (const id of touched) keepPosted(ledger, id);

  const going = new Set(hidden);
  for (const { u, after } of ties) {
    let rows: string[];
    if (u.table === "match_suggestions") {
      const s = q.get(db, "SELECT transaction_id AS a, other_transaction_id AS b FROM match_suggestions WHERE id = ?", u.id);
      rows = s ? [s.a as string, s.b as string] : [];
    } else rows = [u.id, ...(after.transfer_peer_id ? [after.transfer_peer_id as string] : (partners.get(u.id) ?? []))];
    if (rows.some((id) => going.has(id))) revert(u, after);
  }
  for (const id of hidden) {
    ledger.updateRow("transactions", id, { deleted: 1 }, "transaction.import_undone");
    reverted++;
    // Another app's note on a row this takes away would call it already imported, and it would never come back.
    q.run(db, "DELETE FROM imported_records WHERE transaction_id = ? AND source LIKE 'history:%'", id);
  }
  ledger.appendEvent("batch.undone", "import_batches", batchId, { reverted, kept: kept.size });
  // Links made after the import (by the user, or by a later sync) aren't in this batch's events.
  for (const id of hidden) {
    retireLinks(ledger, id);
    releaseTransaction(ledger, id);
  }
  for (const a of accounts) recomputeStartingBalance(ledger, a);
  restoreReleased(ledger, [...events].reverse());
  // Amounts are what they were: a pair made since this import may not add up now. The ones it took apart go back whole.
  for (const id of touched) amountChanged(ledger, id);
  for (const p of apart) restorePair(ledger, p.a, p.b, left, p.suggestionId);
  return { reverted, kept: kept.size };
}

/**
 * A bank or file record that is still standing may say a row posted although what was put back says pending: a feed's
 * posted copy that changed nothing when it joined wrote no event, and no later sync would post the row. A pending copy
 * that arrived after it does stand: a lagging feed turned the row pending, and it stays so.
 */
function keepPosted(ledger: Ledger, id: string) {
  const db = ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
  if (!t || t.deleted || !t.pending) return;
  const r = q.get(
    db,
    `SELECT date, amount, description FROM imported_records r WHERE r.transaction_id = ? AND r.pending = 0 AND r.gone = 0
       AND r.source NOT LIKE 'history:%' AND ${notUndone("r")}
       AND NOT EXISTS (SELECT 1 FROM imported_records p WHERE p.transaction_id = r.transaction_id AND p.pending = 1 AND p.gone = 0
         AND p.source NOT LIKE 'history:%' AND ${notUndone("p")} AND p.rowid > r.rowid)
     ORDER BY r.last_seen_at DESC, r.date DESC LIMIT 1`,
    id,
  );
  if (!r) return;
  const patch: Row = { pending: 0, date: r.date, amount: r.amount };
  if (t.cleared === "uncleared") patch.cleared = "cleared";
  if (r.description !== t.bank_description) {
    patch.bank_description = r.description;
    patch.transfer_like = readsLikeTransfer(r.description as string, r.amount as number, ledger.getAccount(t.account_id as string)!.type) ? 1 : 0;
  }
  // As a sync does when the amount leaves a split behind.
  const splits = q.all(db, "SELECT amount FROM splits WHERE transaction_id = ?", id);
  if (splits.length && splits.reduce((s, x) => s + (x.amount as number), 0) !== r.amount) Object.assign(patch, { needs_review: "split_mismatch", approved: 0 });
  ledger.updateRow("transactions", id, patch, "transaction.import_undone");
}
