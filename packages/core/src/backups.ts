// Backups of the whole data folder, and restoring one household from one (docs/specs/2026-12-22-backups-and-downloads).
// A backup is a gzipped tar laid out like the data folder, so recovering by hand is unpacking it. Its manifest holds
// ids, files and sizes, never a name or a person.
import { FOLLOWS_ASK } from "./ai.ts";
import { createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync, chmodSync, openSync, fsyncSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import * as tar from "tar-stream";
import { BUILD } from "./build.ts";
import { copyDatabase, openDb, openDbRaw, openDbReadOnly, q, type Db, type Row } from "./db.ts";
import type { Households, Household } from "./households.ts";
import { checkMigrations, migrate, MigrationGuardError } from "./migrate.ts";
import { MIGRATIONS } from "./migrations.ts";
import type { Users } from "./users.ts";

export type BackupKind = "daily" | "manual" | "restore";
export const BACKUP_EVERY = ["day", "week", "off"] as const;
export const BACKUP_KEEP = [3, 7, 14, 30] as const;
export interface BackupSettings {
  every: (typeof BACKUP_EVERY)[number];
  keep: (typeof BACKUP_KEEP)[number];
}
export interface BackupManifest {
  format: 1;
  id: string;
  at: string;
  kind: BackupKind;
  build: string;
  /** False when the key comes from GMONEY_SECRET_KEY: restoring elsewhere needs that too. */
  keyFile: boolean;
  households: { id: string; file: string; size: number }[];
  /** Ids of households left out because their data was damaged or missing */
  missing?: string[];
}
export interface BackupEntry {
  id: string;
  at: string;
  kind: BackupKind;
  /** Ids of the households it holds */
  households: string[];
  /** Ids of households it should hold and doesn't: their data was damaged or missing */
  missing: string[];
  /** Absent once deleted */
  bytes?: number;
  keyFile?: boolean;
  downloadedAt: string | null;
  /** Deleted after someone downloaded it: still listed for a while, so deleting doesn't hide a download. */
  deleted: boolean;
}
export class BackupError extends Error {
  constructor(message: string, public code: "busy" | "not_found" | "invalid" | "failed") {
    super(message);
  }
}

/** A deleted backup that had been downloaded stays listed this long. */
const DELETED_SHOWN_MS = 30 * 86_400_000;
/** Backups made before a restore that are kept, so repeated restores can't fill the disk. */
const RESTORE_KEPT = 5;
const FILE = /^gmoney-backup-(\d{4}-\d{2}-\d{2}-\d{6}-(daily|manual|restore))\.tar\.gz$/;

interface State extends BackupSettings {
  lastError: { at: string; message: string } | null;
  lastScheduledAt: string | null;
  deleted: { id: string; at: string; kind: BackupKind; households: string[]; deletedAt: string }[];
}

export interface BackupOptions {
  /** Where backups go */
  dir: string;
  now?: () => Date;
  /** Bytes free on the disk holding a folder */
  freeBytes?: (dir: string) => number;
  /** Called after each step of swapping a restored file in; a test throws from it to stand for a failure there. */
  onSwapStep?: (step: "checkpointed" | "linked" | "renamed" | "opened") => void;
}

export class Backups {
  private busy_ = false;
  private readonly manifests = new Map<string, { key: string; manifest: BackupManifest }>();
  readonly dir: string;

  constructor(private households: Households, private users: Users, private opts: BackupOptions) {
    this.dir = opts.dir;
  }

  /** A backup or restore is running */
  get running() {
    return this.busy_;
  }

  private now() {
    return this.opts.now?.() ?? new Date();
  }

  // ---------- settings, kept beside households.json ----------

  private get stateFile() {
    return join(this.households.dataDir, "backups.json");
  }
  private state(): State {
    const base: State = { every: "day", keep: 7, lastError: null, lastScheduledAt: null, deleted: [] };
    if (!existsSync(this.stateFile)) return base;
    try {
      return { ...base, ...JSON.parse(readFileSync(this.stateFile, "utf8")) };
    } catch (e) {
      console.error("[backups] couldn't read backups.json, using the defaults:", e);
      return base;
    }
  }
  private save(patch: Partial<State>) {
    const next = { ...this.state(), ...patch };
    const cutoff = this.now().getTime() - DELETED_SHOWN_MS;
    next.deleted = next.deleted.filter((d) => Date.parse(d.deletedAt) > cutoff);
    const tmp = this.stateFile + ".tmp";
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.stateFile);
  }

  settings(): BackupSettings {
    const { every, keep } = this.state();
    return { every, keep };
  }
  setSettings(patch: { every?: unknown; keep?: unknown }) {
    const next = { ...this.settings() };
    if (patch.every !== undefined) {
      if (!BACKUP_EVERY.includes(patch.every as BackupSettings["every"])) throw new BackupError("Backups can run every day, every week or not at all.", "invalid");
      next.every = patch.every as BackupSettings["every"];
    }
    if (patch.keep !== undefined) {
      if (!BACKUP_KEEP.includes(patch.keep as BackupSettings["keep"])) throw new BackupError(`Keep ${BACKUP_KEEP.join(", ")} backups.`, "invalid");
      next.keep = patch.keep as BackupSettings["keep"];
    }
    this.save(next);
    return next;
  }

  lastError() {
    return this.state().lastError;
  }

  /** True when the backup folder is on the same disk as the data, so losing that disk loses both. */
  sameDisk(): boolean {
    try {
      // Before the first backup the folder may not exist yet: ask about the nearest one above it.
      let dir = this.dir;
      while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
      return statSync(dir).dev === statSync(this.households.dataDir).dev;
    } catch {
      return false;
    }
  }

  private keyPath() {
    if (process.env.GMONEY_SECRET_KEY) return undefined;
    const path = join(this.households.dataDir, "secret.key");
    return existsSync(path) ? path : undefined;
  }
  keyFile() {
    return !!this.keyPath();
  }

  // ---------- the list ----------

  private async files(): Promise<(BackupManifest & { path: string; bytes: number })[]> {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const out: (BackupManifest & { path: string; bytes: number })[] = [];
    for (const name of names) {
      const m = FILE.exec(name);
      if (!m) continue;
      const path = join(this.dir, name);
      try {
        const st = statSync(path);
        const key = `${st.size}:${st.mtimeMs}`;
        let cached = this.manifests.get(path);
        if (cached?.key !== key) {
          cached = { key, manifest: await readManifest(path) };
          this.manifests.set(path, cached);
        }
        // The id is the file's own name, never what's written inside.
        out.push({ ...cached.manifest, id: m[1]!, path, bytes: st.size });
      } catch (e) {
        console.error(`[backups] ${name} isn't a readable backup:`, (e as Error).message);
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  }

  /** Newest first, with the recently deleted ones that had been downloaded. */
  async list(): Promise<BackupEntry[]> {
    const downloads = this.users.backupDownloads();
    const files = await this.files();
    const kept: BackupEntry[] = files.map((f) => ({ id: f.id, at: f.at, kind: f.kind, households: f.households.map((h) => h.id), missing: f.missing ?? [], bytes: f.bytes, keyFile: f.keyFile, downloadedAt: downloads.get(f.id) ?? null, deleted: false }));
    const cutoff = this.now().getTime() - DELETED_SHOWN_MS;
    const gone = this.state()
      .deleted.filter((d) => Date.parse(d.deletedAt) > cutoff && !files.some((f) => f.id === d.id))
      .map((d) => ({ id: d.id, at: d.at, kind: d.kind, households: d.households, missing: [], downloadedAt: downloads.get(d.id) ?? null, deleted: true }));
    return [...kept, ...gone].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  }

  /** A backup's file. The id is looked up in the list, never joined into a path. */
  async file(id: string): Promise<{ path: string; name: string; bytes: number; keyFile: boolean }> {
    const f = (await this.files()).find((x) => x.id === id);
    if (!f) throw new BackupError("There's no backup with that id.", "not_found");
    return { path: f.path, name: `gmoney-backup-${f.id}.tar.gz`, bytes: f.bytes, keyFile: f.keyFile };
  }

  async remove(id: string) {
    const f = (await this.files()).find((x) => x.id === id);
    if (!f) throw new BackupError("There's no backup with that id.", "not_found");
    this.delete(f);
  }

  private delete(f: BackupManifest & { path: string }) {
    // Recorded before the file goes, so a crash in between can't lose the trace of a download.
    if (this.users.backupDownloads().has(f.id)) {
      const deleted = this.state().deleted.filter((d) => d.id !== f.id);
      deleted.push({ id: f.id, at: f.at, kind: f.kind, households: f.households.map((h) => h.id), deletedAt: this.now().toISOString() });
      this.save({ deleted });
    }
    rmSync(f.path, { force: true });
    this.manifests.delete(f.path);
  }

  /** Removes what a stopped process left half done. Run once at start. */
  cleanup() {
    const sweep = (dir: string, match: RegExp) => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) if (match.test(name)) rmSync(join(dir, name), { recursive: true, force: true });
    };
    sweep(this.dir, /^\.tmp-/);
    for (const dir of [this.households.dataDir, join(this.households.dataDir, "households")]) sweep(dir, /\.(restoring|before-restore)(-wal|-shm)?$/);
    // A download being written, or a file being opened (with its -wal), when the process stopped.
    for (const dir of [this.households.dataDir, join(this.households.dataDir, "households")]) sweep(dir, /^\.(export|opening)-/);
  }

  // ---------- making one ----------

  private async locked<T>(run: () => Promise<T>): Promise<T> {
    if (this.busy_) throw new BackupError("A backup or restore is already running. Try again when it's done.", "busy");
    this.busy_ = true;
    try {
      return await run();
    } finally {
      this.busy_ = false;
    }
  }

  make(kind: BackupKind = "manual"): Promise<BackupEntry> {
    return this.locked(() => this.record(kind));
  }

  /** Whether the schedule calls for a backup now. Once a day (or week), after the hour of the daily sync. */
  due(syncHour: number): boolean {
    const now = this.now();
    const { every, lastScheduledAt } = this.state();
    if (every === "off" || now.getHours() < syncHour) return false;
    if (!lastScheduledAt) return true;
    const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    // Rounded: a day with a clock change isn't 24 hours long.
    const days = Math.round((day(now) - day(new Date(lastScheduledAt))) / 86_400_000);
    return days >= (every === "day" ? 1 : 7);
  }

  /** Makes the scheduled backup if one is due. A failure is recorded and logged, never thrown. */
  async runDue(syncHour: number): Promise<boolean> {
    if (this.busy_ || !this.due(syncHour)) return false;
    try {
      await this.make("daily");
      return true;
    } catch (e) {
      console.error("[backups] the scheduled backup failed:", (e as Error).message);
      return false;
    }
  }

  /** Makes a backup and records how it went. */
  private async record(kind: BackupKind): Promise<BackupEntry> {
    let made: BackupEntry;
    try {
      made = await this.create(kind);
    } catch (e) {
      console.error("[backups] a backup failed:", e);
      const message = reason(e);
      this.save({ lastError: { at: this.now().toISOString(), message } });
      throw new BackupError(`The backup failed: ${message}.`, "failed");
    }
    this.save({ lastError: null, ...(kind === "daily" ? { lastScheduledAt: made.at } : {}) });
    try {
      await this.prune(kind, made.id);
    } catch (e) {
      console.error("[backups] couldn't delete old backups:", e);
    }
    return made;
  }

  private async prune(kind: BackupKind, justMade: string) {
    if (kind === "manual") return;
    const keep = kind === "daily" ? this.state().keep : RESTORE_KEPT;
    const all = await this.files();
    const listed = new Set(this.households.list().map((h) => h.id));
    // Oldest first. The only backup still holding a household stays whatever its age: while that household's file is
    // damaged or missing, newer backups leave it out.
    for (const f of all.filter((x) => x.kind === kind).slice(keep).reverse()) {
      if (f.id === justMade) continue;
      const onlyCopy = f.households.some((h) => listed.has(h.id) && !all.some((o) => o !== f && o.households.some((x) => x.id === h.id)));
      if (onlyCopy) continue;
      this.delete(f);
      all.splice(all.indexOf(f), 1);
    }
  }

  private async create(kind: BackupKind): Promise<BackupEntry> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.dir, 0o700);
    } catch {
      /* a mounted folder may not allow it; the files are 0600 either way */
    }
    const at = this.now();
    const id = this.freeId(at, kind);
    const work = join(this.dir, `.tmp-${id}`);
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { mode: 0o700 });
    try {
      const data = this.households.dataDir;
      const usersDb = join(data, "users.db");
      const listed = this.households.list();
      this.requireSpace([usersDb, ...listed.map((h) => join(data, h.file))]);

      const copy = async (from: string, name: string) => {
        const to = join(work, name.replaceAll("/", "_"));
        await copyDatabase(from, to);
        quickCheck(to);
        return { name, path: to };
      };
      const entries = [await copy(usersDb, "users.db")];
      const households: (Household & { size: number })[] = [];
      const missing: string[] = [];
      for (const h of listed) {
        const from = join(data, h.file);
        const gone = () => !this.households.list().some((x) => x.id === h.id);
        // An emptied file is a valid empty database to SQLite, and no household's file is empty.
        if (!hasData(from)) {
          if (!gone()) missing.push(h.id); // else removed while this ran
          continue;
        }
        try {
          const e = await copy(from, h.file);
          entries.push(e);
          households.push({ ...h, size: statSync(e.path).size });
        } catch (e) {
          // A damaged household mustn't stop everyone else's backup. Anything else (a full disk) fails the whole one.
          if (!damaged(from)) throw e;
          console.error(`[backups] left a household out, its database is damaged (${h.id}):`, e);
          if (!gone()) missing.push(h.id);
        }
      }
      // Left-out households stay in the list, so a server started from this backup says their data is missing.
      const registry = join(work, "households.json");
      writeFileSync(registry, JSON.stringify(listed.filter((h) => this.households.list().some((x) => x.id === h.id)), null, 2) + "\n", { mode: 0o600 });
      entries.push({ name: "households.json", path: registry });
      const key = this.keyPath();
      if (key) entries.push({ name: "secret.key", path: key });

      const manifest: BackupManifest = {
        format: 1, id, at: at.toISOString(), kind, build: `${BUILD.channel} ${BUILD.commit}`, keyFile: !!key,
        households: households.map((h) => ({ id: h.id, file: h.file, size: h.size })),
        ...(missing.length ? { missing } : {}),
      };
      const archive = join(work, "archive");
      await writeArchive(archive, manifest, entries);
      const path = join(this.dir, `gmoney-backup-${id}.tar.gz`);
      sync(archive);
      renameSync(archive, path);
      return { id, at: manifest.at, kind, households: manifest.households.map((h) => h.id), missing, bytes: statSync(path).size, keyFile: manifest.keyFile, downloadedAt: null, deleted: false };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** An id no backup, present or deleted, has had: two in one second take the next second's name. */
  private freeId(at: Date, kind: BackupKind): string {
    const gone = new Set(this.state().deleted.map((d) => d.id));
    for (let t = at.getTime(); ; t += 1000) {
      const stamp = new Date(t).toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
      const id = `${stamp}-${kind}`;
      if (!gone.has(id) && !existsSync(join(this.dir, `gmoney-backup-${id}.tar.gz`)) && !this.users.backupDownloads().has(id)) return id;
    }
  }

  private requireSpace(databases: string[]) {
    let size = 0;
    for (const path of databases) for (const f of [path, `${path}-wal`]) if (existsSync(f)) size += statSync(f).size;
    const free = this.opts.freeBytes ?? ((dir: string) => { const s = statfsSync(dir); return s.bavail * s.bsize; });
    if (free(this.dir) < size * 2) throw new BackupError("the disk is full", "failed");
  }

  // ---------- restoring one household ----------

  /**
   * Puts one household's database back as it was in a backup. Nothing else is touched: not users.db, not the other
   * households, not the list. The household is offline meanwhile, and any failure leaves it as it was.
   */
  restore(id: string, householdId: string): Promise<void> {
    return this.locked(async () => {
      const h = this.households.get(householdId);
      // Offline before the first wait, so nothing starts writing between the request and the swap.
      const release = this.households.hold(householdId, { untouched: true });
      const path = join(this.households.dataDir, h.file);
      const copy = `${path}.restoring`;
      try {
        const backup = (await this.files()).find((x) => x.id === id);
        const entry = backup?.households.find((x) => x.id === householdId);
        if (!backup || !entry) throw new BackupError("That backup doesn't hold this household.", "not_found");
        removeDatabase(copy);
        mkdirSync(dirname(path), { recursive: true });
        await unpack(backup.path, entry.file, copy);
        this.prepare(copy, path);
        const before = await this.record("restore");
        this.swap(path, copy, before.missing.includes(householdId) ? `${path}.damaged-${before.id}` : undefined);
      } finally {
        removeDatabase(copy);
        release();
      }
    });
  }

  /** Checks and migrates the unpacked copy, and takes out of it whatever would reconnect or share more than now. */
  private prepare(copy: string, current: string) {
    const broken = () => new BackupError("This household's data in that backup is damaged, so nothing was changed.", "failed");
    try {
      quickCheck(copy);
    } catch {
      throw broken();
    }
    let db: Db;
    try {
      db = openDbRaw(copy);
    } catch {
      throw broken();
    }
    try {
      if (!hasTables(db)) throw broken();
      if (checkMigrations(db).issues.some((i) => i.kind === "newer" || i.kind === "diverged"))
        throw new BackupError("That backup is from a newer or different version of gmoney, so nothing was changed.", "failed");
      try {
        migrate(db, MIGRATIONS);
      } catch (e) {
        if (!(e instanceof MigrationGuardError)) throw e;
        throw new BackupError(`Nothing was changed. ${e.message}`, "failed");
      }
      sanitize(db, current);
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
    if (existsSync(`${copy}-wal`)) throw new BackupError("The restored copy couldn't be finished, so nothing was changed.", "failed");
    sync(copy);
  }

  /**
   * At every moment the household's file is the whole old database or the whole new one. With `aside`, the old one is
   * damaged and no backup holds it: it isn't opened again, and it and its -wal are kept under that name for good.
   */
  private swap(path: string, copy: string, aside?: string) {
    const before = `${path}.before-restore`;
    const step = this.opts.onSwapStep ?? (() => {});
    if (!aside && existsSync(path)) {
      const db = openDbRaw(path);
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        db.close();
      }
      // A -wal left behind means something else has the file open: its pages must never meet the new file.
      if (existsSync(`${path}-wal`)) throw new BackupError("Something else has this household open (the gmoney command, perhaps), so nothing was changed.", "failed");
    }
    const had = existsSync(path);
    if (had && aside) {
      for (const ext of ["", "-wal"]) if (existsSync(path + ext)) linkSync(path + ext, aside + ext);
    }
    if (!had) {
      // The database is gone but a stopped process left its -wal: opened beside the new file, its old pages would be
      // written into it. Set aside, not deleted.
      for (const ext of ["-wal", "-shm"]) if (existsSync(path + ext)) renameSync(path + ext, `${path}${ext}.orphan`);
    }
    step("checkpointed");
    removeDatabase(before);
    if (had) linkSync(path, before);
    let renamed = false;
    try {
      step("linked");
      rmSync(`${path}-shm`, { force: true });
      if (aside) rmSync(`${path}-wal`, { force: true }); // kept under `aside`
      renameSync(copy, path);
      renamed = true;
      try {
        sync(dirname(path));
      } catch {
        /* not every system can flush a folder */
      }
      step("renamed");
      openDb(path).close();
      step("opened");
    } catch (e) {
      if (renamed) {
        for (const ext of ["-wal", "-shm"]) rmSync(path + ext, { force: true });
        if (had) renameSync(before, path);
        else rmSync(path, { force: true });
      }
      // The old -wal goes back beside its file.
      if (aside && existsSync(`${aside}-wal`) && !existsSync(`${path}-wal`)) linkSync(`${aside}-wal`, `${path}-wal`);
      rmSync(before, { force: true });
      console.error("[backups] a restore failed and was undone:", e);
      throw new BackupError("The restore failed, so the household is as it was.", "failed");
    }
    rmSync(before, { force: true });
  }
}

