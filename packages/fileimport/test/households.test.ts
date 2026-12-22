import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Households, HouseholdError, MIGRATIONS, MigrationGuardError, migrate, openDbRaw, q } from "@gmoney/core";
import { makeDebugBundle } from "../src/index.ts";

const fresh = () => new Households(mkdtempSync(join(tmpdir(), "households-")));
const count = (h: Households, id: string, table: string) => q.get(h.ledger(id).db, `SELECT COUNT(*) AS n FROM ${table}`)!.n as number;

function seeded() {
  const H = fresh();
  const L = H.ledger("home");
  const acct = L.execute({ type: "createAccount", name: "Checking", accountType: "checking" }) as any;
  const accountId = acct.id ?? acct.accountId ?? L.listAccounts()[0].id;
  L.execute({ type: "addTransaction", accountId, date: "2026-12-01", amount: -1234, payee: "Corner Store" });
  const ds = L.createDataSource("simplefin", "SimpleFIN Bridge", "encrypted-link");
  q.run(L.db, "INSERT INTO source_accounts (data_source_id, external_account_id, account_id) VALUES (?, ?, ?)", ds, "ACT-1", accountId);
  return { H, accountId };
}

describe("households", () => {
  it("starts with the existing ledger.db as Home, so nothing moves on upgrade", () => {
    const H = fresh();
    expect(H.list()).toMatchObject([{ id: "home", name: "Home", file: "ledger.db", autoSync: true }]);
    H.ledger("home");
    expect(existsSync(join(H.dataDir, "ledger.db"))).toBe(true);
    expect(new Households(H.dataDir).list()).toHaveLength(1);
  });

  it("clones without connections: same data, no bank links, no daily sync", () => {
    const { H } = seeded();
    const c = H.clone("home", "Sandbox");
    expect(c).toMatchObject({ name: "Sandbox", autoSync: false, origin: "clone:home" });
    expect(count(H, c.id, "transactions")).toBe(count(H, "home", "transactions"));
    expect(count(H, c.id, "data_sources")).toBe(0);
    expect(count(H, c.id, "source_accounts")).toBe(0);
    expect(count(H, "home", "data_sources")).toBe(1);
    // The two are independent from here on.
    const tx = H.ledger(c.id).listTransactions({}).find((t) => !t.is_starting_balance)!;
    H.ledger(c.id).execute({ type: "setMemo", id: tx.id, version: tx.version, memo: "only in the clone" });
    expect(H.ledger("home").listTransactions({}).some((t) => t.memo === "only in the clone")).toBe(false);
  });

  it("clones with connections when asked, still with daily sync off", () => {
    const { H } = seeded();
    const c = H.clone("home", "Sandbox", { includeConnections: true });
    expect(c.autoSync).toBe(false);
    expect(q.get(H.ledger(c.id).db, "SELECT credentials FROM data_sources")!.credentials).toBe("encrypted-link");
    expect(count(H, c.id, "source_accounts")).toBe(1);
  });

  it("opens a debug bundle as a household of its own", () => {
    const { H } = seeded();
    const h = H.openBundle(makeDebugBundle(H.ledger("home")).bytes, "Bug report");
    expect(h).toMatchObject({ origin: "bundle", autoSync: false });
    expect(count(H, h.id, "transactions")).toBe(count(H, "home", "transactions"));
    expect(H.ledger(h.id).listTransactions({}).some((t) => t.payee === "Corner Store")).toBe(false);
    expect(() => H.openBundle(new Uint8Array([1, 2, 3]), "Junk")).toThrow(HouseholdError);
    expect(H.list()).toHaveLength(2);
  });

  it("renames, refuses duplicate names, and removes by moving the file aside", () => {
    const { H } = seeded();
    const c = H.clone("home", "Sandbox");
    expect(() => H.update(c.id, { name: "home" })).toThrow(/already a household/);
    H.update(c.id, { name: "Test copy", autoSync: true });
    expect(new Households(H.dataDir).get(c.id)).toMatchObject({ name: "Test copy", autoSync: true });
    H.remove(c.id);
    expect(H.list().map((h) => h.id)).toEqual(["home"]);
    expect(readdirSync(join(H.dataDir, "households", "removed")).some((f) => f.startsWith(c.id))).toBe(true);
    expect(() => H.remove("home")).toThrow(/only household/);
  });

  it("GMONEY_HOUSEHOLD picks a household by name", () => {
    const { H } = seeded();
    const c = H.clone("home", "Sandbox");
    process.env.GMONEY_HOUSEHOLD = "sandbox";
    try {
      expect(H.defaultId()).toBe(c.id);
    } finally {
      delete process.env.GMONEY_HOUSEHOLD;
    }
  });
});

