import type { MoveEnd } from "./budget.ts";
import type { Goal } from "./budget-goals.ts";
/** One transaction as a data source reports it, already normalized by its adapter. */
export interface ImportTx {
  externalId: string | null;
  /** YYYY-MM-DD */
  date: string;
  /** signed integer cents, negative = outflow */
  amount: number;
  description: string;
  pending: boolean;
  raw?: unknown;
  /** What the source itself called this row's category, and which per-source setting (import_category_settings) reads it. */
  category?: { key: string; text: string };
}

export interface ImportAccountBatch {
  accountId: string;
  transactions: ImportTx[];
  /**
   * The date range the source returned in full. When present, pending rows from the same
   * source inside the window that were not returned again are treated as gone.
   */
  window?: { start: string; end: string };
  balance?: number;
  balanceDate?: string;
}

export interface ImportOptions {
  /** e.g. "simplefin:<data source id>" */
  source: string;
  accounts: ImportAccountBatch[];
  dryRun?: boolean;
  /** What to call this import in history, e.g. the uploaded file's name. Recorded on the batch. */
  label?: string;
  /** The person's actor, when someone started this import (a file). Recorded on the batch; rows stay the bank's. */
  startedBy?: string;
}

export interface ImportSummary {
  batchId: string;
  dryRun: boolean;
  received: number;
  created: number;
  unchanged: number;
  updatedByBank: number;
  autoMatched: number;
  duplicateSuggestions: number;
  transferSuggestions: number;
  transfersAutoLinked: number;
  awaitingTransfers: number;
  pendingRemoved: number;
  pendingFlagged: number;
  conflicts: number;
  notes: string[];
}

