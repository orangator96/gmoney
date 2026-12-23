// Renaming a payee on the payees page (docs/specs/2026-12-23-payees).
import { q } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { learnDescriptions, learnStated, payeeSources } from "./payee-learn.ts";
import { CommandError, ConflictError } from "./types.ts";

const STARTING = "Starting Balance";

/**
 * Give a payee another name. Rows point at it by id, so they all show the new name and none is written. Where the old
 * name came from is learned, as in a merge, and rules that set it set the new one. One action.
 */
export function renamePayee(ledger: Ledger, cmd: { id: string; version: number; name: string }) {
  const db = ledger.db;
  const payee = q.get(db, "SELECT * FROM payees WHERE id = ?", cmd.id);
  if (!payee) throw new CommandError("Payee not found", "not_found");
  const name = typeof cmd.name === "string" ? cmd.name.trim() : "";
  if (!name || name.length > 100) throw new CommandError("A payee is 1 to 100 characters");
  if (payee.version !== cmd.version) throw new ConflictError(payee);
  const isStarting = (s: string) => s.toLowerCase() === STARTING.toLowerCase();
  if (isStarting(payee.name) || isStarting(name)) throw new CommandError("The starting balance payee can't be renamed.");
  if (name === payee.name) return { id: payee.id, name, version: payee.version };
  if (q.get(db, "SELECT 1 FROM payees WHERE name = ? COLLATE NOCASE AND id != ?", name, payee.id)) {
    throw new CommandError(`There is already a payee named ${name}.`, "payee_exists");
  }

  const { keys, stated } = payeeSources(db, { id: payee.id, name: payee.name });
  ledger.updateRow("payees", payee.id, { name }, "payee.renamed", { expectedVersion: cmd.version });
  learnDescriptions(ledger, keys, payee.id);
  learnStated(ledger, stated, payee.id);
  for (const r of q.all(db, "SELECT id FROM rules WHERE set_payee IS NOT NULL AND lower(set_payee) = lower(?)", payee.name)) {
    ledger.updateRow("rules", r.id, { set_payee: name }, "rule.payee_renamed", { extra: { payee_id: payee.id } });
  }
  return { id: payee.id, name, version: payee.version + 1 };
}
