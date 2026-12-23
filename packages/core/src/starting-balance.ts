import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { shift } from "./match.ts";
import { TRANSFER_SIDE_ADDED } from "./transfers.ts";
import { isHistorySource } from "./history-records.ts";

/** The category a new starting balance gets: Ready to Assign for an on-budget account that isn't a card. */
export function startingBalanceCategory(db: Db, account: Row): string | null {
  if (!account.on_budget || account.type === "credit") return null;
  return (q.get(db, "SELECT c.id FROM categories c WHERE c.role = 'ready_to_assign' ORDER BY c.id LIMIT 1")?.id as string | undefined) ?? null;
}

/**
 * The first time an account is imported, add a starting balance so the ledger balance equals the bank's:
 * bank balance minus the posted transactions just imported (pending rows are not in the bank balance).
 */
export function ensureStartingBalance(ledger: Ledger, batchId: string | null, accountId: string, bankBalance: number, windowStart: string | undefined, balanceDate: string | undefined) {
  const db = ledger.db;
  if (q.get(db, "SELECT 1 FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId)) return;
  const posted = q.get(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0", accountId) as Row;
  const amount = bankBalance - posted.s;
  const acct = ledger.getAccount(accountId)!;
  const earliest = q.get(db, "SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND deleted = 0", accountId) as Row;
  // Coverage starts at the earliest of: the requested window, the oldest row imported, the balance's own date. Rows
  // known only from another app's history say nothing about what the bank covers, and undoing that import takes them
  // away, so they don't move it. The starting balance still comes before them.
  const banked = q.get(
    db,
    `SELECT MIN(date) AS d FROM transactions t WHERE account_id = ? AND deleted = 0
       AND (NOT EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND r.source LIKE 'history:%')
         OR EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND r.source NOT LIKE 'history:%'))`,
    accountId,
  ) as Row;
  const from = [windowStart, banked?.d, balanceDate].filter(Boolean).sort()[0] ?? new Date().toISOString().slice(0, 10);
  const date = shift(earliest?.d && earliest.d < from ? earliest.d : from, -1);
  q.run(db, "UPDATE accounts SET starting_balance_from = ? WHERE id = ?", from, accountId);
  ledger.insertRow(
    "transactions",
    {
      id: ledger.id(),
      account_id: accountId,
      date,
      amount,
      payee_id: ledger.ensurePayee("Starting Balance"),
      category_id: startingBalanceCategory(db, acct),
      category_source: "system",
      approved: 1,
      cleared: "reconciled",
      is_starting_balance: 1,
      created_batch_id: batchId,
      created_at: ledger.now(),
      updated_at: ledger.now(),
    },
    "transaction.starting_balance",
    { accountId, amount },
  );
}

/**
 * A posted amount appeared or changed on a date the starting balance already covers:
 * the bank balance it was computed from already included it, so move it out of the starting balance.
 */
export function adjustStartingBalance(ledger: Ledger, accountId: string, date: string, delta: number) {
  const sb = q.get(ledger.db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  // A balance from another app's history has its own rule, which looks at the rows as they are: no delta, no date.
  if (sb && isFromHistory(ledger.db, sb)) return applyHistoryStartingBalance(ledger, accountId, sb);
  if (!delta) return;
  const acct = q.get(ledger.db, "SELECT starting_balance_from FROM accounts WHERE id = ?", accountId);
  if (!sb || !acct?.starting_balance_from || date >= acct.starting_balance_from) return;
  const patch: Row = { amount: sb.amount - delta };
  // The starting balance stays the account's first row: before the oldest transaction, not after it.
  if (date <= sb.date) patch.date = shift(date, -1);
  ledger.updateRow("transactions", sb.id, patch, "transaction.starting_balance_adjusted", { extra: { date, delta } });
}

/**
 * Put an account's starting balance right from scratch: the amount it was created with (the bank's balance minus
 * the rows posted then) minus every row from the bank, posted and dated before the bank balance's coverage, that
 * that amount didn't already count: rows that arrived after it was created, and rows that were pending then and
 * posted since. A row it counted stays out even if the bank later moves its date earlier. When two rows it counted
 * turn out to be one (a merged duplicate), the copy that went away is added back (countedCopies), and so is a row
 * it counted whose import was undone (countedThenUndone). Dated the day before the
 * account's oldest transaction. Run after anything that removes or splits rows (a merged duplicate, an undone
 * import, an unmatched record), which the per-row adjustments don't see. Does nothing when it is already right.
 * Rows typed by hand never count: they were never in a starting balance (see applyBankUpdate). The exception is a
 * row gmoney added as the other side of a transfer the user marked (markTransfer): dated before the balance's
 * coverage, that money was already in it. Migration 10
 * repaired existing data before that rule, except for merged copies; the next recompute of such an account applies it.
 */
export function recomputeStartingBalance(ledger: Ledger, accountId: string) {
  const db = ledger.db;
  const sb = q.get(db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", accountId)?.f as string | undefined;
  if (!sb || !from) return;
  if (isFromHistory(db, sb)) return applyHistoryStartingBalance(ledger, accountId, sb);
  const created = q.get(db, "SELECT seq, data FROM events WHERE type = 'transaction.starting_balance' AND entity_id = ? ORDER BY seq LIMIT 1", sb.id);
  const base = created?.data ? (JSON.parse(created.data as string).amount as number | undefined) : undefined;
  if (typeof base !== "number") return;
  const before = q.get(
    db,
    `SELECT COALESCE(SUM(o.amount), 0) AS s FROM transactions o
      WHERE o.account_id = ? AND o.deleted = 0 AND o.pending = 0 AND o.is_starting_balance = 0 AND o.date < ?
        AND ((o.manual = 0 -- a row entered by hand was never in the bank's balance; a later bank match moves nothing
          AND EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = o.id)
          AND ((SELECT MIN(e.seq) FROM events e WHERE e.entity_id = o.id) > ?
            OR EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.seq > ? AND e.type = 'transaction.bank_updated'
                        AND json_extract(e.data, '$.after.pending') = 0
                        AND json_extract(e.data, '$.undo.before.pending') = 1)))
          -- ...except the other side of a transfer the user marked, which gmoney added: it moved money the balance
          -- already held (commands.ts, markTransfer)
          OR (o.manual = 1 AND (SELECT e.type FROM events e WHERE e.entity_id = o.id ORDER BY e.seq LIMIT 1) = ?
            AND (SELECT MIN(e.seq) FROM events e WHERE e.entity_id = o.id) > ?))`,
    accountId,
    from,
    created!.seq,
    created!.seq,
    TRANSFER_SIDE_ADDED,
    created!.seq,
  ) as Row;
  const oldest = q.get(db, "SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0", accountId)?.d as string | null;
  const amount = base - (before.s as number) + countedCopies(ledger, accountId, created!.seq as number) + countedThenUndone(db, accountId, created!.seq as number, from);
  const date = shift(oldest && oldest < from ? oldest : from, -1);
  const patch: Row = {};
  if (amount !== sb.amount) patch.amount = amount;
  if (date !== sb.date) patch.date = date;
  if (!Object.keys(patch).length) return;
  ledger.updateRow("transactions", sb.id, patch, "transaction.starting_balance_adjusted", { extra: { delta: sb.amount - amount, recomputed: true } });
}

/**
 * Rows a starting balance created at event `seq` counted (they were there, posted, when it was worked out from the
 * bank's balance) that undoing their import has since taken away: their money goes back into it. When a later import
 * brings such a row back (same date and amount, arriving after the undo), it takes the old row's place instead, unless
 * it is dated before the coverage `from`, where it is already taken out as a new row.
 */
function countedThenUndone(db: Db, accountId: string, seq: number, from: string): number {
  // The amount as counted: a bank correction since then leaves what it replaced in its event.
  const gone = q.all(
    db,
    `SELECT o.date, COALESCE((SELECT json_extract(e.data, '$.undo.before.amount') FROM events e
              WHERE e.entity_id = o.id AND e.seq > :seq AND e.type = 'transaction.bank_updated'
                AND json_extract(e.data, '$.undo.before.amount') IS NOT NULL ORDER BY e.seq LIMIT 1), o.amount) AS amount,
            u.seq AS undone_at
       FROM transactions o
       JOIN import_batches b ON b.id = o.created_batch_id AND b.undone = 1
       JOIN events u ON u.entity_id = b.id AND u.type = 'batch.undone' AND u.seq > :seq
      WHERE o.account_id = :account AND o.deleted = 1 AND o.pending = 0 AND o.is_starting_balance = 0
        AND (SELECT MIN(e.seq) FROM events e WHERE e.entity_id = o.id) < :seq
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.type = 'transaction.merged')
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.seq > :seq AND e.type = 'transaction.bank_updated'
                          AND json_extract(e.data, '$.after.pending') = 0 AND json_extract(e.data, '$.undo.before.pending') = 1)
      ORDER BY u.seq`,
    { account: accountId, seq },
  );
  const used = new Set<string>();
  let sum = 0;
  for (const g of gone) {
    const back = q
      .all(
        db,
        `SELECT t.id FROM transactions t
          WHERE t.account_id = ? AND t.deleted = 0 AND t.pending = 0 AND t.is_starting_balance = 0 AND t.manual = 0
            AND t.date = ? AND t.date >= ? AND t.amount = ?
            AND EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id)
            AND (SELECT MIN(e.seq) FROM events e WHERE e.entity_id = t.id) > ?`,
        accountId,
        g.date,
        from,
        g.amount,
        g.undone_at,
      )
      .find((r) => !used.has(r.id as string));
    if (back) used.add(back.id as string);
    else sum += g.amount as number;
  }
  return sum;
}

/** Whether an undone import took rows out of this account, so that a later import may be bringing them back. */
export function hasUndoneRows(db: Db, accountId: string): boolean {
  return !!q.get(
    db,
    `SELECT 1 FROM transactions o JOIN import_batches b ON b.id = o.created_batch_id
      WHERE o.account_id = ? AND o.deleted = 1 AND b.undone = 1 LIMIT 1`,
    accountId,
  );
}

/**
 * What a starting balance created at event `seq` counted twice: copies it counted that were merged, since then, into a
 * row it also counted. Merged into a row that arrived later, that row takes the copy's place, so it isn't one. Nor is
 * a copy whose record has been split off again: the new row stands in for it.
 */
function countedCopies(ledger: Ledger, accountId: string, seq: number): number {
  const db = ledger.db;
  const counted = (id: string) =>
    `((SELECT MIN(e.seq) FROM events e WHERE e.entity_id = ${id}) < :seq
      AND NOT EXISTS (SELECT 1 FROM events e WHERE e.entity_id = ${id} AND e.seq > :seq AND e.type = 'transaction.bank_updated'
                        AND json_extract(e.data, '$.after.pending') = 0 AND json_extract(e.data, '$.undo.before.pending') = 1))`;
  let copies = db
    .prepare(
      `SELECT o.id, o.amount, json_extract(m.data, '$.into') AS into_id FROM transactions o
         JOIN events m ON m.seq = (SELECT MAX(e.seq) FROM events e WHERE e.entity_id = o.id AND e.type = 'transaction.merged')
        WHERE o.account_id = :account AND o.deleted = 1 AND o.pending = 0 AND o.is_starting_balance = 0
          AND m.seq > :seq AND ${counted("o.id")} AND ${counted("json_extract(m.data, '$.into')")}`,
    )
    .all({ account: accountId, seq }) as Row[];
  if (!copies.length) return 0;
  // Live rows split off since then, each with every row its record has been on. Read from the events, since undoing an
  // import deletes the record but keeps the row. One dated before the coverage is already taken out as a new row.
  const split = q.all(
    db,
    `SELECT (SELECT json_group_array(json_extract(e.data, '$.undo.before.transaction_id')) FROM events e
              WHERE e.entity_id = s.entity_id AND e.type = 'record.relinked') AS was_on
       FROM events s
       JOIN transactions t ON t.id = json_extract(s.data, '$.after.transaction_id') AND t.deleted = 0 AND t.pending = 0
       JOIN accounts a ON a.id = t.account_id AND t.date >= a.starting_balance_from
      WHERE t.account_id = ? AND s.type = 'record.relinked' AND s.seq > ? AND json_extract(s.data, '$.after.match_kind') = 'unmatched'`,
    accountId,
    seq,
  );
  for (const r of split) {
    const wasOn = JSON.parse(r.was_on as string) as string[];
    // The copy's own record, or the kept row's (splitting either one leaves two rows again).
    const back = copies.find((c) => wasOn.includes(c.id as string)) ?? copies.find((c) => wasOn.includes(c.into_id as string));
    if (back) copies = copies.filter((c) => c !== back);
  }
  return copies.reduce((sum, c) => sum + (c.amount as number), 0);
}

/** A starting balance a history import made (history-import.ts): its batch is a `history:` one. */
export function isFromHistory(db: Db, sb: Row): boolean {
  if (!sb.created_batch_id) return false;
  return isHistorySource(q.get(db, "SELECT source FROM import_batches WHERE id = ?", sb.created_batch_id)?.source as string | undefined);
}

/**
 * The rule for an opening balance taken from another app's history. Its amount is that app's opening balance (kept in
 * the row's `transaction.starting_balance` event) minus every posted row dated before `starting_balance_from` that the
 * app didn't list (no `history:` record) and nobody typed by hand: the app lists what it knows, so a row from before it
 * began must be inside its opening balance. Dated the day before the account's oldest row. It reads only the rows as
 * they are, so it is safe to apply again, after any change. `starting_balance_from` never moves.
 */
function applyHistoryStartingBalance(ledger: Ledger, accountId: string, sb: Row) {
  const db = ledger.db;
  const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", accountId)?.f as string | undefined;
  const created = q.get(db, "SELECT data FROM events WHERE type = 'transaction.starting_balance' AND entity_id = ? ORDER BY seq LIMIT 1", sb.id);
  const base = created?.data ? (JSON.parse(created.data as string).amount as number | undefined) : undefined;
  if (!from || typeof base !== "number") return;
  const before = q.get(
    db,
    `SELECT COALESCE(SUM(o.amount), 0) AS s FROM transactions o
      WHERE o.account_id = ? AND o.deleted = 0 AND o.pending = 0 AND o.is_starting_balance = 0 AND o.date < ?
        AND NOT EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = o.id AND r.source LIKE 'history:%')
        AND (o.manual = 0 OR (SELECT e.type FROM events e WHERE e.entity_id = o.id ORDER BY e.seq LIMIT 1) = ?)`,
    accountId,
    from,
    TRANSFER_SIDE_ADDED,
  ) as Row;
  const oldest = q.get(db, "SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0", accountId)?.d as string | null;
  const amount = base - (before.s as number);
  const date = shift(oldest && oldest < from ? oldest : from, -1);
  const patch: Row = {};
  if (amount !== sb.amount) patch.amount = amount;
  if (date !== sb.date) patch.date = date;
  if (!Object.keys(patch).length) return;
  ledger.updateRow("transactions", sb.id, patch, "transaction.starting_balance_adjusted", { extra: { delta: sb.amount - amount, recomputed: true } });
}
