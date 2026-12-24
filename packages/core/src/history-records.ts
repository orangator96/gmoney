// Records that came from a history import (history-import.ts) rather than from a bank. Their source starts with
// `history:`, which is how the rest of the core tells them apart. Kept here, with no imports, so anything can ask.
import { q, type Db } from "./db.ts";

export const HISTORY_PREFIX = "history:";

export function isHistorySource(source: string | null | undefined): boolean {
  return !!source && source.startsWith(HISTORY_PREFIX);
}

/** The row holds what another app knew about it: the user's own past choices. */
export function hasHistoryRecord(db: Db, transactionId: string): boolean {
  return !!q.get(db, "SELECT 1 AS x FROM imported_records WHERE transaction_id = ? AND gone = 0 AND source LIKE 'history:%' LIMIT 1", transactionId);
}

/**
 * A history import added this row, rather than only matching one a bank brought (its record says "new" when it was
 * created, also after a merge moved it here). Such a row doesn't depend on any bank import. Undoing the history takes
 * its records off, except on a row it leaves as the person's, so a record that is there is enough.
 */
export function addedByHistory(db: Db, transactionId: string): boolean {
  return !!q.get(
    db,
    `SELECT 1 AS x FROM imported_records r JOIN events e ON e.entity_id = r.id AND e.type = 'record.created' AND json_extract(e.data, '$.matchKind') = 'new'
      WHERE r.transaction_id = ? AND r.gone = 0 AND r.source LIKE 'history:%' LIMIT 1`,
    transactionId,
  );
}

/** How many records a bank (or a bank file) has on the row; history records don't count. */
export function bankRecordCount(db: Db, transactionId: string, exceptRecordId?: string): number {
  return Number(
    q.get(db, "SELECT COUNT(*) AS n FROM imported_records WHERE transaction_id = ? AND id != ? AND source NOT LIKE 'history:%' AND " + notUndone("imported_records"), transactionId, exceptRecordId ?? "")!.n,
  );
}

/**
 * SQL for a record no undo has taken back. An undone one (gone, and its import undone) is only the row's identity,
 * kept so that importing again brings back the same row: nothing else counts it.
 */
export function notUndone(record: string): string {
  return `NOT (${record}.gone = 1 AND EXISTS (SELECT 1 FROM import_batches u WHERE u.id = ${record}.batch_id AND u.undone = 1))`;
}

/** The source of a row imported from a file: its format and the account the file went to. */
export function fileSource(format: string, accountId: string): string {
  return `file:${format}:${accountId}`;
}
