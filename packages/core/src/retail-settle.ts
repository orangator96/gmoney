import { isWaiting } from "./transfer-wait.ts";
import { categoryVisible, readyToAssignId } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff } from "./match.ts";
import { CommandError, ConflictError } from "./types.ts";

/**
 * What happens to an order's match after it's made: the user's choice accepts or dismisses it and teaches what the
 * products are, and a transaction or order that goes away releases it. Every write goes through the row helpers, so
 * the user's Undo takes it back with their own change. Imports no proposals.ts (which calls this), so no loop.
 *
 * A charge is `suggested` until the user decides, then `accepted`. A `candidate` is the one fit on a row the user had
 * already decided: no match until they attach it, and undecided like a suggestion, so released wherever one is. A
 * `dismissed` row only remembers that an order and a transaction don't go together. A charge a file reported (`kind = 'reported'`) is the file's fact: releasing it
 * puts it back to `open`, never deletes it. One the user made (`kind = 'hand'`, retail-hand.ts) is their choice while it
 * waits too: the matcher never plans it again, and nothing that only replans releases it.
 */

/** The product a learned category belongs to: the store's own id, else the name with case and punctuation gone. */
export const productKey = (item: Row) => (item.product_ref as string | null) || String(item.name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const chargeItemIds = (db: Db, chargeId: string) => q.all(db, "SELECT item_id FROM retail_charge_items WHERE charge_id = ?", chargeId).map((r) => r.item_id as string);

/** The orders a charge pays: its own, or for one covering several, the orders of its items. */
export function ordersOfCharge(db: Db, charge: Row): string[] {
  if (charge.order_id) return [charge.order_id];
  return q.all(db, "SELECT DISTINCT i.order_id AS id FROM retail_charge_items c JOIN retail_items i ON i.id = c.item_id WHERE c.charge_id = ?", charge.id).map((r) => r.id as string);
}

/** A match still waiting for the user: it is planned afresh by every run and released wherever its footing goes. */
export const isUndecided = (c: Row) => c.state === "suggested" || c.state === "candidate";
/** A match the user made that still waits for review. */
export const isHandWaiting = (c: Row) => c.kind === "hand" && c.state === "suggested";

/**
 * Every charge tying an order to a transaction: suggested and accepted. A candidate is no match, so it is only here
 * for what releases charges, with `candidates`.
 */
export const chargesOfOrder = (db: Db, orderId: string, opts: { candidates?: boolean } = {}) =>
  q.all(
    db,
    `SELECT * FROM retail_charges WHERE transaction_id IS NOT NULL AND state IN (${opts.candidates ? "'suggested', 'accepted', 'candidate'" : "'suggested', 'accepted'"})
       AND (order_id = ? OR id IN (SELECT c.charge_id FROM retail_charge_items c JOIN retail_items i ON i.id = c.item_id WHERE i.order_id = ?))`,
    orderId,
    orderId,
  );

/** What a store's own list of payments says about an order (`retail_entries`). Evidence only: it links nothing. */
export const entriesOfOrder = (db: Db, order: Row) =>
  q.all(db, "SELECT date, amount, paid_with FROM retail_entries WHERE retailer = ? AND order_ref = ? ORDER BY date, rowid", order.retailer, order.order_ref);

/** What the sources say a gift card paid: one's own figure, else the store's list of payments; null when neither does. */
function sourceGiftCard(db: Db, order: Row): number | null {
  if (order.gift_card != null) return order.gift_card as number;
  const paid = entriesOfOrder(db, order).filter((e) => e.paid_with === "gift_card" && e.amount < 0);
  return paid.length ? paid.reduce((s, e) => s - (e.amount as number), 0) : null;
}

/** Whether the user has said something about the gift card that the sources don't. */
export const giftCardOverruled = (db: Db, order: Row) => order.gift_card_user != null && order.gift_card_user !== sourceGiftCard(db, order);

/** What a gift card paid: what the user said, over what the sources say; null when nothing does. */
export const giftCardOf = (db: Db, order: Row): number | null => (order.gift_card_user as number | null) ?? sourceGiftCard(db, order);

/** The order's whole total. A pasted order may not say it: then it's what the card and any gift card paid, by the sources. */
export function wholeTotal(db: Db, order: Row): number | null {
  if (order.total != null) return order.total as number;
  if (order.cancelled || order.card_total == null) return null;
  return (order.card_total as number) + (sourceGiftCard(db, order) ?? 0) || null;
}

/** What the card paid in all; null when nothing says. */
export function cardPartOf(db: Db, order: Row): number | null {
  const said = order.gift_card_user as number | null;
  const gift = sourceGiftCard(db, order);
  // With no total, the card figure is all a store gave, and it already leaves any gift card out. A figure that only
  // repeats the sources' says nothing new, so their card part stands, a part paid in cash included.
  if (said != null && order.total != null && said !== gift) {
    // A later import may have lowered the total below what was said.
    return Math.max(0, (order.total as number) - said);
  }
  if (order.card_total != null) return order.card_total as number;
  return order.total == null || gift == null ? null : (order.total as number) - gift;
}

/** Whether a gift card paid all of an order, so no card charge is to be looked for. */
export function paidByGiftCard(db: Db, order: Row): boolean {
  // With no total, a card figure above nothing means the card paid some of it, whatever was said before.
  if (order.cancelled || (order.total == null && ((order.card_total as number | null) ?? 0) > 0)) return false;
  const gift = giftCardOf(db, order) ?? 0;
  const total = wholeTotal(db, order);
  // A pasted order that the card paid nothing of has no total to compare with: the user's word is enough.
  if (total === null) return order.card_total === 0 && gift > 0;
  return total > 0 && gift >= total;
}

/** Whether the user can say what a gift card paid: there is a total, or the store's card figure is nothing. */
export const canSayGiftCard = (order: Row): boolean => !order.cancelled && order.status !== "ignored" && (order.total != null || order.card_total === 0);

/**
 * How many charges to the card of this amount the store's list of payments explains. For money coming back, the
 * export may list the same refunds, so it's the larger of the two counts, never the sum, and the export's count less
 * the ones that went to a gift card. 0 for an order the list says nothing about.
 */
export function explained(db: Db, order: Row, amount: number): number {
  const entries = entriesOfOrder(db, order).filter((e) => e.amount === amount);
  const card = entries.filter((e) => e.paid_with === "card").length;
  if (amount < 0 || !entries.length) return card;
  const reported = q.get(db, "SELECT COUNT(*) AS n FROM retail_charges WHERE order_id = ? AND kind = 'reported' AND amount = ?", order.id, amount)!.n as number;
  return Math.max(card, reported - (entries.length - card));
}

/**
 * Whether two charges of an order can both stand though one names no items: the list of payments has a charge for
 * each of them, counting the ones already accepted.
 */
function bothExplained(db: Db, orderId: string, a: Row, b: Row): boolean {
  const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId)!;
  const others = chargesOfOrder(db, orderId).filter((c) => c.state === "accepted" && c.id !== a.id && c.id !== b.id);
  return [a, b].every((c) => [a, b, ...others].filter((x) => x.amount === c.amount).length <= explained(db, order, c.amount));
}

