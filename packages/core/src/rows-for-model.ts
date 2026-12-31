import { mixedRow, payeeDefaults } from "./categorize.ts";
import { descriptionKey, isBlankCheck } from "./payee.ts";
import { categoryVisible } from "./categories.ts";
import { q } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { takesCategorySuggestion } from "./proposals.ts";
import { CASH_TYPES, trainingFilter } from "./training.ts";

/** What a model is asked about one row. */
export interface ModelRow {
  id: string;
  payeeId: string | null;
  payee: string | null;
  description: string;
  /** cents, negative for money out */
  amount: number;
}

export interface RowsForModel {
  /** Leave out the rows this provider and model were already asked about for this feature. */
  notAsked?: { feature: string; providerId: string; model: string };
  limit?: number;
}

/**
 * The rows a model may be asked to categorize, newest first: waiting, with no category, and ones a suggestion would be
 * taken for (`takesCategorySuggestion`). Pending rows wait until they post, since their description can change, and rows
 * a person typed (no bank description) are left out.
 */
export function rowsForModel(ledger: Ledger, opts: RowsForModel = {}): ModelRow[] {
  const a = opts.notAsked;
  const rows = q.all(
    ledger.db,
    `SELECT t.*, p.name AS payee_name FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id
     WHERE t.deleted = 0 AND t.approved = 0 AND t.pending = 0 AND t.category_id IS NULL AND TRIM(COALESCE(t.bank_description, '')) != ''
     ${a ? "AND NOT EXISTS (SELECT 1 FROM ai_asked x WHERE x.transaction_id = t.id AND x.feature = ? AND x.provider_id = ? AND x.model = ?)" : ""}
     ORDER BY t.date DESC, t.created_at DESC, t.id DESC`,
    ...(a ? [a.feature, a.providerId, a.model] : []),
  );
  const out: ModelRow[] = [];
  for (const t of rows) {
    if (opts.limit != null && out.length >= opts.limit) break;
    // Nothing about a store charge that could be anything tells a model more than it told gmoney.
    if (!takesCategorySuggestion(ledger, t) || mixedRow(ledger.db, { description: t.bank_description as string, key: descriptionKey(t.bank_description as string), payeeId: (t.payee_id as string | null) ?? null })) continue;
    // Nor about a check nobody has named: a number and an amount.
    if (isBlankCheck(t.bank_description as string) && isBlankCheck((t.payee_name as string | null) ?? "Check")) continue;
    out.push({ id: t.id as string, payeeId: (t.payee_id as string | null) ?? null, payee: (t.payee_name as string | null) ?? null, description: t.bank_description as string, amount: t.amount as number });
  }
  return out;
}

/** How the person files one payee. */
export interface CategoryExample {
  payee: string;
  categoryId: string;
  /** How many rows stand behind it */
  count: number;
}

/** Each payee's default category, from the rows the person approved or categorized, the most used first. */
export function categoryExamples(ledger: Ledger): CategoryExample[] {
  const db = ledger.db;
  const usual = payeeDefaults(db);
  return q
    .all(db, `SELECT t.payee_id AS id, (SELECT name FROM payees WHERE id = t.payee_id) AS payee, COUNT(*) AS n ${trainingFilter("t.payee_id IS NOT NULL")} GROUP BY t.payee_id ORDER BY n DESC, payee`, ...CASH_TYPES)
    .flatMap((r) => {
      const categoryId = usual.get(r.id as string);
      return categoryId && r.payee && categoryVisible(db, categoryId) ? [{ payee: r.payee as string, categoryId, count: r.n as number }] : [];
    });
}

/** An approved row a model can be tested on: `categoryId` is the right answer. */
export interface GuessTestRow extends ModelRow {
  accountId: string;
  categoryId: string;
}

/**
 * The newest approved, categorized row of each of the `limit` payees used last, from the rows the guessers learn from
 * (no transfers, splits or starting balances). Read only.
 */
export function guessTestRows(ledger: Ledger, limit = 100): GuessTestRow[] {
  const db = ledger.db;
  const rows = q.all(
    db,
    `SELECT t.id, t.payee_id, (SELECT name FROM payees WHERE id = t.payee_id) AS payee, t.bank_description, t.amount, t.account_id, t.category_id
     ${trainingFilter("t.approved = 1 AND t.payee_id IS NOT NULL")} ORDER BY t.date DESC, t.created_at DESC, t.rowid DESC`,
    ...CASH_TYPES,
  );
  const seen = new Set<string>();
  const out: GuessTestRow[] = [];
  for (const t of rows) {
    if (out.length >= limit) break;
    const payeeId = t.payee_id as string;
    const description = (t.bank_description as string | null) ?? (t.payee as string);
    if (mixedRow(db, { description, key: descriptionKey(description), payeeId })) continue;
    if (seen.has(payeeId) || !t.payee || !categoryVisible(db, t.category_id as string)) continue;
    seen.add(payeeId);
    out.push({ id: t.id as string, payeeId, payee: t.payee as string, description, amount: t.amount as number, accountId: t.account_id as string, categoryId: t.category_id as string });
  }
  return out;
}

/** These rows as a model would be asked about them, whatever their state; deleted and unknown ids are left out. */
export function modelRows(ledger: Ledger, ids: string[]): ModelRow[] {
  return q
    .all(
      ledger.db,
      `SELECT t.id, t.payee_id, p.name AS payee_name, t.bank_description, t.amount FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id
       WHERE t.deleted = 0 AND t.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ids),
    )
    .map((t) => ({ id: t.id as string, payeeId: (t.payee_id as string | null) ?? null, payee: (t.payee_name as string | null) ?? null, description: (t.bank_description as string | null) || ((t.payee_name as string | null) ?? ""), amount: t.amount as number }));
}
