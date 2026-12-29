import { Ledger, openDb, q, type Command } from "@gmoney/core";
import { markSynthetic } from "@gmoney/ai";

/** A made-up household, the same every time: nothing here is anyone's data, so it is safe to send to any provider. */
export interface Synthetic {
  ledger: Ledger;
  accounts: { checking: string; card: string; savings: string };
  /** The day the questions are asked, YYYY-MM-DD. */
  today: string;
}

export const SYNTHETIC_TODAY = "2026-12-17";

// A small seeded generator (mulberry32), so a rerun builds exactly the same year.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A year of ordinary life on the starter categories: rent, pay, groceries, dining, coffee, fuel, bills, planted
 * subscriptions (one with a price rise) and a few odd charges (a big one, a doubled one, a one-dollar test) for the
 * features that look for them later, and a monthly transfer to savings.
 */
export function buildSynthetic(seed = 20261217): Synthetic {
  const ledger = markSynthetic(new Ledger(openDb(":memory:")));
  const rand = rng(seed);
  const between = (lo: number, hi: number) => Math.round(lo + rand() * (hi - lo));
  const cat = (name: string) => {
    const c = ledger.listCategories().find((x) => x.name === name);
    if (!c) throw new Error(`the starter categories have no ${name}`);
    return c.id;
  };
  const run = (c: Command) => ledger.execute(c).result as any;
  const mk = (name: string, accountType: string, start: number) => run({ type: "createAccount", name, accountType, startingBalance: start, startingDate: "2025-12-31" }).id as string;
  const checking = mk("Everyday Checking", "checking", 500000);
  const card = mk("Rewards Card", "credit", 0);
  const savings = mk("Rainy Day Savings", "savings", 1000000);
  const add = (accountId: string, date: string, cents: number, payee: string, category?: string) => {
    if (date > SYNTHETIC_TODAY) return null;
    return run({ type: "addTransaction", accountId, date, amount: cents, payee, categoryId: category ? cat(category) : null, cleared: "cleared" }).id as string;
  };

  for (let m = 1; m <= 12; m++) {
    const d = (day: number) => `2026-${pad(m)}-${pad(day)}`;
    add(checking, d(1), -185000, "Maple Court Apartments", "Rent or Mortgage");
    add(checking, d(1), 320000, "Northwind Payroll");
    add(checking, d(15), 320000, "Northwind Payroll");
    add(checking, d(12), -between(7000, 13000), "City Power and Light", "Utilities");
    add(checking, d(20), -6500, "Fiberline Internet", "Internet");
    add(checking, d(22), -4500, "Tallgrass Mobile", "Phone");
    // Planted subscriptions: one price rise in September, one tiny one nobody notices.
    add(card, d(5), m >= 9 ? -1799 : -1599, "Streamly", "Subscriptions");
    add(card, d(9), -299, "Cloud Locker", "Subscriptions");
    add(card, d(3), -2900, "Ironwood Fitness", "Subscriptions");
    for (let i = 0; i < between(6, 8); i++) add(card, d(between(2, 27)), -between(2000, 14000), rand() < 0.6 ? "Green Basket Market" : "Corner Co-op", "Groceries");
    for (let i = 0; i < between(4, 6); i++) add(card, d(between(2, 28)), -between(1800, 7400), ["Tasty Thai", "Harbor Grill", "Luigi's Pizza", "Sunrise Diner"][between(0, 3)], "Dining Out");
    for (let i = 0; i < between(8, 12); i++) add(card, d(between(1, 28)), -between(350, 650), "Bluebird Coffee", "Coffee");
    for (let i = 0; i < 2; i++) add(card, d(between(4, 26)), -between(3000, 5500), "Roadrunner Fuel", "Gas");
    if (rand() < 0.6) add(card, d(between(5, 25)), -between(1500, 9000), "Pinecone Books", "Shopping");
    if (rand() < 0.5) add(card, d(between(5, 25)), -between(1200, 4800), "Rialto Cinema", "Entertainment");
    // A monthly move to savings, linked as a transfer (so totals must leave it out).
    const out = add(checking, d(2), -30000, "Transfer to savings");
    const into = add(savings, d(2), 30000, "Transfer from checking");
    if (out && into) run({ type: "linkTransfer", id: out, otherId: into });
    // The card is paid off from checking.
    const pay = add(checking, d(25), -60000, "Card payment");
    const got = add(card, d(25), 60000, "Card payment");
    if (pay && got) run({ type: "linkTransfer", id: pay, otherId: got });
  }
  // Odd charges, for the features that watch for them.
  add(card, "2026-05-14", -84217, "Gravel Hardware", "Household");
  add(card, "2026-11-08", -3450, "Tasty Thai", "Dining Out");
  add(card, "2026-11-08", -3450, "Tasty Thai", "Dining Out");
  add(card, "2026-08-19", -100, "QX Digital 8841");
  void q;
  return { ledger, accounts: { checking, card, savings }, today: SYNTHETIC_TODAY };
}

/**
 * A checking account and the card paid from it, where two card payments came in twice: the bank's rows and a second
 * copy of each, on both sides, differing only in their text. `pairs` is each extra copy's two sides; fixing the
 * account is removing one of each, which takes both.
 */
export function buildDoubled(): { ledger: Ledger; today: string; pairs: string[][] } {
  const ledger = markSynthetic(new Ledger(openDb(":memory:")));
  const run = (c: Command) => ledger.execute(c).result as any;
  const mk = (name: string, accountType: string, start: number) => run({ type: "createAccount", name, accountType, startingBalance: start, startingDate: "2026-11-01" }).id as string;
  const checking = mk("Everyday Checking", "checking", 500000);
  const card = mk("Rewards Card", "credit", -200000);
  const payments = [{ day: "2026-12-03", cents: 41200 }, { day: "2026-12-08", cents: 26550 }];
  const load = (accountId: string, sign: number, text: string, balance: number) =>
    ledger.importBatch({
      source: `file:${accountId}`,
      accounts: [{ accountId, window: { start: "2026-11-02", end: SYNTHETIC_TODAY }, balance, balanceDate: SYNTHETIC_TODAY, transactions: payments.map((p, i) => ({ externalId: `${accountId}-${i}`, date: p.day, amount: sign * p.cents, description: text, pending: false })) }],
    });
  const total = payments.reduce((sum, p) => sum + p.cents, 0);
  load(checking, -1, "ONLINE PMT REWARDS CARD", 500000 - total);
  load(card, 1, "PAYMENT RECEIVED THANK YOU", -200000 + total);
  const bankRow = (accountId: string, date: string) => ledger.listTransactions({ accountId }).find((t) => t.date === date && t.bank_description)!.id as string;
  const linked = (a: string, b: string) => {
    if (ledger.getTransaction(a)!.transfer_peer_id !== b) run({ type: "linkTransfer", id: a, otherId: b });
  };
  const pairs = payments.map((p) => {
    linked(bankRow(checking, p.day), bankRow(card, p.day));
    const copy = (accountId: string, sign: number) => run({ type: "addTransaction", accountId, date: p.day, amount: sign * p.cents, payee: "Card payment", cleared: "cleared" }).id as string;
    const sides = [copy(checking, -1), copy(card, 1)];
    linked(sides[0]!, sides[1]!);
    return sides;
  });
  return { ledger, today: SYNTHETIC_TODAY, pairs };
}
