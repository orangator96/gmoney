import { CARD, CHECKING, CU_CARD, NORTHWIND_CHECKING, NORTHWIND_SAVINGS, RIVERSTONE_CARD, SAVINGS, SUMMIT_CARD } from "./accounts.ts";
import { ScenarioBuilder } from "./build.ts";
import { Rng } from "./prng.ts";
import type { Scenario } from "./types.ts";

// Small, focused scenarios. Each exercises one hard case so a failure points at one cause.

const START = "2026-10-05"; // a Monday

function b(name: string, description: string, days = 14) {
  const end = new Date(Date.parse(START + "T12:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
  return new ScenarioBuilder(new Rng(name.length * 7919), name, description, START, end);
}

export function edgeCases(): Scenario[] {
  const out: Scenario[] = [];

  {
    const s = b("tip-changes-amount-and-id", "Restaurant pending at the pre-tip amount posts two days later with a tip and a new id.");
    s.account(CARD, SUMMIT_CARD);
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-06", postDelay: 2, amount: -68_40, pendingAmount: -57_00, payee: "Lantern Noodle House", category: "Dining Out", descriptor: "TST* LANTERN NOODLE HOUSE PORTLAND OR" });
    out.push(s.build(["pending-to-posted", "amount-change", "id-change"]));
  }

  {
    const s = b("gas-preauth", "Gas station pre-authorizes $1.00, then posts the real amount with a new id.");
    s.account(CARD, SUMMIT_CARD);
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-07", postDelay: 1, amount: -47_83, pendingAmount: -1_00, payee: "Fuel Stop", category: "Gas", descriptor: "FUEL STOP #0412 SALEM OR" });
    out.push(s.build(["pending-to-posted", "preauth", "amount-change"]));
  }

  {
    const s = b("hotel-hold-lower-final", "Hotel holds $300 at check-in; the final charge is lower and posts four days later.");
    s.account(CU_CARD, RIVERSTONE_CARD);
    s.add({ accountId: CU_CARD.id, kind: "purchase", purchaseDate: "2026-10-09", postDelay: 4, amount: -246_12, pendingAmount: -300_00, payee: "Harbor Inn", category: "Travel", descriptor: "HARBOR INN ASTORIA OR" });
    out.push(s.build(["pending-to-posted", "hold", "amount-change", "same-id"]));
  }

  {
    const s = b("identical-coffees", "Two identical $5.25 coffees at the same shop on the same day are both real.");
    s.account(CARD, SUMMIT_CARD);
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-08", postDelay: 1, amount: -5_25, payee: "Bean There Coffee", category: "Coffee", descriptor: "SQ *BEAN THERE COFFEE Portland OR", note: "first of two" });
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-08", postDelay: 1, amount: -5_25, payee: "Bean There Coffee", category: "Coffee", descriptor: "SQ *BEAN THERE COFFEE Portland OR", note: "second of two" });
    out.push(s.build(["identical-same-day"]));
  }

  {
    const s = b("declined-pending-vanishes", "A pending charge is reversed after two days and never posts.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.add({ accountId: CHECKING.id, kind: "purchase", purchaseDate: "2026-10-06", declinedAfterDays: 2, amount: -89_99, payee: "Gadget Outlet", category: "Shopping", descriptor: "GADGET OUTLET ONLINE" });
    out.push(s.build(["pending-vanishes"]));
  }

  {
    const s = b("transfer-three-days-apart", "Checking sends $500 to savings; savings posts three business days later.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.account(SAVINGS, NORTHWIND_SAVINGS);
    s.transfer({ from: CHECKING.id, to: SAVINGS.id, date: "2026-10-06", amount: 500_00, lagDays: 3, fromDescriptor: "ONLINE TRANSFER TO SAV ...4321 REF #IB0X8K2P", toDescriptor: "ONLINE TRANSFER FROM CHK ...1234" });
    out.push(s.build(["transfer", "days-apart", "account-hint"]));
  }

  {
    const s = b("card-payment-two-days", "Autopay from checking to the card; the card shows the payment two days later.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.account(CARD, SUMMIT_CARD);
    s.transfer({ from: CHECKING.id, to: CARD.id, kind: "card-payment", date: "2026-10-13", amount: 642_18, lagDays: 2, fromDescriptor: "SUMMIT CARD AUTOPAY PPD ID: 9100045521", toDescriptor: "PAYMENT - THANK YOU" });
    out.push(s.build(["transfer", "card-payment"]));
  }

  {
    const s = b("venmo-spending", "A Venmo payment to a friend leaves checking: spending, not a transfer waiting for its other side.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.add({ accountId: CHECKING.id, kind: "purchase", purchaseDate: "2026-10-08", postDelay: 0, amount: -40_00, payee: "Venmo", category: "Dining Out", descriptor: "VENMO PAYMENT 1029384756 WEB ID: 3264681992" });
    out.push(s.build([]));
  }

  {
    const s = b("zelle-between-accounts", "A Zelle payment from checking arrives in savings the same day: a transfer to ask about.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.account(SAVINGS, NORTHWIND_SAVINGS);
    s.transfer({ from: CHECKING.id, to: SAVINGS.id, date: "2026-10-08", amount: 75_00, lagDays: 0, fromDescriptor: "ZELLE TO JORDAN LEE", toDescriptor: "ZELLE FROM JORDAN LEE" });
    out.push(s.build(["transfer"]));
  }

  {
    const s = b("one-sided-transfer", "A transfer leaves checking; the other side is in an account that is not linked.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.add({ accountId: CHECKING.id, kind: "one-sided-transfer", purchaseDate: "2026-10-08", postDelay: 0, amount: -40_00, payee: "Harbor", category: "Dining Out", descriptor: "EXTERNAL TRANSFER TO HARBOR 1029384756" });
    out.push(s.build(["one-sided-transfer"]));
  }

  {
    const s = b("opposite-amounts-not-transfer", "A $25 refund in checking and a $25 purchase on the card the same day are unrelated.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.account(CARD, SUMMIT_CARD);
    s.add({ accountId: CHECKING.id, kind: "refund", purchaseDate: "2026-10-07", postDelay: 0, amount: 25_00, payee: "Pine Market", category: "Groceries", descriptor: "PINE MARKET REFUND" });
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-07", postDelay: 1, amount: -25_00, payee: "Bookhouse", category: "Shopping", descriptor: "BOOKHOUSE #22 PORTLAND OR" });
    out.push(s.build(["false-transfer"]));
  }

  {
    const s = b("cleared-date-a-week-later", "The bank reports the cleared date, five business days after the purchase.");
    s.account(CU_CARD, RIVERSTONE_CARD);
    s.add({ accountId: CU_CARD.id, kind: "purchase", purchaseDate: "2026-10-06", postDelay: 5, amount: -132_77, payee: "Pine Market", category: "Groceries", descriptor: "PINE MARKET 0098 PORTLAND OR" });
    out.push(s.build(["date-shift", "same-id"]));
  }

  {
    const s = b("backdated-post", "A card charge first appears after later charges, dated three days in the past.");
    s.account(CARD, SUMMIT_CARD);
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-09", postDelay: 0, amount: -12_00, payee: "City Parking", category: "Household", descriptor: "CITY PARKING METER 18" });
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-06", postDate: "2026-10-12", amount: -73_40, payee: "Hardware Barn", category: "Household", descriptor: "HARDWARE BARN #811 SALEM OR", note: "reported with the purchase date when it finally posts" });
    out.push(s.build(["backdated"]));
  }

  {
    const s = b("refund-same-merchant", "A purchase and its refund a week later on the same card.");
    s.account(CARD, SUMMIT_CARD);
    s.add({ accountId: CARD.id, kind: "purchase", purchaseDate: "2026-10-05", postDelay: 1, amount: -59_99, payee: "Trailhead Outfitters", category: "Shopping", descriptor: "TRAILHEAD OUTFITTERS PORTLAND OR" });
    s.add({ accountId: CARD.id, kind: "refund", purchaseDate: "2026-10-12", postDelay: 1, amount: 59_99, payee: "Trailhead Outfitters", category: "Shopping", descriptor: "TRAILHEAD OUTFITTERS PORTLAND OR" });
    out.push(s.build(["refund"]));
  }

  {
    const s = b("description-changes-on-post", "Pending shows a short merchant name; the posted row has a processor prefix and city.");
    s.account(CHECKING, NORTHWIND_CHECKING);
    s.add({ accountId: CHECKING.id, kind: "purchase", purchaseDate: "2026-10-09", postDelay: 1, amount: -18_50, payee: "Golden Wok", category: "Dining Out", descriptor: "DD *DOORDASH GOLDENWOK 855-973-1040 CA" });
    out.push(s.build(["description-change", "pending-to-posted"]));
  }

  {
    const s = b("one-card-three-files", "A card's history also comes from an OFX file, then a CSV with long descriptions and a CSV with short names.");
    s.account(CARD, SUMMIT_CARD);
    const buy = (purchaseDate: string, amount: number, payee: string, note?: string) =>
      s.add({ accountId: CARD.id, kind: "purchase", purchaseDate, postDelay: 1, amount, payee, category: "Dining Out", descriptor: `${payee.toUpperCase()} PORTLAND OR`, note });
    const bought = [
      buy("2026-10-06", -12_00, "Lantern Noodle House"),
      buy("2026-10-07", -31_40, "Corner Market Deli"),
      buy("2026-10-08", -5_25, "Bean There Coffee", "first of two"),
      buy("2026-10-08", -5_25, "Bean There Coffee", "second of two"),
    ];
    const rows = (description: (payee: string, i: number) => string) => bought.map((t, i) => ({ truthId: t.id, description: description(t.payee.toUpperCase(), i) }));
    const file = { availableFrom: "2026-10-14", accountId: CARD.id };
    const built = s.build(["files", "identical-same-day"]);
    built.files = [
      { ...file, format: "ofx", ids: true, rows: rows((p) => `${p} PORTLAND OR`) },
      { ...file, format: "csv", layout: "long", ids: true, rows: rows((p, i) => `${p} PORTLAND OR REF 8812${i} DINE IN`) },
      // Cut off, so only the wording matches it: the description key differs from the feed's.
      { ...file, format: "csv", layout: "short", ids: false, rows: rows((p) => p.split(" ").slice(0, -1).join(" ")) },
    ];
    out.push(built);
  }

  return out;
}
