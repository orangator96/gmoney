// How an assistant's suggestion ranks against the guesses gmoney makes itself. Everything that writes a guess on a
// waiting row asks here first. Imports only the database layer, so any module can use it.
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";

/**
 * Guesses an assistant's suggestion may take the place of: gmoney worked them out and nobody chose them for this row.
 * An allow-list, so a source added later isn't replaceable until someone decides. A model's guess is judged by its
 * open proposal, not here.
 */
export const REPLACEABLE_GUESSES: ReadonlySet<string> = new Set(["history", "inflow", "imported", "similar"]);

/** Whether the row's category is an outside assistant's open suggestion. */
export const hasAssistantSuggestion = (db: Db, t: Row): boolean =>
  t.category_source === "model" &&
  !!q.get(db, "SELECT 1 FROM proposals WHERE transaction_id = ? AND kind = 'category' AND status = 'open' AND origin_kind = 'mcp' AND category_id = ? LIMIT 1", t.id, t.category_id);

/** Whether a new guess of this source leaves the row's suggestion where it is: only one of the person's rules replaces it. */
export const keepsSuggestion = (db: Db, t: Row, source: string | null): boolean => source !== "rule" && hasAssistantSuggestion(db, t);

/** A guess took the row: the open category suggestions on it are closed, in the same action. */
export function supersedeGuess(ledger: Ledger, txId: string): void {
  for (const p of q.all(ledger.db, "SELECT id FROM proposals WHERE transaction_id = ? AND kind = 'category' AND status = 'open'", txId)) {
    ledger.updateRow("proposals", p.id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "guess" } });
  }
}