/**
 * Other charges that can't stand beside this one: any on the same transaction, which one purchase explains, and any
 * that pays for something this one pays for: the same items, or for one without items the same order, unless the
 * store's list of payments has a charge for each.
 */
function rivals(db: Db, charge: Row): Row[] {
  const mine = new Set(chargeItemIds(db, charge.id));
  const others = new Map(ordersOfCharge(db, charge).flatMap((id) => chargesOfOrder(db, id, { candidates: true })).map((c) => [c.id as string, c]));
  others.delete(charge.id);
  const paying = [...others.values()].filter((o) => {
    if (o.amount < 0 !== charge.amount < 0) return false;
    const theirs = chargeItemIds(db, o.id);
    if (mine.size && theirs.length) return theirs.some((i) => mine.has(i));
    return !ordersOfCharge(db, charge).every((id) => bothExplained(db, id, charge, o));
  });
  const sameRow = q.all(db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND id != ? AND state != 'dismissed'", charge.transaction_id, charge.id);
  return [...new Map([...paying, ...sameRow].map((c) => [c.id as string, c])).values()];
}

/** Takes away what accepting this charge taught. */
function forget(ledger: Ledger, chargeId: string) {
  for (const r of q.all(ledger.db, "SELECT id FROM retail_product_categories WHERE charge_id = ?", chargeId)) ledger.deleteRow("retail_product_categories", r.id, "retail_product.removed");
}

/**
 * Whether accepted charges cover every item of an order or add up to what the card paid; with no items and nothing
 * saying what the card paid, any charge does. Worked out when read, never stored, so undoing one approval can't leave it stale.
 */
export function orderMatched(db: Db, orderId: string): boolean {
  const paid = chargesOfOrder(db, orderId).filter((c) => c.state === "accepted" && c.amount < 0);
  const covered = new Set(paid.flatMap((c) => chargeItemIds(db, c.id)));
  if (!paid.length) return false;
  const items = q.all(db, "SELECT id FROM retail_items WHERE order_id = ?", orderId);
  if (items.length && items.every((i) => covered.has(i.id))) return true;
  const card = cardPartOf(db, q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId)!);
  if (card == null) return !items.length;
  return paid.reduce((s, c) => s - (c.amount as number), 0) === card;
}

