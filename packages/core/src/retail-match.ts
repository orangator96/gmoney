import { categoryVisible } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff } from "./match.ts";
import { descriptionKey } from "./payee.ts";
import { RETAILERS, type Retailer } from "./retail-stores.ts";
import { proposeFromOrder, staleReason, type OrderPart } from "./proposals.ts";
import { acceptDecided, cardPartOf, chargeItemIds, chargesOfOrder, daysAfter, entriesOfOrder, explained, giftCardOf, giftCardOverruled, learnedCategory, orderMatched, ordersOfCharge, productKey, releaseCharge, restoreGuess } from "./retail-settle.ts";
import { PROPOSAL_LIMITS } from "./types.ts";
import { isTracking } from "./txquery.ts";
import { isWaiting } from "./transfer-wait.ts";
import { itemAnswers } from "./item-answers.ts";

/**
 * Pairs store orders with the bank's charges (docs/specs/2026-12-16-retail-orders) and suggests how to categorize
 * them. A link is made only when it's the one explanation: one charge fits, and nothing else wants that charge. When
 * two orders (or sets of items) fit one charge, or one order fits two charges, nothing is linked or suggested; the
 * candidates are returned, not stored. It runs after every bank and order import and works out every undecided match
 * afresh, so new data can settle a tie, or make one and take an earlier suggestion back. Accepted matches stand.
 * The one explanation may be a row the user already decided: that one is kept as a `candidate`, never linked by
 * itself (docs/specs/2026-12-23-closest-match).
 *
 * An order whose card payments the store listed (`retail_entries`) is matched only by them: its real charges are
 * known, so nothing is estimated from it.
 */

const WINDOW = { charge: 14, refund: 10, inferredRefund: 60, digital: 3, entry: 5 };
const SUBSET_ITEMS = 12;
/** Cents of slack per item for a charge estimated from item prices. */
const PER_ITEM = 2;
const DIGITAL_ORDERS = 6;
const DIGITAL_POOL = 14;

type Answers = ReturnType<typeof itemAnswers>;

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
  /** From the store's list of payments: its items are picked once it's known to hold */
  listed?: boolean;
}

interface Tx extends Row {
  id: string;
  date: string;
  amount: number;
  account_id: string;
  payee_id: string | null;
}

/** Bank rows at the store that no accepted match explains. A row the user decided is here too, so it can't be skipped over, but is only ever a `candidate` for the user to attach. */
function candidates(db: Db, names: string[], since: string): Tx[] {
  const rows = q.all(
    db,
    `SELECT t.id, t.date, t.amount, t.account_id, t.payee_id, t.bank_description, p.name AS payee, a.last4, t.approved, t.category_source,
       EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id) AS has_splits
     FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN payees p ON p.id = t.payee_id
     WHERE t.deleted = 0 AND t.date >= ? AND t.is_starting_balance = 0 AND t.bank_description IS NOT NULL AND a.on_budget = 1
       AND t.transfer_peer_id IS NULL AND t.transfer_like = 0 AND COALESCE(t.transfer_state, 'none') IN ('none', 'declined')
       AND NOT EXISTS (SELECT 1 FROM retail_charges c WHERE c.transaction_id = t.id AND (c.state = 'accepted' OR (c.kind = 'hand' AND c.state = 'suggested')))`,
    since,
  );
  return rows.filter((t) => {
    const text = `${descriptionKey(t.bank_description)} ${String(t.bank_description).toUpperCase()} ${String(t.payee ?? "").toUpperCase()}`;
    return names.some((n) => text.includes(n)) && !/GIFT ?CARD|RELOAD/.test(text);
  }) as Tx[];
}

/** A row the user has already dealt with: a match leaves it as it is. */
export const decided = (t: Row) => !!t.approved || !!t.has_splits || t.category_source === "user" || t.category_source === "system";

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

/** Every item's price is known, to divide a charge by. An unknown one is never counted as 0. */
export const priced = (items: Row[]) => items.every((i) => i.total != null) || items.every((i) => i.amount != null);
const weight = (items: Row[]) => (items.every((i) => i.total != null) ? items.map((i) => i.total as number) : items.map((i) => i.amount as number));

export const clip = (text: string) => (text.length > PROPOSAL_LIMITS.memoMax ? `${text.slice(0, PROPOSAL_LIMITS.memoMax - 1)}…` : text);

