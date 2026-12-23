// Changing a followed row back to its old name: recognizing it, and putting back what the rename moved.
import { q, type Row } from "./db.ts";
import { categoryVisible } from "./categories.ts";
import type { Ledger } from "./ledger.ts";
import { descriptionKey } from "./payee.ts";
import { hasOrderSuggestion } from "./retail-settle.ts";
import { isTracking } from "./txquery.ts";
import { payeeChosenByUser, payeeSetByUser, standingEvents } from "./undo.ts";

/** A change back: the row a person renamed first (the odd one), and the actions of that rename. */
export interface ChangeBack {
  sourceId: string | null;
  actions: string[];
}

interface PayeeChange {
  seq: number;
  type: string;
  action_id: string | null;
  to: string;
  from: string | null;
  by: string | null;
}

function payeeChanges(ledger: Ledger, id: string): PayeeChange[] {
  const types = ["transaction.imported", "transaction.reimported", "transaction.payee_set", "transaction.reguessed", "transaction.bank_updated", "transaction.payee_restored", "transaction.payee_merged"];
  return standingEvents(ledger.db, id, types).flatMap((e) => {
    const data = e.data ? JSON.parse(e.data) : {};
    const to = e.type === "transaction.imported" ? data.payee_id : data.after?.payee_id;
    return to ? [{ seq: e.seq, type: e.type, action_id: e.action_id, to, from: data.undo?.before?.payee_id ?? null, by: data.payee_by ?? null }] : [];
  });
}

/** The actions of a row's renames ending at `last`: X to Y, then a typo fixed, Y to Z, count as one. */
function renameChain(changes: PayeeChange[], last: PayeeChange): string[] {
  let i = changes.indexOf(last);
  const actions: string[] = [];
  for (let cur = changes[i]; cur?.type === "transaction.payee_set"; cur = changes[--i]) {
    if (cur.action_id) actions.push(cur.action_id);
    if (changes[i - 1]?.to !== cur.from) break;
  }
  return actions;
}

/** The payee itself, or the one it was merged into since; null when neither is there. */
function livePayee(ledger: Ledger, id: string): string | null {
  const db = ledger.db;
  for (let at: string | undefined = id, i = 0; at && i < 50; i++) {
    if (q.get(db, "SELECT 1 AS x FROM payees WHERE id = ?", at)) return at;
    const merged: Row | undefined = q.get(db, "SELECT data FROM events WHERE entity_id = ? AND type = 'payee.merged' ORDER BY seq DESC LIMIT 1", at);
    at = merged ? (JSON.parse(merged.data).into_id as string) : undefined;
  }
  return null;
}

/** The first of these actions' guesses on a row that changed the column: what it held before the rename. */
function before(events: Row[], column: string): Row | undefined {
  return events.map((e) => JSON.parse(e.data)).find((d) => column in d.after)?.undo.before;
}

