import { q, type Db } from "./db.ts";
import type { Ledger } from "./ledger.ts";

export interface BankBalance {
  /** The day the balance is for, as the bank dated it. */
  date: string;
  /** Cents, with the ledger's sign. */
  balance: number;
  /** When this balance was first reported for that date, and last. */
  observedAt: string;
  seenAt: string;
}

/**
 * Keeps what the bank said an account held on a day. It is the bank's record, like imported_records: the balance is
 * never edited and undo leaves it alone, so it is written directly, not through a command. A repeat only says it was
 * seen again, and takes over from a batch that has been undone.
 */
export function recordBankBalance(ledger: Ledger, batchId: string, accountId: string, date: string, balance: number) {
  const now = ledger.now();
  q.run(
    ledger.db,
    `INSERT INTO bank_balances (id, account_id, date, balance, observed_at, seen_at, batch_id) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, date, balance) DO UPDATE SET seen_at = excluded.seen_at,
       batch_id = CASE WHEN EXISTS (SELECT 1 FROM import_batches b WHERE b.id = bank_balances.batch_id AND b.undone = 1)
                       THEN excluded.batch_id ELSE bank_balances.batch_id END`,
    ledger.id(),
    accountId,
    date,
    balance,
    now,
    now,
    batchId,
  );
}

/**
 * One balance for each day the bank has given one, oldest day first: the one reported last (a day can go A, B, then A
 * again). Balances from an undone import don't count.
 */
export function bankBalances(db: Db, accountId: string): BankBalance[] {
  const rows = q.all(
    db,
    `SELECT b.date, b.balance, b.observed_at, b.seen_at FROM bank_balances b
      WHERE b.account_id = ? AND NOT EXISTS (SELECT 1 FROM import_batches i WHERE i.id = b.batch_id AND i.undone = 1)
      ORDER BY b.date, b.seen_at DESC, b.rowid DESC`,
    accountId,
  );
  const out: BankBalance[] = [];
  for (const r of rows) {
    if (out.at(-1)?.date === r.date) continue;
    out.push({ date: r.date as string, balance: r.balance as number, observedAt: r.observed_at as string, seenAt: r.seen_at as string });
  }
  return out;
}