/**
 * The category of one item: what the user taught for the product, else a rule on its name, else what a model said the
 * product is (`items-for-model.ts`), else none. Never the payee's
 * usual one: a store sells all sorts, so a few purchases of one kind would decide every item.
 */
export function itemCategory(db: Db, retailer: string, item: Row, rules: Row[], answers: Answers): { categoryId: string | null; model?: string } {
  const learned = learnedCategory(db, retailer, productKey(item));
  if (learned && categoryVisible(db, learned)) return { categoryId: learned };
  const name = String(item.name).toUpperCase();
  const rule = rules.find((r) => {
    const pattern = String(r.pattern).toUpperCase();
    return (r.match_type === "equals" ? name === pattern : name.includes(pattern)) && categoryVisible(db, r.set_category_id);
  });
  if (rule) return { categoryId: rule.set_category_id as string };
  const said = answers(retailer, item);
  return said?.categoryId ? { categoryId: said.categoryId, model: said.model } : { categoryId: null };
}

export const itemLabel = (item: Row) => (item.quantity > 1 ? `${item.quantity} × ${item.name}` : String(item.name));

/**
 * Each item's share of a charge, by item total. What a screen shows and what `splitByItem` stores both come from here,
 * over rows from `itemRows`: a leftover cent goes to the earlier row, so their order must be the same.
 */
export const itemAmounts = (rows: Row[], amount: number) => shares(rows.map((i) => i.total as number), amount);

/** Whether every item's own total is known, so the charge can be shared out item by item. */
export const totalled = (items: Row[]) => items.length > 0 && items.every((i) => i.total != null);

/**
 * The charge's amount divided over its items and merged by category. When every item's total is known, the ones with no
 * category share one part, which the user splits item by item; else each stays apart.
 */
export function suggestParts(db: Db, retailer: string, items: Row[], amount: number, answers: Answers = itemAnswers(db)): OrderPart[] {
  if (!items.length) return [];
  const rules = q.all(db, "SELECT * FROM rules WHERE set_category_id IS NOT NULL ORDER BY priority DESC, created_at");
  const label = itemLabel;
  // With a price unknown, only a charge that all belongs to one category can be filed: no amount is made up.
  if (!priced(items)) {
    const found = items.map((item) => itemCategory(db, retailer, item, rules, answers));
    const first = found[0].categoryId;
    if (found.some((f) => f.categoryId !== first) || (!first && items.length > 1)) return [];
    return [{ categoryId: first, amount, memo: clip(items.map(label).join(", ")), items: items.map((i) => i.id), model: found.find((f) => f.model)?.model }];
  }
  const each = shares(weight(items), amount);
  const groups: { categoryId: string | null; amount: number; names: string[]; items: string[]; model?: string }[] = [];
  items.forEach((item, i) => {
    const { categoryId, model } = itemCategory(db, retailer, item, rules, answers);
    let group = categoryId || totalled(items) ? groups.find((g) => g.categoryId === categoryId) : undefined;
    if (!group) groups.push((group = { categoryId, amount: 0, names: [], items: [] }));
    group.amount += each[i];
    group.model ??= model;
    group.names.push(label(item));
    group.items.push(item.id);
  });
  // A free item is no part of its own, and there's a limit to how many parts a split takes.
  groups.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const keep = Math.min(PROPOSAL_LIMITS.partsMax, Math.max(1, groups.filter((g) => g.amount !== 0).length));
  for (const extra of groups.splice(keep)) {
    const into = groups[groups.length - 1];
    into.amount += extra.amount;
    into.model ??= extra.model;
    into.names.push(...extra.names);
    into.items.push(...extra.items);
    if (extra.categoryId !== into.categoryId && extra.amount !== 0) into.categoryId = null;
  }
  return groups.map((g) => ({ categoryId: g.categoryId, amount: g.amount, memo: clip(g.names.join(", ")), items: g.items, model: g.model }));
}

/**
 * What a charge should be filed as. One that names no items paid for part of an order, nobody knows which part: it
 * gets a category only when everything in the order has the same one, and teaches nothing.
 */
export function suggest(db: Db, retailer: string, itemIds: string[], orderIds: string[], amount: number, answers: Answers): OrderPart[] {
  if (itemIds.length) return suggestParts(db, retailer, itemRows(db, itemIds), amount, answers);
  if (orderIds.length !== 1) return [];
  const all = q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", orderIds[0]);
  const parts = suggestParts(db, retailer, all, amount, answers);
  return parts.length === 1 && parts[0].categoryId ? [{ ...parts[0], items: [] }] : [];
}

