// A small client for the ledger API. Everything that changes data goes through `command`.
import { continuedWithoutHttps, notifySignedOut } from "./auth.ts";
import { reportParams, restartAtHome } from "./route.ts";

export interface Account {
  id: string;
  name: string;
  type: string;
  version: number;
  sort_order: number | null;
  /** 1 when the account is part of the budget, 0 when it's tracking only (net worth) */
  on_budget: number;
  balance: number;
  posted_balance: number;
  bank_balance: number | null;
  bank_balance_date: string | null;
  /** Whether it agrees with the bank; null when the bank can't vouch for it (no balance, or an investment). */
  bank_check: { agrees: boolean; through: string | null; difference: number } | null;
  unapproved: number;
  /** What assistants suggested that touches this account and waits to be applied. */
  suggestions?: number;
  /** 1 when a bank connection (SimpleFIN) keeps the account up to date */
  synced: number;
  /** When its bank connection last synced (a date or a moment), for a synced account */
  last_sync_at?: string | null;
  /** 1 when its bank connection needs attention: its last sync failed, or brought data while a bank had trouble */
  sync_failed?: number;
  /** 1 when files have been imported into it (an import profile exists) */
  has_files: number;
  last4?: string | null;
  /** The bank's name; copied from the connection for a synced account */
  institution?: string | null;
  /** A kind within the type (roth_ira, mortgage...), see SUBTYPES in AccountDetailsDialog */
  subtype?: string | null;
  notes?: string | null;
  opened_on?: string | null;
  closed?: number;
  closed_on?: string | null;
  /** Cents */
  credit_limit?: number | null;
  /** Thousandths of a percent: 24.99% is 24990 */
  interest_rate?: number | null;
  /** Day of the month, 1 to 31 */
  payment_due_day?: number | null;
  created_at?: string;
}

/** One account for its details panel (GET /api/accounts/:id/detail). */
export interface AccountDetail {
  account: Account;
  connections: { id: string; name: string; kind: string; last_sync_at: string | null; last_error: string | null; external_name: string | null; institution: string | null }[];
  files: { id: string; format: string; institution: string | null; last_import_at: string | null; last_through: string | null }[];
  transactions: number;
  firstDate: string | null;
  lastDate: string | null;
  balance: number;
}

export interface ClosedAccount {
  id: string;
  name: string;
  type: string;
  version: number;
  closed_on: string | null;
  institution: string | null;
  balance: number;
}

export interface Household {
  id: string;
  name: string;
  autoSync: boolean;
  createdAt: string;
  origin?: string;
  /** Your role in it. */
  role?: MemberRole;
}

export type MemberRole = "owner" | "member" | "view-only";
export interface Member {
  userId: string;
  name: string;
  role: MemberRole;
  version: number;
  you: boolean;
}

export interface Category {
  id: string;
  name: string;
  parent_id: string | null;
  sort: number;
  /** Its own flag. */
  hidden: boolean;
  /** Not hidden itself and no ancestor is hidden: the pickers list only these. */
  visible: boolean;
  /** 1 for top level. */
  depth: number;
  /** Names from the top. */
  path: string[];
  leaf: boolean;
  role: string | null;
  /** Ready to Assign or anywhere under it: money in, never an envelope. */
  income: boolean;
  version: number;
  /** Only with `GET /api/categories?usage=1`: its own rows, not its subtree's. */
  usage?: { transactions: number; splits: number; rules: number };
}

/** A starter category tree (`GET /api/category-schemes`). */
export interface SchemeNode {
  name: string;
  role?: "ready_to_assign";
  children?: SchemeNode[];
}
export interface CategoryScheme {
  id: string;
  name: string;
  description: string;
  tree: SchemeNode[];
}

export type GuessWay = "rule" | "inflow" | "history" | "imported" | "similar" | "model" | "order";
export interface WayResult {
  way: GuessWay;
  categoryId: string | null;
  used: boolean;
  confidence?: number;
  similarCount?: number;
  why?: "mixed_store" | "no_match" | "no_history" | "too_few_rows" | "too_few_similar" | "not_sure" | "no_suggestion" | "not_asked" | "no_guess";
  detail?: { have?: number; need?: number; categoryId?: string; confidence?: number };
}

/** "Food › Dining out › Coffee" */
export const categoryLabel = (c: Category) => c.path.join(" › ");

/** The same, with the middle names left out when it is long: "Food › … › Coffee". Keep the full path in a `title`. */
export function shortCategoryLabel(c: Category, max = 40): string {
  const full = categoryLabel(c);
  if (full.length <= max || c.path.length <= 2) return full;
  return `${c.path[0]} › … › ${c.path[c.path.length - 1]}`;
}

export interface Split {
  id: string;
  category_id: string | null;
  category: string | null;
  amount: number;
  memo: string | null;
}

export interface Tx {
  id: string;
  account_id: string;
  account: string;
  date: string;
  amount: number;
  version: number;
  payee: string | null;
  category_id: string | null;
  category: string | null;
  category_source: string | null;
  category_confidence: number | null;
  /** category_source "imported": the source's name and its own category, for the mark's tooltip */
  category_hint?: { label: string; text: string } | null;
  /** A store order matched to the row: what was bought, and whether the match still waits for the user. */
  store_order?: { suggested: boolean; items: string[] } | null;
  /** A store order is offered for the row, which the user had already decided; the details show it. */
  possible_order?: boolean;
  memo: string | null;
  bank_description: string | null;
  created_at: string;
  pending: boolean;
  approved: boolean;
  changed_by_bank: boolean;
  /** The date before the bank changed it, while that waits. */
  date_before_bank: string | null;
  needs_review: string | null;
  bank_conflict: Record<string, unknown> | null;
  transfer_state: "none" | "awaiting" | "expected" | "before_history" | "suggested" | "linked" | "declined";
  transfer_peer_id: string | null;
  transfer_account: string | null;
  user_touched: boolean;
  payee_by_user: boolean;
  is_starting_balance: number;
  cleared: "uncleared" | "cleared" | "reconciled";
  manual: boolean;
  /** Typed in by hand with no bank record: the user owns its date and amount. */
  hand_entered: boolean;
  splits: Split[];
  /** In a tracking-only account: no category is shown or asked for, and being new isn't a reason to review it. */
  tracking?: boolean;
  /** In the To review list; on a tracking row that means something needs a decision. */
  to_review?: boolean;
  /** An assistant's suggested change waiting on the row, which approving takes. */
  change_id?: string | null;
}

/** One thing a source downloaded for a transaction, as stored (the server's DetailRecord). */
export interface DetailRecord {
  id: string;
  source: string;
  sourceLabel: string;
  externalId: string | null;
  date: string;
  amount: number;
  description: string | null;
  pending: boolean;
  gone: boolean;
  matchKind: string | null;
  matchScore: number | null;
  importedAt: string;
  lastSeenAt: string;
  raw: unknown | null;
}

