// What it means that a person deleted a row. The row stays hidden with its bank records standing, so a sync or a file
// that reports it again recognizes it and leaves it hidden. Derived from the event log: there is no column for it.
import { q, type Db, type Row } from "./db.ts";
import { standingEvents } from "./undo.ts";

/**
 * Whether the row's last change of this kind is a person's delete of a bank's or file's row: not put back, nor brought
 * back by an import that stands, or whose restore a standing import has taken over (`transaction.bank_update_kept`).
 * A typed row's delete (`transaction.manual_deleted`) isn't one: an import treats that row as it always has.
 */
export function deletedByPerson(db: Db, id: string): boolean {
  const events = standingEvents(db, id, ["transaction.deleted", "transaction.manual_deleted", "transaction.put_back", "transaction.restored"]).filter(
    (e) =>
      !q.get(db, "SELECT 1 FROM events v JOIN import_batches b ON b.id = v.batch_id WHERE v.seq = ? AND b.undone = 1", e.seq) ||
      !!q.get(db, "SELECT 1 FROM events k JOIN import_batches b ON b.id = k.batch_id AND b.undone = 0 WHERE k.entity_id = ? AND k.type = 'transaction.bank_update_kept' AND json_extract(k.data, '$.seq') = ?", id, e.seq),
  );
  return events.at(-1)?.type === "transaction.deleted";
}

/** Why a deleted row can't be shown again, or nothing: a standing record has to back a bank's or file's row. */
export function putBackRefusal(db: Db, t: Row): string | undefined {
  if (!q.get(db, "SELECT 1 FROM imported_records WHERE transaction_id = ?", t.id)) return;
  if (q.get(db, "SELECT 1 FROM imported_records WHERE transaction_id = ? AND gone = 0", t.id)) return;
  return t.pending ? "The bank no longer lists this pending charge." : "The import that brought it was undone.";
}
