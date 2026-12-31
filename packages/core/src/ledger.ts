import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { openDb, q, type Db, type Row } from "./db.ts";
import { descriptionKey } from "./payee.ts";
import { runImport } from "./importer.ts";
import { historyAccounts, importHistory, planHistory } from "./history-import.ts";
import { subscribeRetailMatch } from "./retail-match.ts";
import { hasPossibleOrder, rowOrder, transactionOrder, type TransactionOrder } from "./retail-view.ts";
import { linkTransfer, mayAutoLink } from "./transfers.ts";
import { BEFORE_HISTORY, WAITING_SQL } from "./transfer-wait.ts";
import { transferCandidates, type TransferSearch } from "./transfer-search.ts";
import { beforeBankChange } from "./bank-date.ts";
import { cardJoin, ensureBudget } from "./budget-commands.ts";
import { runBudgetFill } from "./budget-fill.ts";
import { lineGoals, suggestSplit } from "./budget-goals.ts";
import { applyCommand } from "./commands.ts";
import { reguessWaiting } from "./categorize.ts";
import { handUnsettled, matchRetail } from "./retail-match.ts";
import { previewMove } from "./move.ts";
import { planTransfers } from "./transfer-plan.ts";
import { buildHistory, sourceLabel } from "./history.ts";
import { categoryVisible, listCategories as listCategoryTree } from "./categories.ts";
import { ENVELOPE_STARTER, categoryScheme, type SchemeNode } from "./category-schemes.ts";
import { budgetView, cardDetail, envelopeDetail, type BudgetWindow } from "./budget.ts";
import { findDuplicates, type DuplicateQuery } from "./duplicates.ts";
import { assistantCount, assistantCountByAccount, assistantSuggestions, suggestionsOutcome, type SuggestionsChoice } from "./assistant-suggestions.ts";
import { fixesFor, NOT_FIX_SQL, planFix, planRow, refusalOf } from "./fixes.ts";
import { categoryChanges, categorySetProblems, categoryUses, openCategorySet, parseSetParts } from "./category-changes.ts";
import { BANK_CHECK_COLUMNS, bankCheck, reconcileReport, statementCheck } from "./reconcile.ts";
import { accountBalanceSeries, type BalanceGranularity } from "./balances.ts";
import { lastReportedBalance } from "./bank-balances.ts";
import { summarize, type SummaryGroupBy } from "./summary.ts";
import { moneyReport, type ReportSettings } from "./report.ts";
import { whatChanged } from "./report-changes.ts";
import { compareGuesses, type WayResult } from "./compare-guesses.ts";
import { listImportCategories, type ImportCategorySetting } from "./import-categories.ts";
import { importLabel, importedHint } from "./import-hints.ts";
import { ANSWERABLE, listProposals, type ProposalView } from "./proposals.ts";
import { modelRows, rowsForModel, type ModelRow, type RowsForModel } from "./rows-for-model.ts";
import { showPayee } from "./payee-hidden.ts";
import { payeeList, type Payee } from "./payee-list.ts";
import { listLookalikes, type LookalikePair } from "./lookalike.ts";
import { hasReversible, payeeSetByUser } from "./undo.ts";
import { isPersonActor } from "./users.ts";
import { isHistorySource, notUndone } from "./history-records.ts";
import { CommandError, ConflictError, PROPOSAL_LIMITS, type CategoryChange, type Command, type FixItem, type ProposalResult, type DetailRecord, type TransactionDetailData, type ImportOptions, type ImportSummary, type LedgerEvent, type FacetColumn, type FacetOption, type SelectionRow, type TransactionQuery, type HistoryInput, type HistoryPlan, type HistoryResult, type MovePreview } from "./types.ts";
import { APPROVABLE, CHANGE_ID, CHANGE_LIVE, TO_REVIEW, TRACKING, UNCATEGORIZED, onBudgetByDefault, transactionOrder as listOrder, transactionWhere } from "./txquery.ts";

const PAGE_DEFAULT = 200;
const PAGE_MAX = 500;
const THROUGH_MAX = 5000;
const RESOLVE_MAX = 20_000;
const LIST_ORDER = "ORDER BY t.date DESC, t.created_at DESC, t.id DESC";

/** One page of a transaction list: the rows, how many match in all, how many of those can be approved, and where the next page starts. */
export interface TransactionPage {
  rows: TransactionView[];
  total: number;
  approvable: number;
  next: string | null;
  /** Where the last row sits, to refresh the window down to it (`through`) or go on from it. */
  end: string | null;
}

export const TX_BANK_FIELDS = ["date", "amount", "bank_description", "pending"] as const;

type SubscriberHandler = (events: LedgerEvent[], ledger: Ledger) => void;

/** Tables whose version `updateRow` raises. A test fails for a table with a version column that isn't covered. */
const VERSIONED = new Set(["transactions", "accounts", "categories", "payees", "proposals", "import_profiles", "ai_providers", "ai_features", "retail_orders", "retail_charges", "budget", "category_budgets"]);

/**
 * The ledger core. Owns all transaction data. Every change goes through a command,
 * runs in one database transaction, and appends events to the log in that same transaction.
 */
export class Ledger {
  readonly bus = new EventEmitter();
  private subscribers = new Map<string, SubscriberHandler>();
  private subscriberTypes = new Map<string, string[]>();
  private inTx = false;
  private currentBatch: string | null = null;
  private currentAction: string | null = null;
  private currentActor = "user";
  /** Payees already checked in this database transaction, so an import looks each one up once. */
  private readonly checkedShown = new Set<string>();

  constructor(readonly db: Db) {
    this.bus.setMaxListeners(100);
    seedCategories(this);
    ensureBudget(this);
    this.subscribe("transfer-patterns", learnTransferPatterns, ["transfer.linked"]);
    subscribeRetailMatch(this);
  }

  static open(path: string) {
    return new Ledger(openDb(path));
  }

  now() {
    return new Date().toISOString();
  }

  id() {
    return randomUUID();
  }

  // ---------- transactions & events ----------

  /**
   * Run fn in one database transaction. Events written inside are committed with the data.
   * After commit, durable subscribers catch up and live listeners are told the new seq.
   */
  transaction<T>(fn: () => T, opts: { actor?: string; batchId?: string | null; actionId?: string | null; dryRun?: boolean } = {}): T {
    if (this.inTx) {
      // Joining the open transaction would commit with it, so a dry run here would really write.
      if (opts.dryRun) throw new Error("A dry run can't be made inside another transaction.");
      return fn();
    }
    this.inTx = true;
    const prevActor = this.currentActor;
    const prevBatch = this.currentBatch;
    const prevAction = this.currentAction;
    this.currentActor = opts.actor ?? "user";
    this.currentBatch = opts.batchId ?? null;
    this.currentAction = opts.actionId ?? null;
    this.checkedShown.clear();
    this.db.exec("BEGIN IMMEDIATE");
    let result: T;
    try {
      result = fn();
      if (opts.dryRun) this.db.exec("ROLLBACK");
      else this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.inTx = false;
      this.currentActor = prevActor;
      this.currentBatch = prevBatch;
      this.currentAction = prevAction;
    }
    if (!opts.dryRun) this.afterCommit();
    return result;
  }

