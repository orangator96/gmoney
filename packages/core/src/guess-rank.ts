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

/**
 * An outside assistant's open change asking for a category that doesn't exist yet, for the row as it is filed now. Its
 * set still waits, or has made the category.
 */
export const madeSuggestion = (db: Db, t: Row): Row | undefined =>
  q.get(
    db,
    `SELECT p.* FROM proposals p JOIN proposals s ON s.id = json_extract(p.parts, '$.made.set')
      WHERE p.transaction_id = ? AND p.kind = 'change' AND p.status = 'open' AND p.origin_kind = 'mcp' AND json_extract(p.parts, '$.category_id') IS ?
        AND (s.status = 'open' OR (s.status = 'accepted' AND json_extract(s.parts, '$.made."' || json_extract(p.parts, '$.made.step') || '"') IS NOT NULL))
      LIMIT 1`,
    t.id,
    t.category_id ?? null,
  );

/**
 * Whether an outside assistant's open suggestion is about the row's category: it is on the row as the guess, or it waits
 * for a new category while the row holds what it held then.
 */
export const hasAssistantSuggestion = (db: Db, t: Row): boolean =>
  (t.category_source === "model" &&
    !!q.get(db, "SELECT 1 FROM proposals WHERE transaction_id = ? AND kind = 'category' AND status = 'open' AND origin_kind = 'mcp' AND category_id = ? LIMIT 1", t.id, t.category_id)) ||
  !!madeSuggestion(db, t);

/** Whether a new guess of this source leaves the row's suggestion where it is: only one of the person's rules replaces it. */
export const keepsSuggestion = (db: Db, t: Row, source: string | null): boolean => source !== "rule" && hasAssistantSuggestion(db, t);

/** A guess took the row: the open category suggestions on it are closed, in the same action. */
export function supersedeGuess(ledger: Ledger, txId: string): void {
  for (const p of q.all(ledger.db, "SELECT id FROM proposals WHERE transaction_id = ? AND kind = 'category' AND status = 'open'", txId)) {
    ledger.updateRow("proposals", p.id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "guess" } });
  }
}
