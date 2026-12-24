import { q, type Db } from "./db.ts";
import type { Ledger } from "./ledger.ts";

export interface BankBalance {
  /** The day the balance is for, as the bank dated it. */
  date: string;
  /** Cents, with the ledger's sign. */
  balance: number;
  /** The first report of it that still stands. */
  observedAt: string;
}

/** A report that no undone import made. */
const STANDING = "NOT EXISTS (SELECT 1 FROM import_batches i WHERE i.id = b.batch_id AND i.undone = 1)";

/**
 * Keeps what the bank said an account held on a day, one row for each time it was said. It is the bank's record, like
 * imported_records: nothing is edited and it isn't part of undo, so it is written directly, not through a command.
 */
export function recordBankBalance(ledger: Ledger, batchId: string, accountId: string, date: string | null, balance: number) {
  q.run(ledger.db, "INSERT INTO bank_balances (id, account_id, date, balance, reported_at, batch_id) VALUES (?, ?, ?, ?, ?, ?)", ledger.id(), accountId, date, balance, ledger.now(), batchId);
}

/**
 * The newest day `source` (an import batch's source) has reported a balance of the account for: undefined when none of
 * its reports stands, a null date when they were all undated. One kept from before the table existed has no batch and
 * counts for any source.
 */
export function lastReportedBalance(db: Db, source: string, accountId: string): { date: string | null } | undefined {
  const row = q.get(
    db,
    `SELECT COUNT(*) AS n, MAX(b.date) AS date FROM bank_balances b WHERE b.account_id = ? AND ${STANDING}
      AND (b.batch_id IS NULL OR EXISTS (SELECT 1 FROM import_batches s WHERE s.id = b.batch_id AND s.source = ?))`,
    accountId,
    source,
  )!;
  return row.n ? { date: (row.date as string | null) ?? null } : undefined;
}

/**
 * The posted records standing from the source that last reported the account's balance: what that balance may already hold.
 */
export function lastReporterPosted(db: Db, accountId: string): string[] {
  return q
    .all(
      db,
      `SELECT r.id FROM imported_records r WHERE r.account_id = :account AND r.pending = 0 AND r.gone = 0
         AND NOT EXISTS (SELECT 1 FROM import_batches i WHERE i.id = r.batch_id AND i.undone = 1)
         AND r.source = (SELECT s.source FROM bank_balances b LEFT JOIN import_batches s ON s.id = b.batch_id
           WHERE b.account_id = :account AND ${STANDING} ORDER BY b.reported_at DESC, b.rowid DESC LIMIT 1)`,
      { account: accountId },
    )
    .map((r) => r.id as string);
}

/**
 * One balance for each day the bank has given one, oldest day first: the one reported last (a day can go A, B, then A
 * again). Reports by an undone import don't count, nor do
 * ones with no date.
 */
export function bankBalances(db: Db, accountId: string): BankBalance[] {
  const rows = q.all(
    db,
    `SELECT b.date, b.balance, b.reported_at FROM bank_balances b WHERE b.account_id = ? AND b.date IS NOT NULL AND ${STANDING}
      ORDER BY b.date, b.reported_at DESC, b.rowid DESC`,
    accountId,
  );
  const out: BankBalance[] = [];
  for (let i = 0; i < rows.length; ) {
    const { date, balance } = rows[i]!;
    let observedAt = rows[i]!.reported_at as string;
    for (; i < rows.length && rows[i]!.date === date; i++) if (rows[i]!.balance === balance) observedAt = rows[i]!.reported_at as string;
    out.push({ date: date as string, balance: balance as number, observedAt });
  }
  return out;
}

/**
 * After a bank or file import is marked undone: each account it gave a balance for goes back to the latest report that
 * still stands, or to none. Written directly, as the import wrote it.
 */
export function restoreBankBalances(db: Db, batchId: string) {
  for (const { account_id } of q.all(db, "SELECT DISTINCT account_id FROM bank_balances WHERE batch_id = ?", batchId)) {
    const last = q.get(db, `SELECT b.date, b.balance FROM bank_balances b WHERE b.account_id = ? AND ${STANDING} ORDER BY b.reported_at DESC, b.rowid DESC LIMIT 1`, account_id);
    q.run(db, "UPDATE accounts SET bank_balance = ?, bank_balance_date = ? WHERE id = ?", last?.balance ?? null, last?.date ?? null, account_id);
  }
}