/** One line of a transaction's history, built by the server only from recorded events. */
export type HistoryEntry = { seq: number; at: string; by: "you" | "gmoney"; /** Someone else's name; null when it was you, or no person. */ who: string | null; /** The id of the API token that made the change, if one did. */ via: string | null } & (HistoryBody | { kind: "undone" | "redone"; items: HistoryBody[] });
export type HistoryBody =
  | { kind: "downloaded"; sourceLabel: string; pending?: boolean; description?: string; amount?: number; /** A person started this import; `who` names them. */ imported?: boolean }
  | { kind: "added_by_you" }
  | { kind: "transfer_side_added"; otherAccount: string | null }
  | { kind: "starting_balance"; amount: number }
  | { kind: "starting_balance_adjusted"; delta: number; date: string; recomputed?: boolean }
  | { kind: "payee_named"; payee: string; how?: "rule" | "alias" | "name" | "learned" | "bank"; rulePattern?: string }
  | { kind: "category_guessed"; category: string; how: "rule" | "history" | "inflow" | "similar" | "imported" | "model"; rulePattern?: string; similarCount?: number; importedFrom?: { label: string; text: string }; suggestedBy?: { name: string; model?: string; retailer?: string } }
  | { kind: "proposed"; proposal: string; uncleared?: true; origin: { name: string; model?: string; retailer?: string }; parts?: number; otherPayee?: string }
  | { kind: "payee_merged"; from: string; into: string }
  | { kind: "proposal_accepted" | "proposal_dismissed" | "proposal_changed"; proposal: string; origin: { name: string; model?: string; retailer?: string } }
  | { kind: "order_matched" | "order_accepted" | "order_dismissed"; retailer: string; orders: string[]; receipts: string[]; byItem?: number; /** `order_accepted`: attached to a row already decided */ attached?: true }
  | { kind: "posted"; description?: string }
  | { kind: "bank_changed"; changes: { field: "date" | "amount" | "description" | "pending"; before: unknown; after: unknown }[] }
  | { kind: "bank_conflict"; changes: { field: string; after: unknown }[] }
  | { kind: "conflict_resolved"; tookBank: boolean }
  | { kind: "matched"; sourceLabel: string; how: "fingerprint" | "auto" }
  | { kind: "merged"; sourceLabel: string; how: "accepted" | "pending-replaced" }
  | { kind: "record_gone"; sourceLabel: string }
  | { kind: "pending_disappeared" }
  | { kind: "removed" }
  | { kind: "restored" }
  | { kind: "payee_set"; payee: string }
  | { kind: "payee_restored"; payee: string }
  | { kind: "categorized"; category: string | null }
  | { kind: "category_moved"; from: string | null; to: string | null }
  | { kind: "split"; parts?: number }
  | { kind: "memo_set"; memo: string | null }
  | { kind: "approved" }
  | { kind: "unapproved" }
  | { kind: "date_kept"; date: string }
  | { kind: "transfer_linked"; otherAccount: string | null }
  | { kind: "transfer_unlinked" }
  | { kind: "not_transfer" }
  | { kind: "transfer_expected" }
  | { kind: "transfer_before_history" }
  | { kind: "reconciled" }
  | { kind: "unlocked" }
  | { kind: "split_off" }
  | { kind: "moved"; from: string; to: string }
  | { kind: "import_undone" }
  | { kind: "history_added"; sourceLabel: string; imported?: boolean }
  | { kind: "history_matched"; sourceLabel: string; fields: ("payee" | "category" | "split" | "memo" | "approved")[] }
  | { kind: "cleared_set"; cleared: boolean }
  | { kind: "manual_edited"; changes: { field: "date" | "amount"; before: unknown; after: unknown }[] }
  | { kind: "deleted" };

export interface TransactionDetail {
  transaction: Tx & { deleted: boolean; manual: boolean; cleared: string };
  mergedInto: string | null;
  records: DetailRecord[];
  history: HistoryEntry[];
  historyCut?: boolean;
  order?: TransactionOrder | null;
  /** An order offered to attach (`state: "candidate"`), not a match */
  possibleOrder?: TransactionOrder | null;
}

/** Which transactions a list shows (the Transactions screen's tabs). */
export type TxList = "review" | "all" | "uncategorized" | "transfers";

export interface PayeeInfo {
  id: string;
  name: string;
  n: number;
  defaultCategoryId: string | null;
  version: number;
  hidden: boolean;
  /** The date of its last transaction. */
  lastUsed: string | null;
  /** The bank descriptions that are renamed to it. */
  descriptions: string[];
}

/** Two payees whose names look like one place: `from` is the one to merge away. */
export interface LookalikePair {
  from: { id: string; name: string; version: number; n: number };
  into: { id: string; name: string; version: number; n: number };
  kind: string;
  score: number;
}

/** What a transactions list is filtered by (the server's TransactionQuery). */
export interface TxQuery {
  show?: TxList;
  accountId?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  payeeIds?: string[];
  /** Category ids, "uncategorized", and "transfer:<accountId>". */
  categoryIds?: string[];
  accountIds?: string[];
  amountDirection?: "in" | "out";
  /** Integer cents, magnitudes. */
  amountMin?: number;
  amountMax?: number;
  status?: "review" | "approved";
  sort?: SortColumn;
  sortDir?: "asc" | "desc";
  /** Only these rows (at most 50), ANDed with the rest. */
  ids?: string[];
  /** The rows behind a report's number (core's report.ts): counted, with a part on one side, left out, or not approved. */
  counted?: "all" | "in" | "out" | "leftOut" | "unapproved";
  /** With `categoryIds`: leave out the categories below them. */
  exactCategory?: boolean;
}

export type DatePresetId = "this-month" | "last-month" | "last-3-months" | "last-6-months" | "last-12-months" | "year-to-date" | "this-year" | "last-year" | "all-time";
export interface DayRange {
  from: string;
  to: string;
}
export type IntervalId = "day" | "week" | "2-weeks" | "month" | "quarter" | "year";
export type ReportBy = "auto" | IntervalId;
export type ReportAccounts = "on-budget" | "all" | "tracking" | string[];
/** What a report shows; a field left out is its default (this month, on budget, automatic). */
export interface ReportSettings {
  dates?: DatePresetId | DayRange;
  accounts?: ReportAccounts;
  by?: ReportBy;
  /** The report for this category and those under it. */
  categoryId?: string;
  /** Payees around the ring, and as Money flow's last column. */
  payees?: boolean;
  /** Money flow with every level of categories at once. */
  levels?: boolean;
  /** Stacked spending bars in place of money in and out. */
  chart?: "spending";
  /** What changed only: what the dates are compared with. The range before when left out. */
  against?: Against;
}
export type AgainstId = "before" | "last-year" | "average-3" | "average-12";
export type Against = AgainstId | DayRange;
export type TileVisual = "bars" | "over-time" | "running-total" | "stacked" | "flow" | "changes" | "available";
export type TileWidth = "quarter" | "half" | "full";
/** A report pinned to Today: its own settings, how it's drawn and how wide. */
export type ReportName = "in-and-out" | "money-flow" | "what-changed";
export interface ReportTile {
  id: string;
  /** A report, or "budget": the "Available to spend" card. */
  report: ReportName | "budget";
  settings: ReportSettings;
  visual: TileVisual;
  width: TileWidth;
}
/** What a person keeps about reports. Null: never saved. */
export interface SavedReports {
  /** Whose these are (household and person). A save sends it back, and is refused if that has changed since. */
  for: string;
  last: ReportSettings | null;
  tiles: ReportTile[] | null;
}
export interface ReportLine {
  id: string | null;
  name: string;
  parentId: string | null;
  amounts: number[];
  total: number;
  own?: { amounts: number[]; total: number; periods?: number[] };
  /** With `detail`: its amount in each interval drawn. */
  periods?: number[];
  /** With `detail`, on a category: its own rows by payee. */
  payees?: ReportLine[];
}
export interface ReportSide {
  total: number;
  amounts: number[];
  uncategorized: ReportLine | null;
  categories: ReportLine[];
  tracking: ReportLine[];
  /** With `detail`: the categorized money of accounts on budget by payee. */
  payees?: ReportLine[];
}
export interface ReportPeriod extends DayRange {
  in: number;
  out: number;
  running: number;
}
/** Rows that wait for approval, and their amounts added without signs. */
export interface Waiting {
  count: number;
  amount: number;
}
export interface MoneyReport extends DayRange {
  accounts: ReportAccounts;
  accountIds: string[];
  categoryId: string | null;
  by: ReportBy;
  interval: IntervalId;
  intervals: { id: IntervalId; allowed: boolean; reason?: string }[];
  totals: { in: number; out: number; net: number };
  periods: ReportPeriod[];
  columns: DayRange[];
  in: ReportSide;
  out: ReportSide;
  counted: number;
  unapproved: Waiting;
  leftOut: { count: number; amount: number };
  /** With `detail` and a category chosen: the whole report's money in and out. */
  whole?: { in: number; out: number };
  before?: (DayRange & { periods: ReportPeriod[] }) | null;
}

export type ChangeReason = "new" | "notLastTime" | "notThisTime" | "moreOften" | "lessOften" | "more" | "less" | "costsMore" | "costsLess" | "refund";
export interface ChangeFigures {
  times: number;
  charges: number;
  refunds: number;
}
export interface ChangePayee {
  id: string | null;
  name: string;
  before: ChangeFigures;
  now: ChangeFigures;
  change: number;
  reasons: Partial<Record<ChangeReason, number>>;
  tag: ChangeReason | null;
}
export interface ChangeCategory {
  id: string | null;
  name: string;
  kind: "category" | "uncategorized" | "tracking";
  before: number;
  now: number;
  change: number;
  biggest: { payeeId: string | null; payee: string; tag: ChangeReason; change: number } | null;
  payees: ChangePayee[];
}
/** Money out in the report's days against an earlier stretch (core's report-changes.ts). */
export interface WhatChanged {
  now: DayRange | null;
  against: Against;
  earlier: DayRange[];
  accounts: ReportAccounts;
  accountIds: string[];
  nothingBefore: string | null;
  totals: { now: number; before: number | null; change: number | null };
  categories: ChangeCategory[];
  unapproved: Waiting;
  leftOut: Waiting;
}

export type FacetColumn = "category" | "account" | "payee";
export interface FacetOption {
  id: string;
  name?: string;
  n: number;
}

