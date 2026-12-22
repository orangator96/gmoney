// What arrived in tracking-only investment accounts since a time, for Today (docs/specs/2026-12-22-today). Read only.
import { q, type Db } from "./db.ts";

export type ActivityKind = "dividend" | "interest" | "contribution" | "purchase" | "sale" | "fee";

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

/** In the order they're listed. */
const WORDS: [ActivityKind, RegExp][] = [
  ["dividend", /\b(dividends?|div)\b/i],
  ["interest", /\binterest\b/i],
  ["contribution", /\b(contributions?|contrib)\b/i],
  ["purchase", /\b(purchase[ds]?|buy|bought)\b/i],
  ["sale", /\b(sale|sell|sold|redemption)\b/i],
  ["fee", /\bfees?\b/i],
];

/**
 * A kind read from the bank's description, or null. A reinvestment is a purchase. A description that names two kinds
 * (a purchase of a fund with "dividend" in its name) isn't clear.
 */
export function activityKind(description: string | null): ActivityKind | null {
  if (!description) return null;
  if (/\breinvest/i.test(description)) return "purchase";
  const found = WORDS.filter(([, re]) => re.test(description));
  return found.length === 1 ? found[0]![0] : null;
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
    kinds: unclear ? null : WORDS.filter(([k]) => kinds.has(k)).map(([kind]) => ({ kind, count: kinds.get(kind)! })),
  }));
}
