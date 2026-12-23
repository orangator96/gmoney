import { CARD, CHECKING, CU_CARD, NORTHWIND_CHECKING, NORTHWIND_SAVINGS, RIVERSTONE_CARD, SAVINGS, SUMMIT_CARD } from "./accounts.ts";
import { ScenarioBuilder } from "./build.ts";
import { addDays, dateRange, dayOfWeek } from "./dates.ts";
import { Rng } from "./prng.ts";
import type { Scenario } from "./types.ts";

interface Merchant {
  payee: string;
  category: string;
  /** posted descriptors; one is picked per purchase (stores vary) */
  descriptors: string[];
  amount: [number, number];
  /** expected purchases per week */
  perWeek: number;
  /** pending amount behaviour */
  pending?: "tip" | "preauth" | "hold";
  card?: "summit" | "riverstone" | "checking";
  needsSplit?: boolean;
}

const MERCHANTS: Merchant[] = [
  { payee: "Bean There Coffee", category: "Coffee", descriptors: ["SQ *BEAN THERE COFFEE Portland OR"], amount: [4.5, 7.25], perWeek: 4 },
  { payee: "Pine Market", category: "Groceries", descriptors: ["PINE MARKET 0098 PORTLAND OR", "PINE MARKET 0112 BEAVERTON OR"], amount: [38, 165], perWeek: 2, card: "riverstone" },
  { payee: "FreshMart", category: "Groceries", descriptors: ["FRESHMART #2231 PORTLAND OR"], amount: [12, 60], perWeek: 1 },
  { payee: "Lantern Noodle House", category: "Dining Out", descriptors: ["TST* LANTERN NOODLE HOUSE PORTLAND OR"], amount: [32, 88], perWeek: 0.7, pending: "tip" },
  { payee: "Golden Wok", category: "Dining Out", descriptors: ["DD *DOORDASH GOLDENWOK 855-973-1040 CA"], amount: [18, 42], perWeek: 0.6 },
  { payee: "Taqueria Sol", category: "Dining Out", descriptors: ["SQ *TAQUERIA SOL Portland OR"], amount: [11, 26], perWeek: 0.8, pending: "tip", card: "riverstone" },
  { payee: "Fuel Stop", category: "Gas", descriptors: ["FUEL STOP #0412 SALEM OR", "FUEL STOP #0388 PORTLAND OR"], amount: [34, 62], perWeek: 1, pending: "preauth" },
  { payee: "Corner Pharmacy", category: "Pharmacy", descriptors: ["CORNER PHARMACY #5521 PORTLAND OR"], amount: [8, 45], perWeek: 0.3 },
  { payee: "Everything Store", category: "Shopping", descriptors: ["EVERYTHINGSTORE MKTP US*2K4LP09R2", "EVERYTHINGSTORE.COM*HX7Q31"], amount: [14, 120], perWeek: 0.8, needsSplit: true },
  { payee: "Hardware Barn", category: "Household", descriptors: ["HARDWARE BARN #811 SALEM OR"], amount: [9, 95], perWeek: 0.3 },
  { payee: "City Parking", category: "Household", descriptors: ["CITY PARKING METER 18"], amount: [3, 14], perWeek: 0.4, card: "checking" },
];

interface Bill {
  payee: string;
  category: string;
  descriptor: string;
  day: number;
  amount: [number, number];
  account: "checking" | "summit";
}

const BILLS: Bill[] = [
  { payee: "Harbor Property Management", category: "Rent or Mortgage", descriptor: "HARBOR PROP MGMT RENT WEB ID: 1946288510", day: 1, amount: [1850, 1850], account: "checking" },
  { payee: "Cascade Power", category: "Utilities", descriptor: "CASCADE POWER UTIL PMT PPD ID: 5930118811", day: 14, amount: [64, 131], account: "checking" },
  { payee: "Fiberline Internet", category: "Internet", descriptor: "FIBERLINE INTERNET 800-555-0142 OR", day: 9, amount: [70, 70], account: "summit" },
  { payee: "Pocket Mobile", category: "Phone", descriptor: "POCKET MOBILE*AUTOPAY 888-555-0199", day: 21, amount: [65, 65], account: "summit" },
  { payee: "StreamBox", category: "Subscriptions", descriptor: "STREAMBOX.COM 866-555-0173 CA", day: 3, amount: [15.49, 15.49], account: "summit" },
  { payee: "Cascade Mutual Insurance", category: "Insurance", descriptor: "CASCADE MUTUAL INS PREM PPD ID: 7712009934", day: 27, amount: [143.2, 143.2], account: "checking" },
];

/**
 * A realistic household over several months: four accounts at three fictional institutions,
 * each with its own pending and dating behaviour, plus every common hard case mixed in.
 */
