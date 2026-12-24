/**
 * What `undoAction` checks for the budget (undo.ts). An undo works nothing out: it reverses the recorded changes, the
 * `adjust` moves included. Two things it refuses.
 */
import { cardAt, endKey, envelopeOf, envelopeRaw, loadBudget, toDistribute, walkCards, type BudgetFacts, type BudgetMove, type MoveEnd } from "./budget.ts";
import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError } from "./types.ts";

type UndoneEvent = { seq: number; type: string; data: any };

const cantUndo = (message: string) => new CommandError(message, "cant_undo");

/**
 * A redo of money a person moved checks the same limits as the command did: the money has to still be there, and a card
 * must not go further over on any day. Read before anything is written.
 */
export function checkRedoneMoves(ledger: Ledger, events: UndoneEvent[]) {
  // What the undo deleted and this brings back.
  const moves = events
    .filter((e) => e.type === "undo.applied" && e.data.undo?.table === "envelope_moves" && e.data.undo.op === "delete")
    .map((e) => e.data.undo.row as Row)
    .filter((m) => m.kind !== "adjust");
  if (!moves.length) return;
  const f = loadBudget(ledger.db, ledger.now().slice(0, 10));
  const cards = walkCards(f);
  const end = (category: unknown, account: unknown): MoveEnd => (category ? { categoryId: category as string } : account ? { accountId: account as string } : null);
  const net = new Map<string, { end: MoveEnd; amount: number }>();
  const add = (e: MoveEnd, amount: number, createdAt?: string) => {
    const key = JSON.stringify(endKey(f, e, createdAt));
    net.set(key, { end: e, amount: (net.get(key)?.amount ?? 0) + amount });
  };
  const covered = new Map<string, { end: MoveEnd; amount: number }>();
  for (const m of moves) {
    const from = end(m.from_category_id, m.from_account_id);
    const to = end(m.to_category_id, m.to_account_id);
    if (m.kind === "cover") {
      const key = JSON.stringify(endKey(f, to, m.created_at as string));
      covered.set(key, { end: to, amount: (covered.get(key)?.amount ?? 0) + (m.amount as number) });
      continue;
    }
    add(from, -(m.amount as number), m.created_at as string);
    add(to, m.amount as number, m.created_at as string);
  }
  // A cover takes nothing only as far as something is still over; the rest comes out of To distribute.
  for (const c of covered.values()) {
    const key = endKey(f, c.end);
    const over = !key ? 0 : "envelope" in key ? Math.max(-envelopeRaw(f, key.envelope), 0) : cardAt(cards.get(key.card)).over;
    if (c.amount > over) add(null, -(c.amount - over));
  }
  for (const n of net.values()) {
    if (n.amount < 0 && -n.amount > available(f, n.end)) throw cantUndo("The money this moved isn't there any more.");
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
  for (const [card, days] of walkCards(f, extra)) {
    if (days.some((d) => d.over > cardAt(cards.get(card), d.date).over)) throw cantUndo("The money this moved isn't there any more.");
  }
}

function available(f: BudgetFacts, end: MoveEnd): number {
  const key = endKey(f, end);
  if (!key) return toDistribute(f);
  return "envelope" in key ? Math.max(envelopeRaw(f, key.envelope), 0) : cardAt(walkCards(f).get(key.card)).left;
}

/**
 * Undoing what first put an envelope in use, or what started the budget, would leave money that others moved since with
 * nowhere to count. Looked at before the reversal, while the budget still says what counts; the returned check runs after.
 */
export function stillFundedCheck(ledger: Ledger, actionId: string, events: UndoneEvent[]): () => void {
  const db = ledger.db;
  const envelopes = events.filter((e) => e.data?.undo?.table === "category_budgets");
  // The start itself, or the redo of one: not the redo of a stop.
  const started = events.find((e) => e.data?.undo?.table === "budget" && (e.type === "budget.started" || (e.type === "undo.applied" && e.data.of === "budget.started" && e.data.redo)));
    // Turning a split on or off changes which envelopes count, so money left behind by an undo can come back with it.
  const resplit = envelopes.some((e) => !!(e.data.undo.op === "insert" ? e.data.undo.row?.split : e.data.undo.before?.split) !== !!(e.data.undo.op === "delete" ? e.data.undo.row?.split : e.data.after?.split));
  if (!envelopes.length && !started) return () => {};
  const f = loadBudget(db, ledger.now().slice(0, 10));
  /** Whether a move still stands that another action made (or brought back) after the event. */
  const madeSince = (move: string, seq: number) =>
    !!q.get(db, "SELECT 1 FROM envelope_moves WHERE id = ?", move) &&
    !!q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND json_extract(data, '$.undo.op') = 'insert' AND seq > ? AND action_id IS NOT ? AND action_id IS NOT ?", move, seq, actionId, ledger.actionId);
  const had = resplit && q.get(db, "SELECT 1 FROM budget") ? toDistribute(f) : null;
  // Only money a person moved since can have gone elsewhere: overspending alone comes and goes with the split itself.
  const first = Math.min(...events.map((e) => e.seq));
  const movedSince = had !== null && f.moves.some((m) => m.kind !== "adjust" && madeSince(m.id, first));
  return () => {
    if (had !== null && movedSince) {
      const has = toDistribute(loadBudget(db, ledger.now().slice(0, 10)));
      if (has < 0 && has < had) throw cantUndo("The money this moved isn't there any more.");
    }
    if (started && f.moves.some((m) => madeSince(m.id, started.seq))) throw cantUndo("Money has been moved since. Undo that first.");
    for (const e of envelopes) {
      const u = e.data.undo;
      const setIt = u.op === "insert" ? !!u.row?.used_from : u.op === "update" && !u.before?.used_from && !!e.data.after?.used_from;
      if (!setIt || q.get(db, "SELECT used_from FROM category_budgets WHERE category_id = ?", u.id)?.used_from) continue;
      const later = f.moves.some((m) => !!m.to && "categoryId" in m.to && envelopeOf(f, m.to.categoryId) === u.id && madeSince(m.id, e.seq));
      if (later) throw cantUndo("Money has been put in this envelope since. Undo that first.");
    }
  };
}
