// Pairs of rows that look like one transaction entered twice, for an assistant to judge
// (docs/specs/2026-12-29-assistant-fixes). Everything here only reads.
import { q, type Row } from "./db.ts";
import { sourceLabel } from "./history.ts";
import { notUndone } from "./history-records.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff } from "./match.ts";
import { reportDay } from "./report.ts";
import { CommandError } from "./types.ts";

export const DUPLICATE_PAGE = 100;
/** How far apart two copies of one transaction can be dated. */
export const DUPLICATE_APART = 3;

export interface DuplicateSide {
  row: NonNullable<ReturnType<Ledger["getTransaction"]>>;
  /** The row on the other side, when this one is a linked transfer. */
  otherSide: NonNullable<ReturnType<Ledger["getTransaction"]>> | null;
  /** Each import or connection that brought it, oldest first; empty for a row typed by hand. */
  broughtBy: { label: string; at: string }[];
}

export interface DuplicatePair {
  /** The two, the older date first. */
  rows: [DuplicateSide, DuplicateSide];
  /** One import listed both, which usually means two real purchases. */
  sameImport: boolean;
}

export interface DuplicatePage {
  total: number;
  pairs: DuplicatePair[];
  /** Pass as `cursor` for the next page; null on the last. */
  next: string | null;
}

export interface DuplicateQuery {
  accountId: string;
  /** A pair is listed when either row is dated inside these. */
  dateFrom?: string;
  dateTo?: string;
  cursor?: string;
  /** Pairs a page, at most `DUPLICATE_PAGE`, which is also what it is when left out. */
  limit?: number;
}

/**
 * The imports that listed a row: the one that created each of its records, and the last one of the same source that
 * reported it again. A later sync that lists two rows side by side says as much as the first one would have.
 * A rereading after a corrected import setting (`reapplyRecords`) lists nothing, and neither does an undone import:
 * when one of those saw the record last, only the creating import counts.
 */
function importsOf(ledger: Ledger, transactionId: string) {
  const db = ledger.db;
  const records = q.all(
    db,
    `SELECT source, batch_id, account_id, first_seen_at, last_seen_at FROM imported_records WHERE transaction_id = ? AND ${notUndone("imported_records")} ORDER BY first_seen_at, rowid`,
    transactionId,
  );
  const listed = new Set<string>();
  const brought = new Map<string, { label: string; at: string }>();
  for (const r of records) {
    const created = r.batch_id ? q.get(db, "SELECT started_at FROM import_batches WHERE id = ?", r.batch_id) : undefined;
    // The newest, whatever became of it: falling back past it would name an import that may never have listed the row.
    const seen = q.get(db, "SELECT id, undone FROM import_batches WHERE source = ? AND started_at <= ? ORDER BY started_at DESC, rowid DESC LIMIT 1", r.source, r.last_seen_at);
    if (r.batch_id) listed.add(r.batch_id as string);
    if (seen && !seen.undone && !q.get(db, "SELECT 1 FROM events WHERE batch_id = ? AND type = 'batch.reapplied'", seen.id)) listed.add(seen.id as string);
    const key = (r.batch_id as string | null) ?? `${r.source}`;
    if (!brought.has(key)) brought.set(key, { label: sourceLabel(ledger, r.source as string, r.batch_id as string | null, r.account_id as string), at: (created?.started_at ?? r.first_seen_at) as string });
  }
  return { listed, broughtBy: [...brought.values()] };
}

/** Each import or connection that brought a row, oldest first. */
export const broughtBy = (ledger: Ledger, transactionId: string) => importsOf(ledger, transactionId).broughtBy;

/** Whether one import listed both rows, which usually means two real purchases. */
export function listedTogether(ledger: Ledger, a: string, b: string): boolean {
  const theirs = importsOf(ledger, b).listed;
  return [...importsOf(ledger, a).listed].some((id) => theirs.has(id));
}

/** Whether the person chose to keep these two apart. */
export function keptApart(db: Ledger["db"], a: string, b: string): boolean {
  return !!q.get(db, "SELECT 1 FROM match_suggestions WHERE kind = 'duplicate' AND status = 'rejected' AND ((transaction_id = ? AND other_transaction_id = ?) OR (transaction_id = ? AND other_transaction_id = ?))", a, b, b, a);
}

/**
 * Pairs in one account with the same amount, at most `DUPLICATE_APART` days apart, newest first. Deleted rows,
 * starting balances and pairs the person chose to keep apart are left out.
 */
export function findDuplicates(ledger: Ledger, { accountId, dateFrom, dateTo, cursor, limit }: DuplicateQuery): DuplicatePage {
  const db = ledger.db;
  if (!q.get(db, "SELECT 1 FROM accounts WHERE id = ?", accountId)) throw new CommandError("There's no account with that id.", "not_found");
  if (dateFrom) reportDay(dateFrom, "dateFrom");
  if (dateTo) reportDay(dateTo, "dateTo");
  const offset = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new CommandError("That cursor isn't one of ours.", "bad_query");

  const rows = q.all(db, "SELECT id, date, amount FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0 ORDER BY amount, date, created_at, id", accountId);
  const apart = new Set(
    q.all(db, "SELECT transaction_id AS a, other_transaction_id AS b FROM match_suggestions WHERE kind = 'duplicate' AND status = 'rejected'").flatMap((s) => [`${s.a} ${s.b}`, `${s.b} ${s.a}`]),
  );
  const inside = (t: Row) => (!dateFrom || (t.date as string) >= dateFrom) && (!dateTo || (t.date as string) <= dateTo);
  const found: [Row, Row][] = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const [a, b] = [rows[i]!, rows[j]!];
      if (a.amount !== b.amount || Math.abs(dayDiff(b.date as string, a.date as string)) > DUPLICATE_APART) break;
      if ((inside(a) || inside(b)) && !apart.has(`${a.id} ${b.id}`)) found.push([a, b]);
    }
  }
  found.sort(([a1, b1], [a2, b2]) => (b2.date as string).localeCompare(b1.date as string) || (a2.date as string).localeCompare(a1.date as string) || (a1.id as string).localeCompare(a2.id as string) || (b1.id as string).localeCompare(b2.id as string));

  const side = (id: string) => {
    const row = ledger.getTransaction(id)!;
    const peer = q.get(db, "SELECT transfer_peer_id AS id FROM transactions WHERE id = ?", id)!.id as string | null;
    const { listed, broughtBy } = importsOf(ledger, id);
    return { listed, side: { row, otherSide: (peer && ledger.getTransaction(peer)) || null, broughtBy } };
  };
  const size = Math.max(1, Math.min(Math.trunc(limit ?? DUPLICATE_PAGE), DUPLICATE_PAGE));
  const pairs = found.slice(offset, offset + size).map(([a, b]): DuplicatePair => {
    const [x, y] = [side(a.id as string), side(b.id as string)];
    return { rows: [x.side, y.side], sameImport: [...x.listed].some((id) => y.listed.has(id)) };
  });
  return { total: found.length, pairs, next: offset + size < found.length ? String(offset + size) : null };
}