export function household(seed = 2026, startDate = "2026-08-03", days = 112): Scenario {
  const rng = new Rng(seed);
  const end = addDays(startDate, days - 1);
  const s = new ScenarioBuilder(rng, `household-${seed}`, `Four accounts over ${days} days with paychecks, bills, card spending, transfers and card payments.`, startDate, end);
  s.account(CHECKING, NORTHWIND_CHECKING);
  s.account(SAVINGS, NORTHWIND_SAVINGS);
  s.account(CARD, SUMMIT_CARD);
  s.account(CU_CARD, RIVERSTONE_CARD);
  const cardFor = (m: Merchant) => (m.card === "riverstone" ? CU_CARD.id : m.card === "checking" ? CHECKING.id : CARD.id);

  let summitSpend = 0;
  let riverSpend = 0;
  const track = (account: string, amount: number) => {
    if (account === CARD.id) summitSpend += -amount;
    if (account === CU_CARD.id) riverSpend += -amount;
  };

  for (const date of dateRange(startDate, end)) {
    const dom = Number(date.slice(8, 10));
    const dow = dayOfWeek(date);

    // Paycheck every other Friday.
    if (dow === 5 && Math.floor((Date.parse(date) - Date.parse(startDate)) / (7 * 86_400_000)) % 2 === 0) {
      s.add({ accountId: CHECKING.id, kind: "income", purchaseDate: date, postDelay: 0, amount: 2_450_00, payee: "Acme Corp", category: "Ready to Assign", descriptor: "ACME CORP PAYROLL PPD ID: 1234567890" });
    }

    for (const bill of BILLS) {
      if (dom !== bill.day) continue;
      const account = bill.account === "checking" ? CHECKING.id : CARD.id;
      const amount = -rng.cents(bill.amount[0], bill.amount[1]);
      s.add({ accountId: account, kind: "bill", purchaseDate: date, amount, payee: bill.payee, category: bill.category, descriptor: bill.descriptor });
      track(account, amount);
    }

    for (const m of MERCHANTS) {
      if (!rng.chance(m.perWeek / 7)) continue;
      const account = cardFor(m);
      const amount = -rng.cents(m.amount[0], m.amount[1]);
      let pendingAmount: number | undefined;
      if (m.pending === "tip") pendingAmount = Math.round(amount / (1 + rng.int(15, 25) / 100));
      if (m.pending === "preauth") pendingAmount = rng.chance(0.5) ? -1_00 : -100_00;
      const declined = rng.chance(0.02);
      s.add({
        accountId: account,
        kind: "purchase",
        purchaseDate: date,
        amount,
        pendingAmount,
        payee: m.payee,
        category: m.category,
        descriptor: rng.pick(m.descriptors),
        needsSplit: m.needsSplit,
        declinedAfterDays: declined ? rng.int(1, 3) : undefined,
      });
      if (!declined) track(account, amount);
      // Occasionally a second identical purchase on the same day (two coffees, two parking meters).
      if ((m.category === "Coffee" || m.payee === "City Parking") && rng.chance(0.08)) {
        s.add({ accountId: account, kind: "purchase", purchaseDate: date, amount, payee: m.payee, category: m.category, descriptor: m.descriptors[0], note: "identical second purchase" });
        track(account, amount);
      }
    }

    // A refund now and then, a few days after an Everything Store order.
    if (rng.chance(0.03)) {
      const amt = rng.cents(10, 60);
      s.add({ accountId: CARD.id, kind: "refund", purchaseDate: date, amount: amt, payee: "Everything Store", category: "Shopping", descriptor: "EVERYTHINGSTORE MKTP US REFUND" });
      track(CARD.id, amt);
    }

    // ATM cash.
    if (rng.chance(0.03)) {
      s.add({ accountId: CHECKING.id, kind: "cash", purchaseDate: date, postDelay: 0, amount: -rng.int(4, 10) * 20_00, payee: "Cash", category: "Household", descriptor: "ATM WITHDRAWAL 000412 NW 23RD AVE PORTLAND OR" });
    }

    // Venmo to friends: spending, though it moves money through another account.
    if (rng.chance(0.05)) {
      s.add({ accountId: CHECKING.id, kind: "purchase", purchaseDate: date, postDelay: 0, amount: -rng.int(1, 8) * 10_00, payee: "Venmo", category: "Dining Out", descriptor: `VENMO PAYMENT ${rng.digits(10)} WEB ID: 3264681992` });
    }

    // Monthly savings transfer on the 2nd; savings posts 1-3 business days later.
    if (dom === 2) {
      s.transfer({ from: CHECKING.id, to: SAVINGS.id, date, amount: 500_00, lagDays: rng.int(1, 3), fromDescriptor: `ONLINE TRANSFER TO SAV ...4321 REF #IB${rng.digits(6)}`, toDescriptor: "ONLINE TRANSFER FROM CHK ...1234" });
    }
    // Occasional transfer back from savings.
    if (rng.chance(0.015)) {
      s.transfer({ from: SAVINGS.id, to: CHECKING.id, date, amount: rng.int(2, 6) * 100_00, lagDays: rng.int(0, 2), fromDescriptor: "ONLINE TRANSFER TO CHK ...1234", toDescriptor: `ONLINE TRANSFER FROM SAV ...4321 REF #IB${rng.digits(6)}` });
    }
    // Card payments: Summit autopay on the 18th, Riverstone paid manually on the 25th.
    if (dom === 18 && summitSpend > 0) {
      s.transfer({ from: CHECKING.id, to: CARD.id, kind: "card-payment", date, amount: summitSpend, lagDays: rng.int(1, 2), fromDescriptor: "SUMMIT CARD AUTOPAY PPD ID: 9100045521", toDescriptor: "PAYMENT - THANK YOU" });
      summitSpend = 0;
    }
    if (dom === 25 && riverSpend > 0) {
      s.transfer({ from: CHECKING.id, to: CU_CARD.id, kind: "card-payment", date, amount: riverSpend, lagDays: rng.int(1, 3), fromDescriptor: "RIVERSTONE CU ONLINE PMT ...5555", toDescriptor: "ONLINE PAYMENT RECEIVED" });
      riverSpend = 0;
    }
    // Interest on savings at month end.
    if (addDays(date, 1).slice(8, 10) === "01") {
      s.add({ accountId: SAVINGS.id, kind: "income", purchaseDate: date, amount: rng.cents(18, 26), payee: "Northwind Bank", category: "Ready to Assign", descriptor: "INTEREST PAYMENT" });
    }
  }

  return s.build(["household", "pending-to-posted", "transfer", "card-payment", "identical-same-day", "pending-vanishes", "backdated", "refund", "split"]);
}