export type Command =
  /** `changeId` is the suggested change the person saw and takes with this approval; without it a change is left waiting. */
  | { type: "approve"; id: string; version: number; changeId?: string }
  // Takes an approval back: the row waits for review again. Category, payee, splits and links stay.
  | { type: "unapprove"; id: string; version: number }
  | { type: "categorize"; id: string; version: number; categoryId: string | null }
  | { type: "setPayee"; id: string; version: number; payee: string }
  | { type: "setMemo"; id: string; version: number; memo: string | null }
  | { type: "split"; id: string; version: number; splits: { categoryId: string | null; amount: number; memo?: string }[] }
  | { type: "acceptSuggestion"; suggestionId: string }
  /** Two rows of one account that are one transaction: `dropId` is folded into `keepId`. */
  | { type: "mergeTransactions"; keepId: string; keepVersion: number; dropId: string; dropVersion: number }
  | { type: "rejectSuggestion"; suggestionId: string }
  | { type: "linkTransfer"; id: string; otherId: string; version?: number; otherVersion?: number }
  /**
   * A row waiting for its other side keeps waiting on the user's word: until the other account is added to gmoney, or
   * for good because the other side is older than that account's history (it still pairs if that history arrives).
   */
  | { type: "setTransferWait"; id: string; version: number; until: "account" | "history" }
  /**
   * The user says this row is a transfer with one of their accounts: it links to the matching row there (equal and
   * opposite, within a week), or gmoney adds that side by hand when there's none yet. See markTransfer in commands.ts.
   */
  | { type: "markTransfer"; id: string; version: number; accountId: string }
  /** Link the pairs `planTransfers` showed, all or none (transfer-plan.ts). */
  | { type: "linkTransfers"; pairs: TransferPair[] }
  | { type: "unlinkTransfer"; id: string }
  | { type: "notTransfer"; id: string; version: number }
  | { type: "unmatch"; recordId: string }
  | { type: "resolveConflict"; id: string; version: number; acceptBank: boolean }
  // Locks the cleared, posted rows through a date. `balance` is what they added up to when the user was shown them.
  | { type: "reconcile"; accountId: string; throughDate: string; balance: number }
  // Locks an account against a statement (with a bank balance, only while it still agrees with the bank): the cleared rows through `date`, and the uncleared
  // ones named in `counted`. They must add up to `balance`.
  | { type: "reconcileStatement"; accountId: string; date: string; balance: number; counted: { id: string; version: number }[] }
  // Adds the row for the difference from a statement. `amount` is what the user was shown: `balance` less the total.
  | { type: "adjustToStatement"; accountId: string; date: string; balance: number; amount: number; counted: { id: string; version: number }[]; categoryId?: string | null }
  // Folds a row typed by hand into the bank's row for the same purchase: the bank's amount and date, the user's notes.
  | { type: "useBankAmount"; handId: string; handVersion: number; bankId: string; bankVersion: number }
  /**
   * What a source's own categories do (import-categories.ts): `map` turns them into guesses waiting in To review, `ignore`
   * leaves them unused. Creating a setting needs `label` and `mode`; changing one needs its `version`. `map` items are
   * stored as given (a null `categoryId` means "no guess").
   */
  | { type: "setImportCategories"; key: string; version?: number; label?: string; mode?: "map" | "ignore"; map?: { sourceCategory: string; categoryId: string | null }[] }
  | { type: "createRule"; pattern: string; matchType?: "contains" | "equals"; categoryId?: string | null; payee?: string | null }
  | { type: "addTransaction"; accountId: string; date: string; amount: number; payee: string; categoryId?: string | null; memo?: string; cleared?: "cleared" | "uncleared"; /** false leaves the row waiting in To review; only `applySuggestions` sends it, and the HTTP routes refuse it */ approved?: boolean }
  | { type: "createAccount"; name: string; accountType?: string; last4?: string | null; onBudget?: boolean; startingBalance?: number; startingDate?: string }
  | { type: "setCleared"; id: string; version: number; cleared: "cleared" | "uncleared" }
  /** Take the lock off one reconciled row: it goes back to cleared. */
  | { type: "unlockTransaction"; id: string; version: number }
  /** Only for a row typed in by hand with no bank record: the user owns its date and amount. */
  | { type: "editManualTransaction"; id: string; version: number; date?: string; amount?: number }
  | { type: "deleteManualTransaction"; id: string; version: number }
  /** Hide rows for good: a later sync or import leaves them hidden unless it has news of them. */
  | { type: "deleteTransactions"; rows: { id: string; version: number }[] }
  /** Show a deleted row again, unapproved. */
  | { type: "restoreTransaction"; id: string; version: number }
  /**
   * The account details panel. onBudget: part of the budget (true) or tracking only (false). subtype: one of
   * ACCOUNT_SUBTYPES for the type. closed hides it from the sidebar (closedOn defaults to today); reopening clears the
   * date. creditLimit in cents; interestRate in thousandths of a percent (24.99% is 24990); paymentDueDay 1 to 31.
   * null or "" clears a field.
   */
  | {
      type: "updateAccount";
      id: string;
      version: number;
      name?: string;
      last4?: string | null;
      accountType?: string;
      onBudget?: boolean;
      institution?: string | null;
      subtype?: string | null;
      notes?: string | null;
      openedOn?: string | null;
      closed?: boolean;
      closedOn?: string | null;
      creditLimit?: number | null;
      interestRate?: number | null;
      paymentDueDay?: number | null;
    }
  /**
   * Remove an account for good, with every transaction, split, imported record, file profile and bank link it has.
   * `confirm` must be the account's name (case and spacing aside), so a stray call can't do it. One action: Undo puts
   * it all back. A transfer's other side in another account goes back to waiting for a match.
   */
  | { type: "deleteAccount"; id: string; version: number; confirm: string }
  /** The sidebar order: every account listed, in order. Accounts left out keep their place after these. */
  | { type: "reorderAccounts"; ids: string[] }
  | { type: "createCategory"; parentId: string | null; name: string; index?: number }
  | { type: "renameCategory"; id: string; version: number; name: string }
  | { type: "moveCategory"; id: string; version: number; parentId: string | null; index: number }
  | { type: "setCategoryHidden"; id: string; version: number; hidden: boolean }
  /** `mergeInto` is required when anything in the subtree is in use: a category outside it. */
  | { type: "deleteCategory"; id: string; version: number; mergeInto?: string | null }
  /** A starter tree. `replace` only on a fresh start (nothing but Ready to Assign in use); `add` keeps what exists. */
  | { type: "applyCategoryScheme"; schemeId: string; mode: "replace" | "add" }
  /**
   * AI settings (packages/core/src/ai.ts). `key` is already encrypted (`{ enc }`), "keep" or "clear"; it never goes
   * into the event log. `location` is classified by the server.
   */
  /** `manifestVersion`: the feature's current data manifest version; `consent: true` records permission for this provider at that version and consent epoch. `providerLocation` and `providerEpoch` come from the provider in users.db, which the ledger can't see. */
  | { type: "setAiFeature"; feature: string; version?: number; enabled?: boolean; providerId?: string | null; model?: string | null; options?: unknown; consent?: boolean; /** `categorize` only: with no provider and no model of its own, it uses Ask Glen's */ follow?: boolean; /** the Ask Glen provider the caller looked at, whose location and epoch these are */ followed?: string; manifestVersion?: number; providerLocation?: "network" | "cloud"; providerEpoch?: number }
  | { type: "setAiSetting"; key: string; value: string }
  /**
   * Assistant proposals (proposals.ts). `proposeSuggestions` is internal: only the MCP tools and in-app features reach
   * it, through the host's `propose`; the HTTP command routes refuse it. Accepting and dismissing are the user's.
   */
  | { type: "proposeSuggestions"; origin: ProposalOrigin; items: ProposalItem[] }
  | { type: "acceptProposal"; id: string; version: number }
  /**
   * Several changes the user previewed and approved at once (bulk-edit.ts), as one action: one Undo reverts them all.
   * Each field carries what the preview showed (`from`) and the new value (`to`). A row where any field no longer
   * matches its `from` is left alone and reported, never overwritten; a field already at `to` is skipped.
   */
  /** `learn: false` renames only the rows listed: no name is taught to their bank description. */
  | { type: "applyChanges"; changes: BulkChange[]; learn?: boolean }
  /** Merge a payee into another: its rows, aliases and rules move, its descriptions are learned (payee-merge.ts). */
  | { type: "mergePayees"; id: string; version: number; intoId: string }
  /** The payees page (docs/specs/2026-12-23-payees). Refused with `payee_exists` when another payee has the name. */
  | { type: "renamePayee"; id: string; version: number; name: string }
  | { type: "setPayeesHidden"; payees: { id: string; version: number }[]; hidden: boolean }
  /** "These two look alike but aren't the same": they aren't asked about again. */
  | { type: "keepPayeesApart"; id: string; otherId: string }
  | { type: "dismissProposals"; ids: string[] }
  /** The person applies a suggested set of category changes (category-changes.ts), but for those left out: all or nothing. */
  | { type: "applyCategoryChanges"; id: string; version: number; leaveOut: number[]; basis: string }
  /**
   * The person applies what assistants suggested (assistant-suggestions.ts): one action. Each item and the category set
   * are taken or left out on their own, and applying approves nothing.
   */
  | { type: "applySuggestions"; items: { id: string; version: number }[]; categories?: { id: string; version: number; basis: string; leaveOut: number[] } }
  /**
   * The person applies fixes (fixes.ts): all or nothing, one action. `expected` is each touched account's posted total
   * as the panel showed it; anything out of date, refused or different writes nothing and throws ConflictError.
   */
  | { type: "applyFixes"; fixes: { id: string; version: number }[]; expected: { accountId: string; total: number }[] }
  /** "Not this order" (retail-settle.ts): takes a store order's charge off its transaction and never pairs the two again. */
  | { type: "dismissOrderMatch"; chargeId: string; version: number }
  /** Attach the order offered for a row the user had already decided (retail-settle.ts): accepts it, leaves the row alone. */
  | { type: "attachOrder"; chargeId: string; version: number }
  /**
   * The user's own match of an order to a transaction, whatever the amounts (retail-hand.ts). `version` is the
   * transaction's, so an amount the bank changed since it was shown is refused.
   */
  | { type: "matchOrder"; orderId: string; transactionId: string; version: number }
  /**
   * What a gift card paid of a store order (retail-hand.ts): null takes it back, 0 says none was used. `version` is
   * the order's. Refused while the order has a charge accepted or attached by hand.
   */
  | { type: "setOrderGiftCard"; orderId: string; amount: number | null; version: number }
  /**
   * File a suggested store match item by item (retail-split.ts): every item of the charge once, each with a category.
   * It accepts the match and stores one split per category, or the one category on the whole row.
   */
  | { type: "splitByItem"; id: string; version: number; chargeId: string; chargeVersion: number; items: { itemId: string; categoryId: string }[] }
  /**
   * Move rows typed or imported from a file into the wrong account to the right one (move.ts). All or nothing: one row
   * that can't move refuses the command, so it takes the rows `previewMove` said would.
   */
  | { type: "moveTransactions"; rows: { id: string; version: number }[]; accountId: string }
  /** Envelope budgeting (budget-commands.ts). gmoney writes the start itself; stopping empties the envelopes. */
  | { type: "stopBudget" }
  /** `split`: each category directly under this one is an envelope of its own. `version` is 0 for one never set. */
  | { type: "setEnvelopeLevel"; categoryId: string; split: boolean; version: number }
  /** Money from one envelope, card or To distribute (null) to another. `lastMoveId` is the newest the caller saw. */
  | { type: "moveMoney"; from: MoveEnd; to: MoveEnd; amount: number; date: string; lastMoveId: string | null }
  /** Set, change or remove an envelope's goal. `version` is the category's budget row, 0 when it has none. */
  | { type: "setGoal"; categoryId: string; goal: Goal | null; auto: boolean; date: string; version: number }
  /** Make what was allocated since `windowFrom` equal `allocated`: what typing in the list does. */
  | { type: "setAllocated"; to: MoveEnd; windowFrom: string; allocated: number; date: string; lastMoveId: string | null }
  /** Rows filed on a group get another category, new or existing, and `amount` is allocated to it. */
  | {
      type: "settleRows";
      fromCategoryId: string;
      rows: { id: string; version: number }[];
      categoryId?: string;
      newCategory?: { parentId: string | null; name: string };
      amount?: number;
      date: string;
      lastMoveId: string | null;
    }
  | { type: "distribute"; amounts: { to: MoveEnd; amount: number }[]; date: string; lastMoveId: string | null }
  | { type: "undoBatch"; batchId: string }
  /** Reverse one user action (see undo.ts). Redo is undoing the undo: send the id the first undo returned. */
  | { type: "undoAction"; actionId: string };