export function dropChargeItems(ledger: Ledger, chargeId: string) {
  for (const r of q.all(ledger.db, "SELECT id FROM retail_charge_items WHERE charge_id = ?", chargeId)) ledger.deleteRow("retail_charge_items", r.id, "retail_charge_item.removed");
}

/** Whether an order's suggestion is waiting on the row, so gmoney's other guesses leave its category alone. */
export const hasOrderSuggestion = (db: Db, txId: string) =>
  !!q.get(db, "SELECT 1 FROM proposals WHERE transaction_id = ? AND status = 'open' AND origin_kind = 'order'", txId);

/** Puts back the guess the order's suggestion replaced, if the row is still as the suggestion left it. */
export function restoreGuess(ledger: Ledger, p: Row) {
  const db = ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", p.transaction_id);
  if (!t || t.deleted || t.approved) return;
  const asLeft = p.kind === "category" ? t.category_id === p.category_id && t.category_source === "model" : t.category_id === null && t.category_source === null;
  if (!asLeft) return;
  const event = q.get(
    db,
    "SELECT data FROM events WHERE entity_id = ? AND type = 'transaction.suggested' AND json_extract(data, '$.proposal_id') = ? ORDER BY seq DESC LIMIT 1",
    t.id,
    p.id,
  );
  const before: Row = event?.data ? (JSON.parse(event.data as string).undo?.before ?? {}) : {};
  // An assistant's guess isn't brought back: its own suggestion was superseded. Nor one from the past, which the next
  // refresh makes anew if it still holds. Nor a category deleted since.
  const keep = !!before.category_id && !["model", "history", "similar"].includes(before.category_source) && categoryVisible(db, before.category_id);
  const patch = keep
    ? { category_id: before.category_id, category_source: before.category_source, category_confidence: before.category_confidence ?? null }
    : { category_id: null, category_source: null, category_confidence: null };
  if (patch.category_id !== t.category_id || patch.category_source !== t.category_source) {
    ledger.updateRow("transactions", t.id, patch, "transaction.guess_cleared", { extra: { proposal_id: p.id } });
  }
}

export function withdrawOrderGuess(ledger: Ledger, p: Row) {
  ledger.updateRow("proposals", p.id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "order" } });
  restoreGuess(ledger, p);
}

/** Takes back a match: its open suggestion is withdrawn, and the items are free to match again. */
export function releaseCharge(ledger: Ledger, charge: Row) {
  const db = ledger.db;
  const p = charge.proposal_id ? q.get(db, "SELECT * FROM proposals WHERE id = ?", charge.proposal_id) : undefined;
  if (p?.status === "open") withdrawOrderGuess(ledger, p);
  dropChargeItems(ledger, charge.id);
  if (charge.kind === "reported") {
    ledger.updateRow("retail_charges", charge.id, { transaction_id: null, state: "open", score: null, reasons: null, proposal_id: null }, "retail_charge.updated");
  } else {
    ledger.deleteRow("retail_charges", charge.id, "retail_charge.removed");
  }
}

/**
 * A release inside an import isn't part of that import: undoing the import matches again from what is there then,
 * rather than restoring matches that may point at things removed since.
 */
function outsideBatch(ledger: Ledger, fn: () => void) {
  const batch = ledger.batch;
  ledger.setBatch(null);
  try {
    fn();
  } finally {
    ledger.setBatch(batch);
  }
}

/**
 * Takes back a row's undecided order matches, outside whatever import is running. For an import that is about to set
 * the row's category itself: it accepts no match, which undoing it couldn't take back, and the orders are matched
 * again from what is there.
 */