export type SortColumn = "date" | "payee" | "category" | "account" | "amount";
/** The list's order when it isn't the usual one, newest first. */
export type Sort = { column: SortColumn; dir: "asc" | "desc" };

/** The one query-string encoding the list and the facets share. */
export function txQueryParams(query: TxQuery): URLSearchParams {
  const qs = new URLSearchParams({ show: query.show ?? "all" });
  if (query.accountId) qs.set("accountId", query.accountId);
  if (query.search) qs.set("q", query.search);
  if (query.dateFrom) qs.set("from", query.dateFrom);
  if (query.dateTo) qs.set("to", query.dateTo);
  for (const id of query.payeeIds ?? []) qs.append("payee", id);
  for (const id of query.categoryIds ?? []) qs.append("category", id);
  for (const id of query.accountIds ?? []) qs.append("account", id);
  if (query.amountDirection) qs.set("dir", query.amountDirection);
  if (query.amountMin !== undefined) qs.set("min", String(query.amountMin));
  if (query.amountMax !== undefined) qs.set("max", String(query.amountMax));
  if (query.status) qs.set("status", query.status);
  for (const id of query.ids ?? []) qs.append("id", id);
  if (query.counted) qs.set("counted", query.counted);
  if (query.exactCategory) qs.set("exact", "1");
  if (query.sort) qs.set("sort", query.sort);
  if (query.sortDir) qs.set("order", query.sortDir);
  return qs;
}

/** One page of a list: the rows, how many match in all, how many of those can be approved, and the server's next cursor. */
export interface TxPage {
  rows: Tx[];
  total: number;
  approvable: number;
  next: string | null;
  /** Where the last row sits in the list's order: what `through` and the next page's `cursor` take. */
  end: string | null;
}

export type MoveRefusal = "synced" | "history" | "reconciled" | "pending" | "starting_balance" | "linked" | "counted" | "merged" | "question" | "already_there" | "undone_there";

/** Why a row stays where it is, in words: a copy of the core's (`test/move-words.test.ts` keeps them the same). */
export const MOVE_REFUSALS: Record<MoveRefusal, string> = {
  synced: "Synced from the bank",
  history: "From an imported history",
  reconciled: "Reconciled",
  pending: "Pending",
  starting_balance: "Starting balance",
  linked: "Linked transfer",
  counted: "Part of the starting balance",
  merged: "Merged with another",
  question: "Possible duplicate: answer that first",
  already_there: "Already in the other account",
  undone_there: "Its import there was undone",
};

/** What making a selection transfers would do: the core's `TransferPlan`. */
export interface TransferPlan {
  pairs: { id: string; version: number; otherId: string; otherVersion: number; bothPicked?: boolean }[];
  linked: number;
  left: { id: string; reason: "none" | "several" | "look" }[];
}

/** What moving rows to another account would do. */
export interface MovePreview {
  rows: { id: string; version: number }[];
  refused: { id: string; reason: MoveRefusal }[];
  possibleDuplicates: number;
  /** Each account's total before and after. Empty while no account is chosen. */
  accounts: { id: string; name: string; before: number; after: number }[];
}

/** The facts the approve and categorize rules need about a row; resolved server-side for whole searches. */
export interface SelectionRow {
  id: string;
  version: number;
  approved: boolean;
  changed_by_bank: boolean;
  date_before_bank: string | null;
  needs_review: string | null;
  is_starting_balance: boolean;
  transfer_peer_id: string | null;
  category_id: string | null;
  category_source: string | null;
  has_splits: boolean;
  in_suggestion: boolean;
  change_id?: string | null;
  tracking: boolean;
}

export type BatchResult = { ok: true; result: any } | { ok: false; status: 409 | 400; code?: string; error: string };

export interface Suggestion {
  id: string;
  kind: "duplicate" | "transfer";
  score: number;
  reasons: string[];
  transaction: Tx;
  other: Tx;
}

/** What the review route gives the app: the row lists (awaiting, changed by the bank, needs review) are left out. */
export interface Review {
  suggestions: Suggestion[];
  unapproved: number;
  /** Open assistant proposals; the screen shows them as Glen's guesses, not as a list of their own. */
  proposals: ReviewProposal[];
}

/** An order file upload, previewed (the server's `RetailPreview`). */
export interface RetailPreview {
  token: string;
  retailer: string;
  fileNames: string[];
  from: string | null;
  to: string | null;
  added: number;
  updated: number;
  unchanged: number;
  cancelled: number;
  priced: number;
  payments: number;
  wholeFoods: number;
  newest: { date: string; items: string[]; total: number }[];
  skipped: { file?: string; row?: number; reason: string }[];
}

export interface RetailImported {
  batchId: string | null;
  added: number;
  updated: number;
  unchanged: number;
  cancelled: number;
  priced: number;
  payments: number;
  items: number;
  retailer: string;
  skipped: { reason: string }[];
  toReview: number;
}

export interface OrderItem {
  name: string;
  quantity: number;
  /** Price times quantity, before tax; null when no source has said yet */
  amount: number | null;
}

/** A charge that paid for part of an order, signed like a transaction (the server's `RetailOrderCharge`). */
export interface OrderCharge {
  chargeId: string;
  version: number;
  transactionId: string;
  date: string;
  amount: number;
  state: "suggested" | "accepted";
  byHand?: true;
  /** The account that paid, and its card's last four digits */
  account: string;
  accountLast4: string | null;
}

/** An order's one fit on a charge already decided, offered to attach (the server's `RetailClosestMatch`). Not a match. */
export interface ClosestCharge extends Omit<OrderCharge, "state" | "byHand"> {
  approved: boolean;
}

/** A row an order could be attached to by hand (the server's `OrderTransaction`). */
export interface OrderTransaction {
  transactionId: string;
  version: number;
  date: string;
  amount: number;
  payee: string;
  account: string;
  accountLast4: string | null;
}

/** One imported order in the list (the server's `RetailOrderListing`). */
export interface OrderListing {
  id: string;
  retailer: string;
  orderRef: string;
  /** The store's page for it; null when there is none */
  url: string | null;
  /** A receipt, shown by its date */
  receipt: boolean;
  date: string;
  total: number | null;
  tax: number | null;
  status: "open" | "matched" | "ignored" | "cancelled";
  items: OrderItem[];
  charges: OrderCharge[];
  closest: ClosestCharge[];
  /** A suggested charge that the items' prices would let gmoney split */
  needsPrices: boolean;
  version: number;
  /** What a gift card paid; null when nothing says */
  giftCard: number | null;
  giftCardByUser: number | null;
  /** What the card paid in all; null when nothing says */
  cardPart: number | null;
  paidByGiftCard: boolean;
  canSayGiftCard: boolean;
  /** The store's list of payments names this order */
  hasEntries: boolean;
}

/** The order (or orders) behind one transaction's charge (the server's `TransactionOrder`). */
export interface TransactionOrder {
  chargeId: string;
  version: number;
  /** `candidate` only as a row's `possibleOrder` */
  state: "suggested" | "accepted" | "candidate";
  /** Present when the row can be filed item by item; `amount` is each item's share of the transaction, signed */
  byItem?: { itemId: string; name: string; quantity: number; amount: number; categoryId: string | null }[];
  orders: {
    id: string;
    retailer: string;
    orderRef: string;
    url: string | null;
    receipt: boolean;
    date: string;
    tax: number | null;
    items: OrderItem[];
    /** `items` are the whole order's: which of them this charge paid for isn't known */
    partial: boolean;
    otherCharges: { transactionId: string; date: string; amount: number; items: OrderItem[] }[];
  }[];
}

export interface ReviewProposal {
  id: string;
  version: number;
  kind: string;
  transactionId: string | null;
  categoryPath: string | null;
  parts: { categoryId: string | null; categoryPath: string | null; amount: number; memo: string | null }[] | null;
  /** change: the memo it would set (`to` null clears it); its split is in `parts`. */
  memo?: { from: string | null; to: string | null } | null;
  /** Rule ideas (kind "rule"): what to match, how, the payee to set, and how many existing transactions match.
   * matchType is also payee_merge's "same", "prefix" or "fuzzy". */
  pattern?: string | null;
  matchType?: string | null;
  name?: string | null;
  matches?: number | null;
  reason: string | null;
  /** payee_merge: the new payee (merged away), the existing one (kept) and how they look alike */
  payee: string | null;
  otherPayee: string | null;
  origin: { kind: string; name: string; model: string | null };
  stale: string | null;
}

export interface Source {
  id: string;
  kind: string;
  name: string;
  last_sync_at: string | null;
  last_error: string | null;
  account_count: number;
}

