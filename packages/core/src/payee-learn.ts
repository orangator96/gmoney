// Where a payee's name came from, learned when the payee is merged away or renamed, so the next import doesn't bring it back.
import { q, type Db, type Row } from "./db.ts";
import { bankAliasKey, bankPayeeOf, learnBankPayee } from "./categorize.ts";
import type { Ledger } from "./ledger.ts";
import { descriptionKey } from "./payee.ts";

export interface PayeeSources {
  /** its rows, deleted ones too (they still point at the payee) */
  rows: Row[];
  /** the cleaned bank descriptions of those rows */
  keys: Set<string>;
  /** the bank's own payee name, when a row has this payee's name because the bank gave it */
  stated: string | null;
}

export function payeeSources(db: Db, payee: { id: string; name: string }): PayeeSources {
  const rows = q.all(db, "SELECT id, bank_description, amount FROM transactions WHERE payee_id = ?", payee.id);
  const keys = new Set<string>();
  let stated: string | null = null;
  for (const t of rows) {
    const name: string | null = stated ? null : bankPayeeOf(db, t.id, t.amount);
    if (name?.toUpperCase() === String(payee.name).toUpperCase()) stated = name;
    if (t.bank_description) keys.add(descriptionKey(t.bank_description));
  }
  return { rows, keys, stated };
}

/** Every description becomes an alias of `payeeId`, unless it already means a payee. */
export function learnDescriptions(ledger: Ledger, keys: Iterable<string>, payeeId: string) {
  for (const key of keys) {
    if (!q.get(ledger.db, "SELECT 1 FROM payee_aliases WHERE key = ?", key)) ledger.insertRow("payee_aliases", { key, payee_id: payeeId, split_at: null }, "payee.alias_learned", {}, { pk: "key" });
  }
}

/** Unless a rename already said what the bank's payee means. */
export function learnStated(ledger: Ledger, stated: string | null, payeeId: string) {
  if (stated && !q.get(ledger.db, "SELECT 1 FROM payee_aliases WHERE key = ?", bankAliasKey(stated))) learnBankPayee(ledger, stated, payeeId);
}
