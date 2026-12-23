import { Ledger, guessTestRows, openDb, similarGuessesWithoutPayee, type Command } from "@gmoney/core";
import { markSynthetic } from "@gmoney/ai";

/** Where a category test's rows come from: a made-up set, or the person's own approved rows. */
export type GuessSource = "builtin" | "history";

/** A test on your own rows means little with fewer payees than this. */
export const MIN_HISTORY_PAYEES = 20;

export interface GuessCase {
  /** the transaction's id for your own rows, else a made-up row's number */
  id: string;
  payeeId: string | null;
  payee: string;
  description: string;
  /** cents */
  amount: number;
  accountId: string | null;
  /** the right answer */
  categoryId: string;
}

/** Payees the made-up person has already filed: what a model gets as examples. Four visits each. */
const FILED: [string, string, number][] = [
  ["Harvest Foods", "Groceries", 6200], ["Corner Market", "Groceries", 2400],
  ["Bean There Coffee", "Coffee", 575], ["Sunrise Roasters", "Coffee", 640],
  ["Luna Taqueria", "Dining Out", 2800], ["Noodle House", "Dining Out", 2300],
  ["Quickfill Fuel", "Gas", 4300], ["Roadstar Fuel", "Gas", 3900],
  ["Glowworm Power", "Utilities", 9100], ["Fiberline", "Internet", 6500], ["Tallgrass Mobile", "Phone", 4500],
  ["Streambox", "Subscriptions", 1599], ["Harbor Mutual", "Insurance", 12400],
  ["Carewell Pharmacy", "Pharmacy", 1900], ["Homeworks Hardware", "Household", 3400],
  ["Rialto Cinema", "Entertainment", 2600], ["Thread and Needle", "Shopping", 4800],
  ["Skyway Air", "Travel", 28900], ["Petal and Stem", "Gifts", 5200], ["Precision Auto", "Car Maintenance", 8900],
];

/** The 60 rows a model is asked about: [bank description, payee, cents spent, category]. No payee is among the filed. */
const ASKED: [string, string, number, string][] = [
  ["GREENLEAF GROCERY #114", "Greenleaf Grocery", 5430, "Groceries"],
  ["SQ *FARMSTAND MARKET", "Farmstand Market", 2210, "Groceries"],
  ["OTTER VALLEY SUPERMARKET", "Otter Valley Supermarket", 11875, "Groceries"],
  ["THE BULK PANTRY CO-OP", "The Bulk Pantry Co-op", 4320, "Groceries"],
  ["MAPLE STREET BUTCHER", "Maple Street Butcher", 3180, "Groceries"],
  ["TST* HILLTOP COFFEE", "Hilltop Coffee", 525, "Coffee"],
  ["SQ *ORCHARD ESPRESSO BAR", "Orchard Espresso Bar", 710, "Coffee"],
  ["THE DAILY GRIND CAFE", "The Daily Grind Cafe", 480, "Coffee"],
  ["COPPER KETTLE COFFEE CO", "Copper Kettle Coffee", 615, "Coffee"],
  ["TST* VELVET LANTERN BISTRO", "Velvet Lantern Bistro", 6840, "Dining Out"],
  ["PIZZA PORTO #7", "Pizza Porto", 3125, "Dining Out"],
  ["GOLDEN WOK KITCHEN", "Golden Wok Kitchen", 2760, "Dining Out"],
  ["BURGER BARN 0442", "Burger Barn", 1435, "Dining Out"],
  ["SQ *SUSHI KOJI", "Sushi Koji", 5290, "Dining Out"],
  ["DOORSTEP DELIVERY THAI PALACE", "Thai Palace", 3870, "Dining Out"],
  ["BLUELINE FUEL 2231", "Blueline Fuel", 4810, "Gas"],
  ["SUMMIT GAS STATION", "Summit Gas Station", 5275, "Gas"],
  ["PUMPERNICKEL FUEL #88", "Pumpernickel Fuel", 3650, "Gas"],
  ["HWY 9 SERVICE STATION FUEL", "Hwy 9 Service Station", 4420, "Gas"],
  ["METRO WATER UTILITY", "Metro Water", 4870, "Utilities"],
  ["TUNDRA GAS WORKS BILL", "Tundra Gas Works", 7320, "Utilities"],
  ["CLEARSKY ELECTRIC COOP", "Clearsky Electric", 8815, "Utilities"],
  ["SWIFTNET BROADBAND", "Swiftnet Broadband", 7999, "Internet"],
  ["LAKESIDE CABLE INTERNET", "Lakeside Internet", 5995, "Internet"],
  ["BRIGHTCELL WIRELESS PAYMENT", "Brightcell Wireless", 6500, "Phone"],
  ["POCKET PREPAID MOBILE", "Pocket Mobile", 3000, "Phone"],
  ["GRANITE APARTMENTS RENT", "Granite Apartments", 142500, "Rent or Mortgage"],
  ["OAKMONT HOLLOW HOME LOAN PMT", "Oakmont Hollow Home Loan", 186200, "Rent or Mortgage"],
  ["TUNEWAVE MUSIC MONTHLY", "Tunewave Music", 1099, "Subscriptions"],
  ["CLOUDNEST STORAGE PLAN", "Cloudnest Storage", 299, "Subscriptions"],
  ["THE MORNING LEDGER DIGITAL SUB", "The Morning Ledger", 1200, "Subscriptions"],
  ["MARMOT LIFE INSURANCE", "Marmot Life Insurance", 4400, "Insurance"],
  ["SAFEHARBOR AUTO INSURANCE", "Safeharbor Insurance", 9750, "Insurance"],
  ["HEALTHWAY DRUGSTORE #19", "Healthway Drugstore", 2385, "Pharmacy"],
  ["MEDPOINT PHARMACY", "Medpoint Pharmacy", 1500, "Pharmacy"],
  ["BUILDRIGHT HOME SUPPLY", "Buildright Home Supply", 6730, "Household"],
  ["SPARKLE CLEANING SUPPLIES", "Sparkle Cleaning Supplies", 2140, "Household"],
  ["LINEN AND LOFT HOME GOODS", "Linen and Loft", 8890, "Household"],
  ["STARLIGHT THEATER TICKETS", "Starlight Theater", 3600, "Entertainment"],
  ["ARCADE CITY", "Arcade City", 2500, "Entertainment"],
  ["SUMMER SOUNDS FESTIVAL", "Summer Sounds Festival", 14800, "Entertainment"],
  ["BOWLAWAY LANES", "Bowlaway Lanes", 4200, "Entertainment"],
  ["NORTHSIDE APPAREL", "Northside Apparel", 7450, "Shopping"],
  ["QWERTY ELECTRONICS", "Qwerty Electronics", 12999, "Shopping"],
  ["FOOTWORKS SHOE STORE", "Footworks Shoes", 8995, "Shopping"],
  ["PAGE TURNER BOOKS", "Page Turner Books", 2760, "Shopping"],
  ["HARBORVIEW HOTEL", "Harborview Hotel", 23400, "Travel"],
  ["COASTLINE CAR RENTAL", "Coastline Car Rental", 18750, "Travel"],
  ["BADGER RAIL TICKETS", "Badger Rail", 9600, "Travel"],
  ["PUFFIN WINGS AIRLINES", "Puffin Wings", 31800, "Travel"],
  ["MARIGOLD GIFT SHOP", "Marigold Gift Shop", 3450, "Gifts"],
  ["BLOOMS FLORIST DELIVERY", "Blooms Florist", 6200, "Gifts"],
  ["TOYBOX EMPORIUM GIFT CARD", "Toybox Emporium", 2500, "Gifts"],
  ["TYRE GNOME #31", "Tyre Gnome", 41200, "Car Maintenance"],
  ["QUICK LUBE OIL CHANGE", "Quick Lube", 6499, "Car Maintenance"],
  ["SUDS CAR WASH", "Suds Car Wash", 1400, "Car Maintenance"],
  ["RIVERSIDE AUTO PARTS", "Riverside Auto Parts", 5320, "Car Maintenance"],
  ["GOOD NEIGHBOR GROCERS", "Good Neighbor Grocers", 3960, "Groceries"],
  ["CORNERSTONE BAKERY CAFE", "Cornerstone Bakery", 1875, "Dining Out"],
  ["EVERGREEN PHARMACY RX", "Evergreen Pharmacy", 2710, "Pharmacy"],
];