export interface FileAccount {
  account_id: string;
  account_name: string;
  last_import_at: string | null;
  last_through: string | null;
  download_url: string | null;
  /** 1 when a bank connection also keeps this account up to date: no file reminder needed. */
  synced: number;
}

export type DateFormat = "YMD" | "MDY" | "DMY" | "MON_D_Y" | "D_MON_Y";
export const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  YMD: "2026-03-04 (year first)",
  MDY: "03/04/2026 (month first)",
  DMY: "04/03/2026 (day first)",
  MON_D_Y: "Mar 4, 2026",
  D_MON_Y: "4 Mar 2026",
};

export type AmountMapping =
  | { mode: "signed"; column: number; outflow: "negative" | "positive" }
  | { mode: "split"; debit: number; credit: number }
  | { mode: "typed"; column: number; typeColumn: number; debitValues: string[] };

export interface CsvMapping {
  delimiter: string;
  headerRow: number;
  headers: string[];
  date: { column: number; format: DateFormat };
  amount: AmountMapping;
  decimal: "." | ",";
  description: number[];
  memo?: number;
  account?: number;
  id?: number;
  status?: number;
  balance?: number;
  /** Rows with a quantity here are trades inside a brokerage account and are left out */
  quantity?: number;
  /** The source's own category column; null is "don't read categories", undefined an older saved mapping */
  category?: number | null;
}

export interface StatementPreview {
  index: number;
  account: { key: string; institution?: string; type?: string; typeWhy?: string; last4?: string; name?: string };
  accountId: string | null;
  accountName: string | null;
  accountReason: string | null;
  suggestedName: string;
  suggestedType: string;
  /** Why a new account gets its type, or that the chosen account's type doesn't fit the file */
  typeNote: string | null;
  invert: boolean;
  review: { needed: boolean; reasons: string[] };
  rows: number;
  range: { start: string; end: string } | null;
  skipped: { reason: string; count: number }[];
  sample: { date: string; amount: number; description: string }[];
  counts: { new: number; alreadyHave: number; possibleDuplicates: number } | null;
}

export interface ImportCategoryItem {
  text: string;
  count: number;
  categoryId: string | null;
  /** the setting has a row for it, even one that says "no guess" */
  decided: boolean;
}

/** A CSV with a category column: what the file's own categories will do, and their pairing. mode null: not decided yet. */
export interface CategoriesPreview {
  key: string;
  label: string;
  mode: "map" | "ignore" | null;
  version: number | null;
  reason?: string;
  items: ImportCategoryItem[];
}

/** Settings → Files from your bank: one per source. */
export interface ImportCategorySetting {
  key: string;
  label: string;
  mode: "map" | "ignore";
  version: number;
  categories: ImportCategoryItem[];
}

export interface ImportPreview {
  token: string;
  fileName: string;
  format: "ofx" | "csv" | "ynab";
  notes: string[];
  ready: boolean;
  statements: StatementPreview[];
  ynab?: YnabPreview;
  categories?: CategoriesPreview;
  csv?: { mapping: CsvMapping; mappingSource: "saved" | "detected" | "edited"; explain: string[]; dateOptions: DateFormat[]; headers: string[]; rawSample: string[][]; layout: string };
}

export interface StatementChoice {
  accountId?: string | null;
  newName?: string;
  newType?: string;
  invert?: boolean;
  skip?: boolean;
}
export interface ImportChoices {
  mapping?: CsvMapping;
  statements?: StatementChoice[];
  categories?: { mode: "map" | "ignore"; label?: string; map?: { sourceCategory: string; categoryId: string | null }[] };
  ynab?: YnabChoices;
}

/** The answers for a YNAB register: accounts by their YNAB name, categories by the file's text (null: none). */
export interface YnabChoices {
  dateFormat?: DateFormat;
  leftovers?: "leave" | "review";
  accounts?: Record<string, { accountId?: string; type?: string; skip?: boolean }>;
  categories?: Record<string, string | null>;
}

export interface YnabPreview {
  range: { start: string; end: string };
  dateOptions: DateFormat[];
  dateFormat: DateFormat;
  accounts: { name: string; accountId: string | null; type: string; onBudget: boolean; closed: boolean; skip: boolean; older: number; matched: number; leftovers: number }[];
  leftovers: { account: number; date: string; payee: string; amount: number }[];
  categories: { text: string; count: number; categoryId: string | null; create: { parent: string | null; name: string; hidden: boolean } | null }[];
}

export interface ImportProfile {
  id: string;
  format: "ofx" | "csv";
  account_id: string;
  account_name: string;
  mapping: CsvMapping | null;
  invert: boolean;
  institution: string | null;
  download_url: string | null;
  last_import_at: string | null;
  last_through: string | null;
  version: number;
}

export interface State {
  seq: number;
  accounts: Account[];
  /** Closed accounts: out of the sidebar, still named in filters and transfers, reopened in Settings */
  closedAccounts?: ClosedAccount[];
  categories: Category[];
  sources: Source[];
  fileAccounts: FileAccount[];
  reviewCounts: Record<string, number>;
}

/** What arrived in one tracking-only investment account since the person's last visit. */
export interface InvestmentNews {
  accountId: string;
  name: string;
  count: number;
  /** Null when any row's kind isn't clear. */
  kinds: { kind: "dividend" | "interest" | "contribution" | "purchase" | "sale" | "fee"; count: number }[] | null;
  moneyIn: number;
  transactionIds: string[];
}

export interface MigrationIssue {
  kind: "unreleased" | "newer" | "diverged";
  versions: number[];
  message: string;
  env: string;
}
export interface MigrationInfo {
  issues: MigrationIssue[];
  build: { channel: "release" | "dev"; commit: string };
}


// ---------------------------------------------------------------- AI settings

/** A model a provider lists; prices are US dollars per million tokens, present only when the provider reports them (OpenRouter). */
export interface AiModelInfo {
  id: string;
  inPerM?: number;
  outPerM?: number;
}