/**
 * The items a charge of part of an order paid for: the whole order when the amount is all the card paid, else the one
 * shipment or the one set of items whose prices fit. None when a price is unknown, or nothing or more than one fits.
 * `claimed` items are named by another charge already.
 */
function pickItems(list: Row[], claimed: Set<string>, amount: number, card: number | null, gift: number | null, inParts: boolean): string[] {
  const value = Math.abs(amount);
  const rest = list.filter((i) => !claimed.has(i.id));
  if (card === value) return rest.length === list.length ? list.map((i) => i.id) : [];
  if (!inParts || !rest.length || !priced(list)) return [];
  // Items' own prices are what the card was charged only when no gift card paid part; else they're scaled to its share.
  const full = gift === 0 || (gift == null && card == null);
  const picked = oneFit(list, claimed, value, card, !full);
  if (full || amount < 0) return picked;
  // Money can come back to the card at an item's full price or at the card's share of it: both readings must agree.
  const atFullPrice = oneFit(list, claimed, value, card == null ? null : card + (gift ?? 0), false);
  return picked.join() === atFullPrice.join() ? picked : [];
}

/**
 * The one shipment or set of items that adds up to `value`. Each item counts at its own total, or, when `scale` is set
 * or it has none, at its share of `paid` by price.
 */
function oneFit(list: Row[], claimed: Set<string>, value: number, paid: number | null, scale: boolean): string[] {
  const rest = list.filter((i) => !claimed.has(i.id));
  const totals = !scale && list.every((i) => i.total != null);
  if (totals && rest.every((i) => i.shipment_ref)) {
    const whole = [...new Set(rest.map((i) => i.shipment_ref as string))]
      .map((ref) => list.filter((i) => i.shipment_ref === ref))
      .filter((part) => part.every((i) => !claimed.has(i.id)) && part.reduce((s, i) => s + i.total, 0) === value);
    if (whole.length === 1) return whole[0].map((i) => i.id);
  }
  if (rest.length > SUBSET_ITEMS || (!totals && !list.every((i) => i.amount != null))) return [];
  const sum = list.reduce((s, i) => s + (i.amount ?? 0), 0);
  if (!totals && (paid == null || sum <= 0)) return [];
  const estimate = (i: Row) => (totals ? (i.total as number) : ((i.amount as number) * paid!) / sum);
  const fits = new Map<string, Row[]>();
  for (const set of subsets(rest, 1, rest.length)) {
    if (Math.abs(set.reduce((s, i) => s + estimate(i), 0) - value) > (totals ? 0 : PER_ITEM * set.length)) continue;
    fits.set(JSON.stringify(set.map((i) => [productKey(i), i.amount, i.total]).sort()), set);
    if (fits.size > 1) return [];
  }
  return [...fits.values()][0]?.map((i) => i.id) ?? [];
}

/**
 * The listed payments still unexplained once the accepted charges have taken theirs. Each accepted bank row takes one
 * it could have been, chosen so that the rows still open can have as many of the others as possible.
 */
function unpaid(dates: string[], taken: string[], open: string[], days: number, before: number): string[] {
  const could = (entry: string, row: string) => dayDiff(entry, row) >= -before && dayDiff(entry, row) <= days;
  const rows = [...taken, ...open];
  const holder: (number | undefined)[] = dates.map(() => undefined);
  // Augmenting paths: a row that has an entry keeps one, so the accepted rows, taken first, all stay explained.
  const place = (row: number, seen: Set<number>): boolean =>
    dates.some((date, i) => {
      if (seen.has(i) || !could(date, rows[row])) return false;
      seen.add(i);
      if (holder[i] !== undefined && !place(holder[i]!, seen)) return false;
      holder[i] = row;
      return true;
    });
  rows.forEach((_, row) => place(row, new Set()));
  const used = new Set(holder.flatMap((row, i) => (row !== undefined && row < taken.length ? [i] : [])));
  // An accepted row no listed day explains still stands for one payment: the latest before it.
  taken.forEach((on, row) => {
    if (holder.includes(row)) return;
    const free = dates.map((_, i) => i).filter((i) => !used.has(i));
    const best = free.findLast((i) => dates[i] <= on) ?? free[0];
    if (best !== undefined) used.add(best);
  });
  return dates.filter((_, i) => !used.has(i));
}

