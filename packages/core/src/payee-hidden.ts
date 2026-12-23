// Hiding payees so they aren't offered any more (docs/specs/2026-12-23-payees). Nothing about their history changes.
import { q } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError, ConflictError } from "./types.ts";

const MAX_AT_ONCE = 500;

/** Show a hidden payee again. Does nothing for one already shown. */
export function showPayee(ledger: Ledger, id: string) {
  if (q.get(ledger.db, "SELECT 1 FROM payees WHERE id = ? AND hidden_at IS NOT NULL", id)) ledger.updateRow("payees", id, { hidden_at: null }, "payee.shown");
}

export function setPayeesHidden(ledger: Ledger, cmd: { payees: { id: string; version: number }[]; hidden: boolean }) {
  const db = ledger.db;
  if (!Array.isArray(cmd.payees) || cmd.payees.length < 1 || cmd.payees.length > MAX_AT_ONCE) throw new CommandError(`Pick between 1 and ${MAX_AT_ONCE} payees`);
  if (typeof cmd.hidden !== "boolean") throw new CommandError("hidden is true or false");
  let changed = 0;
  const seen = new Set<string>();
  for (const { id, version } of cmd.payees) {
    if (seen.has(id)) continue;
    seen.add(id);
    const p = q.get(db, "SELECT * FROM payees WHERE id = ?", id);
    if (!p) throw new CommandError("Payee not found", "not_found");
    if (p.name === "Starting Balance") throw new CommandError("The starting balance payee can't be hidden.");
    if (p.version !== version) throw new ConflictError(p);
    if (!!p.hidden_at === cmd.hidden) continue;
    ledger.updateRow("payees", id, { hidden_at: cmd.hidden ? ledger.now() : null }, cmd.hidden ? "payee.hidden" : "payee.shown");
    changed++;
  }
  return { changed };
}
