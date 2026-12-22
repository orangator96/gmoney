import { categoryVisible } from "./categories.ts";
import { payeeDefault } from "./categorize.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff } from "./match.ts";
import { descriptionKey } from "./payee.ts";
import { proposeFromOrder, staleReason, type OrderPart } from "./proposals.ts";
import { chargeItemIds, daysAfter, learnedCategory, orderMatched, ordersOfCharge, productKey, releaseCharge, restoreGuess } from "./retail-settle.ts";
import { PROPOSAL_LIMITS } from "./types.ts";

/**
 * Pairs store orders with the bank's charges (docs/specs/2026-12-16-retail-orders) and suggests how to categorize
 * them. A link is made only when it's the one explanation: one charge fits, and nothing else wants that charge. When
 * two orders (or sets of items) fit one charge, or one order fits two charges, nothing is linked or suggested; the
 * candidates are returned, not stored. It runs after every bank and order import and works out every undecided match
 * afresh, so new data can settle a tie, or make one and take an earlier suggestion back. Accepted matches stand.
 */

/** Words in a bank row's description or payee that mark a store's charge; `digital` descriptors count too. */
export const RETAILERS: Record<string, { names: string[] }> = { amazon: { names: ["AMAZON", "AMZN", "KINDLE SVCS"] } };

const WINDOW = { charge: 14, refund: 10, inferredRefund: 60, digital: 3 };
const SUBSET_ITEMS = 12;
/** Cents of slack per item for a charge estimated from item prices. */
const PER_ITEM = 2;
const DIGITAL_ORDERS = 6;
const DIGITAL_POOL = 14;

export interface AmbiguousMatch {
  transactionId: string;
  /** Orders that could explain it */
  orderIds: string[];
}

interface Offer {
  /** What the offer explains; an offer set with two entries for one claim is ambiguous */
  claim: string;
  txId: string;
  orderIds: string[];
  itemIds: string[];
  score: number;
  reasons: string[];
  /** The file's refund row this links, else a new charge is written */
  chargeId?: string;
}

interface Tx extends Row {
  id: string;
  date: string;
  amount: number;
  account_id: string;
  payee_id: string | null;
}

/** Bank rows at the store that no accepted match explains. A row the user decided stays a candidate, so it can't be skipped over, but is never linked. */
function candidates(db: Db, names: string[], since: string): Tx[] {
  const rows = q.all(
    db,
    `SELECT t.id, t.date, t.amount, t.account_id, t.payee_id, t.bank_description, p.name AS payee, a.last4, t.approved, t.category_source,
       EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id) AS has_splits
     FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN payees p ON p.id = t.payee_id
     WHERE t.deleted = 0 AND t.date >= ? AND t.is_starting_balance = 0 AND t.bank_description IS NOT NULL AND a.on_budget = 1
       AND t.transfer_peer_id IS NULL AND t.transfer_like = 0 AND COALESCE(t.transfer_state, 'none') IN ('none', 'declined')
       AND NOT EXISTS (SELECT 1 FROM retail_charges c WHERE c.transaction_id = t.id AND c.state = 'accepted')`,
    since,
  );
  return rows.filter((t) => {
    const text = `${descriptionKey(t.bank_description)} ${String(t.bank_description).toUpperCase()} ${String(t.payee ?? "").toUpperCase()}`;
    return names.some((n) => text.includes(n)) && !/GIFT ?CARD|RELOAD/.test(text);
  }) as Tx[];
}

const decided = (t: Tx) => !!t.approved || !!t.has_splits || t.category_source === "user" || t.category_source === "system";

/** Each part's share of `total` by weight, to the cent (largest remainder), so the parts always add up. */
export function shares(weights: number[], total: number): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  const w = sum > 0 ? weights : weights.map(() => 1);
  const all = sum > 0 ? sum : weights.length;
  const exact = w.map((x) => (Math.abs(total) * x) / all);
  const out = exact.map(Math.floor);
  const left = Math.abs(total) - out.reduce((s, x) => s + x, 0);
  exact
    .map((x, i) => ({ i, rest: x - out[i] }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i)
    .slice(0, left)
    .forEach(({ i }) => out[i]++);
  return out.map((x) => (total < 0 && x !== 0 ? -x : x));
}

