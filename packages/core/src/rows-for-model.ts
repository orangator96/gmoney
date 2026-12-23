import { payeeDefaults } from "./categorize.ts";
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
    if (!takesCategorySuggestion(ledger, t)) continue;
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
