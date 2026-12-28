/**
 * What `undoAction` checks for the budget (undo.ts). An undo works nothing out: it reverses the recorded changes, the
 * `adjust` moves included. A redo of money and the undo of what put a category in use are checked.
 */
import { cardAt, cardAvailable, cardCanUse, endKey, envelopeLeft, envelopeOf, loadBudget, toDistribute, walkBudget, type BudgetMove, type MoveEnd } from "./budget.ts";
import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError } from "./types.ts";

type UndoneEvent = { seq: number; type: string; data: any };

const cantUndo = (message: string) => new CommandError(message, "cant_undo");

/**
 * A redo of money a person moved checks the same limits as the command did: an envelope or card still has to have what
 * it gives, a card must not go further over on any day, and it can't get more than it can use. To distribute can give
 * more than it has, except for what was filled automatically, which never takes more. Read before anything is written;
 * the returned check runs after, when To distribute can be read as it has become (what only covers a negative envelope
 * takes nothing from it).
 */
export function checkRedoneMoves(ledger: Ledger, events: UndoneEvent[]): () => void {
  // What the undo deleted and this brings back.
  const moves = events
    .filter((e) => e.type === "undo.applied" && e.data.undo?.table === "envelope_moves" && e.data.undo.op === "delete")
    .map((e) => e.data.undo.row as Row)
    .filter((m) => m.kind !== "adjust");
  if (!moves.length) return () => {};
  const f = loadBudget(ledger.db, ledger.now().slice(0, 10));
  const w = walkBudget(f);
  const end = (category: unknown, account: unknown): MoveEnd => (category ? { categoryId: category as string } : account ? { accountId: account as string } : null);
  // Kept by the place each end counts now (null is To distribute): a move older than a card's join counts there.
  type Key = ReturnType<typeof endKey>;
  const net = new Map<string, { key: Key; amount: number }>();
  const add = (key: Key, amount: number) => {
    const id = JSON.stringify(key);
    net.set(id, { key, amount: (net.get(id)?.amount ?? 0) + amount });
  };
  for (const m of moves) {
    add(endKey(f, end(m.from_category_id, m.from_account_id), m.created_at as string), -(m.amount as number));
    add(endKey(f, end(m.to_category_id, m.to_account_id), m.created_at as string), m.amount as number);
  }
  const gone = () => cantUndo("The money this moved isn't there any more.");
  for (const { key, amount } of net.values()) {
    if (!key) continue;
    if ("envelope" in key) {
      if (amount < 0 && -amount > Math.max(envelopeLeft(w, key.envelope), 0)) throw gone();
    } else if (amount < 0 ? -amount > Math.max(cardAvailable(w, key.card), 0) : amount > cardCanUse(f, w, key.card)) throw gone();
  }
  const extra = moves.map((m) => ({
    id: m.id as string,
    date: m.date as string,
    amount: m.amount as number,
    from: end(m.from_category_id, m.from_account_id),
    to: end(m.to_category_id, m.to_account_id),
    kind: m.kind as BudgetMove["kind"],
    createdAt: m.created_at as string,
  }));
  for (const [card, days] of walkBudget(f, extra).cards) {
    if (days.some((d) => d.over > cardAt(w, card, d.date).over)) throw gone();
  }
  if (!moves.some((m) => m.kind === "auto")) return () => {};
  const lowest = Math.min(toDistribute(f, w), 0);
  return () => {
    if (toDistribute(loadBudget(ledger.db, ledger.now().slice(0, 10))) < lowest) throw gone();
  };
}

/**
 * Undoing what put a category in use, or what first allocated anything, is refused while money moved there since by
 * another action still stands: it would have nowhere to count. Looked at before the reversal, while the budget still
 * says what counts; the returned check runs after.
 */
