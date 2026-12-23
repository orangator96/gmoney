// Households: each one is its own database file, listed in households.json in the data folder.
// The first install's ledger.db is the first household, so nothing moves on upgrade.
// No login yet, so anyone who can reach the app can switch households; roles come with login.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { openDb, openDbRaw, openDbReadOnly } from "./db.ts";
import { cleanOutsideDatabase, SQLITE_HEADER } from "./export.ts";
import { MigrationGuardError, markDevData, type MigrationIssue } from "./migrate.ts";
import { Ledger } from "./ledger.ts";

export interface Household {
  id: string;
  name: string;
  /** Database file, relative to the data folder */
  file: string;
  /** Sync bank connections daily. Clones start with this off. */
  autoSync: boolean;
  createdAt: string;
  /** Where it came from: "clone:<id>", "bundle" or "file" (a gmoney file) */
  origin?: string;
}

/** For someone who only sees some households: the names to keep apart are theirs, never the whole server's. */
export interface NewHousehold {
  /** The ids whose names a new name must differ from. Unset: every household. */
  among?: string[];
  /** Called with the new id before the household is saved, so it's never listed without its owner. */
  claim?: (id: string) => void;
  /** Takes the claim back when making the household fails after all. */
  release?: (id: string) => void;
}

export class HouseholdError extends Error {
  constructor(message: string, public code = "invalid") {
    super(message);
  }
}

export class Households {
  private list_: Household[];
  private open_ = new Map<string, Ledger>();
  /** Households whose file is being replaced: nothing may open them. */
  private held_ = new Set<string>();
  private readonly registry: string;

  constructor(readonly dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.registry = join(dataDir, "households.json");
    this.list_ = existsSync(this.registry)
      ? JSON.parse(readFileSync(this.registry, "utf8"))
      : [{ id: "home", name: "Home", file: "ledger.db", autoSync: true, createdAt: new Date().toISOString() }];
    if (!existsSync(this.registry)) {
      // A listed household always has a file, so a missing one later means it was lost, never that it's new.
      makeDatabase(join(dataDir, this.list_[0]!.file));
      this.save();
    }
  }

  list(): Household[] {
    return this.list_.map((h) => ({ ...h }));
  }

  get(id: string): Household {
    const h = this.list_.find((x) => x.id === id);
    if (!h) throw new HouseholdError("There's no household with that id.", "not_found");
    return h;
  }

  /**
   * The household to use when none is chosen: GMONEY_HOUSEHOLD (id or name), else the first. With `among`, only those
   * households are considered, so someone else's household never changes the answer.
   */
  defaultId(among?: string[]): string {
    const want = process.env.GMONEY_HOUSEHOLD;
    const list = this.others(among);
    const byId = list.find((x) => x.id === want);
    const named = want && !byId ? list.filter((x) => x.name.toLowerCase() === want.toLowerCase()) : [];
    // Two people can each have a household of the same name: a name that means two is refused, not guessed.
    if (named.length > 1) throw new HouseholdError(`GMONEY_HOUSEHOLD is "${want}", and ${named.length} households are called that. Use one of their ids: ${named.map((x) => x.id).join(", ")}.`, "not_found");
    const h = byId ?? named[0];
    if (want && !h) throw new HouseholdError(`GMONEY_HOUSEHOLD is "${want}", but no household has that id or name.`, "not_found");
    return (h ?? list[0]).id;
  }

  /**
   * Takes a household offline while its file is replaced: its ledger is closed, and until the returned function is called
   * every attempt to open it fails with "restoring". With `untouched`, closing doesn't write the -wal into the file: it
   * may be damaged, and has to be kept as it is.
   */
  hold(id: string, opts: { untouched?: boolean } = {}): () => void {
    this.get(id);
    this.requireNotHeld(id);
    const open = this.open_.get(id);
    if (open) {
      // While a read-only connection has the database too, the ledger's isn't the last, so closing it checkpoints
      // nothing; and a read-only one never does.
      const path = join(this.dataDir, this.get(id).file);
      let other: ReturnType<typeof openDbReadOnly> | undefined;
      try {
        if (opts.untouched && existsSync(path) && statSync(path).size > 0) {
          other = openDbReadOnly(path);
          other.prepare("SELECT 1 FROM sqlite_master").get();
        }
      } catch {
        /* damaged: it holds its place all the same */
      }
      try {
        open.db.close();
      } finally {
        other?.close();
      }
    }
    this.open_.delete(id);
    this.held_.add(id);
    return () => void this.held_.delete(id);
  }

  held(id: string): boolean {
    return this.held_.has(id);
  }

  private requireNotHeld(id: string) {
    if (this.held_.has(id)) throw new HouseholdError("This household is being restored. Try again in a moment.", "restoring");
  }

