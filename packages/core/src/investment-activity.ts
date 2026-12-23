// What arrived in tracking-only investment accounts since a time, for Today (docs/specs/2026-12-22-today). Read only.
import { q, type Db } from "./db.ts";
import { ACTIVITY_WORDS, activityKind, type ActivityKind } from "./activity-kind.ts";

export { activityKind, type ActivityKind };

export interface InvestmentActivity {
  accountId: string;
  name: string;
  count: number;
  /** How many of each kind; null when any row's kind isn't clear from the bank's description. */
  kinds: { kind: ActivityKind; count: number }[] | null;
  /** Money in only, whole cents. */
  moneyIn: number;
  transactionIds: string[];
}

/**
 * Rows a bank connection first brought in after `since` (an ISO time), whatever date the bank gives them: one entry per
 * open tracking-only investment account that has any. Rows from files, hand entry and starting balances don't count.
 */
export function investmentActivity(db: Db, since: string): InvestmentActivity[] {
  const rows = q.all(
    db,
    `SELECT t.id, t.amount, t.bank_description, a.id AS account_id, a.name
     FROM transactions t JOIN accounts a ON a.id = t.account_id JOIN import_batches b ON b.id = t.created_batch_id
     WHERE t.created_at > ? AND t.deleted = 0 AND t.is_starting_balance = 0 AND a.closed = 0 AND a.on_budget = 0 AND a.type = 'investment'
       AND b.source LIKE 'simplefin:%'
     ORDER BY a.sort_order IS NULL, a.sort_order, a.name COLLATE NOCASE, a.id`,
    since,
  );
  const accounts = new Map<string, { entry: InvestmentActivity; kinds: Map<ActivityKind, number>; unclear: boolean }>();
  for (const r of rows) {
    let at = accounts.get(r.account_id as string);
    if (!at) {
      at = { entry: { accountId: r.account_id as string, name: r.name as string, count: 0, kinds: null, moneyIn: 0, transactionIds: [] }, kinds: new Map(), unclear: false };
      accounts.set(at.entry.accountId, at);
    }
    at.entry.count++;
    at.entry.moneyIn += Math.max(0, r.amount as number);
    at.entry.transactionIds.push(r.id as string);
    const kind = activityKind(r.bank_description as string | null);
    if (kind) at.kinds.set(kind, (at.kinds.get(kind) ?? 0) + 1);
    else at.unclear = true;
  }
  return [...accounts.values()].map(({ entry, kinds, unclear }) => ({
    ...entry,
    kinds: unclear ? null : ACTIVITY_WORDS.filter(([k]) => kinds.has(k)).map(([kind]) => ({ kind, count: kinds.get(kind)! })),
  }));
}
