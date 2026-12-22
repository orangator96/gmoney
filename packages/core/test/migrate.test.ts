import { describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "../src/migrations.ts";
import { MigrationGuardError, checkMigrations, migrate, type Migration } from "../src/migrate.ts";
import { openDb } from "../src/db.ts";

const base: Migration[] = [
  { version: 1, sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, x TEXT);" },
  { version: 2, sql: "ALTER TABLE t ADD COLUMN y TEXT;" },
];
const v3: Migration = { version: 3, sql: "ALTER TABLE t ADD COLUMN z TEXT;" };
const mem = () => new DatabaseSync(":memory:");
const kinds = (db: InstanceType<typeof DatabaseSync>, m: Migration[], channel: "release" | "dev") => checkMigrations(db, m, channel).issues.map((i) => i.kind);
const tmp = () => join(mkdtempSync(join(tmpdir(), "gmoney-mig-")), "ledger.db");

describe("migration guard", () => {
  it("a release build upgrades release data without asking", () => {
    const db = mem();
    migrate(db, base, { env: {}, channel: "release" });
    migrate(db, [...base, v3], { env: {}, channel: "release" });
    expect(db.prepare("SELECT max(version) v FROM schema_migrations").get()).toEqual({ v: 3 });
  });

  it("a dev build upgrades data it created without asking", () => {
    const db = mem();
    migrate(db, base, { env: {}, channel: "dev" });
    expect(kinds(db, [...base, v3], "dev")).toEqual([]);
  });

  it("a dev build asks before applying unreleased migrations to release data", () => {
    const db = mem();
    migrate(db, base, { env: {}, channel: "release" });
    expect(kinds(db, base, "dev")).toEqual([]); // nothing to apply: opening is fine
    expect(() => migrate(db, [...base, v3], { env: {}, channel: "dev" })).toThrow(MigrationGuardError);
    expect(db.prepare("SELECT max(version) v FROM schema_migrations").get()).toEqual({ v: 2 });
    migrate(db, [...base, v3], { env: {}, channel: "dev", accept: ["unreleased"] });
    // Still release data: the next dev migration asks again.
    expect(kinds(db, [...base, v3, { version: 4, sql: "SELECT 1;" }], "dev")).toEqual(["unreleased"]);
  });

  it("treats data from before channels were recorded as release data", () => {
    const db = mem();
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, x TEXT)");
    db.exec("INSERT INTO schema_migrations VALUES (1, 'x')");
    expect(kinds(db, base, "dev")).toEqual(["unreleased"]);
    migrate(db, base, { env: {}, channel: "release" });
    expect(db.prepare("SELECT count(*) n FROM schema_migrations WHERE checksum IS NOT NULL").get()).toEqual({ n: 2 });
  });

  it("the released image asks before opening data a dev build moved ahead", () => {
    const db = mem();
    migrate(db, base, { env: {}, channel: "release" });
    migrate(db, [...base, v3], { env: {}, channel: "dev", accept: ["unreleased"] });
    expect(() => migrate(db, base, { env: {}, channel: "release" })).toThrow(/doesn't have/);
    expect(() => migrate(db, base, { env: { GMONEY_ALLOW_DOWNGRADE: "1" }, channel: "release" })).not.toThrow();
  });

  it("asks when history was applied with different SQL", () => {
    const db = mem();
    migrate(db, base, { env: {}, channel: "release" });
    expect(kinds(db, [base[0]!, { version: 2, sql: "ALTER TABLE t ADD COLUMN other TEXT;" }], "release")).toEqual(["diverged"]);
  });

  it("checking changes nothing", () => {
    const db = mem();
    checkMigrations(db, base);
    expect(db.prepare("SELECT count(*) n FROM sqlite_master").get()).toEqual({ n: 0 });
  });

  it("keeps one copy before an unreleased upgrade, and none for a routine one", () => {
    const path = tmp();
    const db = new DatabaseSync(path);
    migrate(db, base, { path, env: {}, channel: "release" });
    db.exec("INSERT INTO t (x) VALUES ('keep me')");
    migrate(db, [...base, v3], { path, env: {}, channel: "release" });
    expect(readdirSync(join(path, "..")).filter((f) => f.endsWith(".pre-migration"))).toEqual([]);

    const v4: Migration = { version: 4, sql: "ALTER TABLE t ADD COLUMN w TEXT;" };
    migrate(db, [...base, v3, v4], { path, env: {}, channel: "dev", accept: ["unreleased"] });
    const copy = new DatabaseSync(`${path}.pre-migration`);
    expect(copy.prepare("SELECT x FROM t").get()).toEqual({ x: "keep me" });
    expect(copy.prepare("SELECT max(version) v FROM schema_migrations").get()).toEqual({ v: 3 });
  });

  it("copies before a destructive migration even on a release upgrade", () => {
    const path = tmp();
    const db = new DatabaseSync(path);
    migrate(db, base, { path, env: {}, channel: "release" });
    migrate(db, [...base, { version: 3, sql: "DELETE FROM t;" }], { path, env: {}, channel: "release" });
    expect(readdirSync(join(path, "..")).filter((f) => f.endsWith(".pre-migration"))).toHaveLength(1);
  });

  it("openDb throws MigrationGuardError unless an override is set", () => {
    const path = tmp();
    const db = new DatabaseSync(path);
    migrate(db, MIGRATIONS.slice(0, 1), { path, env: {}, channel: "release" });
    db.close();
    // Tests run from source, so this is a dev build opening release data with migrations pending.
    expect(() => openDb(path, { env: {} })).toThrow(MigrationGuardError);
    const open = openDb(path, { env: { GMONEY_ALLOW_DEV_MIGRATION: "1" } });
    expect(open.prepare("SELECT max(version) v FROM schema_migrations").get()).toEqual({ v: MIGRATIONS.at(-1)!.version });
    open.close();
    expect(readdirSync(join(path, "..")).filter((f) => f.endsWith(".pre-migration"))).toHaveLength(1);
  });

  it("GMONEY_ALLOW_DOWNGRADE lets a release build open data from a newer schema", () => {
    const path = tmp();
    const db = new DatabaseSync(path);
    migrate(db, [...base, v3], { path, env: {}, channel: "release" });
    db.close();
    expect(() => migrate(new DatabaseSync(path), base, { env: {}, channel: "release" })).toThrow(MigrationGuardError);
    expect(() => migrate(new DatabaseSync(path), base, { env: { GMONEY_ALLOW_DOWNGRADE: "1" }, channel: "release" })).not.toThrow();
  });

  it("an empty database makes no copy", () => {
    const path = tmp();
    openDb(path, { env: {} }).close();
    expect(readdirSync(join(path, "..")).filter((f) => f.endsWith(".pre-migration"))).toEqual([]);
    expect(() => openDb(":memory:", { env: {} })).not.toThrow();
  });

  it("migration 11 adds events.action_id to an existing database", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db, MIGRATIONS.filter((m) => m.version <= 10), { env: {}, channel: "dev" });
    db.exec("INSERT INTO events (ts, type, actor) VALUES ('2026-12-01T00:00:00Z', 'old.event', 'user')");
    migrate(db, MIGRATIONS, { env: { GMONEY_ALLOW_DEV_MIGRATION: "1" }, channel: "dev" });
    expect(db.prepare("SELECT action_id FROM events").get()).toEqual({ action_id: null });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_events_action'").get()).toEqual({ name: "idx_events_action" });
  });
});
