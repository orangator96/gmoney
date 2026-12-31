import { restoreBankBalances } from "./bank-balances.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { deletedByPerson } from "./delete.ts";
import { heldByHistory, changeStands } from "./row-holds.ts";
import { notUndone } from "./history-records.ts";
import { payeeNameFromDescription, readsLikeTransfer } from "./payee.ts";
import { releaseTransaction, restoreReleased } from "./retail-settle.ts";
import { recomputeStartingBalance } from "./starting-balance.ts";
import { amountChanged, restorePair, resting, retireLinks, type Left } from "./transfers.ts";

/** Changes that tie two rows together. They are taken back only when one of the two goes. */
const TIES = new Set(["transaction.transfer_set", "transfer.suggested", "suggestion.auto_accepted"]);

/**
 * Written for the import that said again what an undone one told a row (its data names that change's event), so undoing it
 * takes the change back. Not a change of its own.
 */
const KEPT = "transaction.bank_update_kept";

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/**
 * Undo a bank or file import. A row exists while an import that hasn't been undone reports it, or a person edited it.
 * Undoing hides a row and keeps its identity (its records, marked gone), so importing it again brings back the same
 * row (importer.ts). `events` are the batch's, newest first; changes handed on to it are taken back with its own.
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
  // Suggestions the import closed and this undo opens again.
  const reopened = new Set<string>();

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

  const changes = events
    .map((e) => (e.type === KEPT ? q.get(db, "SELECT * FROM events WHERE seq = ?", JSON.parse(e.data as string).seq)! : e))
    .sort((a, b) => Number(b.seq) - Number(a.seq));

  for (const e of changes) {
    const data = e.data ? JSON.parse(e.data) : null;
    const u = data?.undo;
    if (!u) continue;
    // The id a bank now calls a row by stays: it isn't what the import brought, and the old one may be taken since.
    if (e.type === "record.reissued") continue;
    // Order matches are put back afterwards, with checks (restoreReleased).
    if (u.table === "retail_charges" || u.table === "retail_charge_items") continue;
    if (u.table === "transactions") touched.add(u.id);
    if (u.table === "proposals" && u.op === "update") reopened.add(u.id);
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
      let heir: string | undefined;
      if (byPerson(t) && t!.cleared === "reconciled") {
        // The row stays as it was reconciled, but a question this import raised on it goes with the import.
        kept.add(u.id);
        const { bank_conflict, needs_review } = (data.after ?? {}) as Row;
        revert(u, { ...(bank_conflict !== undefined && { bank_conflict }), ...(needs_review !== undefined && { needs_review }) });
      } else if (e.type === "transaction.restored" && (heir = restoredAgain(db, u.id, batchId, Number(e.seq))))
        // Another import has reported the row since it came back: it stays, on that import's word.
        ledger.appendEvent(KEPT, "transactions", u.id, { seq: e.seq }, { batchId: heir });
      else if (t?.user_touched) kept.add(u.id);
      else if (e.type === "transaction.bank_updated" && t && !t.deleted && !t.pending && (heir = saidAgain(db, t, batchId, Number(e.seq))))
        ledger.appendEvent(KEPT, "transactions", u.id, { seq: e.seq }, { batchId: heir });
      else if (TIES.has(e.type)) ties.push({ u, after: data.after ?? {} });
      else revert(u, data.after ?? {});
    } else if (u.op === "delete") {
      const cols = Object.keys(u.row);
      q.run(db, `INSERT INTO ${u.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => u.row[c]));
      reverted++;
    }
  }
  for (const r of q.all(db, "SELECT DISTINCT transaction_id AS id FROM imported_records WHERE batch_id = ? AND transaction_id IS NOT NULL", batchId)) touched.add(r.id);

  // Rows the person had deleted that this import brought back, and nobody has changed since: they go again.
  const broughtBack = new Set(
    changes
      .filter((e) => e.type === "transaction.restored" && q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND type = 'transaction.deleted' AND seq < ?", e.entity_id, e.seq) && !restoredAgain(db, e.entity_id as string, batchId, Number(e.seq)) && !changeStands(db, e.entity_id as string, Number(e.seq)))
      .map((e) => e.entity_id as string),
  );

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
    // A deleted row stays deleted, whatever else reports it.
    if (broughtBack.has(id) || (t.deleted && deletedByPerson(db, id))) {
      goneRecords(id);
      if (!t.deleted) hidden.push(id);
      continue;
    }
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

  const going = new Set([...hidden, ...broughtBack]);
  for (const id of touched) if (!going.has(id)) restoreText(ledger, id);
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
  // A deleted row this import brought back is hidden again by now: what was made on it since goes too.
  for (const id of broughtBack) {
    retireLinks(ledger, id);
    releaseTransaction(ledger, id);
    const t = row(id);
    if (t?.transfer_state === "suggested") ledger.updateRow("transactions", id, resting(db, t), "transfer.state_reset");
  }
  for (const a of accounts) recomputeStartingBalance(ledger, a);
  restoreReleased(ledger, [...events].reverse());
  // Amounts are what they were: a pair made since this import may not add up now. The ones it took apart go back whole.
  for (const id of touched) amountChanged(ledger, id);
  for (const p of apart) restorePair(ledger, p.a, p.b, left, p.suggestionId);
  // A question that couldn't be asked again leaves no side marked as asked about.
  for (const id of new Set(apart.flatMap((p) => [p.a, p.b]))) {
    const t = row(id);
    if (!t || t.deleted || t.transfer_state !== "suggested") continue;
    if (q.get(db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND ? IN (transaction_id, other_transaction_id)", id)) continue;
    ledger.updateRow("transactions", id, resting(db, t), "transfer.state_reset");
  }
  // A row approved since, kept or changed may not take the suggestion again: it stays closed.
  for (const id of reopened) {
    const p = q.get(db, "SELECT * FROM proposals WHERE id = ? AND status = 'open' AND kind = 'category' AND origin_kind != 'order'", id);
    const t = p && row(p.transaction_id as string);
    if (!t || t.deleted || (!t.approved && t.category_source === "model" && t.category_id === p!.category_id)) continue;
    ledger.updateRow("proposals", id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "guess" } });
  }
  return { reverted, kept: kept.size };
}

/**
 * A row that stays may show text only an undone import said: it takes a standing record's, a posted one before a
 * pending one. A payee named from the old text follows it, unless the row is the person's.
 */