const weight = (items: Row[]) => (items.every((i) => i.total != null) ? items.map((i) => i.total as number) : items.map((i) => i.amount as number));

const clip = (text: string) => (text.length > PROPOSAL_LIMITS.memoMax ? `${text.slice(0, PROPOSAL_LIMITS.memoMax - 1)}…` : text);

/** The category of one item: what the user taught for the product, else a rule on its name, else the payee's usual one. */
function itemCategory(db: Db, retailer: string, item: Row, rules: Row[], usual: string | null): string | null {
  const learned = learnedCategory(db, retailer, productKey(item));
  if (learned && categoryVisible(db, learned)) return learned;
  const name = String(item.name).toUpperCase();
  const rule = rules.find((r) => {
    const pattern = String(r.pattern).toUpperCase();
    return (r.match_type === "equals" ? name === pattern : name.includes(pattern)) && categoryVisible(db, r.set_category_id);
  });
  if (rule) return rule.set_category_id as string;
  return usual;
}

/** The charge's amount divided over its items and merged by category. Items with no category stay apart. */
export function suggestParts(db: Db, retailer: string, items: Row[], amount: number, payeeId: string | null): OrderPart[] {
  if (!items.length) return [];
  const rules = q.all(db, "SELECT * FROM rules WHERE set_category_id IS NOT NULL ORDER BY priority DESC, created_at");
  const d = payeeId ? payeeDefault(db, [payeeId]) : null;
  const usual = d && categoryVisible(db, d.categoryId) ? d.categoryId : null;
  const each = shares(weight(items), amount);
  const groups: { categoryId: string | null; amount: number; names: string[]; items: string[] }[] = [];
  items.forEach((item, i) => {
    const categoryId = itemCategory(db, retailer, item, rules, usual);
    let group = categoryId ? groups.find((g) => g.categoryId === categoryId) : undefined;
    if (!group) groups.push((group = { categoryId, amount: 0, names: [], items: [] }));
    group.amount += each[i];
    group.names.push(item.quantity > 1 ? `${item.quantity} × ${item.name}` : String(item.name));
    group.items.push(item.id);
  });
  // A free item is no part of its own, and there's a limit to how many parts a split takes.
  groups.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const keep = Math.min(PROPOSAL_LIMITS.partsMax, Math.max(1, groups.filter((g) => g.amount !== 0).length));
  for (const extra of groups.splice(keep)) {
    const into = groups[groups.length - 1];
    into.amount += extra.amount;
    into.names.push(...extra.names);
    into.items.push(...extra.items);
    if (extra.categoryId !== into.categoryId && extra.amount !== 0) into.categoryId = null;
  }
  return groups.map((g) => ({ categoryId: g.categoryId, amount: g.amount, memo: clip(g.names.join(", ")), items: g.items }));
}

/**
 * Keeps the offers that are the only explanation: their claim has one offer and their transaction one claim, and no
 * other purchase offer would pay one of the same items.
 */
function settle(offers: Offer[], spends: (txId: string) => boolean): { sure: Offer[]; unsure: Offer[] } {
  const count = (key: (o: Offer) => string) => offers.reduce((m, o) => m.set(key(o), (m.get(key(o)) ?? 0) + 1), new Map<string, number>());
  const perTx = count((o) => o.txId);
  const perClaim = count((o) => o.claim);
  const sure: Offer[] = [];
  const unsure: Offer[] = [];
  for (const o of offers) {
    let one = perTx.get(o.txId) === 1 && perClaim.get(o.claim) === 1;
    if (one && spends(o.txId)) one = !offers.some((x) => x !== o && spends(x.txId) && x.itemIds.some((i) => o.itemIds.includes(i)));
    (one ? sure : unsure).push(o);
  }
  return { sure, unsure };
}