  /**
   * Run fn in a savepoint inside the open transaction: a throw takes back what it wrote, and what the ledger remembered
   * while writing it, then goes on up.
   */
  attempt<T>(fn: () => T): T {
    if (!this.inTx) throw new Error("A savepoint needs an open transaction.");
    this.db.exec("SAVEPOINT attempt");
    try {
      const result = fn();
      this.db.exec("RELEASE attempt");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK TO attempt");
      this.db.exec("RELEASE attempt");
      // Forgetting is always safe: a payee is only looked up again. One shown in what was rolled back is hidden again.
      this.checkedShown.clear();
      throw e;
    }
  }

  get batch() {
    return this.currentBatch;
  }

  /** The action what is written from here on belongs to, inside a transaction that writes more than one. */
  setAction(actionId: string | null) {
    this.currentAction = actionId;
  }

  /** The daily budget run (budget-fill.ts). */
  runBudgetFill(today: string) {
    return runBudgetFill(this, today);
  }

  suggestSplit(opts: { today: string; until?: string }) {
    return suggestSplit(this.db, opts);
  }

  setBatch(batchId: string | null) {
    this.currentBatch = batchId;
  }

  get actor() {
    return this.currentActor;
  }

  /** The user action running now (see `execute`), or null for imports, syncs and subscriber work. */
  get actionId() {
    return this.currentAction;
  }

  /** `batchId` writes it for another import than the one running: what that import's undo will read. */
  appendEvent(type: string, entity: string | null, entityId: string | null, data: unknown = null, opts: { batchId?: string } = {}): number {
    const r = q.run(
      this.db,
      "INSERT INTO events (ts, type, entity, entity_id, batch_id, actor, data, action_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      this.now(),
      type,
      entity,
      entityId,
      opts.batchId ?? this.currentBatch,
      this.currentActor,
      data == null ? null : JSON.stringify(data),
      this.currentAction,
    );
    return Number(r.lastInsertRowid);
  }