export interface AiProvider {
  id: string;
  name: string;
  adapter: "openai" | "anthropic";
  base_url: string;
  location: "network" | "cloud";
  has_key: boolean;
  models: string[] | null;
  prices: { input?: number; output?: number } | null;
  limits: { callsPerDay?: number; tokensPerMonth?: number } | null;
  version: number;
  /** Models are set up once per server: yours, or shared with everyone by someone else. */
  mine: boolean;
  /** Goes up when the provider moves, so a permission given before no longer counts. */
  consent_epoch: number;
  shared: boolean;
  shared_by: string | null;
  usable: boolean;
  /** Models worth trying with this provider (cloud providers gmoney knows), with a few words on each. */
  suggested: { model: string; why: string }[];
}
export interface AiFeature {
  id: string;
  name: string;
  purpose: string;
  trigger: "ask" | "auto";
  available: boolean;
  note: string | null;
  manifestVersion: number;
  dataClasses: { id: string; label: string; example: string }[];
  enabled: boolean;
  providerId: string | null;
  model: string | null;
  version: number | null;
  consented: boolean;
  rating: AiRating;
  providerName: string | null;
  providerSharedBy: string | null;
  /** The provider was unshared or removed: the row says so, nothing is switched off. */
  providerUnavailable: boolean;
  /** It uses Ask Glen's provider and model, so `providerId` and `model` are null and `uses` has them. */
  follows: boolean;
  uses: { providerId: string | null; model: string | null; consentEpoch: number | null; location: string | null };
  /** Category guesses only: the job that guesses. */
  guesses?: { running: { done: number; total: number } | null; due: boolean; line: string | null; paused: boolean; waiting: number; waitingItems: number };
}
/** How well a model suits a feature (Good, Okay, Not recommended), and where that came from. */
export interface AiRating {
  rating: "good" | "okay" | "not_recommended" | "unrated";
  source: "your_run" | "benchmark_model" | "benchmark_class" | null;
  accuracy: number | null;
  why: string;
  date: string | null;
}
export interface AiEvalMetrics {
  cases: number;
  passed: number;
  accuracy: number;
  confidentWrong: number;
  invalid: number;
  /** Part of invalid: questions the model didn't answer in time. Absent on older runs. */
  timedOut?: number;
  /** Category guesses only: rows with no answer, and the run's time scaled to 100 rows. */
  noGuess?: number;
  msPer100?: number;
  p50Ms: number;
  p95Ms: number;
  tokensIn: number;
  tokensOut: number;
  costPer100: number | null;
}
export interface AiEvalRun {
  id: string;
  feature: string;
  providerId: string | null;
  model: string;
  location: string | null;
  suite: string;
  source: string;
  startedAt: string;
  finishedAt: string | null;
  metrics: AiEvalMetrics;
  gmoneyVersion: string | null;
}
/** `GET /ai/evals?feature=categorize` also says what your own rows give, and how similar rows do on both sets. */
export interface AiEvals {
  runs: AiEvalRun[];
  benchmarks: { version: number; results: AiBenchmark[] };
  history?: { rows: number; need: number };
  withoutModel?: Record<"builtin" | "history", { cases: number; accuracy: number; wrong: number; noGuess: number } | null>;
}
/** A wrong category guess from a test, in words. */
export interface AiMiss {
  description: string;
  guess: string | null;
  right: string | null;
}
export interface AiBenchmark {
  class: "small" | "medium" | "large" | "fast-cloud" | "frontier-cloud";
  provider: string;
  model: string;
  feature: string;
  date: string;
  gmoneyVersion: string;
  metrics: Omit<AiEvalMetrics, "cases" | "passed">;
}
/** One transaction in a preview of Glen's proposed changes: what it is now and what it would become. */
export interface PreviewRow {
  id: string;
  date: string;
  amount: number;
  account: string;
  description: string | null;
  currentPayee: string | null;
  payee?: { from: string | null; to: string };
  category?: { from: string | null; to: string | null; fromName: string | null; toName: string | null };
  memo?: { from: string | null; to: string | null };
  approve?: boolean;
}
export interface BulkResult {
  applied: number;
  unchanged: number;
  skipped: { id: string; reason: string }[];
}
/** A report behind Glen's answer. `days` are what its dates meant when it was asked. */
export interface AnswerReport {
  report: "in-and-out" | "what-changed";
  settings: ReportSettings;
  days: DayRange;
  /** What changed: the range compared with, unless it was an average. */
  earlier?: DayRange;
  /** What changed: the day it was asked. */
  asked?: string;
  visual: "bars" | "over-time" | "changes";
}
export interface AskAnswer {
  text: string;
  /** Changes Glen proposed; nothing has changed until the user applies them. */
  changes?: { summary: string; rows: PreviewRow[] };
  citations: string[];
  /** Reports Glen looked up, drawn as tiles under the answer: at most the last two. */
  reports?: AnswerReport[];
  /** Accounts Glen left suggested fixes on. */
  fixes?: { accountId: string; count: number }[];
  tools: { name: string; dataClasses: string[] }[];
  model: string;
  location: "network" | "cloud";
}
export interface AiState {
  providers: AiProvider[];
  features: AiFeature[];
  neverSent: string[];
  settings: Record<string, string>;
  serverOwner: boolean;
}
export interface AiProviderUsage {
  usage: { household: string; day: string; calls: number; tokensIn: number; tokensOut: number }[];
  today: { callsToday: number; tokensMonth: number };
}
export interface AiCall {
  id: string;
  feature: string;
  provider_id: string | null;
  model: string | null;
  location: string | null;
  started_at: string;
  duration_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_estimate: number | null;
  status: string;
  error: string | null;
  data_classes: string[];
  has_body: boolean;
  request_body?: string | null;
  response_body?: string | null;
  body_expires_at?: string | null;
}
export interface AiHardware {
  memoryBytes: number;
  cores: number;
  cpuModel: string | null;
  gpu: boolean | null;
  class: "cloud" | "small" | "medium" | "large";
  /** Fits in memory but runs too slowly to be useful (no graphics card, few cores). */
  tooSlow: boolean;
  advice: string;
  suggested: { name: string; approxBytes: number } | null;
  /** The suggested model is already in Ollama. */
  suggestedInstalled: boolean;
  installed: string[] | null;
  /** Ollama runs outside gmoney's container, on hardware these numbers may not describe. */
  ollamaElsewhere: boolean;
  ollama: { baseUrl: string; version: string } | null;
}
export interface AiSpeed {
  ok: boolean;
  tokensPerSecond: number | null;
  seconds: number;
  message: string;
  model: string;
  verdict: { level: "fast" | "slow" | "too_slow"; message: string } | null;
}

export interface CategoryStepView {
  /** Counted from 1, as `leaveOut` takes it. */
  n: number;
  action: "create" | "rename" | "move" | "merge" | "delete" | "hide" | "show";
  reason: string | null;
  /** Names from the top; null for the side that isn't there. */
  from: string[] | null;
  to: string[] | null;
  transactions: number;
  inside: number;
  goals: string[];
  income: "in" | "out" | null;
  /** Why it can't be applied with the others as they are, or null. */
  problem: string | null;
}

export interface CategorySetView {
  id: string;
  version: number;
  summary: string | null;
  origin: { name: string; model: string | null };
  basis: string;
  steps: CategoryStepView[];
  toDistribute: { now: number; after: number } | null;
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: any) {
    super(message);
  }
}

// A 403 for your role means it changed under the open app (made view-only, say): the app reads it again.
const refusals = new Set<() => void>();
export const onRefused = (fn: () => void) => (refusals.add(fn), () => void refusals.delete(fn));

/**
 * The household this page was loaded for: the first one GET /households names, kept until the page reloads. Another tab
 * can switch the cookie, so every request says which household this one shows and the server refuses a stale one.
 */
let pageHousehold: string | null = null;
let restarting = false;
const withHousehold = (headers: Record<string, string> = {}) => ({ ...headers, ...(pageHousehold ? { "x-gmoney-household": pageHousehold } : {}) });
const startOver = () => {
  if (restarting) return;
  restarting = true;
  restartAtHome();
};
/** Takes the server's current household; starts over when it is no longer the page's. */
export function seenHousehold(current: string | null) {
  pageHousehold ??= current;
  if (current !== pageHousehold) startOver();
}
/** For a sign-out or sign-in without a reload: the next account has households of its own. */
export function forgetHousehold() {
  pageHousehold = null;
}
/** A refusal as an error. A household switched in another tab also starts this one over. */
function refused(status: number, body: any): ApiError {
  if (status === 409 && body.code === "household_switched") startOver();
  return new ApiError(body.error ?? `HTTP ${status}`, status, body);
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { ...init, headers: withHousehold({ "content-type": "application/json", ...(init?.headers as Record<string, string> | undefined) }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && body.code === "signed_out") notifySignedOut();
    if (res.status === 403 && (body.code === "view_only" || body.code === "owner_only")) refusals.forEach((fn) => fn());
    throw refused(res.status, body);
  }
  return body as T;
}

export interface Backup {
  id: string;
  at: string;
  kind: "daily" | "manual" | "restore";
  /** The open household is in it and you own that household */
  canRestore: boolean;
  downloadedAt: string | null;
  deleted: boolean;
  bytes?: number;
  /** Households it left out because their data was damaged or missing */
  missing?: LeftOut;
}
/** Names only of households you're in; `others` counts the rest, for whoever runs the server. */
export interface LeftOut {
  names: string[];
  others: number;
}
export interface BackupServer {
  every: "day" | "week" | "off";
  keep: number;
  sameDisk: boolean;
  keyFile: boolean;
  running: boolean;
  lastError: { at: string; message: string } | null;
  /** The newest backup left households out */
  incomplete?: ({ at: string } & LeftOut) | null;
}
export interface Backups {
  backups: Backup[];
  /** Only for whoever runs the server */
  server?: BackupServer;
}

/** A whole backup, fetched rather than linked so that a refusal can be read and "Continue without HTTPS" counts. */
export async function fetchBackup(id: string): Promise<{ blob: Blob; name: string }> {
  const res = await fetch(`/api/backups/${encodeURIComponent(id)}/download`, { headers: withHousehold(continuedWithoutHttps() ? { "x-gmoney-allow-http": "1" } : {}) });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw refused(res.status, body);
  }
  return { blob: await res.blob(), name: `gmoney-backup-${id}.tar.gz` };
}

/** Fetches a download and saves it under the server's name for it. Fetched, not linked, so a refusal can be read. */
export async function saveDownload(path: string): Promise<void> {
  const res = await fetch(`/api${path}`, { headers: withHousehold() });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && body.code === "signed_out") notifySignedOut();
    throw refused(res.status, body);
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await res.blob());
  a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "gmoney-download";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export interface ReconcileRow {
  id: string;
  version: number;
  date: string;
  amount: number;
  payee: string | null;
  cleared: string;
  description: string | null;
}
export interface TypedPair {
  hand: ReconcileRow;
  bank: ReconcileRow;
  swapped: boolean;
  canMerge: boolean;
}
export type ReconcileCause =
  | { kind: "twice"; rows: [ReconcileRow, ReconcileRow] }
  | ({ kind: "typed" } & TypedPair)
  | { kind: "pending"; rows: ReconcileRow[] }
  | { kind: "changed" | "removed" | "sign" | "size"; rows: [ReconcileRow]; putBack?: { id: string; version: number } }
  | { kind: "missing"; amount: number };