/** Every set of `list` with a size in [min, max]. */
function subsets<T>(list: T[], min: number, max: number): T[][] {
  const out: T[][] = [];
  const walk = (from: number, picked: T[]) => {
    if (picked.length >= min) out.push(picked);
    if (picked.length >= max) return;
    for (let i = from; i < list.length; i++) walk(i + 1, [...picked, list[i]]);
  };
  walk(0, []);
  return out;
}

/** Match every retailer's open orders and refunds, and return what was left because more than one thing fits. */
export function matchRetail(ledger: Ledger): { ambiguous: AmbiguousMatch[] } {
  return ledger.transaction(
    () => ({ ambiguous: Object.entries(RETAILERS).flatMap(([retailer, { names }]) => matchRetailer(ledger, retailer, names)) }),
    { actor: ledger.actor },
  );
}

/** Makes the store's undecided matches equal to the plan: the ones that still hold stay as they are. */
function apply(ledger: Ledger, retailer: string, plan: { offer: Offer; tx: Tx }[]) {
  const db = ledger.db;
  const key = (txId: string, amount: number, orderIds: string[], itemIds: string[]) => JSON.stringify([txId, amount, [...orderIds].sort(), [...itemIds].sort()]);
  const wanted = new Map(plan.map((p) => [key(p.tx.id, p.tx.amount, p.offer.orderIds, p.offer.itemIds), p]));
  const stale: Row[] = [];
  const kept: { charge: Row; tx: Tx }[] = [];
  for (const c of q.all(db, "SELECT * FROM retail_charges WHERE retailer = ? AND state = 'suggested'", retailer)) {
    const k = key(c.transaction_id, c.amount, ordersOfCharge(db, c), chargeItemIds(db, c.id));
    const p = wanted.get(k);
    if (p && wanted.delete(k)) kept.push({ charge: c, tx: p.tx });
    else stale.push(c);
  }
  for (const c of stale) releaseCharge(ledger, c);
  for (const k of kept) refresh(ledger, retailer, k.charge, k.tx);
  for (const p of wanted.values()) link(ledger, retailer, p.offer, p.tx);
}

