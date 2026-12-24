/**
 * What `undoAction` checks for the budget (undo.ts). An undo works nothing out: it reverses the recorded changes, the
 * `adjust` moves included. Two things it refuses.
 */
import { cardAt, endKey, envelopeOf, envelopeRaw, loadBudget, toDistribute, walkCards, type BudgetFacts, type MoveEnd } from "./budget.ts";
import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError } from "./types.ts";

type UndoneEvent = { seq: number; type: string; data: any };

const cantUndo = (message: string) => new CommandError(message, "cant_undo");

/**
 * A redo of money a person moved checks the same limit as the command did: the money has to still be there. Read before
 * anything is written.
 */
export function checkRedoneMoves(ledger: Ledger, events: UndoneEvent[]) {
  // What the undo deleted and this brings back. `cover` pays what was over already, so it takes nothing.
  const moves = events
    .filter((e) => e.type === "undo.applied" && e.data.undo?.table === "envelope_moves" && e.data.undo.op === "delete")
    .map((e) => e.data.undo.row as Row)
    .filter((m) => m.kind === "distribute" || m.kind === "move" || m.kind === "auto");
  if (!moves.length) return;
  const f = loadBudget(ledger.db, ledger.now().slice(0, 10));
  const net = new Map<string, { end: MoveEnd; amount: number }>();
  const add = (category: unknown, account: unknown, amount: number) => {
    const end: MoveEnd = category ? { categoryId: category as string } : account ? { accountId: account as string } : null;
    const key = JSON.stringify(endKey(f, end));
    net.set(key, { end, amount: (net.get(key)?.amount ?? 0) + amount });
  };
  for (const m of moves) {
    add(m.from_category_id, m.from_account_id, -(m.amount as number));
    add(m.to_category_id, m.to_account_id, m.amount as number);
  }
  for (const { end, amount } of net.values()) {
    if (amount < 0 && -amount > available(f, end)) throw cantUndo("The money this moved isn't there any more.");
  }
}

function available(f: BudgetFacts, end: MoveEnd): number {
  const key = endKey(f, end);
  if (!key) return toDistribute(f);
  return "envelope" in key ? Math.max(envelopeRaw(f, key.envelope), 0) : cardAt(walkCards(f).get(key.card)).left;
}

/**
 * Undoing what first put an envelope in use would leave money that others moved into it since with nowhere to count.
 * Checked after the reversal.
 */
export function checkStillFunded(ledger: Ledger, actionId: string, events: UndoneEvent[]) {
  const db = ledger.db;
  const set = events.filter((e) => e.data?.undo?.table === "category_budgets");
  if (!set.length) return;
  const f = loadBudget(db, ledger.now().slice(0, 10));
  for (const e of set) {
    const u = e.data.undo;
    const setIt = u.op === "insert" ? !!u.row?.used_from : u.op === "update" && !u.before?.used_from && !!e.data.after?.used_from;
    if (!setIt || q.get(db, "SELECT used_from FROM category_budgets WHERE category_id = ?", u.id)?.used_from) continue;
    const later = f.moves.some((m) => {
      const touches = m.to && "categoryId" in m.to && envelopeOf(f, m.to.categoryId) === u.id;
      if (!touches) return false;
      return !!q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND type = 'budget.money_moved' AND seq > ? AND action_id IS NOT ?", m.id, e.seq, actionId);
    });
    if (later) throw cantUndo("Money has been put in this envelope since. Undo that first.");
  }
}