/** Why a row can't move to another account (move.ts has the words for each). */
export type MoveRefusal =
  | "synced"
  | "history"
  | "reconciled"
  | "pending"
  | "starting_balance"
  | "linked"
  | "counted"
  | "merged"
  | "question"
  | "already_there"
  | "undone_there";

/** What `moveTransactions` would do, writing nothing. */
export interface MovePreview {
  /** The rows that would move, at the versions the command takes. */
  rows: { id: string; version: number }[];
  refused: { id: string; reason: MoveRefusal }[];
  /** Moved rows that would get a duplicate question in the new account. */
  possibleDuplicates: number;
  /** Each account's total before and after. Empty while no account is chosen. */
  accounts: { id: string; name: string; before: number; after: number }[];
}

/** One transaction's part of an `applyChanges`. */
export interface BulkChange {
  id: string;
  payee?: { from: string | null; to: string };
  categoryId?: { from: string | null; to: string | null };
  memo?: { from: string | null; to: string | null };
  /** Approve it (after the other changes). */
  approve?: boolean;
}

/** What `applyChanges` did: rows changed, rows already as asked, and rows left alone with the reason. */
export interface BulkResult {
  applied: number;
  unchanged: number;
  skipped: { id: string; reason: string }[];
  /** Payees whose rows it gave a category, so the host can refresh their other rows' guesses. */
  categorizedPayees: string[];
}