  /** The path of a household's file, which must be there: opening a missing one would start an empty ledger in its place. */
  private fileOf(id: string): string {
    const path = join(this.dataDir, this.get(id).file);
    // An empty file is as good as none: opening it would pass for a new household and hide what was lost.
    if (!existsSync(path) || statSync(path).size === 0) throw new HouseholdError("This household's data file is missing. Restore it from a backup.", "missing");
    return path;
  }

  /** The household's ledger. Throws MigrationGuardError when its data needs a decision first (use open() to ask). */
  ledger(id: string): Ledger {
    this.requireNotHeld(id);
    let l = this.open_.get(id);
    if (!l) {
      l = new Ledger(openDb(this.fileOf(id)));
      this.open_.set(id, l);
    }
    return l;
  }

  /** Like ledger(), but reports what needs a decision instead of throwing. Changes nothing until it is ready. */
  open(id: string): { ledger: Ledger } | { issues: MigrationIssue[] } {
    return this.openWith(id, []);
  }

  /** Accepts the named kinds of issue, applies the migrations, and returns the same shape as open(). */
  accept(id: string, kinds: MigrationIssue["kind"][]): { ledger: Ledger } | { issues: MigrationIssue[] } {
    return this.openWith(id, kinds);
  }

  private openWith(id: string, accept: MigrationIssue["kind"][]): { ledger: Ledger } | { issues: MigrationIssue[] } {
    this.requireNotHeld(id);
    const cached = this.open_.get(id);
    if (cached) return { ledger: cached };
    try {
      const l = new Ledger(openDb(this.fileOf(id), { accept }));
      this.open_.set(id, l);
      return { ledger: l };
    } catch (e) {
      if (e instanceof MigrationGuardError) return { issues: e.issues };
      throw e;
    }
  }

  create(name: string, opts: NewHousehold = {}): Household {
    const h = this.add(name, {}, opts);
    this.undoing(h, opts, () => {
      makeDatabase(join(this.dataDir, h.file));
      this.ledger(h.id);
    });
    return h;
  }

  /**
   * A copy of a household under a new name. Without connections, the copy keeps every account and transaction but
   * not the bank links, so it never syncs. With them, it shares the same SimpleFIN link and syncs only when asked.
   */
  clone(id: string, name: string, opts: NewHousehold & { includeConnections?: boolean } = {}): Household {
    const source = this.ledger(id);
    const h = this.add(name, { origin: `clone:${id}`, autoSync: false }, opts);
    const path = join(this.dataDir, h.file);
    this.undoing(h, opts, () => {
      source.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
      markDev(path);
      const copy = this.ledger(h.id);
      if (!opts.includeConnections) copy.db.exec("DELETE FROM source_accounts; DELETE FROM data_sources; UPDATE ai_providers SET api_key_enc = NULL;");
      // A copy starts with every AI feature off (like daily sync): a new household chooses for itself.
      copy.db.exec("UPDATE ai_features SET enabled = 0");
    });
    return h;
  }

  /** A debug bundle (gzipped SQLite) opened as a household of its own. */
  openBundle(gz: Uint8Array, name: string, opts: NewHousehold = {}): Household {
    let bytes: Buffer;
    try {
      bytes = gunzipSync(gz);
    } catch {
      throw new HouseholdError("That isn't a gmoney debug bundle (it isn't a .gz file).");
    }
    if (bytes.subarray(0, 16).toString("latin1") !== SQLITE_HEADER) throw new HouseholdError("That isn't a gmoney debug bundle (no database inside).");
    const broken = "That bundle's database couldn't be opened as a gmoney household.";
    // Unpacked beside the other households, checked and stripped like a gmoney file (a crafted one could hold anything),
    // and only then listed.
    const staged = join(this.dataDir, `.opening-${randomUUID()}.db`);
    try {
      writeFileSync(staged, bytes, { mode: 0o600 });
      this.checkOutside(staged, broken);
      markDev(staged);
      return this.adopt(staged, name, { origin: "bundle", autoSync: false }, opts, broken);
    } finally {
      for (const ext of ["", "-wal", "-shm"]) rmSync(staged + ext, { force: true });
    }
  }

  /** Refuses a database from outside that isn't safely gmoney's, and strips what could connect or share. */
  private checkOutside(path: string, refusal: string) {
    try {
      cleanOutsideDatabase(path);
    } catch (e) {
      console.warn("[households] refused a file:", (e as Error).message);
      // A full disk isn't the file's fault.
      if (/database or disk is full/i.test((e as Error).message)) throw new HouseholdError("There isn't enough disk space to open that file.");
      throw new HouseholdError(refusal);
    }
  }

  /** Lists a checked database as a new household and moves it into place. */
  private adopt(path: string, name: string, extra: Partial<Household>, opts: NewHousehold, refusal: string): Household {
    const h = this.add(name, extra, opts);
    this.undoing(h, opts, () => {
      renameSync(path, join(this.dataDir, h.file));
      try {
        // A file from a newer or different version may need a decision, shown on the decision screen.
        const r = this.open(h.id);
        if ("ledger" in r) r.ledger.listAccounts();
      } catch {
        throw new HouseholdError(refusal);
      }
    });
    return h;
  }

