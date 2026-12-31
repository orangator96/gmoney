import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { parseActor } from "./users.ts";
import { hasHistoryRecord, notUndone } from "./history-records.ts";
import { deleteRefusal, heldByHistory, MERGE_MOVES } from "./row-holds.ts";
import { accountAt } from "./as-of.ts";
import { checkRedoneMoves, checkUndoCarried, stillFundedCheck } from "./budget-undo.ts";
import { CommandError, FIX_KINDS, UndoConflictError } from "./types.ts";

/**
 * Undo and redo, server side. A user action is every event that carries one `events.action_id` (the ledger writes
 * it, see `Ledger.execute`). `undoAction` reverses an action's recorded changes, newest first, as a new action of
 * its own; redo is undoing that action. The stack of what to undo next lives in the browser tab, not here.
 *
 * Event-log readers that treat an event as a lasting fact ("the user named this payee", "declined as a transfer")
 * must not read the original event alone: once the action is undone the fact no longer holds. Use `eventStands`.
 * A new reader of that kind must do the same.
 */

const MAX_EVENTS = 100_000;

/** Whether the action holds at least one change `undoAction` can reverse (payees are never removed, so they don't count). */
export function hasReversible(db: Db, actionId: string): boolean {
  return !!q.get(
    db,
    `SELECT 1 AS x FROM events WHERE action_id = ? AND json_extract(data, '$.undo.op') IS NOT NULL
       AND NOT (json_extract(data, '$.undo.op') = 'insert' AND json_extract(data, '$.undo.table') = 'payees') LIMIT 1`,
    actionId,
  );
}

/** Whether an action was undone (a redo undoes the undo, it doesn't clear this). */
export function isActionUndone(db: Db, actionId: string): boolean {
  return !!q.get(db, "SELECT 1 AS x FROM events WHERE type = 'action.undone' AND entity_id = ? LIMIT 1", actionId);
}

/**
 * Whether an event of this type still stands for the entity: the latest of the event and the undo / redo of it
 * (`undo.applied` with `of` = that type) is the event itself or a redo.
 */
export function eventStands(db: Db, entityId: string, type: string): boolean {
  const e = q.get(
    db,
    `SELECT type, data FROM events
      WHERE entity_id = ? AND (type = ? OR (type = 'undo.applied' AND json_extract(data, '$.of') = ?))
      ORDER BY seq DESC LIMIT 1`,
    entityId,
    type,
    type,
  );
  if (!e) return false;
  return e.type === type || !!JSON.parse(e.data as string).redo;
}

/**
 * An entity's events of these types that still stand (not undone, or redone), oldest first. Unlike `eventStands` it
 * answers for each event, so a chain of them can be followed.
 */
export function standingEvents(db: Db, entityId: string, types: string[]): Row[] {
  const undos = new Map<number, number[]>();
  for (const u of q.all(db, "SELECT seq, json_extract(data, '$.undoes') AS undoes FROM events WHERE entity_id = ? AND type = 'undo.applied'", entityId)) {
    undos.set(u.undoes, [...(undos.get(u.undoes) ?? []), u.seq]);
  }
  // An event stands unless an undo of it stands; a redo is the undo of that undo.
  const stands = (seq: number): boolean => !(undos.get(seq) ?? []).some(stands);
  return q
    .all(db, `SELECT seq, type, data, action_id FROM events WHERE entity_id = ? AND type IN (${types.map(() => "?").join(", ")}) ORDER BY seq`, entityId, ...types)
    .filter((e) => stands(e.seq));
}

/** Named by the user, here or in the app their history was imported from. */
export function payeeChosenByUser(ledger: Ledger, id: string): boolean {
  return payeeSetByUser(ledger, id) || hasHistoryRecord(ledger.db, id);
}

/**
 * Whether a row's payee is one gmoney put there from a learned rename: not one a person typed, merged or put back.
 */
