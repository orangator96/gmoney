/**
 * The stores whose orders gmoney reads (docs/specs/2026-12-16-retail-orders, 2026-12-23-costco-receipts and -sams-club). Adding one is
 * a reader in the browser for its page, an entry here, and its name and link. If it needs a new column, the design is
 * wrong: ask before adding one.
 */

export type Retailer = "amazon" | "costco" | "sams_club";

export interface Store {
  /** As screens and history say it */
  label: string;
  /** Words in a bank row's description or payee that mark the store's charge; `digital` descriptors count too */
  names: string[];
  /**
   * Words of its charges that are always the same kind of purchase (gas, a membership), matched as whole words. Those
   * keep the payee's history; every other charge from the store could be anything (`mixedStore`).
   */
  oneThing: string[];
  /**
   * Whether the store charges an order in parts (by shipment). When it doesn't, only the whole card amount or a listed
   * payment matches: some set of a long receipt's items nearly always fits an unrelated charge, such as gas.
   */
  parts: boolean;
  /** How many days before the order's date a charge may be: a receipt can carry the delivery date */
  daysBefore: number;
  /**
   * Whether the latest copy of an order replaces the stored one (items, payments and amounts, 0 included, with the later
   * date), since one order can be copied in two forms and again after its charge changed. Else a copy only adds.
   */
  latestWins: boolean;
  /** The store's own page for an order; null when there is none to link to */
  url: (orderRef: string) => string | null;
  /** Whether this order is a receipt, shown by its date, rather than by its number */
  receipt: (orderRef: string) => boolean;
}

export const RETAILERS: Record<Retailer, Store> = {
  amazon: {
    label: "Amazon",
    names: ["AMAZON", "AMZN", "KINDLE SVCS"],
    oneThing: ["AMAZON PRIME", "PRIME VIDEO", "KINDLE", "AUDIBLE", "AMAZON MUSIC", "WEB SERVICES", "AMAZON FRESH", "AMAZON GROCERY"],
    parts: true,
    daysBefore: 0,
    latestWins: false,
    // The invoice, which is the cleanest page to copy; digital orders may not have one.
    url: (ref) => `https://www.amazon.com/gp/${/^D/i.test(ref) ? "your-account/order-details" : "css/summary/print.html"}?orderID=${encodeURIComponent(ref)}`,
    receipt: () => false,
  },
  costco: {
    label: "Costco",
    names: ["COSTCO"],
    oneThing: ["GAS", "FUEL", "MEMBERSHIP"],
    parts: false,
    daysBefore: 0,
    latestWins: false,
    // A page's address holds parts nobody has checked, so no link for now.
    url: () => null,
    // In-warehouse receipts have a hash for a number; online order numbers are digits.
    receipt: (ref) => ref.startsWith("W"),
  },
  sams_club: {
    label: "Sam's Club",
    names: ["SAMS CLUB", "SAM'S CLUB", "SAMSCLUB"],
    oneThing: ["GAS", "FUEL", "MEMBERSHIP"],
    parts: false,
    daysBefore: 3,
    latestWins: true,
    // A purchase in the club has a hash for a number (the parser's `T`), and so nothing to link to.
    url: (ref) => (ref.startsWith("T") ? null : `https://www.samsclub.com/orders/${encodeURIComponent(ref)}`),
    receipt: (ref) => ref.startsWith("T"),
  },
};

export const isRetailer = (name: unknown): name is Retailer => typeof name === "string" && Object.hasOwn(RETAILERS, name);

const hasWords = (text: string, words: string) => new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, "u").test(text);

/**
 * The store whose charge this text is, when that charge could be for anything it sells: a name of the store and none of
 * its `oneThing` words. A charge like that says nothing about its category.
 */
export function mixedStore(text: string): Retailer | null {
  const upper = text.toUpperCase();
  const found = (Object.keys(RETAILERS) as Retailer[]).find((r) => RETAILERS[r].names.some((n) => upper.includes(n)) && !RETAILERS[r].oneThing.some((w) => hasWords(upper, w)));
  return found ?? null;
}