/** Who made a proposal. MCP names and models are self-reported. */
export interface ProposalOrigin {
  kind: "mcp" | "feature";
  name: string;
  model?: string | null;
  aiCallId?: string | null;
}

export type ProposalItem =
  | { kind: "category"; transactionId: string; categoryId: string; confidence?: number | null; reason?: string | null }
  | { kind: "split"; transactionId: string; parts: { categoryId: string; amount: number; memo?: string | null }[]; reason?: string | null }
  | { kind: "rule"; pattern: string; matchType?: "contains" | "equals"; categoryId?: string | null; payee?: string | null; reason?: string | null }
  | { kind: "change"; transactionId: string; payee?: string | null; categoryId?: string | null; /** "" clears it */ memo?: string | null; split?: { categoryId: string; amount: number; memo?: string | null }[] | null; reason?: string | null }
  | { kind: "categories"; changes: CategoryChange[]; summary?: string | null }
  | FixItem;

/** One change to the category tree an assistant suggests (category-changes.ts). `ref` names a new one: `new:bills`. */
export type CategoryChange =
  | { action: "create"; ref: string; name: string; parent: string | null; reason?: string }
  | { action: "rename"; category: string; name: string; reason?: string }
  | { action: "move"; category: string; parent: string | null; reason?: string }
  | { action: "merge"; category: string; into: string; reason?: string }
  | { action: "delete" | "hide" | "show"; category: string; reason?: string };

