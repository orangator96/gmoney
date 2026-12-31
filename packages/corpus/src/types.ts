/**
 * A scenario is the ground truth of what really happened in a household's accounts,
 * plus a timeline of how a SimpleFIN source would have reported it day by day.
 * Any import engine can be replayed against it and scored against the truth.
 */

export interface ScenarioAccount {
  /** SimpleFIN account id, e.g. "ACT-chk-1" */
  id: string;
  name: string;
  org: { name: string; domain: string };
  currency: string;
  type: "checking" | "savings" | "credit";
  last4: string;
  /** opening balance in cents on the scenario start date */
  openingBalance: number;
}

/** One version of one row as the source reports it, visible for a range of days. */
export interface SourceRow {
  /** SimpleFIN transaction id */
  id: string;
  accountId: string;
  /** first day (YYYY-MM-DD) this version appears in responses */
  visibleFrom: string;
  /** first day it no longer appears, or null if it stays */
  visibleUntil: string | null;
  /** date the source reports for the row (YYYY-MM-DD); becomes `posted` or `transacted_at` */
  date: string;
  /** signed cents */
  amount: number;
  description: string;
  pending: boolean;
  /** which truth transaction this row represents */
  truthId: string;
}

export type TruthKind =
  | "income"
  | "purchase"
  | "bill"
  | "refund"
  | "transfer"
  | "card-payment"
  | "one-sided-transfer"
  | "cash"
  | "declined";

export interface TruthTx {
  id: string;
  accountId: string;
  kind: TruthKind;
  /** what the household actually did */
  purchaseDate: string;
  /** when it finally posted; null for declined */
  postDate: string | null;
  /** final signed cents (0 for declined) */
  amount: number;
  payee: string;
  category: string | null;
  /** truth id of the other side, for two-sided transfers and card payments */
  transferPeer?: string;
  /** mixed purchase that should be split by the user */
  needsSplit?: boolean;
  /** names of the store order items this charge or refund is for, when gmoney should be able to tell */
  orderItems?: string[];
  /** short note on why this case is interesting */
  note?: string;
}

/** One order as a store's export gives it, in cents (the shape the core imports). */
export interface ScenarioOrder {
  orderRef: string;
  date: string;
  total: number | null;
  tax: number | null;
  shipping: number | null;
  giftCard: number | null;
  /** What the card paid, when the store states it */
  cardTotal?: number;
  refunded: number;
  digital: boolean;
  cancelled: boolean;
  items: { name: string; quantity: number; amount: number; total: number | null; shipmentRef?: string }[];
  raw: Record<string, string>[];
}

export interface Scenario {
  name: string;
  description: string;
  startDate: string;
  /** last day to replay (inclusive) */
  endDate: string;
  accounts: ScenarioAccount[];
  rows: SourceRow[];
  truth: TruthTx[];
  /** store order files the user imports, each on its day */
  orderFiles?: { availableFrom: string; /** Amazon when left out */ retailer?: "costco" | "sams_club"; orders: ScenarioOrder[]; refunds: { orderRef: string; date: string; amount: number }[] }[];
  /** bank files the user imports, each on its day, holding rows the source reports too */
  files?: {
    availableFrom: string;
    accountId: string;
    format: "ofx" | "csv";
    /** a CSV's columns: files of different layouts are different exports */
    layout?: string;
    /** whether the rows carry ids */
    ids: boolean;
    rows: { truthId: string; description: string }[];
  }[];
  /** the edge cases this scenario exercises, for reporting */
  tags: string[];
}

/** SimpleFIN protocol shapes (what the mock server returns). */
export interface SfTransaction {
  id: string;
  posted: number;
  amount: string;
  description: string;
  pending?: boolean;
  transacted_at?: number;
}

export interface SfAccount {
  org: { domain: string; name: string; "sfin-url": string };
  id: string;
  name: string;
  currency: string;
  balance: string;
  "available-balance": string;
  "balance-date": number;
  transactions: SfTransaction[];
  extra?: Record<string, unknown>;
}

export interface SfAccountSet {
  errors: string[];
  accounts: SfAccount[];
}