function restoreText(ledger: Ledger, id: string) {
  const db = ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
  if (!t || t.deleted || t.is_starting_balance || !t.bank_description) return;
  const standing = q.all(
    db,
    `SELECT description FROM imported_records WHERE transaction_id = ? AND gone = 0 AND source NOT LIKE 'history:%'
       ORDER BY pending, first_seen_at DESC, rowid DESC`,
    id,
  );
  const text = standing[0]?.description as string | undefined;
  if (!text || standing.some((r) => r.description === t.bank_description)) return;
  const type = q.get(db, "SELECT type FROM accounts WHERE id = ?", t.account_id)?.type as string | undefined;
  const patch: Row = { bank_description: text, transfer_like: readsLikeTransfer(text, t.amount as number, type) ? 1 : 0 };
  const payee = t.payee_id ? q.get(db, "SELECT name FROM payees WHERE id = ?", t.payee_id)?.name : null;
  if (!t.user_touched && !t.approved && !heldByHistory(db, id) && payee?.toUpperCase() === payeeNameFromDescription(t.bank_description).toUpperCase())
    patch.payee_id = ledger.ensurePayee(payeeNameFromDescription(text));
  ledger.updateRow("transactions", id, patch, "transaction.import_undone");
}

/** Another standing bank or file import that has reported a brought-back row since (its event `seq`). */
function restoredAgain(db: Db, id: string, batchId: string, seq: number): string | undefined {
  return q.get(
    db,
    `SELECT b.id FROM imported_records r
       JOIN events e ON e.entity = 'imported_records' AND e.entity_id = r.id AND e.seq > ?
       JOIN import_batches b ON b.id = e.batch_id AND b.id != ? AND b.undone = 0 AND b.source NOT LIKE 'history:%'
      WHERE r.transaction_id = ? AND r.gone = 0 AND r.source NOT LIKE 'history:%'
      ORDER BY e.seq DESC LIMIT 1`,
    seq, batchId, id,
  )?.id as string | undefined;
}

/**
 * The import that has said again since what this one (its event `seq`) told a row: a standing bank or file import whose
 * record is posted, with the row's date and amount. A copy that says what a row already says changes nothing on it, so
 * its own import has no event to keep the row by, and putting back what was there before would leave a row no later sync
 * posts. A person's event on the record doesn't count. An import with its own record of it goes first: one that only
 * touched another import's record loses it when that import is undone. What a record says is read from the last
 * standing import's event on it, not from the record: putting this import's record back may have hidden a later
 * import's word that repeats it. An event without those facts (a new record, a claim) leaves the record's own.
 */
function saidAgain(db: Db, t: Row, batchId: string, seq: number): string | undefined {
  return q.get(
    db,
    `WITH said AS (
       SELECT r.id AS record, b.id AS batch, r.batch_id = b.id AS own, e.seq,
              COALESCE(json_extract(e.data, '$.after.date'), r.date) AS date,
              COALESCE(json_extract(e.data, '$.after.amount'), r.amount) AS amount,
              COALESCE(json_extract(e.data, '$.after.pending'), r.pending) AS pending,
              ROW_NUMBER() OVER (PARTITION BY r.id ORDER BY e.seq DESC) AS nth
         FROM imported_records r
         JOIN events e ON e.entity = 'imported_records' AND e.entity_id = r.id AND e.seq > ?
         JOIN import_batches b ON b.id = e.batch_id AND b.id != ? AND b.undone = 0 AND b.source NOT LIKE 'history:%'
        WHERE r.transaction_id = ? AND r.gone = 0 AND r.batch_id != ? AND r.source NOT LIKE 'history:%' AND ${notUndone("r")})
     SELECT s.batch AS id FROM said s JOIN said last ON last.record = s.record AND last.nth = 1
      WHERE last.pending = 0 AND last.date = ? AND last.amount = ?
      ORDER BY s.own DESC, s.seq DESC LIMIT 1`,
    seq, batchId, t.id, batchId, t.date, t.amount,
  )?.id as string | undefined;
}