/** A fix an assistant suggests to rows themselves (fixes.ts): one that is removed, added, cleared or (un)linked. */
export type FixItem =
  | { kind: "duplicate"; keepId: string; removeId: string; reason: string }
  | { kind: "cleared"; transactionId: string; to?: "cleared" | "uncleared"; reason: string }
  | { kind: "delete"; transactionId: string; reason: string }
  | { kind: "link"; transactionId: string; otherId: string; reason: string }
  | { kind: "unlink"; transactionId: string; reason: string }
  | { kind: "add"; accountId: string; date: string; amount: number; payee: string; categoryId?: string | null; memo?: string | null; reason: string };

export const FIX_KINDS = ["duplicate", "cleared", "add", "delete", "link", "unlink"] as const;
export type FixKind = (typeof FIX_KINDS)[number];
export const isFixKind = (kind: unknown): kind is FixKind => (FIX_KINDS as readonly unknown[]).includes(kind);
/** Kinds answered somewhere of their own (Reconcile, Settings → Categories), never in To review. */
export const waitsElsewhere = (kind: unknown) => isFixKind(kind) || kind === "categories";

export type ProposalSkipCode =
  | "limit_reached"
  | "not_found"
  | "already_approved"
  | "starting_balance"
  | "tracking_account"
  | "transfer"
  | "has_splits"
  | "has_category"
  | "set_by_rule"
  | "no_difference"
  | "use_suggest_categories"
  | "uncategorized_on_purpose"
  | "already_proposed"
  | "bad_category"
  | "bad_parts"
  | "dismissed_before"
  | "bad_pattern"
  | "rule_exists"
  | "pending"
  | "reconciled"
  | "different_account"
  | "different_amount"
  | "too_far_apart"
  | "same_import"
  | "kept_apart"
  | "already_cleared"
  | "already_there"
  | "in_another_fix"
  | "refused"
  | "invalid";