/** A made-up household on the starter categories, the same every time, so it is safe to send to any provider. */
export function buildGuessHousehold(): Ledger {
  const ledger = markSynthetic(new Ledger(openDb(":memory:")));
  const run = (c: Command) => ledger.execute(c).result as any;
  const card = run({ type: "createAccount", name: "Everyday Card", accountType: "credit" }).id as string;
  for (const [payee, category, cents] of FILED) {
    const categoryId = categoryNamed(ledger, category);
    for (let month = 6; month <= 9; month++) run({ type: "addTransaction", accountId: card, date: `2026-0${month}-12`, amount: -cents, payee, categoryId });
  }
  return ledger;
}

function categoryNamed(ledger: Ledger, name: string): string {
  const c = ledger.listCategories().find((x) => x.name === name);
  if (!c) throw new Error(`the starter categories have no ${name}`);
  return c.id;
}

/**
 * The rows to ask about, and the ledger they come from: its categories, examples and similar-rows guess are the only
 * ones used, so a made-up test sends nothing of the person's.
 */
export function guessCases(source: GuessSource, own: Ledger): { ledger: Ledger; cases: GuessCase[] } {
  if (source === "history") return { ledger: own, cases: guessTestRows(own).map((r) => ({ ...r, payee: r.payee! })) };
  const ledger = buildGuessHousehold();
  return {
    ledger,
    cases: ASKED.map(([description, payee, cents, category], i) => ({ id: `made-up-${String(i + 1).padStart(2, "0")}`, payeeId: null, payee, description, amount: -cents, accountId: null, categoryId: categoryNamed(ledger, category) })),
  };
}

/** How the similar-rows guess does on the same rows, each payee left out of what it learns from. Worked out, not stored. */
export function withoutModel(source: GuessSource, own: Ledger): { cases: number; accuracy: number; wrong: number; noGuess: number } | null {
  const { ledger, cases } = guessCases(source, own);
  if (!cases.length) return null;
  const guesses = similarGuessesWithoutPayee(ledger, cases);
  const per = (keep: (guess: string | null, right: string) => boolean) => guesses.filter((g, i) => keep(g, cases[i]!.categoryId)).length / cases.length;
  return { cases: cases.length, accuracy: per((g, r) => g === r), wrong: per((g, r) => !!g && g !== r), noGuess: per((g) => !g) };
}
