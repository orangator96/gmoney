// What it means that a person deleted a row. The row stays hidden with its bank records standing, so a sync or a file
// that reports it again recognizes it and leaves it hidden. Derived from the event log: there is no column for it.
import { q, type Db } from "./db.ts";
import { standingEvents } from "./undo.ts";

const DELETES = ["transaction.deleted", "transaction.manual_deleted"];

/** Whether the row's last change of this kind is a person's delete: not put back, nor brought back by an import that stands. */
export function deletedByPerson(db: Db, id: string): boolean {
  const events = standingEvents(db, id, [...DELETES, "transaction.put_back", "transaction.restored"]).filter(
    (e) => !q.get(db, "SELECT 1 FROM events v JOIN import_batches b ON b.id = v.batch_id WHERE v.seq = ? AND b.undone = 1", e.seq),
  );
  return DELETES.includes(events.at(-1)?.type as string);
}
