import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff } from "./match.ts";
import { proposeFromOrder } from "./proposals.ts";
import { decided, suggest } from "./retail-match.ts";
import { acceptDecided, cardPartOf, chargesOfOrder, paidByGiftCard, releaseCharge, canSayGiftCard, ordersOfCharge } from "./retail-settle.ts";
import { itemAnswers } from "./item-answers.ts";
import type { Retailer } from "./retail-stores.ts";
import { isWaiting } from "./transfer-wait.ts";
import { CommandError, ConflictError } from "./types.ts";

/**
 * Matching an order to a transaction by hand (the `matchOrder` command, and the search that leads to it). The user may
 * pick any spending row, whatever its amount: the charge is the row's, and all the order's items share it.
 */

/** Rows an order can be attached to: spending that counts, in no transfer, with no accepted match on it. */
const ALLOWED = `FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN payees p ON p.id = t.payee_id
  WHERE t.deleted = 0 AND t.amount < 0 AND t.is_starting_balance = 0 AND a.on_budget = 1 AND t.transfer_peer_id IS NULL
    AND COALESCE(t.transfer_state, 'none') IN ('none', 'declined')
    AND NOT EXISTS (SELECT 1 FROM retail_charges c WHERE c.transaction_id = t.id AND c.state = 'accepted')`;

export interface OrderTransaction {
  transactionId: string;
  /** What `matchOrder` takes, so a row that changed since it was shown is refused */
  version: number;
  date: string;
  amount: number;
  payee: string;
  account: string;
  accountLast4: string | null;
}

/** Days either side of the order that are offered before anything is typed. */
const NEAR = 30;
const SHOWN = 20;

/** Whether an order can be matched by hand, and if not, why. */
function refusal(db: Db, order: Row): string | null {
  if (order.cancelled) return "This order was cancelled.";
  if (order.status === "ignored") return "This order is ignored.";
  if (paidByGiftCard(db, order)) return "A gift card paid all of this order.";
  if (!q.get(db, "SELECT 1 FROM retail_items WHERE order_id = ?", order.id)) return "This order has no items.";
  // One charge takes all the items, so there is no second one to make.
  if (chargesOfOrder(db, order.id).some((c) => c.amount < 0 && (c.state === "accepted" || c.kind === "hand"))) return "This order already has a charge. Take it off first.";
  return null;
}

/**
 * The rows to offer for an order. With nothing typed: those near its date, the same amount first, then the nearest.
 * With text: any date, by payee, bank description or amount ("12" finds any cents).
 */
export function findOrderTransactions(db: Db, orderId: string, text = ""): OrderTransaction[] {
  const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId);
  if (!order) throw new CommandError("Order not found", "not_found");
  const want = text.trim().toLowerCase();
  const amount = /^-?\$?([\d,]*)(\.\d{0,2})?$/.exec(want.replace(/−/g, "-"));
  const digits = amount && (amount[1] || amount[2]) ? { whole: Number(amount[1].replace(/,/g, "") || "0") * 100, dec: amount[2]?.slice(1) } : null;
  const inAmount = (cents: number) => {
    if (!digits) return false;
    const lo = digits.whole + Number((digits.dec ?? "").padEnd(2, "0"));
    return -cents >= lo && -cents <= (digits.dec ? lo : lo + 99);
  };
  const total = cardPartOf(db, order) ?? (order.total as number | null);
  const days = (date: string) => Math.abs(dayDiff(order.date, date));
  return q
    .all(db, `SELECT t.id, t.version, t.date, t.amount, t.bank_description, p.name AS payee, a.name AS account, a.last4 ${ALLOWED}`)
    .filter((t) => (want ? inAmount(t.amount) || `${t.payee ?? ""}\n${t.bank_description ?? ""}`.toLowerCase().includes(want) : days(t.date) <= NEAR))
    .sort((a, b) => Number(-b.amount === total) - Number(-a.amount === total) || days(a.date) - days(b.date) || String(a.id).localeCompare(String(b.id)))
    .slice(0, SHOWN)
    .map((t) => ({
      transactionId: t.id,
      version: t.version,
      date: t.date,
      amount: t.amount,
      payee: t.payee ?? t.bank_description ?? "",
      account: t.account,
      accountLast4: t.last4 ?? null,
    }));
}

/**
 * Attaches an order to a row the user picked. On a row still to be decided it waits for review like any match, with a
 * suggested split; a row already decided is not written, and its match is accepted at once. Whatever was only guessed
 * for the order or the row is let go, and an earlier "Not this order" for the two is forgotten.
 */