export function stillFundedCheck(ledger: Ledger, actionId: string, events: UndoneEvent[]): () => void {
  const db = ledger.db;
  const envelopes = events.filter((e) => e.data?.undo?.table === "category_budgets");
  const budgeting = events.find((e) => e.data?.undo?.table === "budget" && e.data.undo.op === "update" && e.data.undo.before?.budgeting_on === null && e.data.after?.budgeting_on);
  if (!envelopes.length && !budgeting) return () => {};
  const f = loadBudget(db, ledger.now().slice(0, 10));
  /** Whether a move still stands that another action made (or brought back) after the event. */
  const madeSince = (move: string, seq: number) =>
    !!q.get(db, "SELECT 1 FROM envelope_moves WHERE id = ?", move) &&
    !!q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND json_extract(data, '$.undo.op') = 'insert' AND seq > ? AND action_id IS NOT ? AND action_id IS NOT ?", move, seq, actionId, ledger.actionId);
  return () => {
    if (budgeting && !q.get(db, "SELECT budgeting_on FROM budget")?.budgeting_on && f.moves.some((m) => m.kind !== "adjust" && !!m.to && madeSince(m.id, budgeting.seq))) {
      throw cantUndo("Money has been moved since. Undo that first.");
    }
    for (const e of envelopes) {
      const u = e.data.undo;
      const setIt = u.op === "insert" ? !!u.row?.used_from : u.op === "update" && u.before?.used_from === null && !!e.data.after?.used_from;
      if (!setIt || q.get(db, "SELECT used_from FROM category_budgets WHERE category_id = ?", u.id)?.used_from) continue;
      const later = f.moves.some((m) => m.kind !== "adjust" && !!m.to && "categoryId" in m.to && envelopeOf(f, m.to.categoryId) === u.id && madeSince(m.id, e.seq));
      if (later) throw cantUndo("Money has been put in this envelope since. Undo that first.");
    }
  };
}

/** Whether an action corrected the budget for rows it moved (budget-commands.ts `keepingMoved`). */
const wroteAdjust = (db: Ledger["db"], actionId: string) =>
  !!q.get(db, "SELECT 1 FROM events WHERE action_id = ? AND type = 'budget.money_moved' AND json_extract(data, '$.undo.row.kind') = 'adjust' LIMIT 1", actionId);

/**
 * A move that wrote `adjust` moves can only be undone while the rows would count again where they came from, and a card
 * can't leave or rejoin the budget's history under rows carried onto it: either way a purchase would be charged twice or
 * not at all.
 */
export function checkUndoCarried(ledger: Ledger, actionId: string, events: UndoneEvent[], standingEvents: (db: Ledger["db"], id: string, types: string[]) => Row[]) {
  const db = ledger.db;
  const moved = events.filter((e) => e.type === "transaction.moved");
  if (moved.length && wroteAdjust(db, actionId)) {
    for (const e of moved) {
      const from = q.get(db, "SELECT on_budget, budget_joined_at FROM accounts WHERE id = ?", e.data.from);
      const at = q.get(db, "SELECT ts FROM events WHERE seq = ?", e.seq)!.ts as string;
      if (from && (!from.on_budget || (from.budget_joined_at && (from.budget_joined_at as string) > at))) {
        throw cantUndo("The card these came from has left the budget since. Move them back instead.");
      }
    }
  }
  for (const e of events) {
    const u = e.data?.undo;
    if (u?.table !== "accounts" || u.op !== "update" || !u.before || !("budget_joined_at" in u.before)) continue;
    for (const row of q.all(db, "SELECT id FROM transactions WHERE account_id = ? AND deleted = 0", u.id)) {
      const carried = standingEvents(db, row.id as string, ["transaction.moved"]).some(
        (m) => (m.seq as number) > e.seq && JSON.parse(m.data as string).to === u.id && wroteAdjust(db, m.action_id as string),
      );
      if (carried) throw cantUndo("Transactions have been moved to this card since. Move those first.");
    }
  }
}