/**
 * A restored household must not connect to a bank or share with a model in any way the household doesn't today. Bank
 * connections that still exist get today's access link; the others go. An AI feature stays on only if it is on today
 * with the same provider and the same consent, and then with today's model and options.
 */
function sanitize(db: Db, current: string) {
  let features = new Map<string, Row>();
  let sources = new Map<string, Row>();
  let settings: Row[] | undefined;
  if (hasData(current)) {
    let now: Db | undefined;
    try {
      now = openDbReadOnly(current);
      features = new Map(q.all(now, "SELECT * FROM ai_features").map((f) => [f.feature as string, f]));
      sources = new Map(q.all(now, "SELECT * FROM data_sources").map((s) => [s.id as string, s]));
      settings = q.all(now, "SELECT key, value FROM ai_settings");
    } catch (e) {
      // A database too old to have these tables, or unreadable: nothing in it counts, so everything goes off.
      console.warn("[backups] couldn't read the household as it is now, so its AI features and bank links are dropped:", (e as Error).message);
    } finally {
      now?.close();
    }
  }
  db.exec("BEGIN");
  try {
    const restored = q.all(db, "SELECT * FROM ai_features");
    // A follower has no provider of its own: what it would share with is Ask Glen's, in the backup and today.
    const asked = restored.find((f) => f.feature === "ask")?.provider_id;
    const ask = features.get("ask");
    for (const f of restored) {
      const now = features.get(f.feature as string);
      const follows = f.feature === FOLLOWS_ASK && !f.provider_id && !f.model;
      const same =
        !!now?.enabled && !!f.enabled &&
        ["provider_id", "consent_provider_id", "consent_provider_epoch", "consent_manifest_version"].every((k) => now[k] === f[k]) &&
        (!follows || (!now.model && !!asked && ask?.provider_id === asked));
      if (same) {
        q.run(db, "UPDATE ai_features SET model = ?, options = ? WHERE feature = ?", now!.model, now!.options, f.feature);
        // A follower uses today's model, even with Ask Glen off and so otherwise left as the backup had it.
        if (follows) q.run(db, "UPDATE ai_features SET model = ? WHERE feature = 'ask'", ask!.model);
      } else q.run(db, "UPDATE ai_features SET enabled = 0, consent_provider_id = NULL, consent_provider_epoch = NULL, consent_manifest_version = NULL, consented_at = NULL WHERE feature = ?", f.feature);
    }
    // Today's switches and retention, so nothing turned off comes back on.
    if (settings) applySettings(db, settings);
    // Left from before models moved to users.db; a restart would move them there again.
    db.exec("DELETE FROM ai_providers");
    for (const s of q.all(db, "SELECT id, kind FROM data_sources")) {
      const now = sources.get(s.id as string);
      if (now && now.kind === s.kind) q.run(db, "UPDATE data_sources SET credentials = ? WHERE id = ?", now.credentials, s.id);
      else {
        q.run(db, "DELETE FROM source_accounts WHERE data_source_id = ?", s.id);
        q.run(db, "DELETE FROM data_sources WHERE id = ?", s.id);
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

function applySettings(db: Db, settings: Row[]) {
  db.exec("DELETE FROM ai_settings");
  for (const s of settings) q.run(db, "INSERT INTO ai_settings (key, value) VALUES (?, ?)", s.key, s.value);
  // Kept AI request and response text lives no longer than today's retention allows (30 days unless set).
  const days = Number(settings.find((s) => s.key === "log_retention_days")?.value ?? 30);
  for (const call of q.all(db, "SELECT id, started_at, body_expires_at FROM ai_calls WHERE request_body IS NOT NULL OR response_body IS NOT NULL")) {
    const latest = days > 0 ? new Date(Date.parse(call.started_at as string) + Math.min(days, 365) * 86_400_000).toISOString() : null;
    if (!latest) q.run(db, "UPDATE ai_calls SET request_body = NULL, response_body = NULL, body_expires_at = NULL WHERE id = ?", call.id);
    else if (!call.body_expires_at || (call.body_expires_at as string) > latest) q.run(db, "UPDATE ai_calls SET body_expires_at = ? WHERE id = ?", latest, call.id);
  }
}

function removeDatabase(path: string) {
  for (const ext of ["", "-wal", "-shm"]) rmSync(path + ext, { force: true });
}

/** Flushes a file or folder to disk. */
function sync(path: string) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function quickCheck(path: string) {
  const db = openDbRaw(path);
  try {
    const rows = db.prepare("PRAGMA quick_check").all() as Row[];
    if (rows.length !== 1 || Object.values(rows[0]!)[0] !== "ok") throw new BackupError("a database failed its check", "failed");
  } finally {
    db.close();
  }
}

/** Whether a file is there with something in it. */
function hasData(path: string) {
  return existsSync(path) && statSync(path).size > 0;
}

/** Whether this is a gmoney database, not just a valid file. */
function hasTables(db: Db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
}

/** SQLite result codes that say the database can't be read as one: ERROR, IOERR (a bad sector), CORRUPT, CANTOPEN, NOTADB. */
const BAD_DATABASE = new Set([1, 10, 11, 14, 26]);

/**
 * Asked after a copy failed: is it the database itself that is bad? Reads only the original, so a failing backup folder
 * or a full disk isn't taken for damage. A busy database isn't either.
 */
function damaged(path: string) {
  let db: Db | undefined;
  try {
    db = openDbReadOnly(path);
    const rows = db.prepare("PRAGMA quick_check").all() as Row[];
    return rows.length !== 1 || Object.values(rows[0]!)[0] !== "ok";
  } catch (e) {
    return BAD_DATABASE.has(((e as { errcode?: number }).errcode ?? 0) & 0xff);
  } finally {
    db?.close();
  }
}

/** Why a backup failed, in words for the screen. Never a path or a household's name. */
function reason(e: unknown): string {
  if (e instanceof BackupError) return e.message;
  const code = (e as { code?: string }).code;
  if (code === "ENOSPC" || code === "EDQUOT") return "the disk is full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "ENOTDIR" || code === "EEXIST") return "the backup folder can't be written";
  if (/malformed|not a database|disk image/i.test((e as Error).message)) return "a database is damaged";
  if (/database or disk is full/i.test((e as Error).message)) return "the disk is full";
  return "something went wrong (the server log says what)";
}

async function writeArchive(to: string, manifest: BackupManifest, entries: { name: string; path: string }[]) {
  const pack = tar.pack();
  const written = pipeline(pack, createGzip(), createWriteStream(to, { mode: 0o600 }));
  const fill = async () => {
    pack.entry({ name: "manifest.json", mode: 0o600 }, JSON.stringify(manifest, null, 2) + "\n");
    for (const e of entries) {
      await pipeline(createReadStream(e.path), pack.entry({ name: e.name, size: statSync(e.path).size, mode: 0o600 }));
    }
    pack.finalize();
  };
  await Promise.all([written, fill().catch((e) => (pack.destroy(e), Promise.reject(e)))]);
}

/**
 * Runs `visit` on each entry. Entries it doesn't consume (it returned false) are skipped. It stops at the first one it
 * returns true for, unless `toEnd`: only reading to the end checks the archive's checksum.
 */
async function walk(path: string, visit: (name: string, entry: AsyncIterable<Buffer> & NodeJS.ReadableStream) => Promise<boolean>, toEnd = false) {
  const extract = tar.extract();
  const source = createReadStream(path);
  const gunzip = createGunzip();
  const read = pipeline(source, gunzip, extract).catch((e) => e as Error);
  try {
    for await (const entry of extract) {
      if (await visit(entry.header.name, entry as any)) {
        if (!toEnd) return;
      } else entry.resume();
    }
    const failed = await read;
    if (failed) throw failed;
  } finally {
    source.destroy();
    gunzip.destroy();
    extract.destroy();
  }
}

async function readManifest(path: string): Promise<BackupManifest> {
  let found: BackupManifest | undefined;
  await walk(path, async (name, entry) => {
    if (name !== "manifest.json") throw new Error("it has no manifest");
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of entry) {
      size += part.length;
      if (size > 1_000_000) throw new Error("its manifest is too big");
      parts.push(part);
    }
    found = JSON.parse(Buffer.concat(parts).toString("utf8"));
    return true;
  });
  if (!found || found.format !== 1 || !Array.isArray(found.households)) throw new Error("it has no manifest");
  return found;
}

/**
 * Writes one file of the archive to `to`. The name only selects an entry: it's never used as a path. The whole archive
 * is read, so a damaged one is refused by its checksum: a changed value inside a row would pass quick_check.
 */
async function unpack(archive: string, name: string, to: string) {
  let found = false;
  const damaged = () => new BackupError("That backup is damaged, so nothing was changed.", "failed");
  try {
    await walk(
      archive,
      async (entryName, entry) => {
        if (entryName !== name || found) return false;
        await pipeline(entry, createWriteStream(to, { mode: 0o600 }));
        found = true;
        return true;
      },
      true,
    );
  } catch (e) {
    console.error("[backups] couldn't unpack a household to restore:", e);
    // A full disk or a folder that can't be written isn't the backup's fault, and mustn't get a good one deleted.
    if (/^E[A-Z]+$/.test((e as { code?: string }).code ?? "")) throw new BackupError(`Nothing was changed: ${reason(e)}.`, "failed");
    throw damaged();
  }
  if (!found) throw damaged();
}
