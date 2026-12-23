// A transaction as it was at an earlier event, from the event log: a row can change, and move to another account
// (move.ts). Kept here, with next to no imports, so both the starting balance and undo can ask.
import { q, type Db } from "./db.ts";

/** SQL for a column of the transaction `o` as it was at `:seq`: the first change since says what it was, else it still is. */
export const asOf = (column: string) =>
  `COALESCE((SELECT json_extract(e.data, '$.undo.before.${column}') FROM events e WHERE e.entity_id = o.id AND e.seq > :seq
               AND json_type(e.data, '$.undo.before.${column}') IS NOT NULL ORDER BY e.seq LIMIT 1), o.${column})`;

/** The account a transaction was in at event `seq`. */
export function accountAt(db: Db, transactionId: string, seq: number): string | undefined {
  return q.get(db, `SELECT ${asOf("account_id")} AS a FROM transactions o WHERE o.id = :id`, { id: transactionId, seq })?.a as string | undefined;
}
