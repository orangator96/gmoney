import { standingEvents } from "./undo.ts";
import { accountAt, asOf } from "./as-of.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { shift } from "./match.ts";
import { TRANSFER_SIDE_ADDED } from "./transfers.ts";
import { isHistorySource, notUndone } from "./history-records.ts";

/**
 * **The counting date** (design/accounts.md): when row `o` posted, for whether a bank's opening balance already holds it.
 * That is separate from the date the row shows. It is the row's date, or a later posted date of one of its records `r`
 * that is:
 * - a connected bank's, or a file's that has reported this account's balance, also when the row didn't take it or the
 *   person declined it;
 * - or a date the row itself had: moved from it to an earlier one, or brought by a row merged into it.
 * A later date from a file without a balance, which the row never had, says nothing.
 */
const COUNTS = `(r.source NOT LIKE 'file:%'
  OR EXISTS (SELECT 1 FROM bank_balances b JOIN import_batches s ON s.id = b.batch_id
    WHERE b.account_id = o.account_id AND s.source = r.source AND s.undone = 0)
  OR EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.type IN ('transaction.bank_updated', 'transaction.import_undone')
    AND json_extract(e.data, '$.undo.before.date') = r.date AND json_extract(e.data, '$.after.date') < r.date)
  OR EXISTS (SELECT 1 FROM events e JOIN transactions m ON m.id = json_extract(e.data, '$.undo.before.transaction_id')
    WHERE e.entity_id = r.id AND e.type = 'record.relinked' AND m.deleted = 1 AND m.date = r.date))`;

const POSTED = `MAX(o.date, COALESCE((SELECT MAX(r.date) FROM imported_records r
  WHERE r.transaction_id = o.id AND r.pending = 0 AND r.gone = 0 AND r.source NOT LIKE 'history:%' AND r.date > o.date AND ${COUNTS}), o.date))`;

/** `through` of a balance that counted rows of any date: it had no date, or its event was made before `through` was kept. */
const ANY_DAY = "9999";

/** The category a new starting balance gets: Ready to Assign for an on-budget account that isn't a card. */
export function startingBalanceCategory(db: Db, account: Row): string | null {
  if (!account.on_budget || account.type === "credit") return null;
  return (q.get(db, "SELECT c.id FROM categories c WHERE c.role = 'ready_to_assign' ORDER BY c.id LIMIT 1")?.id as string | undefined) ?? null;
}

/**
 * The first time an account is imported, add a starting balance so the ledger balance equals the bank's:
 * bank balance minus the posted rows it already counts (pending rows are not in the bank balance). `importedDates` are the
 * dates of the posted rows this import brought, oldest first, and `importedRecords` the records it saw. A row from an
 * earlier file dated after both the balance and every transaction those posted rows are on isn't counted: the bank's
 * balance doesn't hold it yet.
 */