/** Items another live charge of the same kind (paid, or given back) already names. */
const claimedBy = (db: Db, charges: Row[], amount: number) => new Set(charges.filter((c) => c.amount < 0 === amount < 0).flatMap((c) => chargeItemIds(db, c.id)));

/**
 * Names the items of accepted charges that had none, once a fuller source says which fit (retail-orders.ts, inside its
 * import). The charge, its transaction and what was filed stay as they are.
 */
export function nameAcceptedCharges(ledger: Ledger, orderId: string) {
  const db = ledger.db;
  const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId)!;
  const list = q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", orderId);
  const accepted = chargesOfOrder(db, orderId).filter((c) => c.state === "accepted" && c.order_id === orderId);
  for (const c of accepted.sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    if (chargeItemIds(db, c.id).length) continue;
    for (const itemId of pickItems(list, claimedBy(db, accepted, c.amount), c.amount, cardPartOf(db, order), giftCardOf(db, order), RETAILERS[order.retailer as Retailer].parts)) {
      ledger.insertRow("retail_charge_items", { id: ledger.id(), charge_id: c.id, item_id: itemId }, "retail_charge_item.added");
    }
  }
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
    () => {
      const answers = itemAnswers(ledger.db);
      return { ambiguous: (Object.keys(RETAILERS) as Retailer[]).flatMap((retailer) => matchRetailer(ledger, retailer, answers)) };
    },
    { actor: ledger.actor },
  );
}

type Planned = { offer: Offer; tx: Tx; state: "suggested" | "candidate" };

/** Makes the store's undecided matches equal to the plan: the ones that still hold stay as they are. */
function apply(ledger: Ledger, retailer: Retailer, plan: Planned[], answers: Answers) {
  const db = ledger.db;
  // The state is part of what a match is: a row the user has decided since, or has stopped deciding, is linked again.
  const key = (state: string, txId: string, amount: number, orderIds: string[], itemIds: string[]) => JSON.stringify([state, txId, amount, [...orderIds].sort(), [...itemIds].sort()]);
  const wanted = new Map(plan.map((p) => [key(p.state, p.tx.id, p.tx.amount, p.offer.orderIds, p.offer.itemIds), p]));
  const stale: Row[] = [];
  const kept: { charge: Row; tx: Tx }[] = [];
  for (const c of q.all(db, "SELECT * FROM retail_charges WHERE retailer = ? AND state IN ('suggested', 'candidate') AND kind != 'hand'", retailer)) {
    const k = key(c.state, c.transaction_id, c.amount, ordersOfCharge(db, c), chargeItemIds(db, c.id));
    const p = wanted.get(k);
    if (p && wanted.delete(k)) kept.push({ charge: c, tx: p.tx });
    else stale.push(c);
  }
  for (const c of stale) releaseCharge(ledger, c);
  for (const k of kept) if (k.charge.state === "suggested") refresh(ledger, retailer, k.charge, k.tx, answers);
  for (const p of wanted.values()) link(ledger, retailer, p, answers);
}