describe("households and the migration guard", () => {
  // Tests run from source (a dev build), and mise may set the override; make both explicit.
  const saved = process.env.GMONEY_ALLOW_DEV_MIGRATION;
  beforeEach(() => {
    delete process.env.GMONEY_ALLOW_DEV_MIGRATION;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.GMONEY_ALLOW_DEV_MIGRATION;
    else process.env.GMONEY_ALLOW_DEV_MIGRATION = saved;
  });
  const channel = (H: Households, id: string) => q.get(H.ledger(id).db, "SELECT channel FROM schema_migrations WHERE version = 1")!.channel;

  /** A household whose file was made by a release build with only the first migration. */
  function releaseHome() {
    const H = fresh();
    const db = openDbRaw(join(H.dataDir, "ledger.db"));
    migrate(db, MIGRATIONS.slice(0, 1), { env: {}, channel: "release" });
    db.close();
    return H;
  }

  it("open() reports the decision and changes nothing; accept() applies it and the data stays release data", () => {
    const H = releaseHome();
    expect(H.open("home")).toMatchObject({ issues: [{ kind: "unreleased" }] });
    expect(H.open("home")).toMatchObject({ issues: [{ kind: "unreleased" }] });
    expect(() => H.ledger("home")).toThrow(MigrationGuardError);
    expect(H.accept("home", ["unreleased"])).toHaveProperty("ledger");
    expect(H.open("home")).toHaveProperty("ledger");
    expect(channel(H, "home")).toBe("release");
  });

  it("clones are dev data, so a dev build opens them without asking", () => {
    const H = releaseHome();
    H.accept("home", ["unreleased"]);
    const c = H.clone("home", "Sandbox");
    expect(channel(H, c.id)).toBe("dev");
    expect(channel(H, "home")).toBe("release");
  });

  it("a debug bundle is dev data; one from a newer server shows the decision instead of being rejected", () => {
    const { H } = seeded();
    const b = H.openBundle(makeDebugBundle(H.ledger("home")).bytes, "Bundle");
    expect(channel(H, b.id)).toBe("dev");

    const newer = fresh();
    newer.ledger("home").db.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (9999, 'x')");
    const nb = H.openBundle(makeDebugBundle(newer.ledger("home")).bytes, "From newer");
    expect(H.open(nb.id)).toMatchObject({ issues: [{ kind: "newer" }] });
    expect(() => H.openBundle(new Uint8Array([1, 2, 3]), "Junk")).toThrow(HouseholdError);
  });

  /** Undo the newest migration in a file (as if made by an older build) and mark it release data. */
  function rewind(path: string) {
    const db = openDbRaw(path);
    db.exec("ALTER TABLE accounts DROP COLUMN sort_order; DELETE FROM schema_migrations WHERE version = 5; UPDATE schema_migrations SET channel = NULL WHERE version = 1;");
    db.close();
  }
  const hasSortOrder = (H: Households, id: string) => (H.ledger(id).db.prepare("PRAGMA table_info(accounts)").all() as any[]).some((c) => c.name === "sort_order");

  it("a clone with pending migrations migrates without asking", () => {
    const { H } = seeded();
    const c = H.clone("home", "Sandbox");
    H.ledger(c.id).db.close();
    rewind(join(H.dataDir, c.file));
    // Marked dev at clone time, then rewound: put the dev mark back as clone() left it.
    const db = openDbRaw(join(H.dataDir, c.file));
    db.exec("UPDATE schema_migrations SET channel = 'dev' WHERE version = 1");
    db.close();
    const H2 = new Households(H.dataDir);
    expect(H2.open(c.id)).toHaveProperty("ledger");
    expect(hasSortOrder(H2, c.id)).toBe(true);
  });

  it("a debug bundle with pending migrations migrates without asking", () => {
    const { H } = seeded();
    const file = join(H.dataDir, "old.db");
    H.ledger("home").db.exec(`VACUUM INTO '${file}'`);
    rewind(file);
    const b = H.openBundle(gzipSync(readFileSync(file)), "Old bundle");
    expect(H.open(b.id)).toHaveProperty("ledger");
    expect(hasSortOrder(H, b.id)).toBe(true);
  });

  it("rejects a valid SQLite file that isn't a gmoney database", () => {
    const { H } = seeded();
    const file = join(H.dataDir, "other.db");
    const db = openDbRaw(file);
    db.exec("CREATE TABLE foo (id INTEGER)");
    db.close();
    expect(() => H.openBundle(gzipSync(readFileSync(file)), "Other")).toThrow(HouseholdError);
    expect(H.list()).toHaveLength(1);
  });
});
