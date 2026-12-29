// What keeps a row when the import that brought it is undone: an imported history, or a person's change that still stands.
import { q, type Db, type Row } from "./db.ts";
import { addedByHistory } from "./history-records.ts";
import { isPersonActor } from "./users.ts";

/** Events of a merge that also move already-deleted rows, so undoing them may touch a deleted row. */
export const MERGE_MOVES = new Set(["transaction.category_moved", "transaction.payee_merged"]);

/**
 * What people did to the row after this event. What undoing a bank import wrote on a row a history added (it stays then),
 * putting a transfer link back or handing a change to another import included, isn't a person changing it.
 */
export function byPeople(db: Db, id: string, seq: number): Row[] {
  return q
    .all(
      db,
      `SELECT seq, type, actor, json_extract(data, '$.undoes') AS undoes, json_type(data, '$.undo') IS NOT NULL AS reversible FROM events WHERE entity_id = ? AND seq > ? AND type NOT IN ('transaction.import_undone', 'transaction.bank_update_kept')
         AND NOT (type = 'transfer.linked' AND json_extract(data, '$.restored') IS 1)
         AND NOT (action_id IS NULL AND type IN ('transfer.unlinked', 'transfer.state_reset', 'transfer.suggested', 'transaction.transfer_set'))`,
      id,
      seq,
    )
    .filter((e) => isPersonActor(e.actor as string));
}

/**
 * Whether a change a person made to the row after this event still stands: not one they took back, nor one that only
 * took the row along (merging or deleting its payee or category).
 */
export function changeStands(db: Db, id: string, seq: number): boolean {
  const events = byPeople(db, id, seq);
  const undos = new Map<number, number[]>();
  for (const e of events) if (e.undoes) undos.set(e.undoes, [...(undos.get(e.undoes) ?? []), e.seq]);
  const stands = (s: number): boolean => !(undos.get(s) ?? []).some(stands);
  // A log-only event (`transfer.linked`) has no undo of its own: the row's change beside it says whether it stands.
  // An undo of a change made since only decides whether that change stands.
  return events.some((e) => e.reversible && !MERGE_MOVES.has(e.type) && !(e.undoes > seq) && stands(e.seq));
}

/**
 * Whether a row stands on an imported history alone, so undoing a bank's import leaves it: a history that hasn't been
 * undone added it, or one that has and a person's change to it stands.
 */
export function heldByHistory(db: Db, id: string): boolean {
  const by = addedByHistory(db, id);
  if (!by?.undone) return !!by;
  const last = q.get(db, "SELECT MAX(seq) AS seq FROM events WHERE batch_id = ?", by.batchId)?.seq;
  return changeStands(db, id, Number(last ?? 0));
}

/** Why a row can't be deleted, or nothing. */
export function deleteRefusal(t: Row): string | undefined {
  if (t.is_starting_balance) return "A starting balance can't be deleted.";
  if (t.cleared === "reconciled") return "Reconciled transactions are locked.";
}