function matchRetailer(ledger: Ledger, retailer: Retailer, answers: Answers): AmbiguousMatch[] {
  const db = ledger.db;
  const { names, parts: inParts, daysBefore, latestWins } = RETAILERS[retailer];
  keepHandMatches(ledger, retailer, answers);
  /** Orders the user matched themselves: nothing else is looked for to pay them. Money back still is. */
  const byHand = new Set(q.all(db, "SELECT * FROM retail_charges WHERE retailer = ? AND kind = 'hand' AND state = 'suggested'", retailer).flatMap((c) => ordersOfCharge(db, c)));
  // Orders accepted charges cover are done with, unless money came back.
  const listed = q.all(db, "SELECT * FROM retail_orders WHERE retailer = ? AND cancelled = 0 AND status != 'ignored' ORDER BY date, order_ref", retailer);
  // A gift card figure of the user's own stands over listed card charges that add up to more than it leaves for the
  // card. Less than that is a list that doesn't have every charge yet.
  const entries = new Map(
    listed.map((o) => {
      const card = entriesOfOrder(db, o).filter((e) => e.paid_with === "card");
      const charged = card.reduce((s, e) => s + Math.max(0, -e.amount), 0);
      const part = cardPartOf(db, o);
      const overruled = giftCardOverruled(db, o) && part != null && charged > part;
      return [o.id as string, overruled ? card.filter((e) => e.amount > 0) : card] as const;
    }),
  );
  const anyRefundEntry = new Set(listed.filter((o) => entriesOfOrder(db, o).some((e) => e.amount > 0)).map((o) => o.id as string));
  const orders = listed.filter((o) => o.refunded > 0 || anyRefundEntry.has(o.id) || !orderMatched(db, o.id));
  const reported = q.all(db, "SELECT * FROM retail_charges WHERE retailer = ? AND kind = 'reported' AND state != 'accepted' AND amount > 0", retailer);
  const ambiguous: AmbiguousMatch[] = [];
  const plan: Planned[] = [];
  if (!orders.length && !reported.length && ![...entries.values()].some((e) => e.length) && !q.get(db, "SELECT 1 FROM retail_charges WHERE retailer = ? AND state IN ('suggested', 'candidate')", retailer)) return ambiguous;
  const earliest = [...orders, ...reported, ...[...entries.values()].flat()].reduce((min, x) => (x.date < min ? (x.date as string) : min), "9999-12-31");
  // A charge may be dated before the order it pays for, by the store's days.
  const since = daysBefore && earliest !== "9999-12-31" ? new Date(Date.parse(`${earliest}T12:00:00Z`) - daysBefore * 86_400_000).toJSON().slice(0, 10) : earliest;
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
  const cardPart = (o: Row) => cardPartOf(db, o);
  const spends = (t: Tx) => t.amount < 0;
  const inWindow = (from: string, t: Tx, days: number, before = 0) => dayDiff(from, t.date) >= -before && dayDiff(from, t.date) <= days;
  const open = orders.filter((o) => cardPart(o) !== 0 && !orderMatched(db, o.id) && !entries.get(o.id)!.some((e) => e.amount < 0));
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
        if (-t.amount !== amount || !inWindow(o.date, t, WINDOW.charge, daysBefore) || !rightCard(o.last4, t) || !allowed([o.id], t)) continue;
        offers.push({ claim: o.id, txId: t.id, orderIds: [o.id], itemIds: list.map((i) => i.id), score: 1, reasons: ["same amount", `${daysAfter(o.date, t.date)} the order`] });
      }
    }
    stop(from);
  }

  // b. One shipment, when the source gives them and no gift card muddies the amounts.
  if (inParts) {
    const from = offers.length;
    for (const o of open) {
      const list = items.get(o.id)!;
      if (found.has(o.id) || giftCardOf(db, o) !== 0 || !list.every((i) => i.total != null && i.shipment_ref)) continue;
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
  if (inParts) {
    const from = offers.length;
    for (const o of open) {
      const list = items.get(o.id)!;
      const rest = free(o, taken);
      if (found.has(o.id) || !rest.length || rest.length > SUBSET_ITEMS) continue;
      const amount = cardPart(o);
      const unknownGift = giftCardOf(db, o) == null && o.card_total == null;
      if (unknownGift ? !list.every((i) => i.total != null) : amount == null || !list.every((i) => i.amount != null)) continue;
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
  if (inParts) {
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

  // Orders whose card payments and refunds the store listed: each one not yet explained looks for its own bank row.
  {
    for (const o of listed) {
      const card = entries.get(o.id)!;
      const all = entriesOfOrder(db, o);
      // The amounts the list speaks for: card charges, and any refund, also one that went to a gift card.
      const amounts = new Set([...card.map((e) => e.amount as number), ...all.filter((e) => e.amount > 0).map((e) => e.amount as number)]);
      const accepted = chargesOfOrder(db, o.id).filter((c) => c.state === "accepted");
      for (const amount of amounts) {
        // Payments that come with an order (several cards) are dated as the order is, so they get its window.
        const days = amount > 0 ? WINDOW.refund : latestWins ? WINDOW.charge : WINDOW.entry;
        const before = amount < 0 ? daysBefore : 0;
        const listedOn = card.filter((e) => e.amount === amount).map((e) => e.date as string);
        // The store's export may list the same refunds, maybe on another day: they are linked as these.
        const rows = amount > 0 ? reported.filter((r) => r.order_id === o.id && r.amount === amount).sort((a, b) => String(a.date).localeCompare(String(b.date))) : [];
        const taken = accepted.filter((c) => c.amount === amount);
        const mine = txs.filter((t) => t.amount === amount && allowed([o.id], t) && (amount > 0 || rightCard(o.last4, t)));
        // By the bank row's date: a refund the export reported carries the export's own.
        const on = taken.map((c) => q.get(db, "SELECT date FROM transactions WHERE id = ?", c.transaction_id)!.date as string);
        const dates = unpaid(listedOn, on.sort(), mine.map((t) => t.date).sort(), days, before);
        const need = explained(db, o, amount) - taken.length;
        const claims = Array.from({ length: Math.max(need, 0) }, (_, i) => ({ date: dates[i] ?? (rows[i]?.date as string | undefined), chargeId: rows[i]?.id as string | undefined }))
          .filter((c): c is { date: string; chargeId: string | undefined } => !!c.date)
          .sort((a, b) => a.date.localeCompare(b.date));
        const fitting = mine
          .filter((t) => claims.some((c) => inWindow(c.date, t, days, before)))
          .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
        // Equal payments of one order are interchangeable: with as many bank rows, they pair in date order.
        const paired = fitting.length === claims.length && claims.every((c, i) => inWindow(c.date, fitting[i], days, before));
        claims.forEach((claim, i) => {
          for (const t of paired ? [fitting[i]] : fitting.filter((t) => inWindow(claim.date, t, days, before))) {
            offers.push({
              claim: `${o.id}|entry|${amount}|${i}`,
              ...(claim.chargeId ? { chargeId: claim.chargeId } : {}),
              txId: t.id,
              orderIds: [o.id],
              itemIds: [],
              listed: true,
              score: 1,
              reasons: [amount < 0 ? "listed payment" : "listed refund", "same amount", `${daysAfter(claim.date, t.date)} it`],
            });
          }
        });
      }
    }
  }

  // Refunds the file reported, by their date and amount.
  {
    for (const r of reported) {
      const order = orders.find((o) => o.id === r.order_id) ?? q.get(db, "SELECT * FROM retail_orders WHERE id = ?", r.order_id);
      if (!order || entriesOfOrder(db, order).some((e) => e.amount === r.amount)) continue;
      for (const t of txs) {
        if (t.amount !== r.amount || !inWindow(r.date, t, WINDOW.refund) || !allowed([order.id], t)) continue;
        offers.push({ claim: r.id, chargeId: r.id, txId: t.id, orderIds: [order.id], itemIds: refunded(db, order.id, t.amount), score: 1, reasons: ["refund", "same amount", `${daysAfter(r.date, t.date)} it`] });
      }
    }
  }

  // Refunds the file only totals.
  {
    for (const o of orders.filter((x) => x.refunded > 0 && !anyRefundEntry.has(x.id))) {
      if (q.get(db, "SELECT 1 FROM retail_charges WHERE order_id = ? AND amount > 0 AND (kind = 'reported' OR state = 'accepted')", o.id)) continue;
      const list = items.get(o.id)!;
      const amounts = new Set<number>([o.refunded]);
      const card = cardPart(o);
      const estimates = card != null && list.length && priced(list) ? shares(weight(list), card) : [];
      list.forEach((i, n) => i.returned && estimates[n] && amounts.add(estimates[n]));
      for (const t of txs) {
        if (!amounts.has(t.amount) || !inWindow(o.date, t, WINDOW.inferredRefund) || !rightCard(o.last4, t) || !allowed([o.id], t)) continue;
        offers.push({ claim: o.id, txId: t.id, orderIds: [o.id], itemIds: refunded(db, o.id, t.amount), score: 0.7, reasons: ["refund", "same amount", `${daysAfter(o.date, t.date)} the order`] });
      }
    }
  }

  const wanted = offers.filter((o) => byId.get(o.txId)!.amount > 0 || !o.orderIds.some((id) => byHand.has(id)));
  const { sure, unsure } = settle(wanted, (id) => byId.get(id)!.amount < 0);
  for (const o of unsure) {
    const seen = ambiguous.find((a) => a.transactionId === o.txId);
    const ids = [...new Set([...(seen?.orderIds ?? []), ...o.orderIds])];
    if (seen) seen.orderIds = ids;
    else ambiguous.push({ transactionId: o.txId, orderIds: ids });
  }
  // Which items each listed payment paid for, the earliest first: one item is paid for once, and given back once.
  const named = new Map<string, Set<string>>();
  for (const o of sure.filter((x) => x.listed).sort((a, b) => byId.get(a.txId)!.date.localeCompare(byId.get(b.txId)!.date))) {
    const t = byId.get(o.txId)!;
    const order = listed.find((x) => x.id === o.orderIds[0])!;
    const key = `${order.id}|${t.amount < 0}`;
    const claimed = named.get(key) ?? claimedBy(db, chargesOfOrder(db, order.id).filter((c) => c.state === "accepted"), t.amount);
    const list = q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", order.id);
    o.itemIds = pickItems(list, claimed, t.amount, cardPartOf(db, order), giftCardOf(db, order), inParts);
    named.set(key, new Set([...claimed, ...o.itemIds]));
  }
  for (const o of sure) {
    const t = byId.get(o.txId)!;
    // The one fit is a row the user already dealt with: theirs stays as it is, and the order only offers to attach.
    plan.push({ offer: o, tx: t, state: decided(t) ? "candidate" : "suggested" });
  }
  apply(ledger, retailer, plan, answers);
  return ambiguous;
}

/**
 * The user's own matches that still wait (retail-hand.ts). One follows its row when the bank changes the amount, takes
 * the order's items again when a new copy replaced them, and has its suggestion redone like any other. It is let go when
 * the order or the row can't hold it, or another match has its order or row. One on a row decided since is accepted.
 */
function keepHandMatches(ledger: Ledger, retailer: Retailer, answers: Answers) {
  const db = ledger.db;
  for (const { id } of q.all(db, "SELECT id FROM retail_charges WHERE retailer = ? AND kind = 'hand' AND state = 'suggested'", retailer)) {
    let c = q.get(db, "SELECT * FROM retail_charges WHERE id = ?", id)!;
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", c.transaction_id) as Tx;
    const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", c.order_id)!;
    let items = chargeItemIds(db, c.id);
    const fresh = !items.length;
    if (fresh) items = q.all(db, "SELECT id FROM retail_items WHERE order_id = ? ORDER BY rowid", order.id).map((i) => i.id as string);
    if (order.cancelled || !items.length || !holds(db, t) || overtaken(db, c)) {
      releaseCharge(ledger, c);
      continue;
    }
    if (fresh) for (const itemId of items) ledger.insertRow("retail_charge_items", { id: ledger.id(), charge_id: c.id, item_id: itemId }, "retail_charge_item.added");
    if (t.amount !== c.amount) {
      ledger.updateRow("retail_charges", c.id, { amount: t.amount, date: t.date }, "retail_charge.updated");
      c = q.get(db, "SELECT * FROM retail_charges WHERE id = ?", id)!;
    }
    if (settled(db, t)) acceptDecided(ledger, c, t, items);
    else refresh(ledger, retailer, c, t, answers);
  }
}

/**
 * Whether a waiting match of the user's is left wrong: its amount is behind its row, its row can't hold it or is
 * decided, or another match has its order or row. The ledger runs the matcher for this after every command, so no
 * command leaves one behind for its undo and redo to differ over; and runs it for nothing else, since a run a command
 * didn't need would be part of that command.
 */
export const handUnsettled = (db: Db) =>
  q.all(db, "SELECT * FROM retail_charges WHERE kind = 'hand' AND state = 'suggested'").some((c) => {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", c.transaction_id)!;
    return t.amount !== c.amount || !holds(db, t) || rivals(db, c).length > 0 || settled(db, t);
  });

/** Whether a row can still carry a match the user made: live spending that counts, in no transfer. */
const holds = (db: Db, t: Row) =>
  !t.deleted && t.amount < 0 && !t.is_starting_balance && !t.transfer_peer_id && !isWaiting(t.transfer_state) && !isTracking(db, t.account_id);

/** The other live purchase charges on a match's order or row. Money back is no rival. */
const rivals = (db: Db, mine: Row) =>
  [...chargesOfOrder(db, mine.order_id), ...q.all(db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'accepted')", mine.transaction_id)].filter(
    (c) => c.id !== mine.id && c.amount < 0,
  );

/**
 * Whether another match took this one's order or row, which an undo or redo can bring about: an accepted one stands, and
 * of two the user made the one made later does.
 */
function overtaken(db: Db, mine: Row): boolean {
  const later = (c: Row) => c.created_at > mine.created_at || (c.created_at === mine.created_at && c.id > mine.id);
  return rivals(db, mine).some((c) => c.state === "accepted" || (c.kind === "hand" && later(c)));
}

/** Decided in a way that keeps something: clearing a category doesn't accept a match. */
const settled = (db: Db, t: Row) => {
  const split = !!q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id);
  return decided({ ...t, has_splits: split ? 1 : 0 }) && !!(t.approved || split || t.category_id);
};

/**
 * The items a refund is for: the one whose price it is when only one is, else the whole order's. With a price unknown
 * the one can't be told, so only a refund of all the card paid names them.
 */
function refunded(db: Db, orderId: string, amount: number): string[] {
  const list = q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", orderId);
  if (!priced(list) && cardPartOf(db, q.get(db, "SELECT * FROM retail_orders WHERE id = ?", orderId)!) !== amount) return [];
  const one = list.filter((i) => i.total === amount || i.amount === amount);
  return (one.length === 1 ? one : list).map((i) => i.id as string);
}

/** In the order they were listed. */
export const itemRows = (db: Db, ids: string[]) => q.all(db, `SELECT * FROM retail_items WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY rowid`, ...ids);

/** What a suggestion says, to compare: the parts of a split, else its one category, else nothing. */
const says = (parts: { categoryId: string | null; amount: number }[]) =>
  parts.length > 1 ? JSON.stringify(parts.map((p) => `${p.categoryId} ${p.amount}`).sort()) : (parts[0]?.categoryId ?? null);

/**
 * A match that still holds, whose suggestion no longer does: its category was removed, hidden or brought back, or
 * more has been learned. Writes nothing when what would be suggested now is what already is, or can't be made.
 */
function refresh(ledger: Ledger, retailer: Retailer, charge: Row, t: Tx, answers: Answers) {
  const db = ledger.db;
  const p = charge.proposal_id ? q.get(db, "SELECT * FROM proposals WHERE id = ? AND status = 'open'", charge.proposal_id) : undefined;
  const parts = suggest(db, retailer, chargeItemIds(db, charge.id), ordersOfCharge(db, charge), t.amount, answers);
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
  const id = proposeFromOrder(ledger, t.id, parts, retailer);
  if (id || p) ledger.updateRow("retail_charges", charge.id, { proposal_id: id }, "retail_charge.updated");
}

/** Writes the match and, for a suggestion with something to say about the category, the proposal. A candidate never has one. */
function link(ledger: Ledger, retailer: Retailer, { offer, tx: t, state }: Planned, answers: Answers) {
  const db = ledger.db;
  const now = ledger.now();
  const orderId = offer.orderIds.length === 1 ? offer.orderIds[0] : null;
  const fields = { transaction_id: t.id, state, score: offer.score, reasons: JSON.stringify(offer.reasons) };
  const id = offer.chargeId ?? ledger.id();
  // A candidate is no match yet, so it has an event of its own, which history doesn't show.
  const type = state === "candidate" ? "retail_charge.candidate" : "retail.matched";
  if (offer.chargeId) ledger.updateRow("retail_charges", id, fields, type, { extra: { retailer } });
  else ledger.insertRow("retail_charges", { id, retailer, order_id: orderId, date: t.date, amount: t.amount, kind: "inferred", ...fields, created_at: now, updated_at: now }, type, { retailer });
  for (const itemId of offer.itemIds) ledger.insertRow("retail_charge_items", { id: ledger.id(), charge_id: id, item_id: itemId }, "retail_charge_item.added");

  if (state === "candidate") return;
  const proposalId = proposeFromOrder(ledger, t.id, suggest(db, retailer, offer.itemIds, offer.orderIds, t.amount, answers), retailer);
  if (proposalId) ledger.updateRow("retail_charges", id, { proposal_id: proposalId }, "retail_charge.updated");
}

/** The ledger subscriber: once per batch of imports or category removal, and nothing to do while there's no order. */
export function subscribeRetailMatch(ledger: Ledger) {
  ledger.subscribe("retail-match", (_events, l) => void matchRetail(l), ["batch.finished", "batch.reapplied", "batch.undone", "retail.imported", "category.deleted", "category.hidden", "category.shown"]);
}