/** One item's outcome: created, an identical one already open, or skipped with a code and a plain sentence. */
export type ProposalResult =
  | { status: "created"; id: string }
  | { status: "already_suggested"; id: string }
  | { status: "skipped"; code: ProposalSkipCode; message: string; problems?: { change: number; message: string }[] };

export class CommandError extends Error {
  constructor(message: string, public code = "invalid") {
    super(message);
  }
}

export class ConflictError extends CommandError {
  constructor(public current: unknown) {
    super("This item changed since you loaded it.", "conflict");
  }
}

/** A newer change blocks the undo: nothing was written. `changed` lists the transactions (or other rows) that differ. */
export class UndoConflictError extends CommandError {
  constructor(public changed: string[]) {
    super("Something changed since, so this can't be undone.", "undo_conflict");
  }
}

export interface LedgerEvent {
  seq: number;
  ts: string;
  type: string;
  entity: string | null;
  entityId: string | null;
  batchId: string | null;
  /** The user action it belongs to (see undo.ts), or null */
  actionId: string | null;
  actor: string;
  data: any;
}

/** Which transactions a list shows: everything, what's waiting for the user, what has no category yet, or transfers. */
export type TransactionList = "all" | "review" | "uncategorized" | "transfers";

export type CountedPart = "all" | "in" | "out" | "leftOut" | "unapproved";

/** What a list of transactions is filtered by. The one place filters grow: `transactionWhere` reads it. */
export type SortColumn = "date" | "payee" | "category" | "account" | "amount";

/** How gmoney or an assistant guessed a category nobody has approved. */
export const GUESS_SOURCES = ["rule", "inflow", "history", "imported", "similar", "model"] as const;
export type GuessSource = (typeof GUESS_SOURCES)[number];

export interface TransactionQuery {
  show?: TransactionList;
  accountId?: string;
  search?: string;
  includeDeleted?: boolean;
  /** Inclusive bank dates, YYYY-MM-DD. */
  dateFrom?: string;
  dateTo?: string;
  payeeIds?: string[];
  /** Category ids, "uncategorized", and "transfer:<accountId>" (a linked transfer whose other side is in that account). */
  categoryIds?: string[];
  /** The Account column's filter; ANDed with `accountId`. */
  accountIds?: string[];
  amountDirection?: "in" | "out";
  /** Integer cents, magnitudes (>= 0). */
  amountMin?: number;
  amountMax?: number;
  /** The Status column's filter: waiting for the user (the To review list's rule), or not. Works on any list. */
  status?: "review" | "approved";
  /** The list's order (`transactionOrder`); newest first without it. It changes no row's membership. */
  sort?: SortColumn;
  sortDir?: "asc" | "desc";
  /** Only unapproved rows whose category was guessed one of these ways. */
  guessedFrom?: GuessSource[];
  /** Only these rows (at most 50), ANDed with the rest. */
  ids?: string[];
  /**
   * The rows behind a report's number: `all` the rows its rule counts, `in` or `out` those with a part on that side,
   * `leftOut` the possible transfers it leaves out, `unapproved` counted rows not approved yet. A split row is listed
   * whole. With it, "uncategorized" also finds splits that have a part with no category.
   */
  counted?: CountedPart;
  /** Leaves out the categories below the picked ones. */
  exactCategory?: boolean;
}

/** A column whose filter popover shows counts. */
export type FacetColumn = "category" | "account" | "payee";
export interface FacetOption {
  id: string;
  name?: string;
  n: number;
}

/** The rule-relevant facts of one row, for bulk actions over a whole query (see `resolveSelection`). */
export interface SelectionRow {
  id: string;
  version: number;
  approved: boolean;
  changed_by_bank: boolean;
  needs_review: string | null;
  is_starting_balance: boolean;
  transfer_peer_id: string | null;
  category_id: string | null;
  category_source: string | null;
  has_splits: boolean;
  in_suggestion: boolean;
  /** An assistant's suggested change waiting on the row, which approving takes. */
  change_id: string | null;
  /** In a tracking-only account, which takes no category. */
  tracking: boolean;
}

