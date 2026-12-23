// The payee reads behind the payees page, the add row and the assistants' payee search.
import { q, type Db } from "./db.ts";
import { categoryVisible } from "./categories.ts";
import { payeeDefaults } from "./categorize.ts";

export interface Payee {
  id: string;
  name: string;
  version: number;
  hidden: boolean;
  /** live transactions */
  n: number;
  /** the latest date of a live transaction */
  lastUsed: string | null;
  /** the bank descriptions and bank payee names learned for it (a shared description is listed under its usual payee) */
  descriptions: string[];
  defaultCategoryId: string | null;
}

/** Most used first. `onlyId` reads one. "Starting Balance" is left out. */
export function payeeList(db: Db, onlyId?: string): Payee[] {
  const defaults = payeeDefaults(db);
  const described = new Map<string, Set<string>>();
  const aliases = onlyId ? q.all(db, "SELECT key, payee_id FROM payee_aliases WHERE payee_id = ?", onlyId) : q.all(db, "SELECT key, payee_id FROM payee_aliases");
  for (const a of aliases) {
    const text = String(a.key).replace(/^bank:/, "");
    if (!text) continue;
    let set = described.get(a.payee_id);
    if (!set) described.set(a.payee_id, (set = new Set()));
    set.add(text);
  }
  return q
    .all(
      db,
      `SELECT p.id, p.name, p.version, p.hidden_at,
         (SELECT COUNT(*) FROM transactions t WHERE t.payee_id = p.id AND t.deleted = 0) AS n,
         (SELECT MAX(t.date) FROM transactions t WHERE t.payee_id = p.id AND t.deleted = 0) AS last_used
       FROM payees p WHERE p.name != 'Starting Balance' ${onlyId ? "AND p.id = ?" : ""} ORDER BY n DESC, p.name COLLATE NOCASE`,
      ...(onlyId ? [onlyId] : []),
    )
    .map((r) => {
      const d = defaults.get(r.id) ?? null;
      return {
        id: r.id as string,
        name: r.name as string,
        version: r.version as number,
        hidden: !!r.hidden_at,
        n: r.n as number,
        lastUsed: (r.last_used as string | null) ?? null,
        descriptions: [...(described.get(r.id) ?? [])].sort(),
        defaultCategoryId: d && categoryVisible(db, d) ? d : null,
      };
    });
}