export function ensureStartingBalance(ledger: Ledger, batchId: string | null, accountId: string, bankBalance: number, windowStart: string | undefined, balanceDate: string | undefined, importedDates: string[] = [], importedRecords: string[] = []) {
  const db = ledger.db;
  if (q.get(db, "SELECT 1 FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId)) return;
  // The last day the bank's balance reaches. A balance without a date counts every row. A posted row may have joined a
  // transaction dated later than itself (a purchase-day match), so it is the transaction's date that counts.
  const landed = q.get(
    db,
    `SELECT MAX(t.date) AS d FROM imported_records r JOIN transactions t ON t.id = r.transaction_id
      WHERE r.id IN (SELECT value FROM json_each(?)) AND r.account_id = ? AND r.pending = 0 AND t.deleted = 0 AND t.pending = 0`,
    JSON.stringify(importedRecords),
    accountId,
  )?.d as string | null | undefined;
  const through = balanceDate ? [balanceDate, landed ?? balanceDate].sort()[1] : undefined;
  const posted = q.get(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0 AND date <= ?", accountId, through ?? ANY_DAY) as Row;
  const amount = bankBalance - posted.s;
  const acct = ledger.getAccount(accountId)!;
  const earliest = q.get(db, "SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND deleted = 0", accountId) as Row;
  // Coverage starts at the earliest of the balance's date and the start of what this import covers: its window, or its
  // oldest posted row. Older rows already here don't move it, or rows a later file puts between them and the import would
  // count twice. Without either it is the oldest row, leaving out ones only another app's history knows: they say nothing
  // about what the bank covers, and undoing that import takes them away. The starting balance still comes before them.
  const banked = q.get(
    db,
    `SELECT MIN(date) AS d FROM transactions t WHERE account_id = ? AND deleted = 0
       AND (NOT EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND r.source LIKE 'history:%')
         OR EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND r.source NOT LIKE 'history:%' AND ${notUndone("r")}))`,
    accountId,
  ) as Row;
  const covered = windowStart || importedDates.length ? [windowStart, importedDates[0]] : [banked?.d];
  const from = [...covered, balanceDate].filter(Boolean).sort()[0] ?? new Date().toISOString().slice(0, 10);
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
    { accountId, amount, ...(through ? { through } : {}) },
  );
}

/**
 * A posted amount appeared on a date the starting balance already covers:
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

/** The accounts whose starting balances wait to be worked out (`startingBalancesOnce`). */
const batches = new WeakMap<Ledger, Set<string>>();

/**
 * Many removals with each account's starting balance worked out once, at the end: working it out reads every row of the
 * account. Inside `fn` the starting balance rows are stale, so read no totals there. `mark` is for a change that is taken
 * back: call what it returns after the rollback. `write: false` leaves them as they are, for a dry run that reads none.
 */
export function startingBalancesOnce<T>(ledger: Ledger, fn: (mark: () => () => void) => T, { write = true } = {}): T {
  if (batches.has(ledger)) throw new Error("Starting balances are already being collected.");
  batches.set(ledger, new Set());
  let accounts: Set<string>;
  let result: T;
  try {
    result = fn(() => {
      const then = new Set(batches.get(ledger));
      return () => void batches.set(ledger, then);
    });
    accounts = batches.get(ledger)!;
  } finally {
    batches.delete(ledger);
  }
  if (write) for (const id of accounts) recomputeStartingBalance(ledger, id);
  return result;
}

/**
 * Put an account's starting balance right from scratch, from the amount it was created with and the rows it counted
 * (openingAmount). A row it counted stays counted even if the bank later moves its date earlier. Dated the day before
 * the account's oldest transaction. Run after anything that removes or splits rows (a merged duplicate, an undone
 * import, an unmatched record), which the per-row adjustments don't see. Does nothing when it is already right.
 * Rows typed by hand never count: they were never in a starting balance (see applyBankUpdate). The exception is a
 * row gmoney added as the other side of a transfer the user marked (markTransfer): dated before the balance's
 * coverage, that money was already in it. Migration 10
 * repaired existing data before that rule, except for merged copies; the next recompute of such an account applies it.
 *
 * `amountOnly` leaves the row alone when just its date would change: after an undone move, a date moved for a row typed
 * since would make the undo of an older action find the balance changed.
 */
export function recomputeStartingBalance(ledger: Ledger, accountId: string, { amountOnly = false } = {}) {
  // Undo's `amountOnly` is never put off.
  const waiting = amountOnly ? undefined : batches.get(ledger);
  if (waiting) return void waiting.add(accountId);
  const db = ledger.db;
  const sb = q.get(db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", accountId)?.f as string | undefined;
  if (!sb || !from) return;
  if (isFromHistory(db, sb)) return applyHistoryStartingBalance(ledger, accountId, sb, amountOnly);
  const created = q.get(db, "SELECT seq, data FROM events WHERE type = 'transaction.starting_balance' AND entity_id = ? ORDER BY seq LIMIT 1", sb.id);
  const base = created?.data ? (JSON.parse(created.data as string).amount as number | undefined) : undefined;
  if (typeof base !== "number") return;
  const oldest = q.get(db, "SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0", accountId)?.d as string | null;
  const amount = openingAmount(db, accountId, base, openedThrough(created!.data as string), created!.seq as number, from);
  const date = shift(oldest && oldest < from ? oldest : from, -1);
  const patch: Row = {};
  if (amount !== sb.amount) patch.amount = amount;
  if (date !== sb.date) patch.date = date;
  if (!Object.keys(patch).length || (amountOnly && patch.amount === undefined)) return;
  ledger.updateRow("transactions", sb.id, patch, "transaction.starting_balance_adjusted", { extra: { delta: sb.amount - amount, recomputed: true } });
}

/**
 * What a bank's starting balance, created at event `seq` with amount `base`, should be now.
 *
 * A row was *counted* if it existed then, was in this account, was posted, wasn't hidden and was dated no later than
 * `through`. So the amount is `base`,
 * - less every row not counted that is from a bank and posted (`POSTED`) before the coverage `from`,
 * - plus every counted row hidden since (merged away, deleted, or its import undone), at the amount it was counted at, unless
 *   another row took its place: a live row that wasn't counted, dated on or after `from`, that it was merged into or
 *   that holds a record which was on it.
 */
function openingAmount(db: Db, accountId: string, base: number, through: string, seq: number, from: string): number {
  const rows = q.all(
    db,
    `SELECT o.id, ${POSTED} AS date, o.amount, o.pending, o.deleted, o.manual, ${asOf("amount")} AS was_amount, ${asOf("date")} AS was_date,
            ${asOf("pending")} AS was_pending, ${asOf("deleted")} AS was_deleted, ${asOf("account_id")} AS was_account,
            (SELECT MIN(e.seq) FROM events e WHERE e.entity_id = o.id) AS first_seq,
            (SELECT e.type FROM events e WHERE e.entity_id = o.id ORDER BY e.seq LIMIT 1) AS first_type,
            (SELECT json_extract(e.data, '$.into') FROM events e WHERE e.entity_id = o.id AND e.type = 'transaction.merged' ORDER BY e.seq DESC LIMIT 1) AS into_id,
            EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.type = 'transaction.import_undone') AS undone,
            -- Undoing a history import hides its rows without an event of their own.
            EXISTS (SELECT 1 FROM import_batches b JOIN events e ON e.entity_id = b.id AND e.type = 'batch.undone' AND e.seq > :seq
                     WHERE b.id = o.created_batch_id AND b.source LIKE 'history:%') AS history_undone,
            EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.type = 'transaction.deleted') AS removed,
            (SELECT COALESCE(json_extract(e.data, '$.of'), e.type) FROM events e WHERE e.entity_id = o.id AND e.seq < :seq AND json_extract(e.data, '$.after.deleted') = 1
              ORDER BY e.seq DESC LIMIT 1) AS hidden_by, EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.type = 'transaction.deleted' AND e.seq < :seq) AS deleted_before,
            EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = o.id) AS reported
       FROM transactions o WHERE o.account_id = :account AND o.is_starting_balance = 0`,
    { account: accountId, seq },
  );
  // A merge that was taken back gave its row's place to nobody.
  for (const r of rows) {
    if (!r.into_id) continue;
    const merge = standingEvents(db, r.id as string, ["transaction.merged"]).at(-1);
    r.into_id = merge ? (JSON.parse(merge.data as string).into as string) : null;
  }
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  // Deleted by the person when the balance was worked out, so the figure took its money in. Treated as counted, once
  // that money is taken back out: hidden, it goes back in like any counted row that is gone.
  const absorbed = (r: Row) =>
    r.first_seq < seq && r.was_deleted && r.was_account === accountId && !r.was_pending && r.was_date <= through &&
    (["transaction.deleted", "transaction.put_back"].includes(r.hidden_by) || (r.hidden_by === "transaction.import_undone" && r.deleted_before));
  const counted = (r: Row) =>
    absorbed(r) || (r.first_seq < seq && r.was_date <= through && r.was_account === accountId && !r.was_pending && (r.history_undone && !r.into_id ? true : !r.was_deleted));
  const takesPlaces = (r: Row | undefined): r is Row => !!r && !r.deleted && !r.pending && r.date >= from && !counted(r);

  let amount = base;
  for (const r of rows) {
    if (absorbed(r)) amount -= r.was_amount as number;
    if (r.deleted || r.pending || r.date >= from || counted(r)) continue;
    // A row entered by hand was never in the bank's balance (a later bank match moves nothing), except the other side
    // of a transfer the user marked, which gmoney added: it moved money the balance already held (commands.ts).
    if (r.manual ? r.first_type === TRANSFER_SIDE_ADDED && r.first_seq > seq : r.reported) amount -= r.amount as number;
  }

  const gone = rows.filter((r) => r.deleted && (r.into_id || r.undone || r.history_undone || r.removed) && counted(r));
  if (!gone.length) return amount;
  // Which rows each moved record had been on, by the row it moved to since the balance was created.
  const wasOn = new Map<string, Set<string>>();
  for (const m of q.all(
    db,
    `SELECT json_extract(s.data, '$.after.transaction_id') AS now_on,
            (SELECT json_group_array(json_extract(e.data, '$.undo.before.transaction_id')) FROM events e
              WHERE e.entity_id = s.entity_id AND e.type IN ('record.relinked', 'record.reimported')) AS was_on
       FROM events s WHERE s.type IN ('record.relinked', 'record.reimported') AND s.seq > ? AND s.entity_id IN (SELECT r.id FROM imported_records r WHERE r.transaction_id = json_extract(s.data, '$.after.transaction_id'))`,
    seq,
  )) {
    const set = wasOn.get(m.now_on as string) ?? new Set<string>();
    for (const id of JSON.parse(m.was_on as string) as string[]) set.add(id);
    wasOn.set(m.now_on as string, set);
  }
  /** The row a merged one ended up in. */
  const end = (r: Row) => {
    const seen = new Set<string>();
    let at = r;
    while (at.deleted && at.into_id && !seen.has(at.id) && byId.has(at.into_id)) {
      seen.add(at.id);
      at = byId.get(at.into_id)!;
    }
    return at;
  };
  const places = [...wasOn].filter(([id]) => takesPlaces(byId.get(id)));
  const used = new Set<string>();
  const replaced = new Set<string>();
  const take = (old: Row, by: string | undefined) => {
    if (!by || used.has(by) || replaced.has(old.id)) return;
    used.add(by);
    replaced.add(old.id);
  };
  // Its own record first, then where it was merged, then a record split off the row it was merged into.
  for (const r of gone) take(r, places.find(([id, ids]) => !used.has(id) && ids.has(r.id))?.[0]);
  for (const r of gone) if (r.into_id && takesPlaces(end(r))) take(r, end(r).id);
  for (const r of gone) if (r.into_id) take(r, places.find(([id, ids]) => !used.has(id) && ids.has(end(r).id))?.[0]);
  for (const r of gone) if (!replaced.has(r.id)) amount += r.was_amount as number;
  return amount;
}

/**
 * Whether a row typed by hand was in this account when the bank's starting balance was worked out, and so was taken into
 * it. Whether the bank's balance then already held that purchase can't be known, so such a row can't be folded into the
 * bank's row (useBankAmount).
 */
export function inStartingBalance(db: Db, row: Row): boolean {
  const at = opening(db, row.account_id);
  return !!at && existedIn(db, row, at.seq) && wasAt(db, row, at.seq).date <= at.through;
}

/**
 * Whether the account's starting balance was worked out from this row: it was there then, in this account, posted and not
 * hidden. Such a row can't be moved away, since no account has to work out a figure without it.
 */
export function countedInStartingBalance(db: Db, row: Row): boolean {
  const at = opening(db, row.account_id);
  if (!at || !existedIn(db, row, at.seq)) return false;
  const was = wasAt(db, row, at.seq);
  return !was.pending && !was.deleted && was.date <= at.through;
}

/**
 * The event that made the account's starting balance, and the last day that bank balance reached, or null. One from
 * another app's history never counts rows.
 */
function opening(db: Db, accountId: string): { seq: number; through: string } | null {
  const sb = q.get(db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  if (!sb || isFromHistory(db, sb)) return null;
  const created = q.get(db, "SELECT seq, data FROM events WHERE entity_id = ? AND type = 'transaction.starting_balance' ORDER BY seq LIMIT 1", sb.id);
  return created ? { seq: created.seq as number, through: openedThrough(created.data as string | null) } : null;
}

/** The `through` of a `transaction.starting_balance` event. */
function openedThrough(data: string | null): string {
  return (JSON.parse(data ?? "{}") as { through?: string }).through ?? ANY_DAY;
}

function wasAt(db: Db, row: Row, seq: number): Row {
  return q.get(db, `SELECT ${asOf("date")} AS date, ${asOf("pending")} AS pending, ${asOf("deleted")} AS deleted FROM transactions o WHERE o.id = :id`, { id: row.id, seq })!;
}

function existedIn(db: Db, row: Row, seq: number): boolean {
  return !!q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND seq < ? LIMIT 1", row.id, seq) && accountAt(db, row.id, seq) === row.account_id;
}

/** A starting balance a history import made (history-import.ts): its batch is a `history:` one. */
export function isFromHistory(db: Db, sb: Row): boolean {
  if (!sb.created_batch_id) return false;
  return isHistorySource(q.get(db, "SELECT source FROM import_batches WHERE id = ?", sb.created_batch_id)?.source as string | undefined);
}

/**
 * The rule for an opening balance taken from another app's history. Its amount is that app's opening balance (kept in
 * the row's `transaction.starting_balance` event) minus every row posted (`POSTED`) before `starting_balance_from` that the
 * app didn't list (no `history:` record) and nobody typed by hand: the app lists what it knows, so a row from before it
 * began must be inside its opening balance. Dated the day before the account's oldest row. It reads only the rows as
 * they are, so it is safe to apply again, after any change. `starting_balance_from` never moves.
 */
function applyHistoryStartingBalance(ledger: Ledger, accountId: string, sb: Row, amountOnly = false) {
  const db = ledger.db;
  const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", accountId)?.f as string | undefined;
  const created = q.get(db, "SELECT data FROM events WHERE type = 'transaction.starting_balance' AND entity_id = ? ORDER BY seq LIMIT 1", sb.id);
  const base = created?.data ? (JSON.parse(created.data as string).amount as number | undefined) : undefined;
  if (!from || typeof base !== "number") return;
  const before = q.get(
    db,
    `SELECT COALESCE(SUM(o.amount), 0) AS s FROM transactions o
      WHERE o.account_id = ? AND o.deleted = 0 AND o.pending = 0 AND o.is_starting_balance = 0 AND ${POSTED} < ?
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
  if (!Object.keys(patch).length || (amountOnly && patch.amount === undefined)) return;
  ledger.updateRow("transactions", sb.id, patch, "transaction.starting_balance_adjusted", { extra: { delta: sb.amount - amount, recomputed: true } });
}
