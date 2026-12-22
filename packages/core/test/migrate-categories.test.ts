import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "../src/migrations.ts";
import { migrate, type Migration } from "../src/migrate.ts";
import { openDbRaw } from "../src/db.ts";

const upTo11 = MIGRATIONS.filter((m) => m.version <= 11);
const m12 = MIGRATIONS.find((m) => m.version === 12)!;
const NOW = "2026-12-01T00:00:00.000Z";

function seed(db: InstanceType<typeof DatabaseSync>) {
  db.exec(`
INSERT INTO category_groups (id, name, sort) VALUES ('g1','Everyday',0),('g2','Empty group',1);
INSERT INTO categories (id, group_id, name, sort, hidden) VALUES ('c1','g1','Ready to Assign',0,0),('c2','g1','Groceries',1,0),('c3','g1','Old',2,1);
INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('a1','Checking','${NOW}','${NOW}');
INSERT INTO transactions (id, account_id, date, amount, category_id, created_at, updated_at) VALUES ('t1','a1','2026-12-01',-100,'c2','${NOW}','${NOW}');
INSERT INTO splits (id, transaction_id, category_id, amount) VALUES ('s1','t1','c3',-100);
INSERT INTO rules (id, match_type, pattern, set_category_id, created_at) VALUES ('r1','contains','X','c2','${NOW}');`);
}

describe("migration 12 (categories tree)", () => {
  it("turns groups into top-level categories and keeps every id and reference", () => {
    const dir = mkdtempSync(join(tmpdir(), "gmoney-cat-"));
    const path = join(dir, "ledger.db");
    const db = openDbRaw(path);
    migrate(db, upTo11, { env: {}, channel: "release", path });
    seed(db);
    migrate(db, MIGRATIONS, { env: {}, channel: "release", path });
    const cats = db.prepare("SELECT id, parent_id, name, sort, hidden, role, version FROM categories ORDER BY id").all();
    expect(cats).toEqual([
      { id: "c1", parent_id: "g1", name: "Ready to Assign", sort: 0, hidden: 0, role: "ready_to_assign", version: 1 },
      { id: "c2", parent_id: "g1", name: "Groceries", sort: 1, hidden: 0, role: null, version: 1 },
      { id: "c3", parent_id: "g1", name: "Old", sort: 2, hidden: 1, role: null, version: 1 },
      { id: "g1", parent_id: null, name: "Everyday", sort: 0, hidden: 0, role: null, version: 1 },
      { id: "g2", parent_id: null, name: "Empty group", sort: 1, hidden: 0, role: null, version: 1 },
    ]);
    expect(db.prepare("SELECT category_id FROM transactions").get()).toEqual({ category_id: "c2" });
    expect(db.prepare("SELECT category_id FROM splits").get()).toEqual({ category_id: "c3" });
    expect(db.prepare("SELECT set_category_id FROM rules").get()).toEqual({ set_category_id: "c2" });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'category_groups'").all()).toEqual([]);
    expect((db.prepare("PRAGMA foreign_keys").get() as any).foreign_keys).toBe(1);
    expect(existsSync(`${path}.pre-migration`)).toBe(true);
    // The rebuilt table still enforces its links.
    expect(() => db.prepare("DELETE FROM categories WHERE id = 'c2'").run()).toThrow(/constraint/i);
  });

  it("rolls back a migration that leaves a foreign key violation, and turns foreign keys back on", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    const base: Migration[] = [{ version: 1, sql: "CREATE TABLE p (id TEXT PRIMARY KEY); CREATE TABLE c (id TEXT PRIMARY KEY, p TEXT REFERENCES p(id));" }];
    migrate(db, base, { env: {}, channel: "dev" });
    db.exec("INSERT INTO p VALUES ('a'); INSERT INTO c VALUES ('x','a')");
    const bad: Migration = { version: 2, foreignKeysOff: true, sql: "DELETE FROM p;" };
    expect(() => migrate(db, [...base, bad], { env: {}, channel: "dev" })).toThrow(/foreign key/i);
    expect(db.prepare("SELECT COUNT(*) n FROM p").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT max(version) v FROM schema_migrations").get()).toEqual({ v: 1 });
    expect((db.prepare("PRAGMA foreign_keys").get() as any).foreign_keys).toBe(1);
  });

  it("is flagged as foreign-key-off and destructive", () => {
    expect(m12.foreignKeysOff).toBe(true);
  });
});
