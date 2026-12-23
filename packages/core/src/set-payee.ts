import { q, type Row } from "./db.ts";
import { reguessWaiting } from "./categorize.ts";
import type { Ledger } from "./ledger.ts";
import { descriptionKey } from "./payee.ts";
import { findChangeBack, putBack } from "./payee-back.ts";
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
 * the other rows waiting for review with the same description follow; a bulk change turns that off where rows outside
 * it would be renamed. Changing a followed row back (payee-back.ts) splits the description instead: it then has a
 * usual payee and more than one name, and a rename changes only its row and teaches the chooser (payee-split.ts).
 * `followed` is how many other rows got another payee; `split` whether the description covers more than one.
 */
export function setPayeeOn(ledger: Ledger, t: Row, payee: string, version: number, opts: { learn?: boolean; changeBack?: boolean } = {}) {
  const db = ledger.db;
  const name = payee.trim();
  if (!name) throw new CommandError("Payee can't be empty");
  const payeeId = payeeAsTyped(ledger, name);
  const key = t.bank_description && opts.learn !== false ? descriptionKey(t.bank_description) : null;
  const alias = key ? q.get(db, "SELECT payee_id, split_at FROM payee_aliases WHERE key = ?", key) : undefined;
  // Asked before the write below, which makes this a row a person named.
  const back = key && alias && !alias.split_at && opts.changeBack !== false ? findChangeBack(ledger, t, key, alias.payee_id, payeeId) : null;
  ledger.updateRow("transactions", t.id, { payee_id: payeeId, user_touched: 1 }, "transaction.payee_set", { expectedVersion: version });
  settleProposals(ledger, t.id, { how: "payee" });

  const updated = new Set<string>();
  const followed = new Set<string>();
  const changed = (id: string, payeeMoved: boolean) => {
    updated.add(id);
    if (payeeMoved) followed.add(id);
  };
  if (key) {
    // Learn the rename: this cleaned bank description now means this payee. A split one keeps its usual payee.
    if (!alias) ledger.insertRow("payee_aliases", { key, payee_id: payeeId, split_at: null }, "payee.alias_learned", {}, { pk: "key" });
    else if (back) {
      putBack(ledger, back, t.id, payeeId, changed);
      ledger.updateRow("payee_aliases", key, { payee_id: payeeId, split_at: ledger.now() }, "payee.alias_learned", { pk: "key" });
    } else if (!alias.split_at && alias.payee_id !== payeeId) ledger.updateRow("payee_aliases", key, { payee_id: payeeId, split_at: null }, "payee.alias_learned", { pk: "key" });
    // The name each of the other rows waiting for review with this description now reads as.
    reguessWaiting(ledger, { onlyKey: key, skipId: t.id, changed });
  }
  return { ...ledger.getTransaction(t.id), alsoUpdated: updated.size, followed: followed.size, split: !!(alias?.split_at || back) };
}