/** The transaction detail panel: the row, everything each source downloaded for it, and its history. */
export interface DetailRecord {
  id: string;
  source: string;
  /** "SimpleFIN · Summit Visa", "QFX file summit-dec.qfx", "CSV file" */
  sourceLabel: string;
  externalId: string | null;
  date: string;
  amount: number;
  description: string | null;
  pending: boolean;
  gone: boolean;
  matchKind: string | null;
  matchScore: number | null;
  /** first_seen_at */
  importedAt: string;
  lastSeenAt: string;
  /** JSON.parse(raw), as the bank sent it */
  raw: unknown | null;
}

/** What one change reads as in history (without when and by whom). */
export type HistoryBody =
  | { kind: "downloaded"; sourceLabel: string; pending?: boolean; description?: string; amount?: number; /** The actor who started the import, when a person did. */ startedBy?: string }
  | { kind: "added_by_you" }
  /** gmoney added this row as the other side of a transfer the user marked in `otherAccount`. */
  | { kind: "transfer_side_added"; otherAccount: string | null }
  | { kind: "starting_balance"; amount: number }
  | { kind: "starting_balance_adjusted"; delta: number; date: string; recomputed?: boolean }
  | { kind: "payee_named"; payee: string; how?: "rule" | "alias" | "name" | "learned" | "bank"; rulePattern?: string }
  | { kind: "category_guessed"; category: string; how: "rule" | "history" | "inflow" | "similar" | "imported" | "model"; rulePattern?: string; similarCount?: number; /** how: "imported": the source's name and its own category text */ importedFrom?: { label: string; text: string }; /** how: "model": who suggested it */ suggestedBy?: { name: string; model?: string; retailer?: string } }
  | { kind: "proposed"; proposal: "category" | "split" | "rule" | "payee_rename" | "payee_merge" | "duplicate" | "cleared" | "delete" | "link" | "unlink" | "change"; /** cleared: it suggested taking the mark off */ uncleared?: true; origin: { name: string; model?: string; /** a store order's: which store */ retailer?: string }; parts?: number; /** payee_merge: the payee it looks like */ otherPayee?: string }
  | { kind: "proposal_accepted"; proposal: string; origin: { name: string; model?: string; retailer?: string } }
  | { kind: "proposal_dismissed"; proposal: string; origin: { name: string; model?: string; retailer?: string } }
  | { kind: "proposal_changed"; proposal: string; origin: { name: string; model?: string; retailer?: string } }
  /** A store order paired with this charge, and what the user said about it */
  /** `orders`: the numbers of the orders; `receipts`: the dates of the ones that are receipts, shown by date instead */
  | { kind: "order_matched" | "order_accepted" | "order_dismissed"; retailer: string; orders: string[]; receipts: string[]; /** how many items the user filed one by one */ byItem?: number; /** `order_accepted`: the user attached the order to a row they had already decided */ attached?: true }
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
  | { kind: "payee_merged"; from: string; into: string }
  | { kind: "categorized"; category: string | null }
  | { kind: "category_moved"; from: string | null; to: string | null }
  | { kind: "split"; parts?: number }
  | { kind: "memo_set"; memo: string | null }
  | { kind: "approved" }
  | { kind: "unapproved" }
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
  /** Came from another app's history (history-import.ts). */
  | { kind: "history_added"; sourceLabel: string; startedBy?: string }
  /** A row gmoney already had, filled in from another app's history: what it took. */
  | { kind: "history_matched"; sourceLabel: string; fields: ("payee" | "category" | "split" | "memo" | "approved")[] }
  | { kind: "cleared_set"; cleared: boolean }
  | { kind: "manual_edited"; changes: { field: "date" | "amount"; before: unknown; after: unknown }[] }
  | { kind: "deleted" };