export interface StatementCheck {
  accountId: string;
  date: string;
  balance: number;
  status: "adds_up" | "off" | "too_early";
  total: number;
  difference: number;
  notCounted: ReconcileRow[];
  startsOn: string | null;
  counted: ReconcileRow[];
  toLock: number;
  canReconcile: boolean;
  adjustment: { date: string; amount: number } | null;
}

/** A transaction as a suggestion shows it. */
export interface SuggestionRow {
  id: string;
  accountId: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  bankDescription: string | null;
  memo: string | null;
  categoryId: string | null;
  categoryPath: string | null;
  cleared: string;
  pending: boolean;
  approved: boolean;
}
/** The old or the new side of a suggestion; only what it would change is there. */
export interface SuggestionValues {
  payee?: string | null;
  categoryId?: string | null;
  categoryPath?: string | null;
  memo?: string | null;
  split?: { categoryId: string; categoryPath: string | null; amount: number; memo: string | null }[];
  cleared?: string;
}
export interface AssistantSuggestion {
  id: string;
  version: number;
  kind: string;
  reason: string | null;
  origin: { kind: string; name: string; model: string | null };
  /** Why it can't be applied, or null. */
  stale: string | null;
  accountIds: string[];
  /** The row acted on (for a duplicate, the one removed); null for an add. */
  row: SuggestionRow | null;
  /** duplicate: the row that stays. link and unlink: the other side. delete: the transfer's other side, which stays. */
  other: SuggestionRow | null;
  /** A duplicate linked pair's other sides, removed with `row` and staying with `other`. */
  rowPeer: SuggestionRow | null;
  otherPeer: SuggestionRow | null;
  add: { accountId: string; account: string; date: string; amount: number; payee: string; categoryId: string | null; categoryPath: string | null; memo: string | null } | null;
  from: SuggestionValues;
  to: SuggestionValues;
  /** The new category waits on this step of the set, numbered from 1; null once it exists. */
  made: { setId: string; step: number; name: string } | null;
}
export interface AssistantSuggestions {
  suggestions: AssistantSuggestion[];
  /** The open set of category changes; null when one account is asked about. */
  categories: CategorySetView | null;
}
export interface SuggestionsOutcome {
  accounts: AccountOutcome[];
  toDistribute: { now: number; after: number } | null;
  refused: { id: string; reason: string }[];
}
export interface ApplySuggestionsResult {
  applied: number;
  leftOut: { id: string; reason: string }[];
}
export interface AccountOutcome {
  accountId: string;
  name: string;
  now: { total: number; check: Account["bank_check"] };
  after: { total: number; check: Account["bank_check"] };
}
export interface ReconcileReport {
  balance: number;
  balanceDate: string | null;
  total: number;
  check: { agrees: boolean; through: string | null; difference: number };
  waiting: ReconcileRow[];
  typed: TypedPair[];
  days: { date: string; agrees: boolean }[];
  lastAgreed: string | null;
  firstOff: string | null;
  causes: ReconcileCause[];
}

/** A row that could be the other side of a transfer. Only one with `difference` 0 can be linked. */
export interface TransferCandidate {
  id: string;
  version: number;
  accountId: string;
  account: string;
  date: string;
  amount: number;
  description: string;
  difference: number;
  reasons: string[];
}

/** An envelope's goal and what follows from it today (core's LineGoal). */
export interface BudgetGoal {
  goal: { kind: "every"; amount: number; n: number | null; unit: "day" | "week" | "month" | "payday" } | { kind: "by_date"; amount: number; month: string; after: "hide" | "again" };
  auto: boolean;
  each: number | null;
  per: "paycheck" | "month" | null;
  next: string | null;
  short: number;
  overdue: boolean;
}

/** One line of the budget's category tree (core's BudgetLine, as far as the screen reads it). */
export interface BudgetLine {
  categoryId: string;
  name: string;
  depth: number;
  kind: "envelope" | "group" | "part";
  other: boolean;
  inUse: boolean;
  hidden: boolean;
  had: number | null;
  putIn: number | null;
  allocated: number | null;
  changed: number;
  spent: number;
  earlier: number;
  onDebt: number;
  toCard: number;
  available: number | null;
  debtCards: string[];
  ownSpent: number;
  since: string | null;
  version: number;
  usual: number | null;
  everyday: boolean;
  days: number | null;
  goal: BudgetGoal | null;
  /** A group's "other" line: rows filed on it that no envelope pays for. */
  aboveEnvelopes: string[];
  /** Set when this month's spending is ahead of the envelope's own past months. */
  ahead: { heading: number; against: number; goal: boolean } | null;
}

export interface BudgetView {
  from: string;
  to: string;
  budgeting: boolean;
  toDistribute: {
    amount: number;
    onTheWay: { transactionId: string; account: string; amount: number; toAccountId: string | null }[];
    filled: { date: string; amount: number; count: number; name: string | null } | null;
    came: { date: string; payee: string | null; amount: number; count: number } | null;
  };
  cardDebt: number;
  unapproved: Waiting & { from: string };
  negative: { categoryId: string | null; accountId: string | null; name: string; amount: number }[];
  wentOver: { categoryId: string; name: string; amount: number; date: string; cards: { accountId: string; amount: number; days: { date: string; amount: number }[] }[] }[];
  lines: BudgetLine[];
  cards: BudgetCard[];
  lastMoveId: string | null;
}

/** What Distribute fills in (core's Suggestion). */
export interface SuggestedAmount {
  categoryId: string | null;
  accountId: string | null;
  name: string;
  amount: number;
  missing: number;
  reason: "negative" | "bill" | "everyday" | "goal" | "goal_date";
  due: string | null;
}

export interface BudgetSuggestion {
  until: string;
  nextPayday: string | null;
  toDistribute: number;
  items: SuggestedAmount[];
  cards: { accountId: string; name: string; notCovered: number }[];
  left: number;
}

export interface BudgetCard {
  accountId: string;
  name: string;
  allocated: number;
  available: number;
  /** What purchases have set aside, also while the card is over. */
  setAside: number;
  balance: number;
  debt: number;
}

export interface BudgetEntry {
  transactionId: string;
  date: string;
  account: string;
  payee: string | null;
  amount: number;
}

export interface EnvelopeDetail {
  months: { month: string; spent: number }[];
  usualMonth: number;
  onCards: number;
  entries: BudgetEntry[];
  /** For a group's flagged "other" line: its rows, to move or cover. */
  above: (BudgetEntry & { version: number })[];
}

export interface CardActivity {
  key: string;
  date: string;
  kind: "purchase" | "refund" | "payment" | "put" | "took" | "from-card" | "to-card" | "returned";
  /** What it changed in the card's envelope. */
  amount: number;
  /** What the row or move came to, when it changed the envelope by another figure. */
  of: number | null;
  payee: string | null;
  other: string | null;
}

export interface CardDetail {
  card: BudgetCard;
  activity: CardActivity[];
}

export interface BudgetSettings {
  showBy: "30-days" | "week" | "two-weeks" | "half-month" | "month" | "quarter" | "year";
  toggled: string[];
  seen: Record<string, { month: string; cards: Record<string, Record<string, number>> }>;
}

