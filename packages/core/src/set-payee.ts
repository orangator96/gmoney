import { q, type Row } from "./db.ts";
import { reguessWaiting } from "./categorize.ts";
import type { Ledger } from "./ledger.ts";
import { descriptionKey } from "./payee.ts";
import { settleProposals } from "./proposals.ts";
import { CommandError } from "./types.ts";

/**
 * The payee for a name the user typed. Payee names match without regard to case, so typing "AT&T" finds the payee
 * an import named "At&t"; the user's capitals then become the payee's name, everywhere it shows. All-lowercase
 * typing ("starbucks") is taken as a shortcut and leaves the stored name as it is.
 */
export function payeeAsTyped(ledger: Ledger, typed: string): string {
  const name = typed.trim();
  const id = ledger.ensurePayee(name);
  const current = q.get(ledger.db, "SELECT name FROM payees WHERE id = ?", id);
  // "Starting Balance" is gmoney's own payee, found by its exact name: typing it reuses it, never renames it.
  if (current && current.name !== name && current.name !== "Starting Balance" && name !== name.toLowerCase()) ledger.updateRow("payees", id, { name }, "payee.renamed", { extra: { how: "case" } });
  return id;
}

/**
 * Name a transaction's payee. With `learn` (the default) the cleaned bank description is remembered as this payee and
 * the other rows waiting for review with the same description follow; a bulk change that gives rows sharing a
 * description different names (one check number each) turns that off, or each row would rename the others.
 */
export function setPayeeOn(ledger: Ledger, t: Row, payee: string, version: number, opts: { learn?: boolean } = {}) {
  const db = ledger.db;
  const name = payee.trim();
  if (!name) throw new CommandError("Payee can't be empty");
  const payeeId = payeeAsTyped(ledger, name);
  ledger.updateRow("transactions", t.id, { payee_id: payeeId, user_touched: 1 }, "transaction.payee_set", { expectedVersion: version });
  settleProposals(ledger, t.id, { how: "payee" });
  if (t.bank_description && opts.learn !== false) {
    // Learn the rename: this cleaned bank description now means this payee.
    const key = descriptionKey(t.bank_description);
    const alias = q.get(db, "SELECT payee_id FROM payee_aliases WHERE key = ?", key);
    if (!alias) ledger.insertRow("payee_aliases", { key, payee_id: payeeId }, "payee.alias_learned", {}, { pk: "key" });
    else if (alias.payee_id !== payeeId) ledger.updateRow("payee_aliases", key, { payee_id: payeeId }, "payee.alias_learned", { pk: "key" });
    // The same name on the other rows waiting for review with this description.
    const alsoUpdated = reguessWaiting(ledger, { onlyKey: key, skipId: t.id });
    return { ...ledger.getTransaction(t.id), alsoUpdated };
  }
  return { ...ledger.getTransaction(t.id), alsoUpdated: 0 };
}
