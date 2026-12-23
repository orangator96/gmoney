import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { parseActor } from "./users.ts";
import { hasHistoryRecord, notUndone } from "./history-records.ts";
import { CommandError, UndoConflictError } from "./types.ts";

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

/** Events of a merge that also move already-deleted rows, so undoing them may touch a deleted row. */
const MERGE_MOVES = new Set(["transaction.category_moved", "transaction.payee_merged"]);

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
export function undoAction(ledger: Ledger, actionId: string): { undone: number } {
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
    if (e.data?.undo?.table === "transactions" && e.data.undo.op === "update" && e.data.after?.deleted === 1) deletedHere.add(e.data.undo.id);
  }

  const changed = new Set<string>();
  let undone = 0;
  let reversible = 0;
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
      if (!cur) flag();
      // (A category or payee merge also moves rows that were already deleted; those can be put back.)
      else if (u.table === "transactions" && cur.deleted && !deletedHere.has(u.id) && !MERGE_MOVES.has(e.type === "undo.applied" ? e.data.of : e.type)) flag();
      else if (Object.keys(after).some((c) => !same(cur[c], after[c]))) flag();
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
  for (const id of strandedRows(db, events)) changed.add(id);
  if (changed.size) throw new UndoConflictError([...changed]);
  if (reversible === 0) throw new CommandError("Nothing to undo");
  ledger.appendEvent("action.undone", "action", actionId, { events: undone });
  return { undone };
}

/**
 * Rows the reversal left at odds with an import undone since: a standing record on a hidden row (the charge would be
 * gone), or a row in the list whose only bank records are undone ones (a charge with no source, or a second copy).
 * Looks at every row the action touched or moved a record from or to.
 */
function strandedRows(db: Db, events: { data: any }[]): string[] {
  const ids = new Set<string>();
  for (const { data } of events) {
    const u = data?.undo;
    if (u?.table === "transactions") ids.add(u.id);
    if (u?.table === "imported_records") {
      for (const id of [u.before?.transaction_id, u.row?.transaction_id, data.after?.transaction_id]) if (id) ids.add(id);
    }
  }
  return [...ids].filter((id) => {
    const t = q.get(db, "SELECT manual, deleted FROM transactions WHERE id = ?", id);
    if (!t) return false;
    const records = (where: string) => !!q.get(db, `SELECT 1 FROM imported_records WHERE transaction_id = ? AND source NOT LIKE 'history:%' AND ${where}`, id);
    const undone = `NOT (${notUndone("imported_records")})`;
    // Only an undone import makes this the undo's business: others leave rows in these states on purpose.
    if (t.deleted) return records("gone = 0") && records(undone);
    return !t.manual && records(undone) && !records(notUndone("imported_records"));
  });
}

/** The transaction a change belongs to, for telling the user what moved; the row's own id for anything else. */
function changedId(u: Row, cur: Row | undefined): string {
  if (u.table === "transactions") return u.id;
  const own = cur?.transaction_id ?? u.row?.transaction_id;
  return typeof own === "string" ? own : String(u.id);
}
