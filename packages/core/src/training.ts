import { q, type Db, type Row } from "./db.ts";
import { INCOME_IDS } from "./categories.ts";

/** Accounts whose inflows are income to assign (YNAB's "checking inflows"), when they're on budget. */
export const CASH_TYPES = new Set(["checking", "savings", "cash"]);

/** The FROM and WHERE shared by everything that learns from the user's approved rows (payee defaults, the similar-rows guesser). */
export function trainingFilter(where: string): string {
  return `FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE ${where} AND t.deleted = 0 AND t.category_id IS NOT NULL AND a.on_budget = 1
       AND (t.approved = 1 OR t.category_source = 'user')
       AND t.transfer_peer_id IS NULL AND t.is_starting_balance = 0
       AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
       AND NOT (t.amount > 0 AND a.type IN (${[...CASH_TYPES].map(() => "?").join(", ")}))`;
}

/**
 * The same for what the past says about money coming in: the reviewed inflows to on-budget cash accounts that were filed
 * in an income category. Takes the cash types as parameters after `where`'s, as `trainingFilter` does.
 */
export function incomeFilter(where: string): string {
  return `FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE ${where} AND t.deleted = 0 AND t.category_id IN (${INCOME_IDS}) AND a.on_budget = 1
       AND (t.approved = 1 OR t.category_source = 'user')
       AND t.transfer_peer_id IS NULL AND t.is_starting_balance = 0
       AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
       AND t.amount > 0 AND a.type IN (${[...CASH_TYPES].map(() => "?").join(", ")})`;
}

/** The most recent `limit` training rows, oldest first, with the text the similar-rows guesser reads. */
export function trainingRows(db: Db, limit: number): Row[] {
  const rows = q.all(
    db,
    `SELECT t.id, t.date, t.account_id, t.amount, t.category_id, t.payee_id, COALESCE(t.bank_description, (SELECT name FROM payees WHERE id = t.payee_id), '') AS text
     ${trainingFilter("1 = 1")} ORDER BY t.date DESC, t.created_at DESC, t.rowid DESC LIMIT ?`,
    ...CASH_TYPES,
    limit,
  );
  return rows.reverse();
}
