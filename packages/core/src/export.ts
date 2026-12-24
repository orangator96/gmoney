// Downloads of one household (docs/specs/2026-12-22-backups-and-downloads, Phase B): CSV, JSON and the gmoney file, and
// the cleaning a database file gets on its way out or in. The CSV and JSON readers are synchronous generators that page
// through rows: running one to its end without awaiting reads the household at one moment.
import { bankBalances } from "./bank-balances.ts";
import { closeSync, openSync, readSync } from "node:fs";
import { categoryPaths, listCategories } from "./categories.ts";
import { copyDatabase, openDbRaw, q, type Db, type Row } from "./db.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS } from "./migrations.ts";
import { TRACKING, transactionWhere } from "./txquery.ts";
import type { TransactionQuery } from "./types.ts";

const PAGE = 500;

/**
 * Every row the query matches, newest first as the list shows them, with its split parts, a page at a time. A row in a
 * tracking-only account comes without its category and splits, as the screens show it.
 */
function* exportRows(db: Db, query: TransactionQuery): Generator<{ t: Row; splits: Row[] }[]> {
  const w = transactionWhere(query);
  let after: unknown[] | undefined;
  for (;;) {
    const where = after ? `${w.sql ? `${w.sql} AND` : "WHERE"} (t.date, t.created_at, t.id) < (?, ?, ?)` : w.sql;
    const rows = q.all(
      db,
      `SELECT t.*, p.name AS payee, a.name AS account, ${TRACKING} AS tracking,
         (SELECT b.name FROM transactions o JOIN accounts b ON b.id = o.account_id WHERE o.id = t.transfer_peer_id) AS transfer_account,
         (SELECT o.account_id FROM transactions o WHERE o.id = t.transfer_peer_id) AS transfer_account_id
       FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id JOIN accounts a ON a.id = t.account_id
       ${where} ORDER BY t.date DESC, t.created_at DESC, t.id DESC LIMIT ${PAGE}`,
      ...w.params,
      ...(after ?? []),
    );
    if (!rows.length) return;
    const splits = new Map<string, Row[]>();
    for (const s of q.all(db, `SELECT * FROM splits WHERE transaction_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`, JSON.stringify(rows.map((r) => r.id)))) {
      const list = splits.get(s.transaction_id as string);
      if (list) list.push(s);
      else splits.set(s.transaction_id as string, [s]);
    }
    yield rows.map((t) => ({ t, splits: t.tracking ? [] : (splits.get(t.id as string) ?? []) }));
    if (rows.length < PAGE) return;
    const last = rows[rows.length - 1]!;
    after = [last.date, last.created_at, last.id];
  }
}

// ---------- CSV ----------

export const CSV_COLUMNS = ["Date", "Account", "Payee", "Category", "Memo", "Amount", "Status", "Approved", "Transfer account", "Bank description", "Transaction ID"];

