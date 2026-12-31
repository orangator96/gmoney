import { q, type Db, type Row } from "./db.ts";
import { standingEvents } from "./undo.ts";

/**
 * What an approved row had before the bank (or a file) changed it, while that change still waits for approval: null for
 * a fact that didn't change. Read from the events: anything that clears `changed_by_bank` (an approval, an undone
 * import) starts over.
 */
export function beforeBankChange(db: Db, t: Row): { date: string | null; amount: number | null } {
  let date: string | null = null;
  let amount: number | null = null;
  if (t.changed_by_bank) {
    for (const e of standingEvents(db, t.id as string, ["transaction.bank_updated", "transaction.approved", "transaction.import_undone"])) {
      const data = JSON.parse(e.data as string);
      if (data.after?.changed_by_bank === 0) date = amount = null;
      else if (e.type === "transaction.bank_updated" && data.after?.changed_by_bank === 1) {
        if (data.after.date) date ??= data.undo.before.date as string;
        if (data.after.amount != null) amount ??= data.undo.before.amount as number;
      }
    }
  }
  return { date: date === t.date ? null : date, amount: amount === t.amount ? null : amount };
}

/**
 * Whether a standing bank or file record gave the row the date it has, or the person kept it: then another one's date
 * doesn't move it.
 */
export function datedByRecord(db: Db, txId: string, date: string, notUndone: string): boolean {
  return standingEvents(db, txId, ["transaction.date_kept"]).length > 0 || !!q.get(db, `SELECT 1 FROM imported_records WHERE transaction_id = ? AND date = ? AND source NOT LIKE 'history:%' AND ${notUndone} LIMIT 1`, txId, date);
}

/** Whether the person kept another date over this one, for this row. */
export function declinedDate(db: Db, txId: string, date: string): boolean {
  return standingEvents(db, txId, ["transaction.date_kept"]).some((e) => JSON.parse(e.data as string).undo.before.date === date);
}