export function releaseSuggested(ledger: Ledger, txId: string) {
  for (const c of q.all(ledger.db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'candidate')", txId)) {
    // The user's own match stays: only its suggestion gives way.
    outsideBatch(ledger, () => (isHandWaiting(c) ? withdrawSuggestion(ledger, c) : releaseCharge(ledger, c)));
  }
}

export function withdrawSuggestion(ledger: Ledger, c: Row) {
  const p = c.proposal_id ? q.get(ledger.db, "SELECT * FROM proposals WHERE id = ?", c.proposal_id) : undefined;
  if (p?.status === "open") withdrawOrderGuess(ledger, p);
}

/**
 * The transaction is going away or became a transfer: nothing may point at it. What the user decided (accepted,
 * dismissed) is released as part of the import that caused it, so undoing that import brings it back; an undecided
 * match is just made again.
 */
export function releaseTransaction(ledger: Ledger, txId: string, opts: { /** The row stays (it became a transfer), so what the user ruled out stays ruled out. */ keepDismissed?: boolean } = {}) {
  for (const c of q.all(ledger.db, "SELECT * FROM retail_charges WHERE transaction_id = ?", txId)) {
    if (c.state === "dismissed" && opts.keepDismissed) continue;
    // The matcher can't make the user's own match again, so undoing the import brings it back like an accepted one.
    if (isUndecided(c) && !isHandWaiting(c)) outsideBatch(ledger, () => releaseCharge(ledger, c));
    else releaseCharge(ledger, c);
  }
}

/**
 * After an undo or redo restored these charges, or wrote the rows they stand on: an accepted one is released again if
 * something else has been accepted for the same items since (the later choice stands), and an undecided one if its row
 * has another amount by now. A charge can't come back stripped of its items: whatever takes them changes the charge too, which refuses the undo, and
 * `restoreReleased` checks that each is still there.
 */
export function dropDoubles(ledger: Ledger, chargeIds: string[]) {
  const db = ledger.db;
  for (const id of new Set(chargeIds)) {
    const c = q.get(db, "SELECT * FROM retail_charges WHERE id = ? AND state IN ('accepted', 'suggested', 'candidate')", id);
    if (!c) continue;
    if (isUndecided(c) && !isHandWaiting(c)) {
      const t = q.get(db, "SELECT amount FROM transactions WHERE id = ?", c.transaction_id);
      if (t && t.amount !== c.amount) releaseCharge(ledger, c);
      continue;
    }
    if (rivals(db, c).some((r) => r.state === "accepted")) {
      forget(ledger, c.id);
      releaseCharge(ledger, c);
    }
  }
}

/**
 * An undo can reopen an order's category suggestion, or bring back a charge whose suggestion is open, with no suggested
 * charge behind it any more. Such a proposal is withdrawn and the row gets its earlier guess back. Looks at the proposals
 * the action wrote and those of the charges it wrote.
 */
export function dropStrandedOrderGuesses(ledger: Ledger, actionId: string) {
  const stranded = q.all(
    ledger.db,
    `SELECT p.* FROM proposals p WHERE p.origin_kind = 'order' AND p.status = 'open'
       AND NOT EXISTS (SELECT 1 FROM retail_charges c WHERE c.proposal_id = p.id AND c.state = 'suggested')
       AND (p.id IN (SELECT entity_id FROM events WHERE action_id = ? AND entity = 'proposals')
         OR p.id IN (SELECT c.proposal_id FROM events e JOIN retail_charges c ON c.id = e.entity_id WHERE e.action_id = ? AND e.entity = 'retail_charges'))`,
    actionId,
    actionId,
  );
  for (const p of stranded) withdrawOrderGuess(ledger, p);
}

/**
 * Undoing a bank import that released what the user had decided (`releaseTransaction`): the charge and its lines come
 * back, but only if the charge is still as that release left it and everything it points at is still there. A reported
 * charge the user has accepted elsewhere since keeps the later choice; one only suggested or a candidate since is taken back first.
 * `events` are the batch's, oldest first.
 */
