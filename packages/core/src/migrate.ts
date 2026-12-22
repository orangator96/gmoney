import { rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createHash } from "node:crypto";
import type { Db, Row } from "./db.ts";
import { MIGRATIONS } from "./migrations.ts";
import { BUILD, type Channel } from "./build.ts";

// The migration guard. A released build upgrades its users' data without asking: that is what an upgrade is.
// What it guards against is a developer pointing the wrong image at real data:
//   unreleased  a dev build would apply schema changes that no release has yet to a database a release build created.
//               Once applied, the released image can't safely open that data any more.
//   newer       the database has schema changes this build doesn't know (it was opened by a dev build, or a newer tag).
//   diverged    a schema change was applied with different SQL than this build has (a branch rewrote one).
// These are checked every time a database is opened, so each household's file gets its own decision.

export type { Migration } from "./migrations.ts";
import type { Migration } from "./migrations.ts";
export type MigrationOptions = { path?: string; accept?: MigrationIssue["kind"][]; env?: Env; channel?: Channel };
export type MigrationIssue = { kind: "unreleased" | "newer" | "diverged"; versions: number[]; message: string; env: string };
type Env = Record<string, string | undefined>;

const ENV: Record<MigrationIssue["kind"], string> = {
  unreleased: "GMONEY_ALLOW_DEV_MIGRATION",
  newer: "GMONEY_ALLOW_DOWNGRADE",
  diverged: "GMONEY_ALLOW_DOWNGRADE",
};

export class MigrationGuardError extends Error {
  constructor(public issues: MigrationIssue[]) {
    super(issues.map((i) => `${i.message} Nothing was changed. (To go ahead anyway, set ${i.env}=1.)`).join("\n"));
  }
}

const DESTRUCTIVE_SQL = /\b(DROP\s+(TABLE|COLUMN|INDEX)|DELETE\s+FROM|RENAME\s+(TO|COLUMN)|TRUNCATE)\b/i;
export const isDestructive = (m: Migration) => m.destructive ?? DESTRUCTIVE_SQL.test(m.sql);
const checksum = (m: Migration) => createHash("sha256").update(m.sql).digest("hex").slice(0, 16);

type Applied = { version: number; checksum: string | null; channel: string | null };

function readApplied(db: Db): Applied[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) return [];
  const cols = new Set((db.prepare("PRAGMA table_info(schema_migrations)").all() as Row[]).map((c) => c.name as string));
  const pick = (c: string) => (cols.has(c) ? c : `NULL AS ${c}`);
  return db.prepare(`SELECT version, ${pick("checksum")}, ${pick("channel")} FROM schema_migrations ORDER BY version`).all() as Applied[];
}

/** Read-only look at what bringing this database up to date would involve. Changes nothing. */
export function checkMigrations(db: Db, migrations: Migration[] = MIGRATIONS, channel: Channel = BUILD.channel) {
  const applied = readApplied(db);
  const known = new Map(migrations.map((m) => [m.version, m]));
  const done = new Set(applied.map((a) => a.version));
  const pending = migrations.filter((m) => !done.has(m.version)).sort((a, b) => a.version - b.version);
  const issues: MigrationIssue[] = [];
  if (!applied.length) return { existing: false, pending, issues };

  const unknown = applied.filter((a) => !known.has(a.version)).map((a) => a.version);
  if (unknown.length)
    issues.push({
      kind: "newer",
      versions: unknown,
      env: ENV.newer,
      message:
        `This data has schema changes (${unknown.join(", ")}) that this version of gmoney doesn't have. ` +
        `It was last opened by a development build or a newer version, and this one may misread it.`,
    });
  const changed = applied.filter((a) => a.checksum && known.has(a.version) && checksum(known.get(a.version)!) !== a.checksum).map((a) => a.version);
  if (changed.length)
    issues.push({
      kind: "diverged",
      versions: changed,
      env: ENV.diverged,
      message: `Schema changes ${changed.join(", ")} were applied to this data by a different build, with different SQL than this version has.`,
    });
  // Data created before builds recorded their channel counts as release data: it is almost certainly someone's real ledger.
  const releaseData = (applied.find((a) => a.version === 1) ?? applied[0]!).channel !== "dev";
  if (channel === "dev" && releaseData && pending.length)
    issues.push({
      kind: "unreleased",
      versions: pending.map((m) => m.version),
      env: ENV.unreleased,
      message:
        `This is a development build (${BUILD.commit}) and this data was created by a released version. ` +
        `Opening it would apply schema changes (${pending.map((m) => m.version).join(", ")}) that aren't released yet, ` +
        `after which the released version won't open it without asking.`,
    });
  return { existing: true, pending, issues };
}

