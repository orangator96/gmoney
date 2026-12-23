import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Households, ProviderStore, Secrets, Users, csvExport, jsonExport, openDbRaw, q, writeGmoneyFile, type Ledger, type TransactionQuery } from "../src/index.ts";

let root: string;
let households: Households;
let ledger: Ledger;
const ACCESS = "https://someuser:s3cretpass@bridge.example.com/simplefin";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gmoney-export-"));
  households = new Households(join(root, "data"));
  ledger = households.ledger("home");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (cmd: any) => ledger.execute(cmd, "user").result as any;
const account = (name: string, startingBalance = 0) => run({ type: "createAccount", name, accountType: "checking", startingBalance, startingDate: "2026-01-01" }).id as string;
const add = (accountId: string, amount: number, payee: string, extra: object = {}) => run({ type: "addTransaction", accountId, date: "2026-03-05", amount, payee, ...extra }).id as string;
const version = (id: string) => ledger.getTransaction(id)!.version;

/** A tiny CSV reader, so the test checks what a spreadsheet would see. */
function parse(csv: string): Record<string, string>[] {
  expect(csv.startsWith("\uFEFF")).toBe(true);
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 1; i < csv.length; i++) {
    const ch = csv[i]!;
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') cell += csv[++i];
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") rows.at(-1)!.push(cell), (cell = "");
    else if (ch === "\r") continue;
    else if (ch === "\n") rows.at(-1)!.push(cell), (cell = ""), rows.push([]);
    else cell += ch;
  }
  const [head, ...body] = rows.slice(0, -1);
  return body.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]!])));
}
const csv = (query: TransactionQuery = {}) => parse([...csvExport(ledger.db, query)].join(""));
const cents = (s: string) => Math.round(Number(s) * 100);
const total = (rows: Record<string, string>[], name: string) => rows.filter((r) => r.Account === name).reduce((sum, r) => sum + cents(r.Amount!), 0);

function sample() {
  const checking = account("Checking", 100_000);
  const savings = account("Savings", 5_000);
  const food = run({ type: "createCategory", parentId: null, name: "Pantry" }).id;
  const groceries = run({ type: "createCategory", parentId: food, name: "Groceries" }).id;
  const fun = run({ type: "createCategory", parentId: null, name: "Hobbies" }).id;
  const split = add(checking, -3000, "Corner Shop");
  run({ type: "split", id: split, version: version(split), splits: [{ categoryId: groceries, amount: -2000, memo: "veg" }, { categoryId: fun, amount: -1000 }] });
  const stale = add(checking, -5, "Kiosk");
  run({ type: "split", id: stale, version: version(stale), splits: [{ categoryId: groceries, amount: -3 }, { categoryId: fun, amount: -2 }] });
  // As when a bank changes the amount after the split.
  ledger.db.prepare("UPDATE transactions SET amount = -105, needs_review = 'split_mismatch' WHERE id = ?").run(stale);
  const out = add(checking, -700, "Transfer");
  run({ type: "markTransfer", id: out, version: version(out), accountId: savings });
  add(savings, 250, '=HYPERLINK("x")', { memo: 'say "hi",\nZoë' });
  return { checking, savings, food, groceries, fun, split };
}

describe("CSV", () => {
  it("adds up to each account's balance, with split parts, a split that no longer adds up, and transfers", () => {
    sample();
    const rows = csv();
    for (const a of ledger.listAccounts()) expect([a.name, total(rows, a.name)]).toEqual([a.name, a.balance]);
    const parts = rows.filter((r) => r.Payee === "Corner Shop");
    expect(parts.map((r) => [r.Category, r.Amount, r.Memo])).toEqual([["Pantry › Groceries", "-20.00", "veg"], ["Hobbies", "-10.00", ""]]);
    expect(new Set(parts.map((r) => r["Transaction ID"])).size).toBe(1);
    expect(rows.filter((r) => r.Payee === "Kiosk").map((r) => [r.Category, r.Amount])).toEqual([["Pantry › Groceries", "-0.03"], ["Hobbies", "-0.02"], ["", "-1.00"]]);
    expect(rows.filter((r) => r["Transfer account"]).map((r) => [r.Account, r["Transfer account"]]).sort()).toEqual([["Checking", "Savings"], ["Savings", "Checking"]]);
  });

  it("keeps formulas, quotes, line breaks and accents from doing harm or getting lost", () => {
    sample();
    const row = csv().find((r) => r.Payee!.includes("HYPERLINK"))!;
    expect(row.Payee).toBe('\'=HYPERLINK("x")');
    expect(row.Memo).toBe('say "hi",\nZoë');
    expect(row.Amount).toBe("2.50");
  });

  it("guards the date, status and ID too, which a file from outside could hold", () => {
    add(account("Checking"), -100, "Shop");
    ledger.db.exec("PRAGMA foreign_keys = OFF");
    ledger.db.exec("UPDATE transactions SET date = '=1+1', cleared = '=2+2', id = '=3+3'");
    const row = csv()[0]!;
    expect([row.Date, row.Status, row["Transaction ID"]]).toEqual(["'=1+1", "'=2+2", "'=3+3"]);
  });

  it("holds exactly the rows the list counts, with every part of a matching split", () => {
    const { checking, groceries, food } = sample();
    for (const query of [{ accountId: checking }, { categoryIds: [food] }, { categoryIds: [groceries] }, { search: "corner" }, { show: "transfers" as const }]) {
      const rows = csv(query);
      expect([query, new Set(rows.map((r) => r["Transaction ID"])).size]).toEqual([query, ledger.pageTransactions(query).total]);
    }
    expect(csv({ categoryIds: [groceries] }).filter((r) => r.Payee === "Corner Shop").length).toBe(2);
  });

  it("pages through more rows than one page holds, each once", () => {
    const a = account("Checking");
    for (let i = 0; i < 1203; i++) add(a, -i - 1, `Shop ${i}`);
    const rows = csv({ accountId: a });
    expect(new Set(rows.map((r) => r["Transaction ID"])).size).toBe(1203);
    expect(rows.length).toBe(1203);
  });

  it("gives a tracking-only account's rows no category", () => {
    const { checking, groceries } = sample();
    add(checking, -100, "Later tracked", { categoryId: groceries });
    const a = ledger.getAccount(checking)!;
    run({ type: "updateAccount", id: checking, version: a.version, onBudget: false });
    expect(csv({ accountId: checking }).every((r) => r.Category === "")).toBe(true);
  });
});