export function restoreReleased(ledger: Ledger, events: Row[]) {
  const db = ledger.db;
  const has = (table: string, id: unknown) => id == null || !!q.get(db, `SELECT 1 FROM ${table} WHERE id = ?`, id);
  const released = new Map<string, Row>();
  const lines: Row[] = [];
  for (const e of events) {
    const u = e.data ? JSON.parse(e.data as string).undo : null;
    if (u?.table === "retail_charge_items" && u.op === "delete") lines.push(u.row);
    // The first change to a charge in the batch holds it as it was before.
    if (u?.table === "retail_charges" && !released.has(u.id)) released.set(u.id, u);
  }
  const restored: string[] = [];
  for (const [id, u] of released) {
    let cur = q.get(db, "SELECT * FROM retail_charges WHERE id = ?", id);
    const was: Row | null = u.op === "delete" ? u.row : u.op === "update" && cur ? { ...cur, ...u.before } : null;
    const mine = lines.filter((l) => l.charge_id === id);
    if (!was || !has("retail_orders", was.order_id) || !has("transactions", was.transaction_id) || !has("proposals", was.proposal_id)) continue;
    if (!mine.every((l) => has("retail_items", l.item_id))) continue;
    if (u.op === "update") {
      if (isUndecided(cur!)) releaseCharge(ledger, cur!);
      cur = q.get(db, "SELECT * FROM retail_charges WHERE id = ?", id);
      if (cur?.state !== "open") continue;
      const { id: _id, version: _version, updated_at: _at, ...fields } = was;
      const patch = Object.fromEntries(Object.entries(fields).filter(([k, v]) => cur![k] !== v));
      ledger.updateRow("retail_charges", id, patch, "retail_charge.updated");
    } else {
      if (cur) continue;
      ledger.insertRow("retail_charges", was, "retail_charge.added");
    }
    for (const line of mine) ledger.insertRow("retail_charge_items", line, "retail_charge_item.added");
    restored.push(id);
  }
  dropDoubles(ledger, restored);
}

/** Whether one of these charges now shares its transaction with another live one, which only the matcher can settle. */
export const crowded = (db: Db, chargeIds: string[]) =>
  chargeIds.some((id) =>
    q.get(db, "SELECT 1 FROM retail_charges a JOIN retail_charges b ON b.transaction_id = a.transaction_id AND b.id != a.id WHERE a.id = ? AND a.state != 'dismissed' AND b.state != 'dismissed'", id),
  );

/**
 * The orders' undecided matches, and with `forget` the remembered dismissals too (the orders are going away). The user's
 * own match stays on an order that stays: it lets go of the items, which may be replaced, and the matcher gives it the
 * order's items again.
 */
export function releaseOrders(ledger: Ledger, orderIds: string[], opts: { forget?: boolean } = {}) {
  const db = ledger.db;
  outsideBatch(ledger, () => {
    for (const id of orderIds) {
      for (const c of chargesOfOrder(db, id, { candidates: true })) {
        if (!isUndecided(c)) continue;
        if (!isHandWaiting(c) || opts.forget) {
          releaseCharge(ledger, c);
          continue;
        }
        withdrawSuggestion(ledger, c);
        dropChargeItems(ledger, c.id);
      }
      if (opts.forget) {
        for (const c of q.all(db, "SELECT id FROM retail_charges WHERE order_id = ? AND state = 'dismissed'", id)) ledger.deleteRow("retail_charges", c.id, "retail_charge.removed");
      }
    }
  });
}

/**
 * "These two don't go together", suggested or already accepted: unlinks, forgets what accepting it taught, and remembers
 * the order and transaction so they're never paired again. What the user filed the row under stays.
 */
function unpair(ledger: Ledger, c: Row) {
  const db = ledger.db;
  const orders = ordersOfCharge(db, c);
  dropChargeItems(ledger, c.id);
  forget(ledger, c.id);
  if (c.order_id && c.kind !== "reported") {
    ledger.updateRow("retail_charges", c.id, { state: "dismissed" }, "retail.dismissed", { extra: { retailer: c.retailer } });
    return;
  }
  const now = ledger.now();
  for (const orderId of orders) {
    ledger.insertRow(
      "retail_charges",
      { id: ledger.id(), retailer: c.retailer, order_id: orderId, date: c.date, amount: c.amount, kind: "inferred", transaction_id: c.transaction_id, state: "dismissed", created_at: now, updated_at: now },
      "retail.dismissed",
      { retailer: c.retailer },
    );
  }
  if (c.kind === "reported") ledger.updateRow("retail_charges", c.id, { transaction_id: null, state: "open", score: null, reasons: null, proposal_id: null }, "retail_charge.updated");
  else ledger.deleteRow("retail_charges", c.id, "retail_charge.removed");
}