export function payeeWasLearned(ledger: Ledger, id: string): boolean {
  const types = ["transaction.imported", "transaction.reimported", "transaction.payee_set", "transaction.reguessed", "transaction.bank_updated", "transaction.payee_restored", "transaction.payee_merged"];
  let by: unknown;
  for (const e of standingEvents(ledger.db, id, types)) {
    const data = e.data ? JSON.parse(e.data) : {};
    if (e.type === "transaction.imported" ? data.payee_id : data.after?.payee_id) by = data.payee_by;
  }
  return by === "alias" || by === "learned";
}

/**
 * Whether a re-guess's new payee has already gone back to the earlier one, on a row still waiting that only gmoney's own
 * re-guesses have written since (a learned name that no longer reaches it).
 */
function nameTakenBack(db: Db, seq: number, cur: Row, after: Row, before: Row): boolean {
  if (!("payee_id" in after) || cur.approved || cur.deleted || cur.payee_id === after.payee_id || cur.payee_id !== before.payee_id) return false;
  return !q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND seq > ? AND (type != 'transaction.reguessed' OR actor IS NOT 'system') LIMIT 1", cur.id, seq);
}

/** Whether the user named this row's payee themselves (a `transaction.payee_set` in its history, not undone since). */
export function payeeSetByUser(ledger: Ledger, id: string): boolean {
  return eventStands(ledger.db, id, "transaction.payee_set");
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
const IGNORED_ON_INSERT = new Set(["version", "updated_at", "api_key_enc"]);

function isConstraint(e: unknown) {
  return e instanceof Error && /constraint/i.test(e.message);
}

/**
 * Reverse everything an action did. Every reversible event is checked as it comes up, newest first, so a later
 * event of the same action has already been reversed: a change is a newer one only when something outside the
 * action wrote it. All or nothing: any difference and nothing is written (the ledger transaction rolls back), with
 * the transactions that changed in the error. Returns how many writes were reversed.
 *
 * In a shared household only the person who made a change can undo it (`not_yours`); their API tokens count as them.
 * Events from before sign-in ("user") and a caller with no sign-in are open to anyone.
 */
export function undoAction(ledger: Ledger, actionId: string): { undone: number; movedAccounts: string[] } {
  const db = ledger.db;
  const count = (q.get(db, "SELECT COUNT(*) AS n FROM events WHERE action_id = ?", actionId) as Row).n as number;
  if (count === 0) throw new CommandError("Nothing was recorded for that action", "not_found");
  if (count > MAX_EVENTS) throw new CommandError("That action is too large to undo");
  const me = parseActor(ledger.actor).userId;
  const actors = q.all(db, "SELECT DISTINCT actor FROM events WHERE action_id = ?", actionId).map((r) => parseActor(r.actor as string | null).userId);
  if (me && actors.some((id) => id && id !== me)) throw new CommandError("Only the person who made this change can undo it.", "not_yours");
  if (isActionUndone(db, actionId)) throw new CommandError("This was already undone", "already_undone");

  const events = q.all(db, "SELECT seq, type, data FROM events WHERE action_id = ? ORDER BY seq DESC", actionId).map((e) => ({ seq: e.seq as number, type: e.type as string, data: e.data ? JSON.parse(e.data as string) : null }));
  // Rows the action itself deleted or merged away: their other events in it aren't "a row deleted since".
  const deletedHere = new Set<string>();
  for (const e of events) {
    // A redo reverses an undo, which brought the row back: there the deleted side is what it was before.
    const u = e.data?.undo;
    if (u?.table === "transactions" && u.op === "update" && (e.data.after?.deleted === 1 || u.before?.deleted === 1)) deletedHere.add(u.id);
  }

  checkRedo(db, events);
  const checkFilledAgain = checkRedoneMoves(ledger, events);
  checkUndoCarried(ledger, actionId, events, standingEvents);
  const checkStillFunded = stillFundedCheck(ledger, actionId, events);
  const moves = events.filter((e) => e.type === "transaction.moved");
  if (moves.length) checkUndoMove(db, actionId, moves);

  const changed = new Set<string>();
  let undone = 0;
  let reversible = 0;
  releaseFixes(ledger, events);
  for (const e of events) {
    const u = e.data?.undo;
    if (!u || !u.table) continue;
    if (u.op === "insert" && u.table === "payees") continue; // harmless to keep, and may be referenced
    reversible++;
    const pk: string = u.pk ?? "id";
    const meta = { undoes: e.seq, of: e.type === "undo.applied" ? e.data.of : e.type, redo: e.type === "undo.applied" ? !e.data.redo : false };
    const cur = q.get(db, `SELECT * FROM ${u.table} WHERE ${pk} = ?`, u.id);
    const flag = () => changed.add(changedId(u, cur));

    // An alias write from before split_at existed doesn't say what it left there: a split since then is a change.
    const written: Row = (u.op === "insert" ? u.row : e.data.after) ?? {};
    if (u.table === "payee_aliases" && u.op !== "delete" && cur?.split_at && !("split_at" in written)) flag();
    else if (u.op === "update") {
      const after: Row = e.data.after ?? {};
      // gmoney has since taken this row's name back off itself, and may have redone its guess: what the action held
      // before still goes back, so a suggestion it superseded matches the row when it reopens.
      const takenBack = e.type === "transaction.reguessed" && !!cur && nameTakenBack(db, e.seq, cur, after, u.before ?? {});
      if (!cur) flag();
      // (A category or payee merge also moves rows that were already deleted; those can be put back.)
      else if (u.table === "transactions" && cur.deleted && !deletedHere.has(u.id) && !MERGE_MOVES.has(e.type === "undo.applied" ? e.data.of : e.type)) flag();
      else if (!takenBack && Object.keys(after).some((c) => !same(cur[c], after[c]))) flag();
      else if (Object.keys(u.before ?? {}).length || u.table === "transactions" || u.table === "accounts") {
        try {
          ledger.updateRow(u.table, u.id, u.before ?? {}, "undo.applied", { extra: meta, pk });
          undone++;
        } catch (err) {
          if (!isConstraint(err)) throw err;
          flag(); // something else took the old value since (a payee's name)
        }
      }
    } else if (u.op === "insert") {
      const row: Row = u.row ?? {};
      // A row that was already deleted when it was put back (by undoing an account's deletion) may stay deleted.
      if (!cur || (u.table === "transactions" && cur.deleted && !row.deleted) || Object.keys(row).some((c) => !IGNORED_ON_INSERT.has(c) && !same(cur[c], row[c]))) flag();
      else {
        try {
          ledger.deleteRow(u.table, u.id, "undo.applied", { extra: meta, pk });
          undone++;
        } catch (err) {
          if (!isConstraint(err)) throw err;
          flag(); // something outside the action refers to it now
        }
      }
    } else if (u.op === "delete") {
      if (cur) flag();
      else {
        try {
          ledger.insertRow(u.table, u.row, "undo.applied", meta, { pk });
          undone++;
        } catch (err) {
          if (!isConstraint(err)) throw err;
          flag();
        }
      }
    }
  }
  keepOneCategorySet(ledger, events);
  for (const id of strandedRows(db, events)) changed.add(id);
  if (changed.size) throw new UndoConflictError([...changed]);
  if (reversible === 0) throw new CommandError("Nothing to undo");
  checkTransfers(db, events);
  checkSplits(db, events);
  checkApproved(db, actionId, ledger.actionId, events);
  checkDeletes(db, events);
  checkRelocked(db, actionId, ledger.actionId, events);
  checkReconciled(ledger);
  checkRecords(db, events);
  checkStillFunded();
  checkFilledAgain();
  ledger.appendEvent("action.undone", "action", actionId, { events: undone });
  // The caller works their starting balances out again, in this same action.
  return { undone, movedAccounts: [...new Set(moves.flatMap((e) => [e.data.from as string, e.data.to as string]))] };
}

/**
 * A fix an assistant suggested (fixes.ts) points at its rows, and must not stop the person undoing what added one: it goes
 * with the row, in this action, so a redo brings both back. An applied one stays and so refuses the undo: taking back the
 * row that was kept would leave neither copy.
 */
function releaseFixes(ledger: Ledger, events: { data: any }[]) {
  for (const e of events) {
    const u = e.data?.undo;
    if (u?.table !== "transactions" || u.op !== "insert") continue;
    const kinds = JSON.stringify([...FIX_KINDS, "change"]);
    const fixes = q.all(ledger.db, "SELECT id FROM proposals WHERE kind IN (SELECT value FROM json_each(?)) AND status != 'accepted' AND (transaction_id = ? OR other_transaction_id = ?)", kinds, u.id, u.id);
    for (const p of fixes) ledger.deleteRow("proposals", p.id as string, "proposal.released");
  }
}

/**
 * Only one set of category changes is open per household (category-changes.ts). One an undo reopens takes the place of
 * any suggested since, which was made against what the undo takes back; a redo brings that one back.
 */
function keepOneCategorySet(ledger: Ledger, events: { data: any }[]) {
  const reopened = events
    .map((e) => e.data?.undo)
    .filter((u) => u?.table === "proposals" && u.op === "update" && u.before?.status === "open")
    .map((u) => u.id as string);
  const back = reopened.find((id) => q.get(ledger.db, "SELECT 1 FROM proposals WHERE id = ? AND kind = 'categories' AND status = 'open'", id));
  if (!back) return;
  for (const p of q.all(ledger.db, "SELECT id FROM proposals WHERE kind = 'categories' AND status = 'open' AND id != ?", back)) {
    ledger.updateRow("proposals", p.id as string, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "newer" } });
  }
}

