import { q } from "./db.ts";
import { bankAliasKey, bankPayeeOf, learnBankPayee, reguessWaiting } from "./categorize.ts";
import type { Ledger } from "./ledger.ts";
import { descriptionKey } from "./payee.ts";
import { CommandError, ConflictError } from "./types.ts";

/**
 * Merge one payee into another (docs/specs/2026-12-17-payee-merge). Every row, alias and rule of `id` moves to
 * `intoId`, the bank descriptions of the moved rows are learned so future imports land there, and the payee goes.
 * One action: Undo restores all of it. Used by the look-alike question in To review and by the payees page later.
 */
export function mergePayees(ledger: Ledger, cmd: { id: string; version: number; intoId: string }) {
  const db = ledger.db;
  const from = q.get(db, "SELECT * FROM payees WHERE id = ?", cmd.id);
  const into = q.get(db, "SELECT * FROM payees WHERE id = ?", cmd.intoId);
  if (!from || !into) throw new CommandError("Payee not found", "not_found");
  if (from.id === into.id) throw new CommandError("Pick a different payee to merge into.");
  if (from.name === "Starting Balance" || into.name === "Starting Balance") throw new CommandError("The starting balance payee can't be merged.");
  if (from.version !== cmd.version) throw new ConflictError(from);

  // Rows, deleted ones too (they still point at the payee).
  const keys = new Set<string>();
  // Set when a moved row has the name because the bank gave it.
  let stated: string | null = null;
  for (const t of q.all(db, "SELECT id, bank_description, amount FROM transactions WHERE payee_id = ?", from.id)) {
    const name: string | null = stated ? null : bankPayeeOf(db, t.id, t.amount);
    if (name?.toUpperCase() === String(from.name).toUpperCase()) stated = name;
    ledger.updateRow("transactions", t.id, { payee_id: into.id }, "transaction.payee_merged", { extra: { from_id: from.id, into_id: into.id } });
    if (t.bank_description) keys.add(descriptionKey(t.bank_description));
  }

  // Aliases move; every description of the moved rows becomes one, unless it already means another payee.
  for (const a of q.all(db, "SELECT key, split_at FROM payee_aliases WHERE payee_id = ?", from.id)) {
    ledger.updateRow("payee_aliases", a.key, { payee_id: into.id, split_at: a.split_at }, "payee.alias_merged", { pk: "key", extra: { from_id: from.id, into_id: into.id } });
  }
  for (const key of keys) {
    if (!q.get(db, "SELECT 1 FROM payee_aliases WHERE key = ?", key)) ledger.insertRow("payee_aliases", { key, payee_id: into.id, split_at: null }, "payee.alias_learned", {}, { pk: "key" });
  }

  // Rules that set the old name now set the target's.
  for (const r of q.all(db, "SELECT id FROM rules WHERE set_payee IS NOT NULL AND lower(set_payee) = lower(?)", from.name)) {
    ledger.updateRow("rules", r.id, { set_payee: into.name }, "rule.payee_merged", { extra: { from_id: from.id, into_id: into.id } });
  }

  // Proposals naming the payee: open ones are superseded, and the reference goes so the payee can.
  for (const p of q.all(db, "SELECT * FROM proposals WHERE payee_id = ? OR other_payee_id = ?", from.id, from.id)) {
    const patch: Record<string, unknown> = {};
    if (p.status === "open") Object.assign(patch, { status: "superseded", resolved_at: ledger.now() });
    if (p.payee_id === from.id) patch.payee_id = null;
    if (p.other_payee_id === from.id) patch.other_payee_id = null;
    ledger.updateRow("proposals", p.id, patch, p.status === "open" ? "proposal.superseded" : "proposal.payee_released", { extra: { by: "merge" } });
  }

  ledger.deleteRow("payees", from.id, "payee.merged", { extra: { into_id: into.id } });

  // Unless a rename already said what it means (one that pointed at the merged payee has moved with the aliases above).
  if (stated && !q.get(db, "SELECT 1 FROM payee_aliases WHERE key = ?", bankAliasKey(stated))) learnBankPayee(ledger, stated, into.id);

  // Rows waiting for review pick up the target's default category.
  for (const key of keys) reguessWaiting(ledger, { onlyKey: key });
  return { id: into.id, name: into.name };
}