/** The user dismissed an order's suggestion (the proposal is already marked dismissed). */
export function dismissOrderSuggestion(ledger: Ledger, p: Row) {
  for (const c of q.all(ledger.db, "SELECT * FROM retail_charges WHERE proposal_id = ? AND state = 'suggested'", p.id)) unpair(ledger, c);
  restoreGuess(ledger, p);
}

/** "Not this order": the `dismissOrderMatch` command, on a suggested, candidate or accepted charge. */
export function dismissOrderCharge(ledger: Ledger, chargeId: string, version: number) {
  const db = ledger.db;
  const c = q.get(db, "SELECT * FROM retail_charges WHERE id = ? AND state IN ('suggested', 'accepted', 'candidate')", chargeId);
  if (!c || !c.transaction_id) throw new CommandError("That order is no longer matched to this transaction", "not_found");
  if (c.version !== version) throw new ConflictError(c);
  const p = c.state === "suggested" && c.proposal_id ? q.get(db, "SELECT * FROM proposals WHERE id = ? AND status = 'open'", c.proposal_id) : undefined;
  if (p) {
    ledger.updateRow("proposals", p.id, { status: "dismissed", resolved_at: ledger.now() }, "proposal.dismissed");
    dismissOrderSuggestion(ledger, p);
  } else unpair(ledger, c);
  return { transactionId: c.transaction_id as string };
}

/**
 * The user attaches the order a candidate offers: the `attachOrder` command. The charge becomes accepted and the
 * transaction is not written. The row's category teaches the products only if the row is a finished purchase.
 */
export function attachOrderCharge(ledger: Ledger, chargeId: string, version: number) {
  const db = ledger.db;
  const c = q.get(db, "SELECT * FROM retail_charges WHERE id = ? AND state = 'candidate'", chargeId);
  if (!c || !c.transaction_id) throw new CommandError("That order is no longer offered for this transaction", "not_found");
  if (c.version !== version) throw new ConflictError(c);
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", c.transaction_id)!;
  const transfer = t.transfer_peer_id || isWaiting(t.transfer_state) || t.transfer_state === "suggested";
  if (t.deleted || transfer || t.amount !== c.amount || rivals(db, c).some((r) => r.state === "accepted")) throw new ConflictError(ledger.getTransaction(t.id));
  const split = !!q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id);
  if (c.amount < 0 && t.approved && t.category_id && !split) learn(ledger, c, chargeItemIds(db, c.id), t.category_id);
  ledger.updateRow("retail_charges", c.id, { state: "accepted" }, "retail.accepted", { extra: { retailer: c.retailer, attached: true } });
  for (const r of rivals(db, c)) if (isUndecided(r)) releaseCharge(ledger, r);
  return { transactionId: c.transaction_id as string };
}

/**
 * Accepts the user's own match on a row already decided, without writing the row: what matching by hand does, and what
 * happens to one still waiting when an undo or redo leaves its row decided.
 */
export function acceptDecided(ledger: Ledger, charge: Row, t: Row, itemIds: string[]) {
  withdrawSuggestion(ledger, charge);
  const split = !!q.get(ledger.db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id);
  if (t.approved && t.category_id && !split) learn(ledger, charge, itemIds, t.category_id);
  if (charge.state !== "accepted") ledger.updateRow("retail_charges", charge.id, { state: "accepted" }, "retail.accepted", { extra: { retailer: charge.retailer, attached: true } });
}

/**
 * Records what the user filed these products under: one row for each product a charge taught, so undoing that choice
 * takes away exactly its own rows whatever was taught since.
 */
function learn(ledger: Ledger, charge: Row, itemIds: string[], categoryId: string) {
  const db = ledger.db;
  if (categoryId === readyToAssignId(db)) return;
  const now = ledger.now();
  const keys = new Set(
    itemIds
      .map((id) => q.get(db, "SELECT product_ref, name FROM retail_items WHERE id = ?", id))
      .filter((i): i is Row => !!i)
      .map(productKey)
      .filter(Boolean),
  );
  for (const key of keys) {
    if (q.get(db, "SELECT 1 FROM retail_product_categories WHERE charge_id = ? AND product_key = ?", charge.id, key)) continue;
    ledger.insertRow(
      "retail_product_categories",
      { id: ledger.id(), retailer: charge.retailer, product_key: key, category_id: categoryId, charge_id: charge.id, taught_at: now },
      "retail_product.learned",
    );
  }
}

