import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { activityKind } from "./activity-kind.ts";
import { MIGRATIONS } from "./migrations.ts";
import { migrate, type MigrationOptions } from "./migrate.ts";

// node:sqlite is still flagged experimental in Node 22 and prints a warning on load.
// Silence only that one warning; everything else still goes to stderr.
const originalEmit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const msg = typeof warning === "string" ? warning : warning?.message;
  if (msg && msg.includes("SQLite is an experimental feature")) return;
  return (originalEmit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const require = createRequire(import.meta.url);
const { DatabaseSync, backup } = require("node:sqlite") as typeof import("node:sqlite");

export type Db = InstanceType<typeof DatabaseSync>;
export type Row = Record<string, any>;

/**
 * What the reports' SQL calls (txquery.ts). Every connection a ledger is read through needs it. No index, trigger or
 * stored column may use it, or the file couldn't be opened elsewhere.
 */
function addFunctions(db: Db): void {
  db.function("activity_kind", { deterministic: true }, (description) => activityKind(description as string | null));
}

/** Opens the file and applies the pragmas only: no migration, so callers can look before they change anything. */
export function openDbRaw(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  addFunctions(db);
  return db;
}

/**
 * For a database that may be damaged: unlike openDbRaw, closing this never writes its -wal into the file or removes it.
 * Don't open an empty (0 byte) file even this way: SQLite deletes the -wal beside one.
 */
export function openDbReadOnly(path: string): Db {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    addFunctions(db);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/** Opens and migrates. Throws MigrationGuardError (see migrate.ts) when the data needs a decision first. */
export function openDb(path: string, opts: Omit<MigrationOptions, "path"> = {}): Db {
  const db = openDbRaw(path);
  try {
    migrate(db, MIGRATIONS, { ...opts, path });
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/**
 * Copies a database that may be in use to a new file, without blocking. The copy is the database at one moment: its own
 * connection holds a read snapshot, so writes made meanwhile don't restart the copy and aren't in it.
 */
export async function copyDatabase(from: string, to: string): Promise<void> {
  const src = openDbReadOnly(from);
  try {
    src.exec("BEGIN");
    src.prepare("SELECT 1 FROM sqlite_master").get(); // the read that pins the snapshot
    await backup(src, to);
    src.exec("COMMIT");
  } finally {
    src.close();
  }
}

type Statement = ReturnType<Db["prepare"]>;
/** Prepared statements per open database, by SQL text. Preparing costs more than running most of these small queries,
 * and the same few hundred run over and over (one per row on a page, per merge). SQLite re-prepares a cached statement
 * by itself after a schema change. Bounded, since a few callers build SQL with varying text. */
const statements = new WeakMap<Db, Map<string, Statement>>();
const STATEMENT_CACHE_MAX = 1000;
function prepared(db: Db, sql: string): Statement {
  let cache = statements.get(db);
  if (!cache) statements.set(db, (cache = new Map()));
  let st = cache.get(sql);
  if (!st) {
    st = db.prepare(sql);
    if (cache.size >= STATEMENT_CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(sql, st);
  }
  return st;
}

/** Small helpers so the rest of the code reads cleanly. */
export const q = {
  get<T = Row>(db: Db, sql: string, ...params: any[]): T | undefined {
    return prepared(db, sql).get(...params) as T | undefined;
  },
  all<T = Row>(db: Db, sql: string, ...params: any[]): T[] {
    return prepared(db, sql).all(...params) as T[];
  },
  run(db: Db, sql: string, ...params: any[]) {
    return prepared(db, sql).run(...params);
  },
};