/** Signed dollars from whole cents, as text: no floating point on the way. */
function dollars(cents: number): string {
  const digits = String(Math.abs(cents)).padStart(3, "0");
  return `${cents < 0 ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

const quoted = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
/** Text a stranger could have written (a bank description, say) must not run as a formula in a spreadsheet. */
const textCell = (value: unknown) => {
  const s = value == null ? "" : String(value);
  return quoted(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
};

const STATUS: Record<string, string> = { uncleared: "Uncleared", cleared: "Cleared", reconciled: "Reconciled" };

/**
 * One line per transaction, or per split part, with a byte order mark so Excel reads accents. A split that no longer
 * adds up to its transaction gets one more line with the difference and no category, so totals stay right.
 */
export function* csvExport(db: Db, query: TransactionQuery = {}): Generator<string> {
  const paths = categoryPaths(db);
  yield "\uFEFF" + CSV_COLUMNS.join(",") + "\r\n";
  for (const page of exportRows(db, query)) {
    let out = "";
    for (const { t, splits } of page) {
      const line = (category: unknown, memo: unknown, cents: number) =>
        [
          textCell(t.date),
          textCell(t.account),
          textCell(t.payee),
          textCell(category),
          textCell(memo),
          dollars(cents),
          t.pending ? "Pending" : (STATUS[t.cleared as string] ?? textCell(t.cleared)),
          t.approved ? "Yes" : "No",
          textCell(t.transfer_account),
          textCell(t.bank_description),
          textCell(t.id),
        ].join(",") + "\r\n";
      const path = (id: unknown) => (id && !t.tracking ? paths.get(id as string) : "");
      if (!splits.length) out += line(path(t.category_id), t.memo, t.amount as number);
      else {
        for (const s of splits) out += line(path(s.category_id), s.memo, s.amount as number);
        const rest = (t.amount as number) - splits.reduce((sum, s) => sum + (s.amount as number), 0);
        if (rest) out += line("", "", rest);
      }
    }
    yield out;
  }
}

// ---------- JSON ----------

export const JSON_VERSION = 1;

/** The documented JSON format (README, "Download your data"): amounts in cents, ids kept, splits inside their transaction. */
export function* jsonExport(db: Db, opts: { household: string; exportedAt: string }): Generator<string> {
  const accounts = q.all(
    db,
    `SELECT a.*, COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0), 0) AS balance
       FROM accounts a ORDER BY a.sort_order IS NULL, a.sort_order, a.name COLLATE NOCASE`,
  );
  const head = {
    format: "gmoney",
    version: JSON_VERSION,
    exportedAt: opts.exportedAt,
    household: opts.household,
    accounts: accounts.map((a) => ({
      id: a.id, name: a.name, type: a.type, subtype: a.subtype, onBudget: !!a.on_budget, closed: !!a.closed, last4: a.last4, currency: a.currency,
      institution: a.institution, notes: a.notes, openedOn: a.opened_on, closedOn: a.closed_on, creditLimit: a.credit_limit,
      interestRate: a.interest_rate, paymentDueDay: a.payment_due_day, budgetJoinedAt: a.budget_joined_at, budgetJoinedDate: a.budget_joined_date, bankBalance: a.bank_balance, bankBalanceDate: a.bank_balance_date, balance: a.balance,
    })),
    // Every balance the bank reported, one for each day.
    bankBalances: accounts.flatMap((a) => bankBalances(db, a.id as string).map((b) => ({ accountId: a.id, date: b.date, balance: b.balance }))),
    categories: listCategories(db).map((c) => ({ id: c.id, parentId: c.parent_id, name: c.name, hidden: !!c.hidden, role: c.role })),
    payees: q.all(db, "SELECT id, name, hidden_at AS hiddenAt FROM payees ORDER BY name COLLATE NOCASE, id"),
    rules: q.all(db, "SELECT * FROM rules ORDER BY priority, created_at, id").map((r) => ({
      id: r.id, matchType: r.match_type, pattern: r.pattern, payee: r.set_payee, categoryId: r.set_category_id, priority: r.priority,
    })),
    // Budgeting: what was set, and every move of money between envelopes. An end with neither id is To distribute.
    budget: q.all(db, "SELECT style, start_date AS startDate, started_at AS startedAt FROM budget")[0] ?? null,
    categoryBudgets: q.all(db, "SELECT * FROM category_budgets ORDER BY category_id").map((r) => ({
      categoryId: r.category_id, split: !!r.split, usedFrom: r.used_from, levelSince: r.level_since,
      goal: r.goal_kind
        ? { kind: r.goal_kind, amount: r.goal_amount, n: r.goal_n, unit: r.goal_unit, month: r.goal_month, after: r.goal_after, since: r.goal_since, doneOn: r.goal_done_on }
        : null,
      auto: r.auto ? { nextOn: r.auto_next_on, payday: r.auto_payday, owed: r.auto_owed } : null,
    })),
    envelopeMoves: q.all(db, "SELECT * FROM envelope_moves ORDER BY date, created_at, rowid").map((r) => ({
      id: r.id, date: r.date, amount: r.amount, kind: r.kind, createdAt: r.created_at,
      fromCategoryId: r.from_category_id, fromAccountId: r.from_account_id, toCategoryId: r.to_category_id, toAccountId: r.to_account_id,
    })),
  };
  yield JSON.stringify(head).slice(0, -1) + ',"transactions":[';
  let first = true;
  for (const page of exportRows(db, {})) {
    let out = "";
    for (const { t, splits } of page) {
      out +=
        (first ? "" : ",") +
        JSON.stringify({
          id: t.id, accountId: t.account_id, date: t.date, amount: t.amount, payeeId: t.payee_id,
          categoryId: t.tracking ? null : t.category_id, memo: t.memo, bankDescription: t.bank_description, pending: !!t.pending,
          approved: !!t.approved, cleared: t.cleared, budgetCounts: t.budget_counts === null ? null : !!t.budget_counts, transferId: t.transfer_peer_id, transferAccountId: t.transfer_account_id,
          startingBalance: !!t.is_starting_balance, manual: !!t.manual,
          splits: splits.map((s) => ({ categoryId: s.category_id, amount: s.amount, memo: s.memo })),
        });
      first = false;
    }
    yield out;
  }
  yield "]}\n";
}

// ---------- the gmoney file ----------

/** What holds a bank link, a model's address or key, or what was sent to a model. In an order foreign keys allow. */
const EMPTIED = ["ai_asked", "ai_eval_results", "ai_eval_runs", "ai_calls", "source_accounts", "data_sources", "ai_providers"];

/**
 * Takes out of a database everything that could reconnect a bank or reach a model, and turns every AI feature off. Then
 * rewrites the file (VACUUM), so nothing deleted stays in its free pages, and leaves it as one file with no -wal.
 */
function stripConnections(db: Db) {
  const has = (table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  db.exec("BEGIN");
  try {
    if (has("ai_features")) db.exec("UPDATE OR ABORT ai_features SET enabled = 0, provider_id = NULL, consent_provider_id = NULL, consent_manifest_version = NULL, consented_at = NULL");
    for (const table of EMPTIED) if (has(table)) db.exec(`DELETE FROM ${table}`);
    // Checked, not assumed: nothing may be left that connects or shares.
    const left = (sql: string) => (db.prepare(sql).get() as Row).n as number;
    for (const table of EMPTIED) if (has(table) && left(`SELECT COUNT(*) AS n FROM ${table}`)) throw new Error(`${table} couldn't be emptied`);
    if (has("ai_features") && left("SELECT COUNT(*) AS n FROM ai_features WHERE enabled != 0 OR provider_id IS NOT NULL")) throw new Error("AI features couldn't be turned off");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  db.exec("PRAGMA journal_mode = DELETE");
  db.exec("VACUUM");
}