/** The category a product has been filed under most often; the latest one breaks a tie. */
export function learnedCategory(db: Db, retailer: string, key: string): string | null {
  const row = q.get(
    db,
    `SELECT category_id FROM retail_product_categories WHERE retailer = ? AND product_key = ?
     GROUP BY category_id ORDER BY COUNT(*) DESC, MAX(taught_at) DESC, MAX(rowid) DESC LIMIT 1`,
    retailer,
    key,
  );
  return (row?.category_id as string | undefined) ?? null;
}

/** The user filed the charge item by item: what each product is, taught from the items themselves. */
export function acceptCharge(ledger: Ledger, t: Row, charge: Row, groups: { categoryId: string; items: string[] }[]) {
  // What another accepted charge already paid can't be paid twice.
  if (rivals(ledger.db, charge).some((r) => r.state === "accepted")) throw new ConflictError(ledger.getTransaction(t.id));
  if (charge.amount < 0) for (const g of groups) learn(ledger, charge, g.items, g.categoryId);
  ledger.updateRow("retail_charges", charge.id, { state: "accepted" }, "retail.accepted", { extra: { retailer: charge.retailer, by_item: groups.reduce((s, g) => s + g.items.length, 0) } });
  for (const r of rivals(ledger.db, charge)) if (isUndecided(r)) releaseCharge(ledger, r);
}

export type RetailDecision =
  | { how: "approve" }
  | { how: "categorize"; categoryId: string | null }
  | { how: "split"; parts: { categoryId: string | null; amount: number }[] }
  | { how: "gone" }
  | { how: "payee" };

/**
 * Called in the user's own action, before the row's proposals are settled. A choice of category accepts the match and
 * teaches only what is certain: every item when the whole charge has one category, or the items of a suggested part
 * whose amount the user kept. A refund teaches nothing.
 */
export function settleRetail(ledger: Ledger, txId: string, what: RetailDecision) {
  if (what.how === "gone") return releaseTransaction(ledger, txId);
  if (what.how === "payee" || (what.how === "categorize" && !what.categoryId)) return;
  const db = ledger.db;
  for (const found of q.all(db, "SELECT id FROM retail_charges WHERE transaction_id = ? AND state = 'suggested'", txId)) {
    // Accepting one releases its rivals, which may be later in this list.
    const c = q.get(db, "SELECT * FROM retail_charges WHERE id = ? AND state = 'suggested'", found.id);
    if (!c) continue;
    const t = q.get(db, "SELECT category_id, transfer_peer_id, transfer_state FROM transactions WHERE id = ?", txId)!;
    // A transfer is no purchase; and what another accepted charge already paid can't be paid twice.
    if (t.transfer_peer_id || isWaiting(t.transfer_state) || t.transfer_state === "suggested" || rivals(db, c).some((r) => r.state === "accepted")) {
      releaseCharge(ledger, c);
      continue;
    }
    const items = chargeItemIds(db, c.id);
    if (c.amount < 0) {
      if (what.how === "categorize") learn(ledger, c, items, what.categoryId!);
      else if (what.how === "approve") {
        if (t.category_id) learn(ledger, c, items, t.category_id);
      } else {
        const p = c.proposal_id ? q.get(db, "SELECT parts FROM proposals WHERE id = ?", c.proposal_id) : undefined;
        const proposed: { amount: number; items?: string[] }[] = p?.parts ? JSON.parse(p.parts as string) : [];
        for (const part of proposed) {
          const mine = what.parts.filter((x) => x.amount === part.amount);
          if (part.items && mine.length === 1 && mine[0].categoryId && proposed.filter((x) => x.amount === part.amount).length === 1) learn(ledger, c, part.items, mine[0].categoryId);
        }
      }
    }
    ledger.updateRow("retail_charges", c.id, { state: "accepted" }, "retail.accepted", { extra: { retailer: c.retailer } });
    for (const r of rivals(db, c)) if (isUndecided(r)) releaseCharge(ledger, r);
  }
}

/** Days from an order to a bank row, for reasons the user reads. */
export function daysAfter(from: string, to: string): string {
  const n = dayDiff(from, to);
  return n === 0 ? "same day" : `${Math.abs(n)} day${Math.abs(n) === 1 ? "" : "s"} ${n < 0 ? "before" : "after"}`;
}
