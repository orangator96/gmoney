import { CARD, SUMMIT_CARD } from "./accounts.ts";
import { ScenarioBuilder } from "./build.ts";
import { Rng } from "./prng.ts";
import type { Scenario, ScenarioOrder } from "./types.ts";

// A card that shops at Amazon, and the order files its owner imports. `orderItems` on a charge says what it paid for;
// a charge without it must never be matched (an unrelated charge, or one nobody could tell apart).

type Item = [name: string, amount: number, more?: { total?: number; shipmentRef?: string }];

const order = (orderRef: string, date: string, total: number, items: Item[], more: Partial<ScenarioOrder> = {}): ScenarioOrder => ({
  orderRef,
  date,
  total,
  tax: 0,
  shipping: 0,
  giftCard: 0,
  refunded: 0,
  digital: false,
  cancelled: false,
  items: items.map(([name, amount, x]) => ({ name, quantity: 1, amount, total: x?.total ?? null, ...(x?.shipmentRef ? { shipmentRef: x.shipmentRef } : {}) })),
  raw: [{ "order id": orderRef }],
  ...more,
});

export function storeOrders(): Scenario {
  const s = new ScenarioBuilder(new Rng(112), "store-orders", "Amazon, Costco and Sam's Club charges and the orders behind them: whole, in shipments, combined, refunded and lookalike.", "2026-10-05", "2026-11-02");
  s.account(CARD, SUMMIT_CARD);
  const buy = (date: string, amount: number, orderItems?: string[], descriptor = "AMAZON MKTPL*AB12CD34") => {
    const t = s.add({ accountId: CARD.id, kind: amount > 0 ? "refund" : "purchase", purchaseDate: date, postDelay: 1, amount, payee: "Amazon", category: "Shopping", descriptor });
    t.orderItems = orderItems;
  };

  buy("2026-10-06", -31_00, ["Desk lamp", "Steel ruler"]);
  buy("2026-10-07", -21_50, ["Paint set"]);
  buy("2026-10-10", -8_50, ["Brush roll"]);
  buy("2026-10-08", -33_00, ["Kettle", "Toaster"]);
  buy("2026-10-12", -5_50, ["Sponge pack"]);
  buy("2026-10-09", -15_98, ["Story book", "Puzzle book"], "KINDLE SVCS*XY99");
  // Two orders of one price and two charges: nobody can say which is which.
  buy("2026-10-13", -12_34);
  buy("2026-10-14", -12_34);
  // One order, and a second charge of its price a few days later that is something else.
  buy("2026-10-20", -44_44);
  buy("2026-10-24", -44_44);
  buy("2026-10-15", -14_99, undefined, "AMAZON PRIME*RT5K2");
  buy("2026-10-22", 8_00, ["Steel ruler"], "AMAZON MKTPL REFUND");

  // Costco: receipts, one part paid by shop card; an online order beside a fuel charge that some of its items fit;
  // and two receipts of one amount with two charges, which nobody can tell apart.
  const shop = (date: string, amount: number, orderItems?: string[], descriptor = "COSTCO WHSE #0112") => {
    const t = s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: date, postDelay: 1, amount, payee: "Costco", category: "Shopping", descriptor });
    t.orderItems = orderItems;
  };
  shop("2026-10-06", -45_67, ["OLIVE OIL 2L", "PAPER TOWEL"]);
  shop("2026-10-16", -50_00, ["COFFEE BEANS", "DOG FOOD 40"]);
  shop("2026-10-19", -30_00, undefined, "COSTCO GAS #0112");
  shop("2026-10-21", -17_17);
  shop("2026-10-22", -17_17);

  // Sam's Club: a tip and Sam's Cash, an order dated after the day its card was charged, a negative line nobody knows, and a
  // fuel charge that equals one item's share of the card amount.
  const sams = (date: string, amount: number, orderItems?: string[], descriptor = "SAMSCLUB #0001") => {
    const t = s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: date, postDelay: 1, amount, payee: "Sam's Club", category: "Shopping", descriptor });
    t.orderItems = orderItems;
  };
  sams("2026-10-07", -37_00, ["Driver tip", "Scent beads", "Towel pack"]);
  sams("2026-10-13", -38_50, ["Coffee pods", "Trail mix"]);
  sams("2026-10-09", -16_44, undefined, "SAMS CLUB GAS #0001");

  const s0 = s.build(["store-orders"]);
  return {
    ...s0,
    orderFiles: [
      {
        availableFrom: "2026-10-11",
        orders: [
          order("112-0001", "2026-10-05", 31_00, [["Desk lamp", 23_00], ["Steel ruler", 8_00]]),
          order("112-0002", "2026-10-06", 30_00, [["Paint set", 20_00, { total: 21_50, shipmentRef: "a" }], ["Brush roll", 8_00, { total: 8_50, shipmentRef: "b" }]]),
          order("112-0003", "2026-10-07", 38_50, [["Kettle", 20_00], ["Toaster", 10_00], ["Sponge pack", 5_00]]),
          order("D01-0001", "2026-10-08", 9_99, [["Story book", 9_99]], { digital: true }),
          order("D01-0002", "2026-10-09", 5_99, [["Puzzle book", 5_99]], { digital: true }),
        ],
        refunds: [],
      },
      {
        availableFrom: "2026-10-18",
        retailer: "costco" as const,
        orders: [
          order("W-0001", "2026-10-06", 45_67, [["OLIVE OIL 2L", 20_00, { total: 21_00 }], ["PAPER TOWEL", 24_67, { total: 24_67 }]]),
          order("W-0002", "2026-10-16", 60_00, [["COFFEE BEANS", 25_00, { total: 26_00 }], ["DOG FOOD 40", 34_00, { total: 34_00 }]], { giftCard: 10_00 }),
          order("1100000001", "2026-10-17", 90_00, [["TV STAND", 60_00, { total: 60_00 }], ["CUSHION", 30_00, { total: 30_00 }]]),
        ],
        refunds: [],
      },
      {
        availableFrom: "2026-10-27",
        retailer: "costco" as const,
        orders: [
          order("W-0003", "2026-10-21", 17_17, [["AA BATT 48", 17_17, { total: 17_17 }]]),
          order("W-0004", "2026-10-21", 17_17, [["WOOL SOCKS", 17_17, { total: 17_17 }]]),
        ],
        refunds: [],
      },
      {
        availableFrom: "2026-10-17",
        retailer: "sams_club" as const,
        orders: [
          order("100000000000001", "2026-10-09", 47_00, [["Scent beads", 20_00, { total: 21_00 }], ["Towel pack", 20_00, { total: 21_00 }], ["Driver tip", 5_00, { total: 5_00 }]], { giftCard: 10_00, cardTotal: 37_00 }),
          order("100000000000002", "2026-10-16", 38_50, [["Coffee pods", 20_00, { total: 19_25 }], ["Trail mix", 20_00, { total: 19_25 }]], { cardTotal: 38_50 }),
        ],
        refunds: [],
      },
      {
        availableFrom: "2026-10-27",
        orders: [
          order("112-0004", "2026-10-12", 12_34, [["Door stop", 12_34]]),
          order("112-0005", "2026-10-12", 12_34, [["Cable clips", 12_34]]),
          order("112-0006", "2026-10-19", 44_44, [["Floor mat", 44_44]]),
        ],
        refunds: [{ orderRef: "112-0001", date: "2026-10-20", amount: 8_00 }],
      },
    ],
  };
}