  /**
   * A gmoney file (or any gmoney database) opened as a new household. `path` is a copy the caller made inside the data
   * folder; it is checked and stripped of bank links and models before the household is listed, then moved into place.
   * Unlike a bundle it isn't dev data, and daily sync is on.
   */
  openFile(path: string, name: string, opts: NewHousehold = {}): Household {
    const refused = "That file couldn't be opened as a gmoney household.";
    this.checkOutside(path, refused);
    return this.adopt(path, name, { origin: "file" }, opts, refused);
  }

  update(id: string, patch: { name?: string; autoSync?: boolean }, opts: Pick<NewHousehold, "among"> = {}): Household {
    const h = this.get(id);
    if (patch.name != null) h.name = checkName(patch.name, this.others(opts.among, id));
    if (patch.autoSync != null) h.autoSync = !!patch.autoSync;
    this.save();
    return { ...h };
  }

  /** Removed from the list; the file moves to households/removed so it can still be recovered by hand. */
  remove(id: string) {
    const h = this.get(id);
    this.requireNotHeld(id);
    if (this.list_.length === 1) throw new HouseholdError("This is the only household, so it can't be removed.");
    this.open_.get(id)?.db.close();
    this.open_.delete(id);
    const dir = join(this.dataDir, "households", "removed");
    mkdirSync(dir, { recursive: true });
    for (const ext of ["", "-wal", "-shm"]) {
      const from = join(this.dataDir, h.file + ext);
      if (existsSync(from)) renameSync(from, join(dir, `${h.id}-${Date.now()}.db${ext}`));
    }
    this.list_ = this.list_.filter((x) => x.id !== id);
    this.save();
  }

  private others(among?: string[], except?: string) {
    return this.list_.filter((x) => x.id !== except && (!among || among.includes(x.id)));
  }

  private add(name: string, extra: Partial<Household>, opts: NewHousehold = {}): Household {
    const id = randomUUID();
    mkdirSync(join(this.dataDir, "households"), { recursive: true });
    const h: Household = { id, name: checkName(name, this.others(opts.among)), file: join("households", `${id}.db`), autoSync: true, createdAt: new Date().toISOString(), ...extra };
    opts.claim?.(id);
    this.list_.push(h);
    try {
      this.save();
    } catch (e) {
      this.list_ = this.list_.filter((x) => x.id !== id);
      try {
        opts.release?.(id);
      } catch (cleanup) {
        console.error(`Couldn't take back the claim on a household that wasn't made (${id}):`, cleanup);
      }
      throw e;
    }
    return h;
  }

  /**
   * The rest of making a new household. If it fails, everything done for it is undone, last first: the file, the
   * listing, then the owner's claim. The failure itself is what the caller sees, even when the cleanup fails too.
   */
  private undoing(h: Household, opts: NewHousehold, make: () => void) {
    try {
      make();
    } catch (e) {
      try {
        this.open_.get(h.id)?.db.close();
        this.open_.delete(h.id);
        for (const ext of ["", "-wal", "-shm"]) rmSync(join(this.dataDir, h.file + ext), { force: true });
      } catch (cleanup) {
        console.error(`Couldn't delete the file of a household that wasn't made (${h.file}):`, cleanup);
      }
      try {
        this.unlist(h.id, opts);
      } catch (cleanup) {
        console.error(`Couldn't take a household that wasn't made off the list (${h.id}):`, cleanup);
      }
      throw e;
    }
  }

  /** The claim goes only once the list no longer names the household: one listed with no owner could be handed over. */
  private unlist(id: string, opts: NewHousehold) {
    this.list_ = this.list_.filter((x) => x.id !== id);
    this.save();
    opts.release?.(id);
  }

  private save() {
    const tmp = this.registry + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.list_, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.registry);
  }
}

/**
 * A household's file has something in it from the start (a database with no tables yet), so that an empty file always
 * means something went wrong. A file that already has data is left alone.
 */
function makeDatabase(path: string) {
  if (!existsSync(path) || statSync(path).size === 0) openDbRaw(path).close();
}

/** Clones and bundles are disposable copies: mark them dev data so a dev build migrates them without asking. */
function markDev(path: string) {
  const db = openDbRaw(path);
  try {
    markDevData(db);
  } finally {
    db.close();
  }
}

function checkName(name: string, others: Household[]) {
  const n = String(name ?? "").trim();
  if (!n) throw new HouseholdError("Give the household a name.");
  if (n.length > 60) throw new HouseholdError("Household names can be up to 60 characters.");
  if (others.some((o) => o.name.toLowerCase() === n.toLowerCase())) throw new HouseholdError(`There's already a household called "${n}".`);
  return n;
}