/**
 * Writes the gmoney file: a copy of a household's database that is safe to hand over. `to` holds secrets until this
 * returns, so it belongs in a folder only the server reads.
 */
export async function writeGmoneyFile(from: string, to: string): Promise<void> {
  await copyDatabase(from, to);
  const db = openDbRaw(to);
  try {
    stripConnections(db);
  } finally {
    db.close();
  }
}

export const SQLITE_HEADER = "SQLite format 3\u0000";

export function isDatabaseFile(path: string): boolean {
  const head = Buffer.alloc(16);
  const fd = openSync(path, "r");
  try {
    readSync(fd, head, 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  return head.toString("latin1") === SQLITE_HEADER;
}

/**
 * Refuses a database whose tables and indexes aren't written exactly as its own recorded migrations write them. Anything
 * else can turn the stripping into nothing (a constraint that silently drops the update, a row of sqlite_master under
 * another name), or break what the server reads from every household at once (ProviderStore.moveFromHouseholds). A file
 * from a newer version can't be checked whole, so only what is stripped must match then.
 */
function requireGmoneySchema(db: Db) {
  const applied = new Set((db.prepare("SELECT version FROM schema_migrations").all() as Row[]).map((r) => r.version as number));
  const newer = Math.max(0, ...applied) > MIGRATIONS[MIGRATIONS.length - 1]!.version;
  const schema = (d: Db) =>
    new Map((d.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master").all() as Row[]).map((r) => [`${r.type} ${r.name} on ${r.tbl_name}`, { table: String(r.tbl_name), sql: r.sql as string | null }]));
  const reference = openDbRaw(":memory:");
  try {
    migrate(reference, MIGRATIONS.filter((m) => applied.has(m.version)), { env: {} });
    const ours = schema(reference);
    const theirs = schema(db);
    const stripped = new Set([...EMPTIED, "ai_features"]);
    for (const [key, o] of ours) {
      if (newer && !stripped.has(o.table)) continue;
      if (theirs.get(key)?.sql !== o.sql) throw new Error(`its ${key} isn't gmoney's`);
    }
    for (const [key, t] of theirs) {
      if (ours.has(key)) continue;
      // SQLite ignores a name's case, so an extra index or table is judged by it that way too.
      if (!newer || stripped.has(t.table.toLowerCase())) throw new Error(`it has a ${key} that gmoney doesn't make`);
    }
  } finally {
    reference.close();
  }
}

/**
 * A database from outside may be anything: damaged, not gmoney's, or made to do harm. Refuses it (throwing) unless it
 * holds only tables and indexes, passes SQLite's check and has the schema its list of migrations makes; then strips it
 * like a download. Run before anything else reads the file.
 */
export function cleanOutsideDatabase(path: string): void {
  if (!isDatabaseFile(path)) throw new Error("not a database");
  const db = openDbRaw(path);
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    // gmoney has no triggers, views or virtual tables. SQLite runs whatever a schema row's SQL says, whatever its
    // `type` column claims, so it's the SQL that is checked, in the exact form SQLite writes it.
    for (const s of db.prepare("SELECT type, sql FROM sqlite_master").all() as Row[]) {
      const sql = s.sql as string | null;
      const ok = (s.type === "table" && /^CREATE TABLE [^]/.test(sql ?? "")) || (s.type === "index" && (sql === null || /^CREATE (UNIQUE )?INDEX [^]/.test(sql)));
      if (!ok) throw new Error("it holds something gmoney doesn't make");
    }
    const check = db.prepare("PRAGMA quick_check").all() as Row[];
    if (check.length !== 1 || Object.values(check[0]!)[0] !== "ok") throw new Error("it is damaged");
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) throw new Error("not a gmoney database");
    requireGmoneySchema(db);
    stripConnections(db);
  } finally {
    db.close();
  }
}