function movedBy(ledger: Ledger, actions: string[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  if (!actions.length) return out;
  const marks = actions.map(() => "?").join(", ");
  for (const e of q.all(ledger.db, `SELECT entity_id, data FROM events WHERE action_id IN (${marks}) AND type = 'transaction.reguessed' ORDER BY seq`, ...actions)) {
    out.set(e.entity_id, [...(out.get(e.entity_id) ?? []), e]);
  }
  return out;
}

/**
 * Whether naming this unsplit row `payeeId` undoes a rename, which is what tells two payees apart. Ask before writing.
 * Either a rename moved the row and this is its earlier name, or the row arrived under the learned name and the typed
 * one is a name other rows with the description have. A row a person named is never a change back.
 */
export function findChangeBack(ledger: Ledger, t: Row, key: string, aliasPayeeId: string, payeeId: string): ChangeBack | null {
  if (t.payee_id === payeeId || payeeChosenByUser(ledger, t.id)) return null;
  const db = ledger.db;
  const last = payeeChanges(ledger, t.id).at(-1);
  if (!last) return null;

  if (last.type === "transaction.reguessed") {
    if (!last.action_id) return null;
    for (const set of q.all(db, "SELECT entity_id FROM events WHERE action_id = ? AND type = 'transaction.payee_set' AND entity_id != ?", last.action_id, t.id)) {
      const changes = payeeChanges(ledger, set.entity_id);
      const rename = changes.find((c) => c.type === "transaction.payee_set" && c.action_id === last.action_id && c.to === last.to);
      if (!rename) continue;
      const actions = renameChain(changes, rename);
      const earlier = before(movedBy(ledger, actions).get(t.id) ?? [], "payee_id")?.payee_id;
      return earlier && livePayee(ledger, earlier) === payeeId ? { sourceId: set.entity_id, actions } : null;
    }
    return null;
  }

  if (last.by !== "alias" || t.payee_id !== aliasPayeeId) return null;
  const named = (id: string) =>
    q
      .all(db, "SELECT id, bank_description FROM transactions WHERE payee_id = ? AND deleted = 0 AND id != ? AND bank_description IS NOT NULL", id, t.id)
      .filter((r) => descriptionKey(r.bank_description) === key);
  if (!named(payeeId).length) return null;
  // The rename that taught the description its current payee, when there still is one.
  let source: { id: string; changes: PayeeChange[]; rename: PayeeChange } | null = null;
  for (const r of named(aliasPayeeId)) {
    if (!payeeSetByUser(ledger, r.id)) continue;
    const changes = payeeChanges(ledger, r.id);
    const rename = changes.findLast((c) => c.type === "transaction.payee_set");
    if (rename && (!source || rename.seq > source.rename.seq)) source = { id: r.id, changes, rename };
  }
  return source ? { sourceId: source.id, actions: renameChain(source.changes, source.rename) } : { sourceId: null, actions: [] };
}

/**
 * Put back what the rename moved: the payee of rows still waiting that nobody has named since, and their category
 * guess unless a person set one since. An assistant's guess comes back with its proposal open. Approved rows never
 * change. `renamedId` is the row being typed into: it has its name already and only its guess goes back.
 */
export function putBack(ledger: Ledger, back: ChangeBack, key: string, renamedId: string, usualId: string, changed: (id: string, payeeMoved: boolean) => void) {
  const db = ledger.db;
  const source = back.sourceId ? q.get(db, "SELECT payee_id FROM transactions WHERE id = ?", back.sourceId) : undefined;
  for (const [id, events] of movedBy(ledger, back.actions)) {
    const earlierPayee = before(events, "payee_id")?.payee_id;
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
    // A rename of the bank's payee moved rows with other descriptions too; only this description changes back.
    if (!earlierPayee || !t || t.deleted || t.approved || descriptionKey(t.bank_description ?? "") !== key) continue;
    const patch: Row = {};
    if (id !== renamedId) {
      if (payeeChosenByUser(ledger, id) || t.payee_id !== source?.payee_id) continue;
      const to = livePayee(ledger, earlierPayee) ?? usualId;
      if (to !== t.payee_id) patch.payee_id = to;
    }
    const guess = before(events, "category_id");
    const guessOnly = t.category_source !== "user" && t.category_source !== "system" && !t.transfer_peer_id && t.transfer_state !== "before_history" && !isTracking(db, t.account_id) && !q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", id) && !hasOrderSuggestion(db, id);
    if (guess && guessOnly) {
      const usable = guess.category_id && categoryVisible(db, guess.category_id) && (guess.category_source !== "model" || reopenGuess(ledger, id, back.actions));
      const to = usable
        ? { category_id: guess.category_id, category_source: guess.category_source, category_confidence: guess.category_confidence ?? null }
        : { category_id: null, category_source: null, category_confidence: null };
      if (to.category_id !== t.category_id || to.category_source !== t.category_source) Object.assign(patch, to);
    }
    if (!Object.keys(patch).length) continue;
    ledger.updateRow("transactions", id, patch, "transaction.payee_restored");
    changed(id, "payee_id" in patch);
  }
}

/** Open again the assistant's proposal that the rename superseded; false when there is none to open. */
function reopenGuess(ledger: Ledger, txId: string, actions: string[]): boolean {
  const db = ledger.db;
  const p = q.get(
    db,
    `SELECT p.id, p.dedupe_key FROM proposals p JOIN events e ON e.entity_id = p.id AND e.type = 'proposal.superseded'
      WHERE p.transaction_id = ? AND p.kind = 'category' AND p.status = 'superseded' AND e.action_id IN (${actions.map(() => "?").join(", ")})
      ORDER BY e.seq DESC LIMIT 1`,
    txId,
    ...actions,
  );
  if (!p || q.get(db, "SELECT 1 FROM proposals WHERE status = 'open' AND (dedupe_key = ? OR (transaction_id = ? AND kind IN ('category', 'split')))", p.dedupe_key, txId)) return false;
  ledger.updateRow("proposals", p.id, { status: "open", resolved_at: null }, "proposal.reopened");
  return true;
}