/** One line per undo or redo of an action: what the reversed changes would read as. */
/** `by: "you"` is a person; `userId` says which, null for a bare "user" (before sign-in, or the command line). */
export type HistoryEntry = { seq: number; at: string; by: "you" | "gmoney"; userId: string | null; via: string | null } & (HistoryBody | { kind: "undone" | "redone"; items: HistoryBody[] });


export interface TransactionDetailData<T> {
  transaction: T;
  /** set when this row was merged away (deleted) */
  mergedInto: string | null;
  records: DetailRecord[];
  history: HistoryEntry[];
  /** true when older history entries were cut (500 kept) */
  historyCut?: boolean;
}

export const PROPOSAL_LIMITS = {
  itemsPerCall: 500,
  openPerOrigin: 5000,
  openPerHousehold: 5000,
  /** gmoney's own AI features: a cap of their own, with no daily one, and not counted toward the household's */
  openPerFeature: 2000,
  reasonMax: 280,
  nameMax: 80,
  memoMax: 200,
  partsMin: 2,
  partsMax: 20,
  dismissMax: 5000,
  patternMin: 3,
  patternMax: 100,
  payeeMax: 100,
} as const;

/** Another app's full history of some accounts (history-import.ts). Amounts are whole cents, dates YYYY-MM-DD. */
export interface HistoryInput {
  /** which app, e.g. "ynab": names the record sources, the batch and the category setting */
  origin: string;
  label?: string;
  startedBy?: string;
  /** rows gmoney's bank history doesn't have: left out, or added to To review */
  leftovers: "leave" | "review";
  accounts: HistoryAccount[];
}

export interface HistoryAccount {
  /** null: an account not made yet (planHistory only) */
  accountId: string | null;
  startingBalance?: { date: string; amount: number };
  /** in the file's order, which numbers rows that look the same */
  rows: HistoryRow[];
}

/** The source's category as written, and the gmoney category it stands for. */
export interface HistoryCategory {
  text: string;
  id: string | null;
}

export interface HistorySplit {
  amount: number;
  memo: string | null;
  category?: HistoryCategory;
  /** set for a transfer part, as `HistoryRow.transferTo` */
  transferTo?: number | null;
}

export interface HistoryRow {
  date: string;
  amount: number;
  payee: string;
  memo: string | null;
  cleared: "uncleared" | "cleared" | "reconciled";
  category?: HistoryCategory;
  splits?: HistorySplit[];
  /** A transfer: the index of the other account in `accounts`, or null when it isn't being imported. Left out otherwise. */
  transferTo?: number | null;
  raw: unknown;
}

export interface HistoryPlanAccount {
  older: number;
  matched: number;
  /** already imported from this source; never touched again */
  known: number;
  /** changed in the source since an earlier import, with no bank record: added beside the old one with a question */
  changed: number;
  /** what the bank's history doesn't have, whether or not it gets added */
  leftovers: { date: string; payee: string; amount: number }[];
}

export interface HistoryPlan {
  accounts: HistoryPlanAccount[];
}

export interface HistoryResult extends HistoryPlan {
  batchId: string;
  /** transactions added (a split with a transfer part adds more than one) */
  added: number;
  /** transfer sides written without their other side; they count as uncategorized until linked */
  unpairedTransfers: number;
  summary: ImportSummary;
}

/** Two rows `planTransfers` would link. `id` is a selected row; `bothPicked` when `otherId` was selected too. */
export interface TransferPair {
  id: string;
  version: number;
  otherId: string;
  otherVersion: number;
  bothPicked?: boolean;
}

/** What making a selection transfers would do (transfer-plan.ts). */
export interface TransferPlan {
  pairs: TransferPair[];
  /** Selected rows that are transfers already. */
  linked: number;
  /** Selected rows that wouldn't be linked: no match, several, or something on the row to see to first. */
  left: { id: string; reason: "none" | "several" | "look" }[];
}
