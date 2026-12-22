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

/** How many records a bank (or a bank file) has on the row; history records don't count. */
export function bankRecordCount(db: Db, transactionId: string, exceptRecordId?: string): number {
  return Number(
    q.get(db, "SELECT COUNT(*) AS n FROM imported_records WHERE transaction_id = ? AND id != ? AND source NOT LIKE 'history:%'", transactionId, exceptRecordId ?? "")!.n,
  );
}
