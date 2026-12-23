/**
 * The stores whose orders gmoney reads (docs/specs/2026-12-16-retail-orders, 2026-12-23-costco-receipts). Adding one is
 * a reader in the browser for its page, an entry here, and its name and link. If it needs a new column, the design is
 * wrong: ask before adding one.
 */

export type Retailer = "amazon" | "costco";

export interface Store {
  /** As screens and history say it */
  label: string;
  /** Words in a bank row's description or payee that mark the store's charge; `digital` descriptors count too */
  names: string[];
  /**
   * Whether the store charges an order in parts (by shipment). When it doesn't, only the whole card amount or a listed
   * payment matches: some set of a long receipt's items nearly always fits an unrelated charge, such as gas.
   */
  parts: boolean;
  /** The store's own page for an order; null when there is none to link to */
  url: (orderRef: string) => string | null;
  /** Whether this order is a receipt, shown by its date, rather than by its number */
  receipt: (orderRef: string) => boolean;
}

export const RETAILERS: Record<Retailer, Store> = {
  amazon: {
    label: "Amazon",
    names: ["AMAZON", "AMZN", "KINDLE SVCS"],
    parts: true,
    // The invoice, which is the cleanest page to copy; digital orders may not have one.
    url: (ref) => `https://www.amazon.com/gp/${/^D/i.test(ref) ? "your-account/order-details" : "css/summary/print.html"}?orderID=${encodeURIComponent(ref)}`,
    receipt: () => false,
  },
  costco: {
    label: "Costco",
    names: ["COSTCO"],
    parts: false,
    // A page's address holds parts nobody has checked, so no link for now.
    url: () => null,
    // In-warehouse receipts have a hash for a number; online order numbers are digits.
    receipt: (ref) => ref.startsWith("W"),
  },
};

export const isRetailer = (name: unknown): name is Retailer => typeof name === "string" && Object.hasOwn(RETAILERS, name);