function matchRetailer(ledger: Ledger, retailer: string, names: string[]): AmbiguousMatch[] {
  const db = ledger.db;
  // Orders accepted charges cover are done with, unless money came back.
  const orders = q
    .all(db, "SELECT * FROM retail_orders WHERE retailer = ? AND cancelled = 0 AND status != 'ignored' ORDER BY date, order_ref", retailer)
    .filter((o) => o.refunded > 0 || !orderMatched(db, o.id));
  const reported = q.all(db, "SELECT * FROM retail_charges WHERE retailer = ? AND kind = 'reported' AND state != 'accepted' AND amount > 0", retailer);
  const ambiguous: AmbiguousMatch[] = [];
  const plan: { offer: Offer; tx: Tx }[] = [];
  if (!orders.length && !reported.length && !q.get(db, "SELECT 1 FROM retail_charges WHERE retailer = ? AND state = 'suggested'", retailer)) return ambiguous;
  const since = [...orders, ...reported].reduce((min, x) => (x.date < min ? (x.date as string) : min), "9999-12-31");
  const txs = candidates(db, names, since);
  const byId = new Map(txs.map((t) => [t.id, t]));
  const knownCards = new Set(q.all(db, "SELECT last4 FROM accounts WHERE last4 IS NOT NULL").map((a) => a.last4 as string));
  const rightCard = (last4: string | null, t: Tx) => !last4 || !knownCards.has(last4) || t.last4 === last4;
  const refused = new Set(q.all(db, "SELECT order_id, transaction_id FROM retail_charges WHERE state = 'dismissed'").map((r) => `${r.order_id}|${r.transaction_id}`));
  const allowed = (orderIds: string[], t: Tx) => !orderIds.some((id) => refused.has(`${id}|${t.id}`));

  /**
   * Every tier and refund rule adds what would explain a charge; they are judged together at the end, so an order's
   * whole amount doesn't win over another order's shipment, items or combination that explains the charge as well.
   */
  const offers: Offer[] = [];

  const items = new Map(orders.map((o) => [o.id as string, q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", o.id)]));
  /** Items and orders an accepted charge already paid. */
  const accepted = q.all(db, "SELECT * FROM retail_charges WHERE state = 'accepted' AND amount < 0");
  const taken = new Set(accepted.flatMap((c) => chargeItemIds(db, c.id)));
  const paid = new Set(accepted.flatMap((c) => ordersOfCharge(db, c)));
  const free = (order: Row, taken: Set<string>) => items.get(order.id)!.filter((i) => !taken.has(i.id));
  /** What the card paid in all; null when a gift card paid part and the file doesn't say how much. */
  const cardPart = (o: Row) => (o.total == null || o.gift_card == null ? null : (o.total as number) - (o.gift_card as number));
  const spends = (t: Tx) => t.amount < 0;
  const inWindow = (from: string, t: Tx, days: number) => dayDiff(from, t.date) >= 0 && dayDiff(from, t.date) <= days;
  const open = orders.filter((o) => cardPart(o) !== 0 && !orderMatched(db, o.id));
  /** Orders some tier found a fit for: later tiers leave them alone. */
  const found = new Set<string>();

  /** An order stops at the first tier with anything that fits it. */
  const stop = (from: number) => offers.slice(from).forEach((o) => o.orderIds.forEach((id) => found.add(id)));

  // a. The whole order.
  {
    const from = offers.length;
    for (const o of open) {
      const amount = cardPart(o);
      if (amount == null || paid.has(o.id)) continue;
      const list = items.get(o.id)!;
      for (const t of txs) {
        if (-t.amount !== amount || !inWindow(o.date, t, WINDOW.charge) || !rightCard(o.last4, t) || !allowed([o.id], t)) continue;
        offers.push({ claim: o.id, txId: t.id, orderIds: [o.id], itemIds: list.map((i) => i.id), score: 1, reasons: ["same amount", `${daysAfter(o.date, t.date)} the order`] });
      }
    }
    stop(from);
  }

  // b. One shipment, when the source gives them and no gift card muddies the amounts.
  {
    const from = offers.length;
    for (const o of open) {
      const list = items.get(o.id)!;
      if (found.has(o.id) || o.gift_card !== 0 || !list.every((i) => i.total != null && i.shipment_ref)) continue;
      const shipments = [...new Set(list.map((i) => i.shipment_ref as string))];
      if (shipments.length < 2) continue;
      for (const ref of shipments) {
        const part = list.filter((i) => i.shipment_ref === ref);
        if (part.some((i) => taken.has(i.id))) continue;
        const amount = part.reduce((s, i) => s + i.total, 0);
        for (const t of txs) {
          if (-t.amount !== amount || !inWindow(o.date, t, WINDOW.charge) || !rightCard(o.last4, t) || !allowed([o.id], t)) continue;
          offers.push({ claim: `${o.id}|${ref}`, txId: t.id, orderIds: [o.id], itemIds: part.map((i) => i.id), score: 0.9, reasons: ["one shipment", `${part.length} of ${list.length} items`, `${daysAfter(o.date, t.date)} the order`] });
        }
      }
    }
    stop(from);
  }

  // c. Some of the items, estimated from their prices (the extension's files name no shipments).
  {
    const from = offers.length;
    for (const o of open) {
      const list = items.get(o.id)!;
      const rest = free(o, taken);
      if (found.has(o.id) || !rest.length || rest.length > SUBSET_ITEMS) continue;
      const amount = cardPart(o);
      const unknownGift = o.gift_card == null;
      if (unknownGift ? !list.every((i) => i.total != null) : amount == null) continue;
      const sum = list.reduce((s, i) => s + (i.amount as number), 0);
      if (!unknownGift && sum <= 0) continue;
      const estimate = (i: Row) => (unknownGift ? (i.total as number) : ((i.amount as number) * amount!) / sum);
      // All of an order whose amount is known was tier a's job, to the cent.
      const sets = subsets(rest, 1, rest.length).filter((s) => unknownGift || s.length < list.length);
      for (const t of txs) {
        if (!spends(t) || !inWindow(o.date, t, WINDOW.charge) || !rightCard(o.last4, t) || !allowed([o.id], t)) continue;
        const seen = new Set<string>();
        for (const set of sets) {
          if (Math.abs(set.reduce((s, i) => s + estimate(i), 0) + t.amount) > PER_ITEM * set.length) continue;
          // Two of the same thing are one explanation, not two.
          const same = JSON.stringify(set.map((i) => [productKey(i), i.amount, i.total]).sort());
          if (seen.has(same)) continue;
          seen.add(same);
          offers.push({ claim: `${o.id}|${same}`, txId: t.id, orderIds: [o.id], itemIds: set.map((i) => i.id), score: 0.7, reasons: [`${set.length} of ${list.length} items`, `${daysAfter(o.date, t.date)} the order`] });
        }
      }
    }
    stop(from);
  }

  // d. Several digital orders from a few days, billed as one charge.
  {
    const digital = open.filter((o) => o.digital && !found.has(o.id) && !paid.has(o.id) && items.get(o.id)!.length && (cardPart(o) ?? 0) > 0);
    for (const t of txs.filter(spends)) {
      const pool = digital.filter((o) => inWindow(o.date, t, WINDOW.digital) && rightCard(o.last4, t) && allowed([o.id], t)).slice(-DIGITAL_POOL);
      for (const set of subsets(pool, 2, DIGITAL_ORDERS)) {
        if (set.reduce((s, o) => s + cardPart(o)!, 0) !== -t.amount) continue;
        const ids = set.map((o) => o.id as string);
        offers.push({ claim: ids.join("|"), txId: t.id, orderIds: ids, itemIds: ids.flatMap((id) => items.get(id)!.map((i) => i.id as string)), score: 0.8, reasons: [`${set.length} digital orders`, "same total"] });
      }
    }
  }

  // Refunds the file reported, by their date and amount.
  {
    for (const r of reported) {
      const order = orders.find((o) => o.id === r.order_id) ?? q.get(db, "SELECT * FROM retail_orders WHERE id = ?", r.order_id);
      if (!order) continue;
      for (const t of txs) {
        if (t.amount !== r.amount || !inWindow(r.date, t, WINDOW.refund) || !allowed([order.id], t)) continue;
        offers.push({ claim: r.id, chargeId: r.id, txId: t.id, orderIds: [order.id], itemIds: refunded(db, order.id, t.amount), score: 1, reasons: ["refund", "same amount", `${daysAfter(r.date, t.date)} it`] });
      }
    }
  }

  // Refunds the file only totals.
  {
    for (const o of orders.filter((x) => x.refunded > 0)) {
      if (q.get(db, "SELECT 1 FROM retail_charges WHERE order_id = ? AND amount > 0 AND (kind = 'reported' OR state = 'accepted')", o.id)) continue;
      const list = items.get(o.id)!;
      const amounts = new Set<number>([o.refunded]);
      const card = cardPart(o);
      const estimates = card != null && list.length ? shares(weight(list), card) : [];
      list.forEach((i, n) => i.returned && estimates[n] && amounts.add(estimates[n]));
      for (const t of txs) {
        if (!amounts.has(t.amount) || !inWindow(o.date, t, WINDOW.inferredRefund) || !rightCard(o.last4, t) || !allowed([o.id], t)) continue;
        offers.push({ claim: o.id, txId: t.id, orderIds: [o.id], itemIds: refunded(db, o.id, t.amount), score: 0.7, reasons: ["refund", "same amount", `${daysAfter(o.date, t.date)} the order`] });
      }
    }
  }

  const { sure, unsure } = settle(offers, (id) => byId.get(id)!.amount < 0);
  for (const o of unsure) {
    const seen = ambiguous.find((a) => a.transactionId === o.txId);
    const ids = [...new Set([...(seen?.orderIds ?? []), ...o.orderIds])];
    if (seen) seen.orderIds = ids;
    else ambiguous.push({ transactionId: o.txId, orderIds: ids });
  }
  for (const o of sure) {
    const t = byId.get(o.txId)!;
    // The one fit is a row the user already dealt with: theirs stays as it is.
    if (!decided(t)) plan.push({ offer: o, tx: t });
  }
  apply(ledger, retailer, plan);
  return ambiguous;
}

/** The items a refund is for: the one whose price it is when only one is, else the whole order's. */
function refunded(db: Db, orderId: string, amount: number): string[] {
  const list = q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", orderId);
  const one = list.filter((i) => i.total === amount || i.amount === amount);
  return (one.length === 1 ? one : list).map((i) => i.id as string);
}

const itemRows = (db: Db, ids: string[]) => q.all(db, `SELECT * FROM retail_items WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY rowid`, ...ids);

/** What a suggestion says, to compare: the parts of a split, else its one category, else nothing. */
const says = (parts: { categoryId: string | null; amount: number }[]) =>
  parts.length > 1 ? JSON.stringify(parts.map((p) => `${p.categoryId} ${p.amount}`).sort()) : (parts[0]?.categoryId ?? null);

/**
 * A match that still holds, whose suggestion no longer does: its category was removed, hidden or brought back, or
 * more has been learned. Writes nothing when what would be suggested now is what already is, or can't be made.
 */
function refresh(ledger: Ledger, retailer: string, charge: Row, t: Tx) {
  const db = ledger.db;
  const p = charge.proposal_id ? q.get(db, "SELECT * FROM proposals WHERE id = ? AND status = 'open'", charge.proposal_id) : undefined;
  const parts = suggestParts(db, retailer, itemRows(db, chargeItemIds(db, charge.id)), t.amount, t.payee_id);
  const now = !p
    ? null
    : p.kind === "category"
      ? (p.category_id as string)
      : says((JSON.parse(p.parts as string) as { category_id: string | null; amount: number }[]).map((x) => ({ categoryId: x.category_id, amount: x.amount })));
  if (now === says(parts) && !(p && staleReason(ledger, p))) return;
  if (p) {
    ledger.updateRow("proposals", p.id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "order" } });
    restoreGuess(ledger, p);
  }
  const id = proposeFromOrder(ledger, t.id, parts);
  if (id || p) ledger.updateRow("retail_charges", charge.id, { proposal_id: id }, "retail_charge.updated");
}

/** Writes the match and, when there's something to say about the category, the suggestion. */
function link(ledger: Ledger, retailer: string, offer: Offer, t: Tx) {
  const db = ledger.db;
  const now = ledger.now();
  const orderId = offer.orderIds.length === 1 ? offer.orderIds[0] : null;
  const fields = { transaction_id: t.id, state: "suggested", score: offer.score, reasons: JSON.stringify(offer.reasons) };
  const id = offer.chargeId ?? ledger.id();
  if (offer.chargeId) ledger.updateRow("retail_charges", id, fields, "retail.matched");
  else ledger.insertRow("retail_charges", { id, retailer, order_id: orderId, date: t.date, amount: t.amount, kind: "inferred", ...fields, created_at: now, updated_at: now }, "retail.matched");
  for (const itemId of offer.itemIds) ledger.insertRow("retail_charge_items", { id: ledger.id(), charge_id: id, item_id: itemId }, "retail_charge_item.added");

  const proposalId = proposeFromOrder(ledger, t.id, suggestParts(db, retailer, itemRows(db, offer.itemIds), t.amount, t.payee_id));
  if (proposalId) ledger.updateRow("retail_charges", id, { proposal_id: proposalId }, "retail_charge.updated");
}

/** The ledger subscriber: once per batch of imports or category removal, and nothing to do while there's no order. */
export function subscribeRetailMatch(ledger: Ledger) {
  ledger.subscribe("retail-match", (_events, l) => void matchRetail(l), ["batch.finished", "batch.reapplied", "batch.undone", "retail.imported", "category.deleted", "category.hidden", "category.shown"]);
}