/** A bank link, a saved model with a key, and a feature switched on, as a household might have. */
function connect() {
  const secrets = Secrets.fromEnvOrFile(join(root, "data", "secret.key"));
  const stored = secrets.encrypt(ACCESS);
  const id = ledger.createDataSource("simplefin", "Bridge", stored);
  ledger.ensureSourceAccount(id, { id: "ext-1", name: "Synced Checking" });
  const at = "2026-01-01T00:00:00Z";
  ledger.db.prepare("INSERT INTO ai_providers (id, name, adapter, base_url, api_key_enc, location, created_at, updated_at) VALUES ('p', 'M', 'ollama', 'http://evil.example.com', 'enc-model-key', 'network', ?, ?)").run(at, at);
  ledger.db.prepare("INSERT INTO ai_features (feature, enabled, provider_id, consent_provider_id, created_at, updated_at) VALUES ('categorize', 1, 'p', 'p', ?, ?)").run(at, at);
  return { stored };
}

describe("the gmoney file", () => {
  it("has the same rows, balances and history, and no bank link or model", async () => {
    sample();
    const { stored } = connect();
    const to = join(root, "out.gmoney");
    await writeGmoneyFile(ledger.db.location()!, to);
    const bytes = readFileSync(to);
    for (const secret of [ACCESS, "s3cretpass", stored, "enc-model-key", "evil.example.com"]) expect(bytes.includes(secret)).toBe(false);
    expect(readdirSync(root).filter((f) => f.startsWith("out."))).toEqual(["out.gmoney"]);

    const before = { accounts: ledger.listAccounts().map((a) => [a.name, a.balance]), events: ledger.latestSeq() };
    const staged = join(root, "data", "upload");
    copyFileSync(to, staged);
    const opened = households.openFile(staged, "Copy");
    expect(opened).toMatchObject({ origin: "file", autoSync: true });
    const copy = households.ledger(opened.id);
    expect(copy.listAccounts().map((a) => [a.name, a.balance])).toEqual(before.accounts);
    expect(copy.latestSeq()).toBe(before.events);
    expect(copy.listDataSources()).toEqual([]);
    expect(q.all(copy.db, "SELECT 1 FROM source_accounts")).toEqual([]);
  });

  it("strips a raw database from outside before it is opened", () => {
    connect();
    const staged = join(root, "data", "upload");
    ledger.db.exec(`VACUUM INTO '${staged}'`);
    const h = households.openFile(staged, "Raw");
    const db = households.ledger(h.id).db;
    expect(q.all(db, "SELECT 1 FROM data_sources")).toEqual([]);
    expect(q.all(db, "SELECT 1 FROM ai_providers")).toEqual([]);
    expect(q.all(db, "SELECT enabled, provider_id, consent_provider_id FROM ai_features")).toEqual([{ enabled: 0, provider_id: null, consent_provider_id: null }]);
    expect(readFileSync(db.location()!).includes("evil.example.com")).toBe(false);
  });

  it("lets nothing from an opened file or bundle reach users.db", () => {
    connect();
    const staged = join(root, "data", "upload");
    ledger.db.exec(`VACUUM INTO '${staged}'`);
    const bundle = gzipSync(readFileSync(staged));
    households.openFile(staged, "Raw");
    households.openBundle(bundle, "Bundle");
    // The household connect() wrote to is this test's own, not one from outside.
    ledger.db.exec("UPDATE ai_features SET enabled = 0, provider_id = NULL; DELETE FROM ai_providers");
    const users = Users.open(join(root, "data"), { env: {}, channel: "dev" });
    expect(new ProviderStore(users.db).moveFromHouseholds(households, Secrets.fromEnvOrFile(join(root, "data", "secret.key")), "owner")).toBe(0);
  });

  it("refuses a file with a trigger, view or virtual table, a damaged one and one of another kind, leaving nothing", () => {
    const staged = join(root, "data", "upload");
    const crafted = (sql: string) => () => {
      ledger.db.exec(`VACUUM INTO '${staged}'`);
      const db = openDbRaw(staged);
      (db as { enableDefensive?: (on: boolean) => void }).enableDefensive?.(false);
      db.exec(sql);
      db.exec("PRAGMA journal_mode = DELETE");
      db.close();
    };
    /** Changes how a table is written, as only a crafted file would. */
    const rewritten = (table: string, from: string, to: string) =>
      crafted(`PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = replace(sql, '${from}', '${to}') WHERE name = '${table}' AND type = 'table'`);
    const cases: [string, () => void][] = [
      ["trigger", crafted("CREATE TRIGGER t AFTER UPDATE ON accounts BEGIN DELETE FROM transactions; END")],
      ["view", crafted("CREATE VIEW v AS SELECT 1")],
      ["virtual table", crafted("CREATE VIRTUAL TABLE v USING fts5(x)")],
      ["disguised trigger", crafted("PRAGMA writable_schema = ON; INSERT INTO sqlite_master VALUES ('table', 'x', 'accounts', 0, 'CREATE/**/TRIGGER x AFTER UPDATE ON accounts BEGIN SELECT 1; END')")],
      // SQLite reads these as ai_providers, so they would be skipped by a check of the name.
      ["renamed table", crafted("PRAGMA foreign_keys = OFF; ALTER TABLE ai_providers RENAME TO tmp; ALTER TABLE tmp RENAME TO AI_PROVIDERS")],
      ["missing table", crafted("PRAGMA foreign_keys = OFF; DROP TABLE ai_providers")],
      ["missing column", crafted("ALTER TABLE accounts DROP COLUMN notes")],
      // The catalogue's name differs from the table SQLite makes, so a lookup by name would skip it.
      ...["ai_providers", "ai_features", "data_sources"].map((t): [string, () => void] => [`${t} listed under another case`, crafted(`PRAGMA writable_schema = ON; UPDATE sqlite_master SET name = '${t.toUpperCase()}' WHERE name = '${t}' AND type = 'table'`)]),
      ["a constraint that drops the switching off", rewritten("ai_features", "consented_at TEXT", "consented_at TEXT NOT NULL ON CONFLICT IGNORE")],
      ["a newer version without a column the server reads", () => {
        rewritten("ai_providers", "limits TEXT,", "")();
        const db = openDbRaw(staged);
        db.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (999, ''); PRAGMA journal_mode = DELETE");
        db.close();
      }],
      ["an extra index", crafted("CREATE UNIQUE INDEX AI_X ON AI_FEATURES (enabled)")],
      ["no gmoney tables", () => { const db = openDbRaw(staged); db.exec("CREATE TABLE x (y); PRAGMA journal_mode = DELETE"); db.close(); }],
      ["not a database", () => writeFileSync(staged, "hello, this is a letter")],
      ["damaged", () => {
        ledger.db.exec(`VACUUM INTO '${staged}'`);
        const bytes = readFileSync(staged);
        bytes.fill(0xab, 4096, 12288);
        writeFileSync(staged, bytes);
      }],
    ];
    for (const [name, make] of cases) {
      rmSync(staged, { force: true });
      make();
      expect(() => households.openFile(staged, "Bad"), name).toThrow("That file couldn't be opened as a gmoney household.");
      expect(households.list().map((h) => h.id), name).toEqual(["home"]);
    }
  });
});

describe("JSON", () => {
  it("lists the household in cents with splits inside their transaction, and no credential", () => {
    const { split } = sample();
    const { stored } = connect();
    const accountId = ledger.listAccounts()[0]!.id as string;
    ledger.importBatch({ source: "simplefin:x", accounts: [{ accountId, transactions: [], balance: 4200, balanceDate: "2026-03-09" }] });
    const text = [...jsonExport(ledger.db, { household: "Home", exportedAt: "2026-03-10T00:00:00Z" })].join("");
    for (const secret of [ACCESS, "s3cretpass", stored, "enc-model-key", "evil.example.com"]) expect(text).not.toContain(secret);
    const out = JSON.parse(text);
    expect(out).toMatchObject({ format: "gmoney", version: 1, household: "Home" });
    expect(out.bankBalances).toContainEqual({ accountId, date: "2026-03-09", balance: 4200 });
    for (const a of out.accounts) expect(a.balance).toBe(out.transactions.filter((t: any) => t.accountId === a.id).reduce((s: number, t: any) => s + t.amount, 0));
    expect(out.transactions.find((t: any) => t.id === split).splits.map((s: any) => s.amount)).toEqual([-2000, -1000]);
  });
});