  latestSeq(): number {
    return (q.get(this.db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events") as Row).s as number;
  }

  changesSince(since: number, limit = 500): { events: LedgerEvent[]; latest: number; more: boolean } {
    const rows = q.all(this.db, "SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?", since, limit + 1);
    const more = rows.length > limit;
    const events = rows.slice(0, limit).map(toEvent);
    return { events, latest: this.latestSeq(), more };
  }

  /** Whether any event of these types was written after `seq`. */
  wroteSince(seq: number, types: string[]): boolean {
    return !!q.get(this.db, `SELECT 1 AS x FROM events WHERE seq > ? AND type IN (${types.map(() => "?").join(", ")}) LIMIT 1`, seq, ...types);
  }

  /** A durable subscriber: remembers the last event it handled and catches up after restarts. */
  subscribe(name: string, handler: SubscriberHandler, types?: string[]) {
    this.subscribers.set(name, handler);
    if (types) this.subscriberTypes.set(name, types);
    else this.subscriberTypes.delete(name);
    q.run(this.db, "INSERT INTO subscribers (name, last_seq) VALUES (?, 0) ON CONFLICT(name) DO NOTHING", name);
    this.runSubscriber(name);
  }

  /** A live listener (for example the browser stream). Not durable: clients catch up via changesSince. */
  onCommit(listener: (seq: number) => void) {
    this.bus.on("commit", listener);
    return () => this.bus.off("commit", listener);
  }

  private afterCommit() {
    for (const name of this.subscribers.keys()) this.runSubscriber(name);
    this.bus.emit("commit", this.latestSeq());
  }

  private runSubscriber(name: string) {
    const handler = this.subscribers.get(name)!;
    const sub = q.get(this.db, "SELECT last_seq FROM subscribers WHERE name = ?", name) as Row;
    let last = sub.last_seq as number;
    // A subscriber that names its event types reads only those: a large import writes tens of thousands of events,
    // and reading every one of them after each commit took longer than the import itself.
    const types = this.subscriberTypes.get(name);
    // Read up to the end as it is now, so the marker never moves past an event another process writes meanwhile.
    const end = types ? this.latestSeq() : 0;
    const only = types ? ` AND seq <= ? AND type IN (${types.map(() => "?").join(", ")})` : "";
    for (;;) {
      const batch = q.all(this.db, `SELECT * FROM events WHERE seq > ?${only} ORDER BY seq LIMIT 500`, last, ...(types ? [end, ...types] : [])).map(toEvent);
      if (batch.length === 0) {
        // Nothing of its types up to `end`: move its marker there so the next run starts there.
        if (types && end > last) q.run(this.db, "UPDATE subscribers SET last_seq = ? WHERE name = ?", end, name);
        break;
      }
      try {
        this.transaction(() => {
          handler(batch, this);
          q.run(this.db, "UPDATE subscribers SET last_seq = ? WHERE name = ?", batch[batch.length - 1].seq, name);
        }, { actor: `subscriber:${name}` });
      } catch (e) {
        // Leave the marker where it was; the subscriber retries after the next commit.
        console.error(`subscriber ${name} failed:`, e);
        break;
      }
      last = batch[batch.length - 1].seq;
    }
  }

  // ---------- generic row changes with undo information ----------

  /**
   * Insert a row. Inside a user action the inserted row is recorded in the event, so undoing an add can delete it
   * and a redo can put the same row back. `pk` names the key column when it isn't `id` (payee_aliases).
   */
  insertRow(table: string, row: Row, eventType: string, extra: Row = {}, opts: { pk?: string } = {}) {
    const pk = opts.pk ?? "id";
    const cols = Object.keys(row);
    q.run(this.db, `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => row[c]));
    // A key that isn't an id can be a piece of text from the user's data; it stays out of the event's entity_id.
    this.appendEvent(eventType, table, pk === "id" ? (row.id ?? null) : null, {
      ...extra,
      undo: { op: "insert", table, id: row[pk], ...(pk === "id" ? {} : { pk }), ...(this.currentAction ? { row } : {}) },
    });
    if (table === "transactions" && !row.deleted) this.offerAgain(row.payee_id, eventType);
  }

  /** A hidden payee that a live transaction gets is shown again. Undo puts back what was there, so it is left out. */
  private offerAgain(payeeId: unknown, eventType: string) {
    if (typeof payeeId !== "string" || eventType === "undo.applied" || this.checkedShown.has(payeeId)) return;
    if (this.inTx) this.checkedShown.add(payeeId);
    showPayee(this, payeeId);
  }

  /**
   * Update a row, recording the previous values so a batch can be undone.
   * For the tables in VERSIONED the version and updated_at are bumped (leave both out of the patch); when
   * expectedVersion is given, it's checked.
   */
  updateRow(table: string, id: string, patch: Row, eventType: string, opts: { expectedVersion?: number; extra?: Row; pk?: string } = {}) {
    const pk = opts.pk ?? "id";
    const cols = Object.keys(patch);
    const current = q.get(this.db, `SELECT * FROM ${table} WHERE ${pk} = ?`, id);
    if (!current) throw new CommandError(`${table} ${id} not found`, "not_found");
    if (opts.expectedVersion != null && current.version !== opts.expectedVersion) {
      throw new ConflictError(table === "transactions" ? this.getTransaction(id) : current);
    }
    const before: Row = {};
    for (const c of cols) before[c] = current[c];
    const versioned = VERSIONED.has(table);
    const sets = cols.map((c) => `${c} = ?`);
    if (versioned) sets.push("version = version + 1", "updated_at = ?");
    const params = cols.map((c) => patch[c]);
    if (versioned) params.push(this.now());
    q.run(this.db, `UPDATE ${table} SET ${sets.join(", ")} WHERE ${pk} = ?`, ...params, id);
    this.appendEvent(eventType, table, pk === "id" ? id : null, { ...(opts.extra ?? {}), after: patch, undo: { op: "update", table, id, ...(pk === "id" ? {} : { pk }), before } });
    // Given another payee, or brought back with the one it had. An update that names the same payee again (a bank's
    // fuller description) gives the row nothing new.
    if (table === "transactions" && !(patch.deleted ?? current.deleted)) {
      const payeeId = patch.payee_id ?? current.payee_id;
      if (current.deleted || payeeId !== current.payee_id) this.offerAgain(payeeId, eventType);
    }
    // Hidden again: a row later in this transaction has to be noticed.
    if (table === "payees" && patch.hidden_at) this.checkedShown.delete(id);
    return current;
  }

  deleteRow(table: string, id: string, eventType: string, opts: { extra?: Row; pk?: string } = {}) {
    const pk = opts.pk ?? "id";
    const current = q.get(this.db, `SELECT * FROM ${table} WHERE ${pk} = ?`, id);
    if (!current) return;
    q.run(this.db, `DELETE FROM ${table} WHERE ${pk} = ?`, id);
    this.appendEvent(eventType, table, pk === "id" ? id : null, { ...(opts.extra ?? {}), undo: { op: "delete", table, id, ...(pk === "id" ? {} : { pk }), row: table === "ai_providers" ? { ...current, api_key_enc: null } : current } });
  }

  // ---------- commands ----------

  /**
   * Run one command. Every event it writes carries the action id: the caller's, so several commands of one user
   * motion (pick a category and approve) share it, else a fresh one. `undoable` says whether the action holds a
   * change `undoAction` can reverse. Undoing an import stays its own command and is never part of this.
   */
  execute(cmd: Command, actor = "user", actionId?: string): { seq: number; result?: unknown; actionId: string; undoable: boolean } {
    const id = actionId ?? this.id();
    const grouped = cmd.type !== "undoBatch";
    const result = this.transaction(
      () => {
        const out = applyCommand(this, cmd);
        // A match the user made by hand follows what the command did to its order or row (retail-match.ts).
        if (handUnsettled(this.db)) matchRetail(this);
        return out;
      },
      { actor, actionId: grouped ? id : null },
    );
    return { seq: this.latestSeq(), result, actionId: id, undoable: grouped && hasReversible(this.db, id) };
  }

  /**
   * Bring the rows waiting for review up to date with today's rules, learned names and payee naming (after an
   * update, say). Same limits as after a new rule: guesses only, nothing the user set, nothing approved.
   */
  refreshWaiting(): number {
    return this.transaction(() => (this.rematchOrders(), reguessWaiting(this)), { actor: "system" });
  }

  /**
   * After the user picked categories: each payee's other rows waiting for review get a fresh guess, so the payee's
   * history (YNAB's 2-of-3 memory) reaches rows imported before it existed. Guesses only, like `refreshWaiting`.
   */
  reguessPayees(payeeIds: Iterable<string>): number {
    const ids = [...new Set(payeeIds)];
    if (!ids.length) return 0;
    return this.transaction(() => (this.rematchOrders(), ids.reduce((n, id) => n + reguessWaiting(this, { onlyPayeeId: id }), 0)), { actor: "system" });
  }

  /**
   * Redo the order suggestions that are waiting, so what was taught or changed since reaches them. Before any re-guess:
   * withdrawing a suggestion can bring back the guess it replaced.
   */
  private rematchOrders() {
    if (q.get(this.db, "SELECT 1 FROM retail_charges WHERE state = 'suggested' LIMIT 1")) matchRetail(this);
  }

  importBatch(opts: ImportOptions): ImportSummary {
    return runImport(this, opts);
  }

  /** What `importHistory` would do with another app's history, writing nothing (history-import.ts). */
  planHistory(input: HistoryInput): HistoryPlan {
    return planHistory(this, input);
  }

  importHistory(input: HistoryInput): HistoryResult {
    return importHistory(this, input);
  }

  /** Which account each name in an earlier history import of `origin` went to. */
  historyAccounts(origin: string): { accountId: string; name: string }[] {
    return historyAccounts(this.db, origin);
  }

  /** What `moveTransactions` would do, writing nothing: the same code, rolled back (move.ts). */
  previewMove(ids: string[], accountId: string | null): MovePreview {
    return this.transaction(() => previewMove(this, ids, accountId), { dryRun: true });
  }

  /** What `linkTransfers` would do for these rows. Read only. */
  planTransfers(ids: string[]) {
    return planTransfers(this.db, ids);
  }

  undoLastImport(): { batchId: string | null; reverted: number; kept: number } {
    const b = q.get(this.db, "SELECT id FROM import_batches WHERE undone = 0 AND finished_at IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1");
    if (!b) return { batchId: null, reverted: 0, kept: 0 };
    const r = this.execute({ type: "undoBatch", batchId: b.id }).result as { reverted: number; kept: number };
    return { batchId: b.id, ...r };
  }

  // ---------- accounts, payees, categories ----------

  /** Open accounts; `closed` brings the closed ones too. */
  listAccounts({ closed = false }: { closed?: boolean } = {}) {
    const accounts = q.all(
      this.db,
      `SELECT a.*,
        COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0), 0) AS balance,
        COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.cleared != 'uncleared'), 0) AS cleared_balance,
        COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.pending = 0), 0) AS posted_balance,
        (SELECT COUNT(*) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.approved = 0 AND a.on_budget = 1) AS unapproved,
        EXISTS (SELECT 1 FROM source_accounts s WHERE s.account_id = a.id) AS synced,
        (SELECT MAX(d.last_sync_at) FROM source_accounts s JOIN data_sources d ON d.id = s.data_source_id WHERE s.account_id = a.id) AS last_sync_at,
        EXISTS (SELECT 1 FROM source_accounts s JOIN data_sources d ON d.id = s.data_source_id WHERE s.account_id = a.id AND d.last_error IS NOT NULL) AS sync_failed,
        EXISTS (SELECT 1 FROM import_profiles p WHERE p.account_id = a.id) AS has_files,
        ${BANK_CHECK_COLUMNS}
       FROM accounts a ${closed ? "" : "WHERE a.closed = 0"} ORDER BY a.sort_order IS NULL, a.sort_order, a.name COLLATE NOCASE`,
    );
    const waiting = assistantCountByAccount(this.db);
    return accounts.map(({ matched_to_date, matched_total, matched_last, ...a }): Row => ({ ...a, bank_check: bankCheck({ ...a, matched_to_date, matched_total, matched_last }), suggestions: waiting.get(a.id as string) ?? 0 }));
  }

  /** Whether an account agrees with its bank, and if not, why it may not (see reconcile.ts). Read only. */
  reconcileReport(accountId: string) {
    return reconcileReport(this.db, accountId);
  }

  /** Whether an account's transactions add up to a statement's ending balance (see reconcile.ts). Read only. */
  statementCheck(accountId: string, date: string, balance: number, notCounted?: string[]) {
    return statementCheck(this.db, accountId, date, balance, notCounted);
  }

  /** Pairs in one account that may be one transaction twice (see duplicates.ts). Read only. */
  findDuplicates(query: DuplicateQuery) {
    return findDuplicates(this, query);
  }

  /** Closed accounts, for Settings, where they can be reopened. */
  listClosedAccounts() {
    return q.all(
      this.db,
      `SELECT a.id, a.name, a.type, a.version, a.closed_on, a.institution,
        COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0), 0) AS balance
       FROM accounts a WHERE a.closed = 1 ORDER BY a.name COLLATE NOCASE`,
    );
  }

  /**
   * One account for its details panel: every stored field, how it's kept up to date (bank connections, file imports)
   * and a few facts about its transactions.
   */
  accountDetail(id: string) {
    const account = this.getAccount(id);
    if (!account) return undefined;
    const connections = q.all(
      this.db,
      `SELECT d.id, d.name, d.kind, d.last_sync_at, d.last_error, s.external_name, s.institution
         FROM source_accounts s JOIN data_sources d ON d.id = s.data_source_id WHERE s.account_id = ? ORDER BY d.name`,
      id,
    );
    const files = q.all(this.db, "SELECT id, format, institution, last_import_at, last_through FROM import_profiles WHERE account_id = ? ORDER BY last_import_at DESC", id);
    const facts = q.get(
      this.db,
      `SELECT COUNT(*) AS transactions, MIN(date) AS first_date, MAX(date) AS last_date,
         COALESCE(SUM(amount), 0) AS balance
         FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0`,
      id,
    ) as Row;
    const balance = (q.get(this.db, "SELECT COALESCE(SUM(amount), 0) AS b FROM transactions WHERE account_id = ? AND deleted = 0", id) as Row).b as number;
    return { account, connections, files, transactions: facts.transactions as number, firstDate: facts.first_date ?? null, lastDate: facts.last_date ?? null, balance };
  }

  /** The envelopes over a window, To distribute and each card's payment envelope (budget.ts). Read only. */
  budgetView(opts: BudgetWindow) {
    return budgetView(this.db, opts, lineGoals);
  }

  envelopeDetail(categoryId: string, opts: BudgetWindow) {
    return envelopeDetail(this.db, categoryId, opts, lineGoals);
  }

  cardDetail(accountId: string, opts: BudgetWindow) {
    return cardDetail(this.db, accountId, opts);
  }

  /** An account's running balance over a period (see balances.ts). Read only. */
  balanceSeries(accountId: string, opts: { from: string; to: string; granularity?: BalanceGranularity }) {
    return accountBalanceSeries(this.db, accountId, opts);
  }

  /** Money in and out over a filtered set of transactions (see summary.ts). Read only. */
  summary(query: TransactionQuery, opts: { groupBy?: SummaryGroupBy; includeTransfers?: boolean } = {}) {
    return summarize(this.db, query, opts);
  }

  /** Money in and out for a report's settings (see report.ts). Read only. */
  moneyReport(settings: ReportSettings, opts: { today: string; before?: boolean; detail?: boolean }) {
    return moneyReport(this.db, settings, opts);
  }

  /** Money out against an earlier stretch, and why (see report-changes.ts). Read only. */
  whatChanged(settings: ReportSettings, opts: { today: string }) {
    return whatChanged(this.db, settings, opts);
  }

  getAccount(id: string) {
    return q.get(this.db, "SELECT * FROM accounts WHERE id = ?", id);
  }

  ensurePayee(name: string): string {
    const clean = name.trim();
    const existing = q.get(this.db, "SELECT id FROM payees WHERE name = ? COLLATE NOCASE", clean);
    if (existing) return existing.id;
    const id = this.id();
    this.insertRow("payees", { id, name: clean, created_at: this.now() }, "payee.created");
    return id;
  }

  /**
   * Every payee but gmoney's own: its row count, when it was last used, the bank descriptions learned for it and its
   * default category (`payeeDefault`, for the add row's guess). Hidden ones are listed, marked.
   */
  listPayees(): Payee[] {
    return payeeList(this.db);
  }

  getPayee(id: string): Payee | undefined {
    return payeeList(this.db, id)[0];
  }

  /** Pairs of payees that look like one, for the payees page (lookalike.ts). Read only. */
  listLookalikes(): LookalikePair[] {
    return listLookalikes(this.db);
  }

  /** Every source's category setting with the categories its rows carry (Settings → Files from your bank). */
  listImportCategories(): ImportCategorySetting[] {
    return listImportCategories(this.db);
  }

  listCategories() {
    return listCategoryTree(this.db);
  }

  // ---------- reads ----------

  getTransaction(id: string) {
    const t = q.get(this.db, TX_SELECT + " WHERE t.id = ?", id);
    if (!t) return undefined;
    return decorate(this, t);
  }

  /** The row, everything each source downloaded for it, and its history from the event log. Never reads credentials. */
  transactionDetail(id: string): TransactionDetail | undefined {
    const transaction = this.getTransaction(id);
    if (!transaction) return undefined;
    const merged = transaction.deleted ? q.get(this.db, "SELECT data FROM events WHERE entity_id = ? AND type = 'transaction.merged' ORDER BY seq DESC LIMIT 1", id) : undefined;
    const into = merged?.data ? (JSON.parse(merged.data).into as string | undefined) : undefined;
    const records: DetailRecord[] = q
      .all(
        this.db,
        "SELECT id, source, external_id, account_id, batch_id, date, amount, description, pending, gone, match_kind, match_score, first_seen_at, last_seen_at, raw FROM imported_records WHERE transaction_id = ? AND " + notUndone("imported_records") + " ORDER BY first_seen_at, rowid",
        id,
      )
      .map((r) => ({
        id: r.id,
        source: r.source,
        sourceLabel: sourceLabel(this, r.source, r.batch_id, r.account_id),
        externalId: r.external_id ?? null,
        date: r.date,
        amount: r.amount,
        description: r.description ?? null,
        pending: !!r.pending,
        gone: !!r.gone,
        matchKind: r.match_kind ?? null,
        matchScore: r.match_score ?? null,
        importedAt: r.first_seen_at,
        lastSeenAt: r.last_seen_at,
        raw: parseJson(r.raw),
      }));
    const { entries, cut } = buildHistory(this, id);
    return { transaction, mergedInto: into ?? null, records, history: entries, ...(cut ? { historyCut: true } : {}), order: transactionOrder(this.db, id), possibleOrder: transactionOrder(this.db, id, { possible: true }) };
  }

  listTransactions(filter: TransactionQuery & { limit?: number } = {}) {
    const w = transactionWhere(filter);
    const rows = q.all(this.db, `${TX_SELECT} ${w.sql} ${LIST_ORDER} LIMIT ?`, ...w.params, filter.limit ?? 500);
    return rows.map((r) => decorate(this, r));
  }

  /**
   * A page of the list in keyset order. `cursor` continues after the last row of the previous page; `through`
   * instead returns everything from the top down to and including that row (capped), to refresh a loaded window.
   */
  pageTransactions(query: TransactionQuery, page: { cursor?: string; limit?: number; through?: string } = {}): TransactionPage {
    const w = transactionWhere(query);
    const base = "FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id";
    const count = (extra = "") => {
      const sql = extra ? (w.sql ? `${w.sql} AND ${extra}` : `WHERE ${extra}`) : w.sql;
      return (q.get(this.db, `SELECT COUNT(*) AS n ${base} ${sql}`, ...w.params) as Row).n as number;
    };
    const total = count();
    const approvable = count(APPROVABLE);
    const order = listOrder(query);
    const bound = page.through ? order.bound(order.decode(page.through), true) : page.cursor ? order.bound(order.decode(page.cursor), false) : null;
    const limit = page.through ? THROUGH_MAX : Math.max(1, Math.min(page.limit ?? PAGE_DEFAULT, PAGE_MAX));
    // The ids of the page first, then only their rows in full.
    const found = q.all(this.db, `${order.select(w.sql, bound?.sql ?? "")} LIMIT ?`, ...w.params, ...(bound?.params ?? []), limit + 1);
    const more = found.length > limit;
    const kept = found.slice(0, limit);
    const byId = new Map(
      q.all(this.db, `${TX_SELECT} WHERE t.id IN (SELECT value FROM json_each(?))`, JSON.stringify(kept.map((r) => r.id))).map((r) => [r.id, r]),
    );
    const last = kept[kept.length - 1];
    const end = last ? order.encode(last as { date: unknown; created_at: unknown; id: unknown; value: unknown }) : null;
    return {
      rows: kept.map((r) => decorate(this, byId.get(r.id)!)),
      total,
      approvable,
      next: more ? end : null,
      end,
    };
  }

  /**
   * The options of one column's filter with how many rows each would show, within everything else in the query
   * (the column's own filter removed). A split row counts once under each of its categories.
   */
  transactionFacets(query: TransactionQuery, column: FacetColumn): FacetOption[] {
    const w = transactionWhere(query, column);
    const from = "FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id";
    const rows = (sql: string) => q.all(this.db, sql, ...w.params) as Row[];
    if (column === "account") {
      return rows(`SELECT t.account_id AS id, COUNT(*) AS n ${from} ${w.sql} GROUP BY t.account_id`).map((r) => ({ id: r.id as string, n: r.n as number }));
    }
    if (column === "payee") {
      const extra = w.sql ? `${w.sql} AND t.payee_id IS NOT NULL` : "WHERE t.payee_id IS NOT NULL";
      return rows(`SELECT t.payee_id AS id, p.name AS name, COUNT(*) AS n ${from} ${extra} GROUP BY t.payee_id ORDER BY n DESC, p.name LIMIT 2000`).map((r) => ({
        id: r.id as string,
        name: r.name as string,
        n: r.n as number,
      }));
    }
    // Starting balances match no category filter (Dec 2026), so they count under none.
    const and = (cond: string) => (w.sql ? `${w.sql} AND ${cond}` : `WHERE ${cond}`);
    const cats = q.all(
      this.db,
      `SELECT cat AS id, COUNT(DISTINCT tid) AS n FROM (
         SELECT t.id AS tid, t.category_id AS cat ${from} ${and(`t.is_starting_balance = 0 AND NOT ${TRACKING}`)}
         UNION ALL
         SELECT t.id AS tid, s.category_id AS cat ${from} JOIN splits s ON s.transaction_id = t.id ${and(`t.is_starting_balance = 0 AND NOT ${TRACKING}`)}
       ) WHERE cat IS NOT NULL GROUP BY cat`,
      ...w.params,
      ...w.params,
    );
    // A list behind a total picks parts its own way (approved only, one side), so each count is that list's own.
    const listed = (id: string) => {
      const list = transactionWhere({ ...query, categoryIds: [id], exactCategory: true });
      return (q.get(this.db, `SELECT COUNT(*) AS n ${from} ${list.sql}`, ...list.params) as Row).n as number;
    };
    const out: FacetOption[] = cats.map((r) => ({ id: r.id as string, n: query.counted ? listed(r.id as string) : (r.n as number) })).filter((o) => o.n > 0);
    const un = query.counted ? listed("uncategorized") : ((q.get(this.db, `SELECT COUNT(*) AS n ${from} ${and(UNCATEGORIZED)}`, ...w.params) as Row).n as number);
    if (un > 0) out.push({ id: "uncategorized", n: un });
    const transfers = q.all(
      this.db,
      `SELECT o.account_id AS id, COUNT(*) AS n ${from} JOIN transactions o ON o.id = t.transfer_peer_id ${and("t.is_starting_balance = 0")} GROUP BY o.account_id`,
      ...w.params,
    );
    for (const r of transfers) out.push({ id: "transfer:" + (r.id as string), n: r.n as number });
    return out;
  }

  /** Every row of a query except the listed ids, in list order, with what the bulk rules need and its current version. */
  resolveSelection(query: TransactionQuery, except: string[] = []): SelectionRow[] {
    const w = transactionWhere(query);
    const rows = q.all(
      this.db,
      `SELECT t.id, t.version, t.approved, t.changed_by_bank, t.date, t.amount, t.needs_review, t.is_starting_balance, t.transfer_peer_id, t.category_id, t.category_source,
         EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id) AS has_splits,
         (t.id IN (SELECT transaction_id FROM match_suggestions WHERE status = 'open')) AS in_suggestion,
         ${CHANGE_ID} AS change_id,
         (${TRACKING}) AS tracking
       FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id ${w.sql} ${LIST_ORDER} LIMIT ?`,
      ...w.params,
      RESOLVE_MAX + except.length + 1,
    );
    const skip = new Set(except);
    const out: SelectionRow[] = [];
    for (const r of rows) {
      if (skip.has(r.id)) continue;
      out.push({
        id: r.id,
        version: r.version,
        approved: !!r.approved,
        changed_by_bank: !!r.changed_by_bank,
        date_before_bank: beforeBankChange(this.db, r).date,
        needs_review: r.needs_review ?? null,
        is_starting_balance: !!r.is_starting_balance,
        transfer_peer_id: r.transfer_peer_id ?? null,
        category_id: r.category_id ?? null,
        category_source: r.category_source ?? null,
        has_splits: !!r.has_splits,
        in_suggestion: !!r.in_suggestion,
        change_id: r.change_id ?? null,
        tracking: !!r.tracking,
      });
    }
    if (out.length > RESOLVE_MAX) throw new CommandError("That's more than 20,000 transactions; narrow the search first");
    return out;
  }

  /** Rows that could be the other side of a transfer (transfer-search.ts). Read only. */
  transferCandidates(id: string, search: TransferSearch) {
    return transferCandidates(this.db, id, search);
  }

  /** What each way of guessing would pick for the row now (compare-guesses.ts). Read only. */
  compareGuesses(id: string): WayResult[] | undefined {
    return compareGuesses(this, id);
  }

  /** How many transactions each list holds, for the tabs and the sidebar's count. */
  transactionCounts(accountId?: string): { review: number; uncategorized: number } {
    const acct = accountId ? " AND t.account_id = ?" : "";
    const args = accountId ? [accountId] : [];
    const n = (cond: string) => (q.get(this.db, `SELECT COUNT(*) AS n FROM transactions t WHERE t.deleted = 0 AND ${cond}${acct}`, ...args) as Row).n as number;
    return { review: n(TO_REVIEW), uncategorized: n(UNCATEGORIZED) };
  }

  /** These rows as a model would be asked about them; deleted and unknown ids are left out. Read only. */
  modelRows(ids: string[]): ModelRow[] {
    return modelRows(this, ids);
  }

  /** Rows waiting for review with no category that a model could guess (rows-for-model.ts). Read only. */
  rowsForModel(opts: RowsForModel = {}): ModelRow[] {
    return rowsForModel(this, opts);
  }

  /** Why a fix can't be suggested, or null (fixes.ts). Writes nothing; not to be called inside a transaction. */
  fixRefusal(item: FixItem): ProposalResult | null {
    const planned = planFix(this, item);
    if ("code" in planned) return { status: "skipped", ...planned };
    const refused = refusalOf(this, planRow(planned.plan), (c) => applyCommand(this, c));
    return refused === null ? null : { status: "skipped", code: "refused", message: refused };
  }

  /** Why a set of category changes can't be suggested, or null. Writes nothing; not to be called inside a transaction. */
  categorySetRefusal(item: { changes: CategoryChange[] }): ProposalResult | null {
    const problems = categorySetProblems(this, item.changes, (c) => applyCommand(this, c));
    return problems.length ? { status: "skipped", code: "refused", message: "Nothing was suggested: some changes can't be made.", problems } : null;
  }

  /** The open set of category changes as it would go now, leaving some out (category-changes.ts). Writes nothing. */
  categoryChanges(leaveOut: number[] = []) {
    return categoryChanges(this, leaveOut, (c) => applyCommand(this, c));
  }

  /** What uses each category. */
  categoryUses() {
    return categoryUses(this.db, this.now().slice(0, 10));
  }

  /** The open fixes of an account and what applying them would do (fixes.ts). Writes nothing: it rolls back a dry run. */
  fixesFor(accountId: string | null, ids?: string[]) {
    return fixesFor(this, accountId, ids, (c) => applyCommand(this, c));
  }

  /** What assistants suggested, for the one screen that applies it (assistant-suggestions.ts). Writes nothing. */
  assistantSuggestions(accountId?: string) {
    return assistantSuggestions(this, accountId);
  }

  /** What applying the suggestions would come to, leaving some out. Writes nothing: it rolls back a dry run. */
  suggestionsOutcome(opts: SuggestionsChoice) {
    return suggestionsOutcome(this, opts, (c) => applyCommand(this, c));
  }

  /** Assistant proposals (proposals.ts), newest first; `status` defaults to open. Read only. */
  listProposals(opts: { status?: string; limit?: number; inReview?: boolean } = {}): ProposalView[] {
    return listProposals(this, opts);
  }

  /**
   * How much is waiting, by kind, without building any of the lists: the first screen and every refresh after a
   * change ask for this, so it stays a handful of counts (reviewQueue decorates every row it returns).
   */
  reviewCounts() {
    const n = (sql: string) => (q.get(this.db, sql) as Row).n as number;
    const open = (kind: string) =>
      n(`SELECT COUNT(*) AS n FROM match_suggestions s
           JOIN transactions a ON a.id = s.transaction_id AND a.deleted = 0
           JOIN transactions b ON b.id = s.other_transaction_id AND b.deleted = 0
          WHERE s.status = 'open'${kind ? ` AND s.kind = '${kind}'` : ""}`);
    return {
      suggestions: open(""),
      transfersToConfirm: open("transfer"),
      possibleDuplicates: open("duplicate"),
      awaitingTransfers: n(`SELECT COUNT(*) AS n FROM transactions t WHERE t.deleted = 0 AND ${STILL_WAITING}`),
      changedByBank: n("SELECT COUNT(*) AS n FROM transactions t WHERE t.deleted = 0 AND t.changed_by_bank = 1"),
      needsReview: n("SELECT COUNT(*) AS n FROM transactions t WHERE t.deleted = 0 AND t.needs_review IS NOT NULL"),
      unapproved: n(`SELECT COUNT(*) AS n FROM transactions t WHERE t.deleted = 0 AND t.approved = 0 AND NOT ${TRACKING}`),
      proposals: n(`SELECT COUNT(*) AS n FROM proposals WHERE status = 'open' AND kind NOT IN ('payee_merge', 'categories') AND ${NOT_FIX_SQL} AND ${ANSWERABLE} AND (kind != 'change' OR EXISTS (SELECT 1 FROM transactions x, proposals p WHERE p.id = proposals.id AND x.id = p.transaction_id AND ${CHANGE_LIVE}))`),
      categoryChanges: parseSetParts(openCategorySet(this.db)?.parts).steps.length,
      assistant: assistantCount(this.db),
      toReview: this.transactionCounts().review,
    };
  }

  /**
   * Everything waiting for the user. `rows: false` leaves out the three row lists (awaiting transfers, changed by the
   * bank, needs review), which the Transactions screen shows from its own list query and can run to thousands.
   */
  reviewQueue(opts: { rows?: boolean } = {}) {
    const withRows = opts.rows !== false;
    const suggestions = q
      .all(this.db, "SELECT * FROM match_suggestions WHERE status = 'open' ORDER BY created_at")
      .map((s) => ({
        ...(s as { id: string; kind: "duplicate" | "transfer"; transaction_id: string; other_transaction_id: string; score: number; status: string; created_at: string }),
        reasons: (s.reasons ? JSON.parse(s.reasons) : []) as string[],
        transaction: this.getTransaction(s.transaction_id),
        other: this.getTransaction(s.other_transaction_id),
      }))
      .filter((s) => s.transaction && s.other && !s.transaction.deleted && !s.other.deleted);
    const pick = (where: string) =>
      withRows ? q.all(this.db, `${TX_SELECT} WHERE t.deleted = 0 AND ${where} ORDER BY t.date DESC`).map((r) => decorate(this, r)) : [];
    return {
      suggestions,
      awaitingTransfers: pick(STILL_WAITING),
      changedByBank: pick("t.changed_by_bank = 1"),
      needsReview: pick("t.needs_review IS NOT NULL"),
      unapproved: (q.get(this.db, `SELECT COUNT(*) AS n FROM transactions t WHERE t.deleted = 0 AND t.approved = 0 AND NOT ${TRACKING}`) as Row).n as number,
      // Fixes wait on the Suggestions screen, not in To review.
      proposals: this.listProposals({ limit: PROPOSAL_LIMITS.openPerHousehold + PROPOSAL_LIMITS.openPerFeature, inReview: true }),
    };
  }

  listBatches(limit = 20) {
    return q.all(this.db, "SELECT * FROM import_batches ORDER BY started_at DESC, rowid DESC LIMIT ?", limit).map((b) => ({
      ...(b as { id: string; source: string; started_at: string; finished_at: string | null; undone: number }),
      summary: b.summary ? JSON.parse(b.summary) : null,
    }));
  }

  // ---------- data sources ----------

  createDataSource(kind: string, name: string, credentials: string | null): string {
    const id = this.id();
    this.transaction(() => {
      this.insertRow("data_sources", { id, kind, name, credentials, created_at: this.now() }, "source.created", { kind, name });
    });
    return id;
  }

  listDataSources() {
    return q.all(
      this.db,
      `SELECT d.id, d.kind, d.name, d.last_sync_at, d.last_error, d.created_at,
              (SELECT COUNT(*) FROM source_accounts s WHERE s.data_source_id = d.id) AS account_count
         FROM data_sources d ORDER BY d.created_at`,
    );
  }

  getDataSource(id: string): Row | undefined {
    return q.get(this.db, "SELECT * FROM data_sources WHERE id = ?", id);
  }

  /**
   * A sync that brought data: `last_sync_at` moves on. `error` is what the source said was wrong all the same (one bank's
   * login, say). `incomplete`: the range it asked for wasn't read in full. syncDate lets replays record the simulated day;
   * otherwise the current time is stored.
   */
  recordSyncResult(id: string, error: string | null, syncDate?: string, incomplete = false) {
    this.transaction(() => {
      q.run(this.db, "UPDATE data_sources SET last_sync_at = ?, last_error = ? WHERE id = ?", syncDate ?? this.now(), error, id);
      this.appendEvent("source.synced", "data_sources", id, error || incomplete ? { ...(error ? { error } : {}), ...(incomplete ? { incomplete } : {}) } : null);
    }, { actor: "sync" });
  }

  /** A sync that brought nothing. `last_sync_at` stays, so the next one reads from the last day that did. */
  recordSyncFailure(id: string, error: string) {
    this.transaction(() => {
      q.run(this.db, "UPDATE data_sources SET last_error = ? WHERE id = ?", error, id);
      this.appendEvent("source.sync_failed", "data_sources", id, { error });
    }, { actor: "sync" });
  }

  /** Whether the source's last sync brought everything it asked for, so the next one can read on from it. */
  lastSyncComplete(id: string): boolean {
    const e = q.get(this.db, "SELECT type, data FROM events WHERE entity_id = ? AND type IN ('source.synced', 'source.sync_failed') ORDER BY seq DESC LIMIT 1", id);
    return e?.type === "source.synced" && !(e.data && JSON.parse(e.data as string).incomplete);
  }

  /** See `lastReportedBalance` in bank-balances.ts. */
  lastReportedBalance(source: string, accountId: string) {
    return lastReportedBalance(this.db, source, accountId);
  }

  /** Map a source's account to a ledger account, creating the ledger account the first time it is seen. */
  ensureSourceAccount(dataSourceId: string, ext: { id: string; name: string; institution?: string; type?: string }): string {
    const link = q.get(this.db, "SELECT account_id FROM source_accounts WHERE data_source_id = ? AND external_account_id = ?", dataSourceId, ext.id);
    if (link) return link.account_id;
    const accountId = this.id();
    this.transaction(() => {
      const last4 = (ext.name.match(/(\d{4})\D*$/) ?? [])[1] ?? null;
      const type = ext.type ?? guessAccountType(ext.name);
      this.insertRow(
        "accounts",
        {
          id: accountId,
          // "Summit Rewards Visa" already says Summit; "Everyday Checking" gets "(Northwind Bank)".
          name: !ext.institution || ext.name.toLowerCase().includes(ext.institution.split(" ")[0].toLowerCase()) ? ext.name : `${ext.name} (${ext.institution})`,
          type,
          on_budget: onBudgetByDefault(type) ? 1 : 0,
          ...cardJoin(this, null, { type, onBudget: onBudgetByDefault(type) }),
          last4,
          institution: ext.institution ?? null,
          created_at: this.now(),
          updated_at: this.now(),
        },
        "account.created",
      );
      this.insertRow(
        "source_accounts",
        { data_source_id: dataSourceId, external_account_id: ext.id, account_id: accountId, external_name: ext.name, institution: ext.institution ?? null },
        "source_account.linked",
      );
    }, { actor: "sync" });
    return accountId;
  }
}

export type TransactionDetail = TransactionDetailData<TransactionView> & { order: TransactionOrder | null; /** An order offered to attach, not a match (`state: "candidate"`) */ possibleOrder: TransactionOrder | null };

function parseJson(s: unknown): unknown | null {
  if (typeof s !== "string") return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Waiting for its other side, and not one gmoney counts as older than history (transfer-wait.ts). */
const STILL_WAITING = `t.transfer_state IN ${WAITING_SQL} AND NOT ${BEFORE_HISTORY}`;

export const TX_SELECT = `SELECT t.*, p.name AS payee, c.name AS category, a.name AS account,
    (a.on_budget = 0) AS tracking, ${TO_REVIEW} AS to_review, ${BEFORE_HISTORY} AS before_history, ${CHANGE_ID} AS change_id
  FROM transactions t
  LEFT JOIN payees p ON p.id = t.payee_id
  LEFT JOIN categories c ON c.id = t.category_id
  JOIN accounts a ON a.id = t.account_id`;

/** A transaction as apps see it: the stored row plus splits, records and booleans. */
export type TransactionView = Row & {
  id: string;
  account_id: string;
  account: string;
  date: string;
  amount: number;
  version: number;
  payee: string | null;
  category: string | null;
  pending: boolean;
  approved: boolean;
  /** In a tracking-only account: any category stored on the row is left out by whoever shows it. */
  tracking: boolean;
  /** In the To review list (txquery.ts, TO_REVIEW). */
  to_review: boolean;
  /** An assistant's suggested change waiting on it, which approving with `changeId` takes. */
  change_id: string | null;
  transfer_like: boolean;
  changed_by_bank: boolean;
  date_before_bank: string | null;
  user_touched: boolean;
  /** The user typed this row's payee (a rename), so gmoney's naming leaves it alone. */
  payee_by_user: boolean;
  manual: boolean;
  /** Typed in by hand and no bank record yet: the user owns its date and amount. */
  hand_entered: boolean;
  deleted: boolean;
  bank_conflict: Record<string, unknown> | null;
  splits: Row[];
  transfer_account: string | null;
  records: Row[];
  /** category_source "imported": the source's name and its own category, for the mark's tooltip */
  category_hint: { label: string; text: string } | null;
  /** A store order matched to this row: what was bought, and whether the match still waits for the user. */
  store_order: { suggested: boolean; items: string[] } | null;
  /** A store order is offered for this row, to attach or turn down. */
  possible_order: boolean;
};

function decorate(ledger: Ledger, t: Row): TransactionView {
  const splits = q.all(ledger.db, "SELECT s.*, c.name AS category FROM splits s LEFT JOIN categories c ON c.id = s.category_id WHERE s.transaction_id = ?", t.id);
  const peer = t.transfer_peer_id ? q.get(ledger.db, "SELECT t.id, a.name AS account FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?", t.transfer_peer_id) : null;
  const records = q.all(ledger.db, "SELECT id, source, external_id, match_kind, match_score, pending, gone FROM imported_records WHERE transaction_id = ? AND " + notUndone("imported_records"), t.id);
  // A guess from the source's own category says where it came from, for the mark's tooltip.
  const hint = t.category_source === "imported" ? importedHint(ledger.db, t.id) : null;
  const hintLabel = hint ? importLabel(ledger.db, hint.key) : null;
  const { before_history, ...row } = t;
  return {
    ...(row as TransactionView),
    transfer_state: before_history ? "before_history" : t.transfer_state,
    pending: !!t.pending,
    approved: !!t.approved,
    transfer_like: !!t.transfer_like,
    changed_by_bank: !!t.changed_by_bank,
    date_before_bank: beforeBankChange(ledger.db, t).date,
    user_touched: !!t.user_touched,
    payee_by_user: payeeSetByUser(ledger, t.id),
    manual: !!t.manual,
    hand_entered: !!t.manual && records.every((r) => isHistorySource(r.source as string)),
    deleted: !!t.deleted,
    tracking: !!t.tracking,
    to_review: !!t.to_review,
    change_id: t.change_id ?? null,
    bank_conflict: t.bank_conflict ? JSON.parse(t.bank_conflict) : null,
    splits,
    transfer_account: peer?.account ?? null,
    records,
    category_hint: hint && hintLabel ? { label: hintLabel, text: hint.text } : null,
    store_order: rowOrder(ledger.db, t.id),
    possible_order: hasPossibleOrder(ledger.db, t.id),
  };
}

function toEvent(r: Row): LedgerEvent {
  return {
    seq: r.seq,
    ts: r.ts,
    type: r.type,
    entity: r.entity,
    entityId: r.entity_id,
    batchId: r.batch_id,
    actionId: r.action_id ?? null,
    actor: r.actor,
    data: r.data ? JSON.parse(r.data) : null,
  };
}

// Whole words only, first hit wins. Loans and investments come before savings ("Retirement Savings Plan"); a name
// that says nothing is checking, which the user can correct in Account details.
const TYPE_WORDS: [string, RegExp][] = [
  ["loan", /\b(loans?|mortgage|heloc)\b/i],
  ["investment", /\b(brokerage|invest(ing|ments?)?|ira|roth|401 ?\(?k\)?|403 ?\(?b\)?|457( ?\(?b\)?)?|529|retirement|pension|annuity|espp)(?![a-z0-9])/i],
  ["savings", /\b(sav|saver|savings?)\b/i],
  ["credit", /\b(credit|cards?|visa|mastercard|amex|sapphire|freedom|discover)\b/i],
];

function guessAccountType(name: string): string {
  return TYPE_WORDS.find(([, words]) => words.test(name))?.[0] ?? "checking";
}

function seedCategories(ledger: Ledger) {
  const has = q.get(ledger.db, "SELECT 1 FROM categories LIMIT 1");
  if (has) return;
  const scheme = categoryScheme(ENVELOPE_STARTER)!;
  const insert = (parent: string | null, name: string, sort: number, role: string | null = null) => {
    const id = ledger.id();
    const now = ledger.now();
    q.run(ledger.db, "INSERT INTO categories (id, parent_id, name, sort, hidden, role, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)", id, parent, name, sort, role, now, now);
    return id;
  };
  const walk = (nodes: SchemeNode[], parent: string | null) => nodes.forEach((n, i) => walk(n.children ?? [], insert(parent, n.name, i, n.role ?? null)));
  ledger.transaction(() => walk(scheme.tree, null), { actor: "system" });
}

/**
 * Durable subscriber: when the user confirms a transfer, remember which payee pattern pairs which
 * accounts, then link any open suggestions that match what was just learned.
 */
function learnTransferPatterns(events: LedgerEvent[], ledger: Ledger) {
  let learned = false;
  for (const e of events) {
    // A link an import's undo puts back is not the person confirming it.
    if (e.type !== "transfer.linked" || !isPersonActor(e.actor) || e.data?.restored) continue;
    learned = true;
    const { a, b } = e.data ?? {};
    for (const [x, y] of [[a, b], [b, a]]) {
      const t = q.get(ledger.db, "SELECT account_id, bank_description FROM transactions WHERE id = ?", x);
      const o = q.get(ledger.db, "SELECT account_id FROM transactions WHERE id = ?", y);
      if (!t || !o || !t.bank_description) continue;
      q.run(
        ledger.db,
        `INSERT INTO transfer_patterns (account_id, payee_key, other_account_id, count) VALUES (?, ?, ?, 1)
         ON CONFLICT(account_id, payee_key, other_account_id) DO UPDATE SET count = count + 1`,
        t.account_id,
        descriptionKey(t.bank_description),
        o.account_id,
      );
    }
  }
  if (!learned) return;
  const known = (txId: string, otherId: string) => {
    const t = q.get(ledger.db, "SELECT account_id, bank_description FROM transactions WHERE id = ?", txId);
    const o = q.get(ledger.db, "SELECT account_id FROM transactions WHERE id = ?", otherId);
    return !!t && !!o && !!q.get(ledger.db, "SELECT 1 FROM transfer_patterns WHERE account_id = ? AND payee_key = ? AND other_account_id = ?", t.account_id, descriptionKey(t.bank_description ?? ""), o.account_id);
  };
  for (const s of q.all(ledger.db, "SELECT * FROM match_suggestions WHERE kind = 'transfer' AND status = 'open'")) {
    if (!known(s.transaction_id, s.other_transaction_id) && !known(s.other_transaction_id, s.transaction_id)) continue;
    const a = q.get(ledger.db, "SELECT id, amount, transfer_peer_id, deleted, approved, category_id, category_source FROM transactions WHERE id = ?", s.transaction_id);
    const b = q.get(ledger.db, "SELECT id, amount, transfer_peer_id, deleted, approved, category_id, category_source FROM transactions WHERE id = ?", s.other_transaction_id);
    if (!a || !b || a.deleted || b.deleted || a.transfer_peer_id || b.transfer_peer_id || a.amount !== -b.amount || !mayAutoLink(ledger.db, a, b)) continue;
    ledger.updateRow("match_suggestions", s.id, { status: "accepted" }, "suggestion.auto_accepted", { extra: { reason: "learned pattern" } });
    linkTransfer(ledger, s.transaction_id, s.other_transaction_id);
  }
}