/**
 * Brings the schema up to date. Anything in checkMigrations().issues throws MigrationGuardError unless accepted,
 * by kind through `accept` (the web app's decision screen) or through the GMONEY_ALLOW_* environment variables.
 * Before a destructive or unreleased upgrade of existing data it keeps one copy beside the file, `<name>.pre-migration`,
 * replacing the previous copy: enough to undo a mistake made just now, without a folder that grows.
 */
export function migrate(
  db: Db,
  migrations: Migration[] = MIGRATIONS,
  opts: MigrationOptions = {},
) {
  const env = opts.env ?? process.env;
  const channel = opts.channel ?? BUILD.channel;
  const { pending, issues, existing } = checkMigrations(db, migrations, channel);
  const unresolved = issues.filter((i) => !opts.accept?.includes(i.kind) && env[i.env] !== "1");
  if (unresolved.length) throw new MigrationGuardError(unresolved);

  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const cols = new Set((db.prepare("PRAGMA table_info(schema_migrations)").all() as Row[]).map((c) => c.name as string));
  if (!cols.has("checksum")) db.exec("ALTER TABLE schema_migrations ADD COLUMN checksum TEXT");
  if (!cols.has("channel")) db.exec("ALTER TABLE schema_migrations ADD COLUMN channel TEXT");

  const risky = pending.some(isDestructive) || issues.some((i) => i.kind === "unreleased");
  if (existing && pending.length && risky && opts.path && opts.path !== ":memory:") {
    const file = join(dirname(opts.path), `${basename(opts.path)}.pre-migration`);
    rmSync(file, { force: true });
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    console.warn(`[gmoney] copy of ${basename(opts.path)} saved to ${file} before migrating`);
  }

  // Rows applied before checksums existed get theirs now (their channel stays unknown, which counts as release).
  const known = new Map(migrations.map((m) => [m.version, m]));
  for (const a of readApplied(db)) {
    if (!a.checksum && known.has(a.version)) db.prepare("UPDATE schema_migrations SET checksum = ? WHERE version = ?").run(checksum(known.get(a.version)!), a.version);
  }
  for (const m of pending) {
    // A table rebuild needs foreign keys off, which can't change inside a transaction.
    const fk = m.foreignKeysOff ? (db.prepare("PRAGMA foreign_keys").get() as Row).foreign_keys : null;
    let began = false;
    try {
      if (m.foreignKeysOff) db.exec("PRAGMA foreign_keys = OFF");
      db.exec("BEGIN IMMEDIATE");
      began = true;
      db.exec(m.sql);
      if (m.foreignKeysOff) {
        const bad = db.prepare("PRAGMA foreign_key_check").all() as Row[];
        if (bad.length) throw new Error(`Migration ${m.version} left ${bad.length} foreign key violation(s) (first: table ${bad[0]!.table} row ${bad[0]!.rowid})`);
      }
      db.prepare("INSERT INTO schema_migrations (version, applied_at, checksum, channel) VALUES (?, ?, ?, ?)").run(
        m.version,
        new Date().toISOString(),
        checksum(m),
        channel,
      );
      db.exec("COMMIT");
    } catch (e) {
      if (began) db.exec("ROLLBACK");
      throw e;
    } finally {
      if (m.foreignKeysOff) db.exec(`PRAGMA foreign_keys = ${fk ? "ON" : "OFF"}`);
    }
  }
}

/** Marks a database as dev data (a clone or debug bundle is a disposable copy), so dev builds migrate it freely. */
export function markDevData(db: Db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const cols = new Set((db.prepare("PRAGMA table_info(schema_migrations)").all() as Row[]).map((c) => c.name as string));
  if (!cols.has("checksum")) db.exec("ALTER TABLE schema_migrations ADD COLUMN checksum TEXT");
  if (!cols.has("channel")) db.exec("ALTER TABLE schema_migrations ADD COLUMN channel TEXT");
  db.prepare("UPDATE schema_migrations SET channel = 'dev' WHERE version = 1").run();
}