export const api = {
  /** The category changes an assistant suggested, as they would go with some left out; null when none wait. */
  categoryChanges: (leaveOut: number[]) => call<CategorySetView | null>(`/categories/changes${leaveOut.length ? `?leaveOut=${leaveOut.join(",")}` : ""}`),
  /** What assistants suggested; one account's when named. */
  suggestions: (accountId?: string) => call<AssistantSuggestions>(`/suggestions${accountId ? `?account=${encodeURIComponent(accountId)}` : ""}`),
  /** What applying them would come to, leaving these out. It writes nothing. */
  suggestionsOutcome: (body: { leaveOut: string[]; leaveOutSteps: number[]; account?: string }) => call<SuggestionsOutcome>("/suggestions/outcome", { method: "POST", body: JSON.stringify(body) }),
  reconcileReport: (accountId: string) => call<ReconcileReport>(`/accounts/${accountId}/reconcile`),
  statementCheck: (accountId: string, date: string, balance: number, notCounted?: string[]) =>
    call<StatementCheck>(`/accounts/${accountId}/statement-check?date=${date}&balance=${balance}${notCounted ? `&notCounted=${notCounted.join(",")}` : ""}`),
  backups: () => call<Backups>("/backups"),
  backupNow: () => call<{ id: string }>("/backups", { method: "POST" }),
  setBackupSettings: (patch: { every?: string; keep?: number }) => call<unknown>("/backups/settings", { method: "PATCH", body: JSON.stringify(patch) }),
  deleteBackup: (id: string) => call<unknown>(`/backups/${encodeURIComponent(id)}`, { method: "DELETE" }),
  restoreBackup: (id: string, household: string) => call<unknown>(`/backups/${encodeURIComponent(id)}/restore`, { method: "POST", body: JSON.stringify({ household }) }),
  ai: () => call<AiState>("/ai"),
  setAiProviderShared: (id: string, shared: boolean) => call<AiState>(`/ai/providers/${id}/share`, { method: "PATCH", body: JSON.stringify({ shared }) }),
  aiProviderUsage: (id: string) => call<AiProviderUsage>(`/ai/providers/${id}/usage`),
  saveAiProvider: (body: Record<string, unknown>, id?: string) => call<AiState & { id: string }>(id ? `/ai/providers/${id}` : "/ai/providers", { method: id ? "PATCH" : "POST", body: JSON.stringify(body) }),
  deleteAiProvider: (id: string) => call<AiState>(`/ai/providers/${id}`, { method: "DELETE" }),
  testAiProvider: (id: string, model?: string) => call<{ ok: boolean; message: string; models: string[]; location: string; model?: string; ratings?: Record<string, AiRating> }>(`/ai/providers/${id}/test`, { method: "POST", body: JSON.stringify({ model }) }),
  setAiFeature: (id: string, body: Record<string, unknown>) => call<AiState>(`/ai/features/${id}`, { method: "POST", body: JSON.stringify(body) }),
  aiPreview: (id: string) => call<{ request: unknown | null; note: string | null; dataClasses: string[] }>(`/ai/features/${id}/preview`),
  aiCalls: (before?: string) => call<AiCall[]>(`/ai/calls?limit=20${before ? `&before=${encodeURIComponent(before)}` : ""}`),
  aiCall: (id: string) => call<AiCall>(`/ai/calls/${id}`),
  setAiRetention: (days: number) => call<AiState>("/ai/settings", { method: "PATCH", body: JSON.stringify({ log_retention_days: days }) }),
  stopAiEval: () => call<{ ok: true }>("/ai/evals/running", { method: "DELETE" }),
  aiEvals: (feature?: string) => call<AiEvals>(`/ai/evals${feature ? `?feature=${feature}` : ""}`),
  aiEvalMisses: (id: string) => call<{ misses?: AiMiss[] }>(`/ai/evals/${id}`),
  stopAiGuesses: () => call<AiState>("/ai/features/categorize/job", { method: "DELETE" }),
  askGuess: (id: string) => call<{ categoryId: string | null; model: string }>(`/transactions/${id}/ask-guess`, { method: "POST" }),
  aiHardware: () => call<AiHardware>("/ai/hardware"),
  aiModels: (id: string) => call<{ models: string[]; info: AiModelInfo[] }>(`/ai/providers/${id}/models`),
  aiProviderSpeed: (id: string, model: string) => call<AiSpeed>(`/ai/providers/${id}/speed`, { method: "POST", body: JSON.stringify({ model }) }),
  state: () => call<State>("/state"),
  /** Records that Today is being looked at, and gives what is new since the visit before. */
  todayVisit: () => call<{ accounts: InvestmentNews[] }>("/today/visit", { method: "POST" }),
  /** A page of the list, or with `through` everything from the top down to that row's cursor. */
  transactions: (query: TxQuery, page: { cursor?: string; through?: string; limit?: number } = {}) => {
    const qs = txQueryParams(query);
    if (page.cursor) qs.set("cursor", page.cursor);
    if (page.through) qs.set("through", page.through);
    if (page.limit) qs.set("limit", String(page.limit));
    return call<TxPage>(`/transactions?${qs}`);
  },
  /** Money in and out. `today` is the person's local day, which the date presets count from. */
  inAndOut: (settings: ReportSettings, today: string, before = false, detail = false) => {
    const qs = reportParams(settings);
    qs.set("today", today);
    // Asks for the running total: the period before comes too, and many more points are allowed.
    if (before) qs.set("before", "1");
    if (detail) qs.set("detail", "1");
    return call<MoneyReport>(`/reports/in-and-out?${qs}`);
  },
  whatChanged: (settings: ReportSettings, today: string) => {
    const qs = reportParams(settings);
    qs.set("today", today);
    return call<WhatChanged>(`/reports/what-changed?${qs}`);
  },
  budget: (today: string, from: string, to: string) => call<BudgetView>(`/budget?today=${today}&from=${from}&to=${to}`),
  budgetSuggestion: (today: string, until?: string) => call<BudgetSuggestion>(`/budget/suggestion?today=${today}${until ? `&until=${until}` : ""}`),
  budgetCategory: (id: string, today: string, from: string, to: string) => call<EnvelopeDetail>(`/budget/categories/${encodeURIComponent(id)}?today=${today}&from=${from}&to=${to}`),
  budgetCard: (id: string, today: string, from: string, to: string) => call<CardDetail>(`/budget/cards/${encodeURIComponent(id)}?today=${today}&from=${from}&to=${to}`),
  budgetSettings: () => call<{ for: string; settings: BudgetSettings }>("/budget/settings"),
  saveBudgetSettings: (body: { for: string; settings: BudgetSettings }) => call<unknown>("/budget/settings", { method: "PUT", body: JSON.stringify(body) }),
  reportSettings: () => call<SavedReports>("/reports/settings"),
  /** Writes only what is sent. */
  saveReportSettings: (patch: { for: string; last?: ReportSettings; tiles?: ReportTile[] }) => call<unknown>("/reports/settings", { method: "PUT", body: JSON.stringify(patch) }),
  /** The tree with how much each category's own rows use it (for the delete dialog). */
  categoryUsage: () => call<Category[]>("/categories?usage=1"),
  /** The starter schemes. */
  categorySchemes: () => call<CategoryScheme[]>("/category-schemes"),
  /** Every payee with its row count and the category of its latest categorized row. */
  payees: () => call<PayeeInfo[]>("/payees"),
  payeeLookalikes: () => call<LookalikePair[]>("/payees/lookalikes"),
  /** One account for its details panel: every field, its connections and file imports. 404 when it doesn't exist. */
  accountDetail: (id: string) => call<AccountDetail>(`/accounts/${encodeURIComponent(id)}/detail`),
  /** The row, what each source downloaded for it, and its history. 404 when the row doesn't exist. */
  transactionDetail: (id: string) => call<TransactionDetail>(`/transactions/${encodeURIComponent(id)}/detail`),
  transferCandidates: (id: string, search: { days: number; within: number; accountId?: string }) => {
    const qs = new URLSearchParams({ days: String(search.days), within: String(search.within), ...(search.accountId ? { account: search.accountId } : {}) });
    return call<{ candidates: TransferCandidate[] }>(`/transactions/${encodeURIComponent(id)}/transfer-candidates?${qs}`);
  },
  /** What each way of guessing would pick for one row (the details panel's "Compare guesses"). */
  transactionGuesses: (id: string) => call<{ guesses: WayResult[]; ask?: boolean }>(`/transactions/${encodeURIComponent(id)}/guesses`),
  /** The options of one column's filter with counts, within everything else in the query. */
  facets: (column: FacetColumn, query: TxQuery) => {
    const qs = txQueryParams(query);
    qs.set("column", column);
    return call<{ options: FacetOption[] }>(`/transactions/facets?${qs}`);
  },
  /** The rows a query holds right now minus the unchecked ones; 409 `selection_changed` when `expected` is off. */
  resolveSelection: (query: TxQuery, except: string[], expected?: number) =>
    call<{ rows: SelectionRow[] }>("/transactions/resolve", { method: "POST", body: JSON.stringify({ query, except, expected }) }),
  /** A read, though a POST: the ids can be many. */
  transferPreview: (ids: string[]) => call<TransferPlan>("/transactions/transfer-preview", { method: "POST", body: JSON.stringify({ ids }) }),
  movePreview: (ids: string[], accountId: string | null) =>
    call<MovePreview>("/transactions/move-preview", { method: "POST", body: JSON.stringify({ ids, accountId }) }),
  /** `actionId` groups commands into one user action for undo (the x-gmoney-action header); `undoable` says there is something to undo. */
  commandBatch: (commands: Record<string, unknown>[], actionId?: string) =>
    call<{ seq: number; results: BatchResult[]; actionId: string; undoable: boolean }>("/commands/batch", {
      method: "POST",
      body: JSON.stringify({ commands }),
      headers: actionId ? { "x-gmoney-action": actionId } : {},
    }),
  transactionCounts: (accountId?: string) => call<{ review: number; uncategorized: number }>(`/transactions/counts${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`),
  review: () => call<Review>("/review?rows=0"),
  batches: () => call<any[]>("/batches"),
  migration: () => call<MigrationInfo>("/migration"),
  acceptMigration: (accept: MigrationIssue["kind"][]) => call<{ ok: true }>("/migration", { method: "POST", body: JSON.stringify({ accept }) }),
  /** `current` is null, with an empty list, for someone who is in no household yet. */
  households: () =>
    call<{ current: string | null; households: Household[] }>("/households").then((h) => {
      pageHousehold ??= h.current;
      return h;
    }),
  switchHousehold: (id: string) => call<{ ok: true }>("/households/switch", { method: "POST", body: JSON.stringify({ id }) }),
  newHousehold: (name: string) => call<Household>("/households", { method: "POST", body: JSON.stringify({ name }) }),
  cloneHousehold: (id: string, name: string, includeConnections: boolean) =>
    call<Household>(`/households/${id}/clone`, { method: "POST", body: JSON.stringify({ name, includeConnections }) }),
  openFile: (file: File, name: string) => call<Household>(`/households/bundle?name=${encodeURIComponent(name)}`, { method: "POST", body: file }),
  updateHousehold: (id: string, patch: { name?: string; autoSync?: boolean }) => call<Household>(`/households/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  removeHousehold: (id: string) => call<{ ok: true }>(`/households/${id}`, { method: "DELETE" }),
  members: (id: string) => call<Member[]>(`/households/${id}/members`),
  addMember: (id: string, who: { userId: string } | { name: string }, role: MemberRole) => call(`/households/${id}/members`, { method: "POST", body: JSON.stringify({ ...who, role }) }),
  setRole: (id: string, userId: string, role: MemberRole, version: number) => call(`/households/${id}/members/${encodeURIComponent(userId)}`, { method: "PATCH", body: JSON.stringify({ role, version }) }),
  /** Also how you leave, with your own id. */
  removeMember: (id: string, userId: string) => call(`/households/${id}/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  debugBundle: (keepAmounts = false) =>
    call<{ id: string; fileName: string; bytes: number; sha256: string; parts: number; report: string[]; download: string }>(`/debug-bundle${keepAmounts ? "?amounts=keep" : ""}`, { method: "POST" }),
  command: (cmd: Record<string, unknown>, actionId?: string) =>
    call<{ seq: number; result: any; actionId: string; undoable: boolean }>("/commands", {
      method: "POST",
      body: JSON.stringify(cmd),
      headers: actionId ? { "x-gmoney-action": actionId } : {},
    }),
  /** Undo one action; undoing the action this returns is the redo. 409 `undo_conflict` (with `changed`) or `already_undone`. */
  undoAction: (actionId: string) =>
    call<{ seq: number; result: { undone: number }; actionId: string; undoable: boolean }>("/commands", { method: "POST", body: JSON.stringify({ type: "undoAction", actionId }) }),
  connect: (setupToken: string) => call<any>("/sources/simplefin", { method: "POST", body: JSON.stringify({ setupToken }) }),
  sync: (id: string, body: Record<string, unknown> = {}) => call<any>(`/sources/${id}/sync`, { method: "POST", body: JSON.stringify(body) }),
  undoBatch: (id: string) => call<any>(`/batches/${id}/undo`, { method: "POST" }),
  /** Read an order file, together with those already under `addTo`. Null when it isn't an order file. */
  uploadOrders: async (file: File, addTo?: string): Promise<RetailPreview | null> => {
    const q = new URLSearchParams({ name: file.name, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(addTo ? { add: addTo } : {}) });
    try {
      return await call<RetailPreview>(`/retail/import?${q}`, { method: "POST", body: file, headers: { "content-type": "application/octet-stream" } });
    } catch (e) {
      if (e instanceof ApiError && e.body?.code === "not_orders") return null;
      throw e;
    }
  },
  orders: () => call<OrderListing[]>("/retail/orders"),
  orderTransactions: (orderId: string, text: string) => call<OrderTransaction[]>(`/retail/orders/${orderId}/transactions?q=${encodeURIComponent(text)}`),
  commitOrders: (token: string) => call<RetailImported>(`/retail/import/${token}/commit`, { method: "POST" }),
  uploadFile: async (file: File) => {
    const res = await fetch(`/api/import?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file, headers: withHousehold({ "content-type": "application/octet-stream" }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && body.code === "signed_out") notifySignedOut();
      if (res.status === 403 && (body.code === "view_only" || body.code === "owner_only")) refusals.forEach((fn) => fn());
      throw refused(res.status, body);
    }
    return body as ImportPreview;
  },
  previewImport: (token: string, choices: ImportChoices) => call<ImportPreview>(`/import/${token}/preview`, { method: "POST", body: JSON.stringify(choices) }),
  commitImport: (token: string, choices: ImportChoices = {}) => call<{ fileName: string; results: { accountId: string; accountName: string; summary: any }[]; history?: { batchId: string; added: number; matched: number } }>(`/import/${token}/commit`, { method: "POST", body: JSON.stringify(choices) }),
  importCategories: () => call<ImportCategorySetting[]>("/import/categories"),
  importProfiles: () => call<ImportProfile[]>("/import/profiles"),
  updateImportProfile: (id: string, body: { version: number; mapping?: CsvMapping; invert?: boolean; downloadUrl?: string | null; reapply?: boolean }) =>
    call<{ reapplied: any }>(`/import/profiles/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteImportProfile: (id: string) => call<any>(`/import/profiles/${id}`, { method: "DELETE" }),
};

/** Live updates: the server streams the latest sequence number after every commit. */
/**
 * `seen` is the highest sequence number this tab has drawn. A connection that starts below it means the household was put
 * back to an earlier state while the tab wasn't listening, which the server says outright to a tab that was.
 */
export function subscribe(onSeq: (seq: number) => void, restored?: { seen: () => number; then: () => void }) {
  let es: EventSource | null = null;
  let closed = false;
  const open = () => {
    const floor = restored?.seen() ?? 0;
    let first = true;
    es = new EventSource("/api/stream");
    es.addEventListener("seq", (e) => {
      const seq = Number((e as MessageEvent).data);
      if (first && seq < floor) return restored!.then();
      first = false;
      onSeq(seq);
    });
    if (restored) es.addEventListener("restored", () => restored.then());
    es.onerror = () => {
      es?.close();
      if (!closed) setTimeout(open, 3000);
    };
  };
  open();
  return () => {
    closed = true;
    es?.close();
  };
}

export const money = (cents: number) =>
  (cents < 0 ? "−" : "") + "$" + (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A count with its thousands separators: 1,234. */
export const num = (n: number) => n.toLocaleString("en-US");

/** Whole dollars, for the sidebar's glanceable totals ("$6,120"); the exact amount goes in a tooltip. */
export const dollars = (cents: number) => {
  const d = Math.round(Math.abs(cents) / 100);
  return (cents < 0 && d > 0 ? "−" : "") + "$" + d.toLocaleString("en-US");
};

/** "-12.34" or "12.34" typed by a user -> cents with the given sign. */
export function parseMoney(text: string): number | null {
  const s = text.replace(/[$,\s]/g, "").replace("−", "-");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/**
 * A POST whose answer is a stream of server-sent events (Ask Glen's steps and answer, an eval's progress). A refusal
 * before the stream starts (the feature is off, no model) arrives as an ordinary error with its `code`.
 */
export async function postEvents(path: string, body: unknown, onEvent: (type: string, data: any) => void, signal?: AbortSignal): Promise<void> {
  return readEvents(await fetch(`/api${path}`, { method: "POST", headers: withHousehold({ "content-type": "application/json" }), body: JSON.stringify(body), signal }), onEvent);
}

/** A GET whose answer is a stream of server-sent events; 204 (nothing to follow) reads as an empty stream. */
export async function getEvents(path: string, onEvent: (type: string, data: any) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`/api${path}`, { headers: withHousehold(), signal });
  if (res.status === 204) return;
  return readEvents(res, onEvent);
}

async function readEvents(res: Response, onEvent: (type: string, data: any) => void): Promise<void> {
  if (!res.ok || !res.body) {
    const b = await res.json().catch(() => ({}));
    throw refused(res.status, b);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const events = buf.split("\n\n");
    buf = events.pop() ?? "";
    for (const ev of events) {
      const type = /^event: (.*)$/m.exec(ev)?.[1];
      const data = /^data: (.*)$/m.exec(ev)?.[1];
      if (type && data) onEvent(type, JSON.parse(data));
    }
  }
}
