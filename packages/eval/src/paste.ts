// The mock store orders as their owner would paste them (docs/specs/2026-12-23-paste-store-orders): the Orders page
// gives names and what the card paid, and the Transactions page each payment.
import type { RetailEntry, RetailOrder } from "@gmoney/core";
import type { Scenario } from "@gmoney/corpus";

/** `orders`: the Orders page alone. `listed`: the Transactions page too. */
export type PasteMode = "orders" | "listed";

export function asPasted(orders: RetailOrder[]): RetailOrder[] {
  return orders.map((o) => ({
    ...o,
    total: null,
    tax: null,
    shipping: null,
    giftCard: null,
    cardTotal: o.total == null ? null : o.total - (o.giftCard ?? 0),
    items: o.items.map((i) => ({ name: i.name, quantity: 1, amount: null, total: null, ...(i.shipmentRef ? { shipmentRef: i.shipmentRef } : {}) })),
  }));
}

/**
 * One line per charge or refund listed by `day` that belongs to a single order of `orders`; the store's list skips one
 * that names several.
 */
export function listedEntries(scenario: Scenario, orders: RetailOrder[], day: string): RetailEntry[] {
  return scenario.truth.flatMap((t) => {
    if (!t.orderItems || t.purchaseDate > day) return [];
    const order = orders.filter((o) => t.orderItems!.every((name) => o.items.some((i) => i.name === name)));
    return order.length === 1 ? [{ orderRef: order[0].orderRef, date: t.purchaseDate, amount: t.amount, paidWith: "card" as const }] : [];
  });
}