export function matchOrderByHand(ledger: Ledger, orderId: string, txId: string, version: number) {
  const db = ledger.db;
  const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId);
  if (!order) throw new CommandError("Order not found", "not_found");
  const why = refusal(db, order);
  if (why) throw new CommandError(why);
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", txId);
  if (!t) throw new CommandError("Transaction not found", "not_found");
  if (t.version !== version) throw new ConflictError(ledger.getTransaction(t.id));
  if (t.transfer_peer_id || isWaiting(t.transfer_state) || t.transfer_state === "suggested") throw new CommandError("A transfer isn't a purchase.");
  if (q.get(db, "SELECT 1 FROM retail_charges WHERE transaction_id = ? AND state = 'accepted'", t.id)) throw new CommandError("This transaction already has an order.");
  if (!q.get(db, `SELECT 1 ${ALLOWED} AND t.id = ?`, t.id)) throw new CommandError("An order can only be attached to spending.");

  // Guesses only: what the user accepted, a refund among them, stays.
  const guessed = [
    ...chargesOfOrder(db, order.id, { candidates: true }).filter((c) => c.state !== "accepted" && c.amount < 0),
    ...q.all(db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'candidate')", t.id),
  ];
  for (const c of new Map(guessed.map((c) => [c.id as string, c])).values()) releaseCharge(ledger, c);
  for (const c of q.all(db, "SELECT id FROM retail_charges WHERE state = 'dismissed' AND order_id = ? AND transaction_id = ?", order.id, t.id)) {
    ledger.deleteRow("retail_charges", c.id, "retail_charge.removed");
  }

  const retailer = order.retailer as Retailer;
  const items = q.all(db, "SELECT id FROM retail_items WHERE order_id = ? ORDER BY rowid", order.id).map((i) => i.id as string);
  const splits = q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id);
  const done = decided({ ...t, has_splits: splits ? 1 : 0 });
  const now = ledger.now();
  const charge = {
    id: ledger.id(), retailer, order_id: order.id, date: t.date, amount: t.amount, kind: "hand", transaction_id: t.id,
    state: done ? "accepted" : "suggested", reasons: JSON.stringify(["matched by you"]), created_at: now, updated_at: now,
  };
  ledger.insertRow("retail_charges", charge, done ? "retail.accepted" : "retail.matched", { retailer, attached: true });
  for (const itemId of items) ledger.insertRow("retail_charge_items", { id: ledger.id(), charge_id: charge.id, item_id: itemId }, "retail_charge_item.added");
  if (done) acceptDecided(ledger, charge, t, items);
  else {
    const proposalId = proposeFromOrder(ledger, t.id, suggest(db, retailer, items, [order.id], t.amount, itemAnswers(db)), retailer);
    if (proposalId) ledger.updateRow("retail_charges", charge.id, { proposal_id: proposalId }, "retail_charge.updated");
  }
  return { transactionId: t.id as string };
}

const hasCharge = (db: Db, orderId: string) => chargesOfOrder(db, orderId).some((c) => c.amount < 0 && (c.state === "accepted" || c.kind === "hand"));
const CHARGED = "This order has a card charge. Press Not this order on it first.";

/**
 * An undo or redo changes the order row alone, which attaching a charge doesn't touch, so nothing else would refuse
 * putting a gift card figure back under a charge. Throws, so the undo writes nothing.
 */
export function checkGiftCardUndo(db: Db, orderIds: string[], chargeIds: string[]) {
  if (orderIds.some((id) => hasCharge(db, id))) throw new CommandError(CHARGED);
  // And the other way round: a charge put back under a figure that says a gift card paid it all.
  for (const id of chargeIds) {
    const c = q.get(db, "SELECT * FROM retail_charges WHERE id = ? AND amount < 0 AND (state = 'accepted' OR (kind = 'hand' AND state = 'suggested'))", id);
    for (const orderId of c ? ordersOfCharge(db, c) : []) {
      const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId)!;
      if (order.gift_card_user != null && paidByGiftCard(db, order)) throw new CommandError("A gift card paid all of this order. Change the gift card amount on it first.");
    }
  }
}

/**
 * Says what a gift card paid of an order (the `setOrderGiftCard` command): null takes the saying back, 0 says none was
 * used. Guesses at its charge are let go, for the matcher to make again against what's left for the card.
 */
export function setOrderGiftCard(ledger: Ledger, orderId: string, amount: number | null, version: number) {
  const db = ledger.db;
  const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId);
  if (!order) throw new CommandError("Order not found", "not_found");
  if (order.version !== version) throw new ConflictError(order);
  if (order.cancelled) throw new CommandError("This order was cancelled.");
  if (order.status === "ignored") throw new CommandError("This order is ignored.");
  if (hasCharge(db, order.id)) throw new CommandError(CHARGED);
  if (amount !== null) {
    if (!canSayGiftCard(order)) throw new CommandError("This order's total isn't known, and the store's card amount already leaves out any gift card.");
    const total = (order.total as number | null) ?? Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > total) throw new CommandError("Enter an amount from zero to the order's total.");
  }
  if (((order.gift_card_user as number | null) ?? null) === amount) return { orderId };
  for (const c of chargesOfOrder(db, order.id, { candidates: true })) if (c.amount < 0) releaseCharge(ledger, c);
  ledger.updateRow("retail_orders", order.id as string, { gift_card_user: amount }, "retail_order.gift_card_set");
  return { orderId };
}