const cantUndo = (message: string) => new CommandError(message, "cant_undo");

/**
 * Undoing an undo is a redo, which replays a change without the checks its command made. A move is never redone, and
 * nothing is redone on a row that has moved to another account since the change was first made.
 */
function checkRedo(db: Db, events: { type: string; data: any }[]) {
  const redone = events.filter((e) => e.type === "undo.applied" && !e.data.redo);
  if (redone.some((e) => e.data.of === "transaction.moved")) throw cantUndo("A move can't be redone. Move them again instead.");
  for (const e of redone) {
    if (e.data.undo?.table !== "transactions") continue;
    // Back through any chain of undos to the change the user made.
    let seq = e.data.undoes as number;
    for (let i = 0; i < 1000; i++) {
      const was = q.get(db, "SELECT type, data FROM events WHERE seq = ?", seq);
      if (was?.type !== "undo.applied") break;
      seq = JSON.parse(was.data as string).undoes;
    }
    const now = q.get(db, "SELECT account_id FROM transactions WHERE id = ?", e.data.undo.id)?.account_id;
    if (now && accountAt(db, e.data.undo.id, seq) !== now) throw cantUndo("This can't be redone: the transaction has moved to another account since.");
  }
}

/** What has to still be true for a move to be taken back. Checked before anything is written. */
function checkUndoMove(db: Db, actionId: string, moves: { seq: number; data: any }[]) {
  const first = Math.min(...moves.map((e) => e.seq));
  const records = q.all(
    db,
    `SELECT entity_id AS id, json_extract(data, '$.undo.before.source') AS source, json_extract(data, '$.undo.before.account_id') AS account,
            json_extract(data, '$.undo.before.fingerprint') AS fingerprint
       FROM events WHERE action_id = ? AND type = 'record.moved'`,
    actionId,
  );
  const moved = new Set(records.map((r) => r.id as string));
  const batchUndone = (batch: unknown) => !!batch && !!q.get(db, "SELECT 1 FROM events WHERE type = 'batch.undone' AND entity_id = ? AND seq > ? LIMIT 1", batch, first);

  for (const e of moves) {
    const { from, to } = e.data;
    const id: string = e.data.undo.id;
    const row = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
    const old = q.get(db, "SELECT * FROM accounts WHERE id = ?", from);
    if (!old) throw cantUndo("The account it came from has been deleted.");
    if (old.closed) throw cantUndo(`${old.name} is closed now.`);
    // On budget or tracking, as it was at the move: the first change since says what that was.
    const then = q.get(
      db,
      `SELECT json_extract(data, '$.undo.before.on_budget') AS b FROM events WHERE entity_id = ? AND seq > ? AND json_type(data, '$.undo.before.on_budget') IS NOT NULL ORDER BY seq LIMIT 1`,
      from,
      e.seq,
    );
    if (then && !!then.b !== !!old.on_budget) throw cantUndo(`${old.name} has changed between on budget and tracking only.`);
    if (!row) continue; // the field checks report it
    if (row.cleared === "reconciled") throw cantUndo("A moved transaction has been reconciled since.");
    // A merge that was taken back since is no merge.
    const merges = q.all(db, "SELECT seq, entity_id FROM events WHERE type = 'transaction.merged' AND seq > ? AND json_extract(data, '$.into') = ?", e.seq, id);
    const got =
      q.all(db, "SELECT id FROM imported_records WHERE transaction_id = ?", id).some((r) => !moved.has(r.id as string)) ||
      merges.some((m) => standingEvents(db, m.entity_id, ["transaction.merged"]).some((s) => s.seq === m.seq));
    if (got) throw cantUndo("A moved transaction has been matched or merged since.");
    if (batchUndone(row.created_batch_id)) throw cantUndo("The import that brought a moved transaction has been undone.");
    for (const acct of [from, to]) {
      const opened = q.get(db, "SELECT 1 FROM events WHERE type = 'transaction.starting_balance' AND seq > ? AND json_extract(data, '$.accountId') = ? LIMIT 1", first, acct);
      if (opened) throw cantUndo("A starting balance has been worked out since.");
    }
  }

  for (const r of records) {
    const now = q.get(db, "SELECT external_id, batch_id FROM imported_records WHERE id = ?", r.id);
    if (!now) continue;
    if (batchUndone(now.batch_id)) throw cantUndo("The import that brought a moved transaction has been undone.");
    // The old account has been given the same row since: by id, or looking the same (undone ones count too).
    const taken = q
      .all(
        db,
        "SELECT id FROM imported_records WHERE id != ? AND ((source = ? AND external_id = ?) OR (account_id = ? AND fingerprint = ?))",
        r.id,
        r.source,
        now.external_id,
        r.account,
        r.fingerprint,
      )
      .some((other) => !moved.has(other.id as string) && !!q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND seq > ? LIMIT 1", other.id, first));
    if (taken) throw cantUndo("The account it came from has this transaction again.");
  }
}

/**
 * A reversal must not leave a record on a row of another account: the row may have moved since the record was split off
 * it or merged into it, and the old account would lose what its bank reports.
 */
function checkRecords(db: Db, events: { data: any }[]) {
  const ids = new Set<string>();
  for (const { data } of events) {
    const u = data?.undo;
    if (u?.table === "transactions") ids.add(u.id);
    if (u?.table === "imported_records") {
      // The row the record is on now too: a move's own change to a record doesn't name it, and it may be on another since.
      const now = q.get(db, "SELECT transaction_id FROM imported_records WHERE id = ?", u.id)?.transaction_id;
      for (const id of [now, u.before?.transaction_id, u.row?.transaction_id, data.after?.transaction_id]) if (id) ids.add(id as string);
    }
  }
  for (const id of ids) {
    const apart = q.get(db, "SELECT 1 FROM imported_records r JOIN transactions t ON t.id = r.transaction_id WHERE t.id = ? AND r.account_id != t.account_id", id);
    if (apart) throw cantUndo("A transaction this changed has moved to another account since.");
  }
}

/**
 * The transactions whose `columns`, or splits, this reversal wrote. A rule is checked on those alone: a row that broke it
 * before (in an older version, or by a bank's change) doesn't stop an undo of something else on it.
 */
function rewritten(events: { data: any }[], columns: string[]): Set<string> {
  const ids = new Set<string>();
  for (const { data } of events) {
    const u = data?.undo;
    if (u?.table === "splits") ids.add((u.row ?? data.after)?.transaction_id);
    else if (u?.table === "transactions" && (u.op !== "update" || columns.some((c) => c in (u.before ?? {})))) ids.add(u.id);
  }
  return ids;
}

/**
 * A reversal must not leave a transfer link between two rows of one account (one of them may have moved since), between
 * amounts that aren't equal and opposite (one may have changed since), or on a row that has a category or a split.
 */
function checkTransfers(db: Db, events: { data: any }[]) {
  for (const id of rewritten(events, ["transfer_peer_id", "amount", "account_id", "category_id", "deleted"])) {
    const link = q.get(
      db,
      `SELECT p.account_id = t.account_id AS one_account, p.amount != -t.amount AS unequal,
              t.category_id IS NOT NULL OR p.category_id IS NOT NULL
                OR EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id IN (t.id, p.id)) AS categorized
         FROM transactions t JOIN transactions p ON p.id = t.transfer_peer_id WHERE t.id = ?`,
      id,
    );
    if (link?.one_account) throw cantUndo("This would link two transactions of one account as a transfer.");
    if (link?.unequal) throw cantUndo("This would link two amounts that aren't equal and opposite as a transfer.");
    if (link?.categorized) throw cantUndo("This would link a transaction that has a category or a split as a transfer.");
  }
}

/**
 * A reversal must not leave a split that doesn't add up to its row, unless the row is flagged for it or has a bank change
 * to answer: the answer flags it.
 */
function checkSplits(db: Db, events: { data: any }[]) {
  for (const id of rewritten(events, ["amount", "deleted"])) {
    const off = q.get(
      db,
      `SELECT 1 FROM transactions t WHERE t.id = ? AND t.deleted = 0 AND t.needs_review IS NOT 'split_mismatch' AND t.bank_conflict IS NULL
         AND t.amount != (SELECT SUM(amount) FROM splits s WHERE s.transaction_id = t.id)`,
      id,
    );
    if (off) throw cantUndo("This would leave a split that doesn't add up to its transaction.");
  }
}

/**
 * A reversal that puts an approval back (undoing an unapprove, redoing an approve) must not vouch for what the person
 * hasn't seen: a row with something to fix first, or an amount or date the bank changed since. While the row was not
 * approved, the bank's change left no mark for review. The same holds for a payee,
 * category or transfer link that changed since: the approval would take one the person never saw, or none at all.
 */
function checkApproved(db: Db, actionId: string, ownAction: string | null, events: { seq: number; type: string; data: any }[]) {
  for (const e of events) {
    // Other reversals (a bank change taken back) restore the whole state the person had approved.
    const of = e.type === "undo.applied" ? e.data.of : e.type;
    const approval = e.type === "transaction.unapproved" || (e.type === "undo.applied" && (of === "transaction.approved" || of === "transaction.unapproved"));
    if (!approval) continue;
    const u = e.data?.undo;
    if (u?.table !== "transactions" || u.op !== "update" || u.before?.approved !== 1) continue;
    const row = q.get(db, "SELECT needs_review FROM transactions WHERE id = ? AND deleted = 0", u.id);
    if (!row) continue;
    const moved = q.get(
      db,
      `SELECT 1 FROM events WHERE entity_id = ? AND seq > ? AND action_id IS NOT ? AND type IN ('transaction.bank_updated', 'transaction.bank_conflict')
         AND (json_type(data, '$.after.amount') IS NOT NULL OR json_type(data, '$.after.date') IS NOT NULL OR type = 'transaction.bank_conflict') LIMIT 1`,
      u.id,
      e.seq,
      actionId,
    );
    if (moved || row.needs_review === "split_mismatch" || row.needs_review === "reconciled_changed") {
      throw cantUndo("The bank changed this transaction since. Approve it again instead.");
    }
    if (changedSince(db, u.id, e.seq, [actionId, ownAction])) throw cantUndo("The payee, transfer or category changed since. Approve it again instead.");
  }
}

/**
 * Whether a row's payee, category or transfer link differs from what it was at event `seq`, leaving out the actions
 * named in `own`. Values are compared, not event types, so a change taken back again doesn't count.
 */
function changedSince(db: Db, id: string, seq: number, own: (string | null)[], columns = "category_id, payee_id, transfer_peer_id"): boolean {
  const before = (e: Row): Row => (e.data ? (JSON.parse(e.data as string).undo?.before ?? {}) : {});
  const later = q.all(db, "SELECT action_id, data FROM events WHERE entity_id = ? AND seq > ? ORDER BY seq", id, seq);
  const row = q.get(db, `SELECT ${columns} FROM transactions WHERE id = ?`, id)!;
  return Object.keys(row).some((column) => {
    const first = (events: Row[]) => events.map(before).find((b) => column in b);
    const then = first(later.filter((e) => !own.includes(e.action_id as string | null)));
    if (!then) return false;
    // What the row held before this undo started on it.
    const now = first(later.filter((e) => e.action_id === own[1])) ?? row;
    return !same(then[column], now[column]);
  });
}

/**
 * Taking a delete or a put back, or redoing one, hides or shows a row as those commands do, under their checks: a
 * reconciled row stays, and a pending charge the bank has dropped isn't shown again.
 */
function checkDeletes(db: Db, events: { type: string; data: any }[]) {
  for (const e of events) {
    const of = e.type === "undo.applied" ? e.data.of : e.type;
    const u = e.data?.undo;
    if ((of !== "transaction.deleted" && of !== "transaction.put_back") || u?.table !== "transactions" || u.before?.deleted === undefined) continue;
    const row = q.get(db, "SELECT * FROM transactions WHERE id = ?", u.id);
    if (!row) continue;
    const gone = !!q.get(db, "SELECT 1 FROM imported_records WHERE transaction_id = ?", row.id) && !q.get(db, "SELECT 1 FROM imported_records WHERE transaction_id = ? AND gone = 0", row.id);
    const reason = u.before.deleted ? deleteRefusal(row) : row.pending && gone ? "The bank no longer lists this pending charge." : undefined;
    if (reason) throw cantUndo(reason);
  }
}

/**
 * Taking an unlock back locks the row again, so its date, amount and account must still be what they were when it was
 * locked: a sync, an edit or a move may have changed them while it was open.
 */
function checkRelocked(db: Db, actionId: string, ownAction: string | null, events: { seq: number; type: string; data: any }[]) {
  for (const e of events) {
    const of = e.type === "undo.applied" ? e.data.of : e.type;
    const u = e.data?.undo;
    if (of !== "transaction.unlocked" || u?.before?.cleared !== "reconciled") continue;
    if (changedSince(db, u.id, e.seq, [actionId, ownAction], "date, amount, account_id")) throw cantUndo("Its date, amount or account changed since. Reconcile again instead.");
  }
}

/**
 * A reversal must not change the date or amount of a row reconciled since. One that takes the reconciling itself back,
 * or puts it back (a bank's change accepted on a reconciled row), may.
 */
function checkReconciled(ledger: Ledger) {
  const db = ledger.db;
  const locked = new Set(q.all(db, "SELECT DISTINCT t.id FROM events e JOIN transactions t ON t.id = e.entity_id WHERE e.action_id = ? AND t.cleared = 'reconciled' AND t.is_starting_balance = 0 AND t.deleted = 0", ledger.actionId).map((t) => t.id as string));
  for (const id of locked) {
    const patches = q.all(db, "SELECT data FROM events WHERE action_id = ? AND entity_id = ? AND type = 'undo.applied' ORDER BY seq", ledger.actionId, id).map((e) => JSON.parse(e.data as string));
    // What the row said before this action: the oldest value of each column it changed.
    const was: Row = {};
    for (const p of patches) for (const [c, v] of Object.entries(p.undo?.before ?? {})) if (!(c in was)) was[c] = v;
    const now = q.get(db, "SELECT date, amount, cleared FROM transactions WHERE id = ?", id)!;
    const changed = (c: string) => c in was && !same(was[c], now[c]);
    if (!changed("cleared") && (changed("date") || changed("amount"))) throw cantUndo("This would change a transaction that has been reconciled since.");
  }
}

/**
 * Rows the reversal left at odds with an import made or undone since: a standing record on a hidden row (the charge would be
 * gone), or a row in the list whose only bank records are undone ones (a charge with no source, or a second copy).
 * An edit or a reconcile keeps a row when its import is undone, so taking that back is refused then.
 * Looks at every row the action touched or moved a record from or to.
 */
function strandedRows(db: Db, events: { seq: number; type: string; data: any }[]): string[] {
  const ids = new Set<string>();
  const hid = new Set<string>();
  const since = Math.min(...events.map((e) => e.seq));
  // Redoing a delete, or taking a "put back" back, hides a row a bank still reports, as the delete did.
  const redeleted = new Set(events.filter((e) => ["transaction.deleted", "transaction.put_back"].includes(e.data?.of ?? e.type)).map((e) => e.data.undo?.id as string));
  for (const { data } of events) {
    const u = data?.undo;
    if (u?.table === "transactions") {
      ids.add(u.id);
      if (u.before?.deleted === 1) hid.add(u.id);
    }
    if (u?.table === "imported_records") {
      for (const id of [u.before?.transaction_id, u.row?.transaction_id, data.after?.transaction_id]) if (id) ids.add(id);
    }
  }
  return [...ids].filter((id) => {
    const t = q.get(db, "SELECT manual, deleted, user_touched, cleared, is_starting_balance FROM transactions WHERE id = ?", id);
    if (!t || t.is_starting_balance) return false;
    const records = (where: string) => !!q.get(db, `SELECT 1 FROM imported_records WHERE transaction_id = ? AND source NOT LIKE 'history:%' AND ${where}`, id);
    const undone = `NOT (${notUndone("imported_records")})`;
    // Only hiding the row again (a bank may have reported it since), or an undone import, makes this the undo's
    // business: others leave rows in these states on purpose, as does undoing a bank import of a row a history holds.
    if (t.deleted) return !redeleted.has(id) && records("gone = 0") && (hid.has(id) || records(undone));
    if (t.manual) return false;
    if (records(undone) && !records(notUndone("imported_records")) && !hasHistoryRecord(db, id)) return true;
    // The change this takes back may be what kept the row when its import was undone after it.
    if (t.user_touched || t.cleared === "reconciled" || heldByHistory(db, id)) return false;
    return (
      !records("EXISTS (SELECT 1 FROM import_batches b WHERE b.id = imported_records.batch_id AND b.undone = 0)") &&
      !!q.get(
        db,
        "SELECT 1 FROM imported_records r JOIN events e ON e.entity_id = r.batch_id AND e.type = 'batch.undone' WHERE r.transaction_id = ? AND e.seq > ? LIMIT 1",
        id,
        since,
      )
    );
  });
}

/** The transaction a change belongs to, for telling the user what moved; the row's own id for anything else. */
function changedId(u: Row, cur: Row | undefined): string {
  if (u.table === "transactions") return u.id;
  const own = cur?.transaction_id ?? u.row?.transaction_id;
  return typeof own === "string" ? own : String(u.id);
}
