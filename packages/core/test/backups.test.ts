import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import * as tar from "tar-stream";
import { Backups, Households, Users, addEvalResult, openDb, q, startEvalRun, type BackupOptions, type Ledger } from "../src/index.ts";

let root: string;
let data: string;
let households: Households;
let users: Users;
let now: Date;

const make = (opts: Partial<BackupOptions> = {}) => new Backups(households, users, { dir: join(data, "backups"), now: () => now, ...opts });
const names = (l: Ledger) => l.listAccounts().map((a) => a.name).sort();
const addAccount = (l: Ledger, name: string) => l.execute({ type: "createAccount", name, accountType: "checking" } as any, "user");

beforeEach(() => {
  delete process.env.GMONEY_SECRET_KEY;
  root = mkdtempSync(join(tmpdir(), "gmoney-backup-"));
  data = join(root, "data");
  households = new Households(data);
  users = Users.open(data);
  writeFileSync(join(data, "secret.key"), "a".repeat(44));
  now = new Date("2026-03-10T12:00:00");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Unpacks a backup into an empty folder, as the README says to. */
async function unpackAll(path: string, to: string) {
  const extract = tar.extract();
  const done = pipeline(createReadStream(path), createGunzip(), extract);
  for await (const entry of extract) {
    const out = join(to, entry.header.name);
    mkdirSync(join(out, ".."), { recursive: true });
    await pipeline(entry, createWriteStream(out));
  }
  await done;
}

describe("making a backup", () => {
  it("holds every database as it was at one moment, and starts a server when unpacked", async () => {
    addAccount(households.ledger("home"), "Checking");
    const other = households.create("Cabin");
    addAccount(households.ledger(other.id), "Jar");
    const backups = make();
    const running = backups.make();
    addAccount(households.ledger("home"), "Added while it ran");
    const made = await running;
    expect(made.households.sort()).toEqual(["home", other.id].sort());
    expect(statSync((await backups.file(made.id)).path).mode & 0o777).toBe(0o600);
    expect(readdirSync(backups.dir).filter((f) => f.startsWith(".tmp"))).toEqual([]);

    const fresh = join(root, "fresh");
    mkdirSync(fresh);
    await unpackAll((await backups.file(made.id)).path, fresh);
    expect(existsSync(join(fresh, "secret.key"))).toBe(true);
    const restored = new Households(fresh);
    expect(names(restored.ledger("home"))).toContain("Checking");
    expect(names(restored.ledger(other.id))).toEqual(["Jar"]);
    Users.open(fresh);
  });

  it("keeps a model test on your own rows, with its results", async () => {
    const home = households.ledger("home");
    startEvalRun(home, { id: "run", feature: "categorize", provider_id: "p", model: "m", location: "network", suite: "categorize-history-v1", source: "history", started_at: "2026-03-10T00:00:00Z", gmoney_version: null });
    addEvalResult(home, "run", { case_id: "row", passed: true, confident: false, invalid: false, latency_ms: 1, tokens_in: 1, tokens_out: 1, output: { guess: "c", right: "c" } }, true);
    const backups = make();
    const fresh = join(root, "fresh");
    mkdirSync(fresh);
    await unpackAll((await backups.file((await backups.make()).id)).path, fresh);
    expect(q.all(new Households(fresh).ledger("home").db, "SELECT case_id FROM ai_eval_results")).toEqual([{ case_id: "row" }]);
  });

  it("includes a household waiting on a migration decision without migrating it", async () => {
    const other = households.create("Old");
    households.hold(other.id)(); // close it
    const path = join(data, other.file);
    const db = openDb(path);
    db.prepare("INSERT INTO schema_migrations (version, applied_at, checksum, channel) VALUES (999, 'x', 'x', 'release')").run();
    db.close();
    const made = await make().make();
    expect(made.households).toContain(other.id);
    expect("issues" in households.open(other.id)).toBe(true);
  });

  it("leaves no backup after a full disk or a damaged database, records why, and clears it on success", async () => {
    let free = 0;
    const backups = make({ freeBytes: () => free });
    await expect(backups.make()).rejects.toMatchObject({ code: "failed" });
    expect(backups.lastError()?.message).toBe("the disk is full");
    expect(await backups.list()).toEqual([]);
    free = Number.MAX_SAFE_INTEGER;
    await backups.make();
    expect(backups.lastError()).toBeNull();

    // Damage users.db in a table nothing reads on the way to copying it: only the copy's check can find it.
    users.db.exec("CREATE TABLE filler (x TEXT)");
    for (let i = 0; i < 40; i++) users.db.prepare("INSERT INTO filler VALUES (?)").run("x".repeat(1000));
    users.db.close();
    const path = join(data, "users.db");
    const whole = readFileSync(path);
    const bytes = Buffer.from(whole);
    bytes.fill(0x5a, whole.length - 4096 * 3);
    writeFileSync(path, bytes);
    users = Users.open(data);
    now = new Date(now.getTime() + 60_000);
    await expect(make().make()).rejects.toMatchObject({ code: "failed" });
    users.db.close();
    writeFileSync(path, whole);
    users = Users.open(data);
    expect(await make().list()).toHaveLength(1);
    expect(backups.lastError()?.message).toMatch(/damaged|failed its check/);
    expect(readdirSync(backups.dir).filter((f) => f.startsWith(".tmp"))).toEqual([]);
  });

  const spoil = (file: string) => {
    const path = join(data, file);
    const bytes = readFileSync(path);
    bytes.fill(0x5a, 4096, 4096 * 6);
    writeFileSync(path, bytes);
    return bytes;
  };

  it("leaves out a household that is damaged or missing, says which, and leaves its file alone", async () => {
    const damaged = households.create("Damaged");
    const gone = households.create("Gone");
    households.hold(damaged.id)();
    households.hold(gone.id)();
    const bytes = spoil(damaged.file);
    rmSync(join(data, gone.file));
    const backups = make();
    const made = await backups.make();
    expect(made.households).toEqual(["home"]);
    expect(made.missing.sort()).toEqual([damaged.id, gone.id].sort());
    expect(backups.lastError()).toBeNull();
    expect((await backups.list())[0]!.missing).toHaveLength(2);
    expect(readFileSync(join(data, damaged.file))).toEqual(bytes);
  });

  it("never prunes the only backup that still holds a household", async () => {
    const other = households.create("Cabin");
    const backups = make();
    backups.setSettings({ keep: 3 });
    now = new Date(2026, 2, 1, 12);
    await backups.runDue(6);
    now = new Date(2026, 2, 2, 12);
    await backups.runDue(6);
    households.hold(other.id)();
    spoil(other.file);
    for (let d = 3; d <= 8; d++) {
      now = new Date(2026, 2, d, 12);
      await backups.runDue(6);
    }
    const list = await backups.list();
    // The newest three, and the newest one that has the household.
    expect(list.map((b) => b.at.slice(8, 10))).toEqual(["08", "07", "06", "02"]);
    expect(list.at(-1)!.households).toContain(other.id);
  });

  it("records a backup folder that can't be written", async () => {
    writeFileSync(join(root, "not-a-folder"), "");
    const backups = make({ dir: join(root, "not-a-folder") });
    await expect(backups.make()).rejects.toMatchObject({ code: "failed" });
    expect(backups.lastError()?.message).toBe("the backup folder can't be written");
  });

  it("refuses a second one while one runs", async () => {
    const backups = make();
    const first = backups.make();
    await expect(backups.make()).rejects.toMatchObject({ code: "busy" });
    await first;
  });

  it("answers 'not found' to an id that isn't a backup, whatever it looks like", async () => {
    const backups = make();
    await expect(backups.file("../users")).rejects.toMatchObject({ code: "not_found" });
    await expect(backups.remove("../users")).rejects.toMatchObject({ code: "not_found" });
    expect(existsSync(join(data, "users.db"))).toBe(true);
  });
});

describe("the schedule", () => {
  const day = (d: number, h = 12) => new Date(2026, 2, d, h);

  it("is due once a day after the sync hour, and not again after a restart", async () => {
    now = day(10, 5);
    expect(await make().runDue(6)).toBe(false);
    now = day(10, 7);
    expect(await make().runDue(6)).toBe(true);
    now = day(10, 23);
    expect(await make().runDue(6)).toBe(false); // a new Backups stands for a restarted server
    now = day(11, 7);
    expect(await make().runDue(6)).toBe(true);
  });

  it("waits a week when weekly and never runs when off", async () => {
    const backups = make();
    backups.setSettings({ every: "week" });
    now = day(10);
    expect(await backups.runDue(6)).toBe(true);
    now = day(16);
    expect(backups.due(6)).toBe(false);
    now = day(17);
    expect(backups.due(6)).toBe(true);
    backups.setSettings({ every: "off" });
    expect(backups.due(6)).toBe(false);
    expect(() => backups.setSettings({ keep: 5 })).toThrow(/Keep/);
  });

  it("deletes only the oldest scheduled ones beyond the number kept", async () => {
    const backups = make();
    backups.setSettings({ keep: 3 });
    now = day(1);
    const byHand = await backups.make();
    for (let d = 2; d <= 6; d++) {
      now = day(d);
      await backups.runDue(6);
    }
    const list = await backups.list();
    expect(list.filter((b) => b.kind === "daily").map((b) => b.at.slice(8, 10))).toEqual(["06", "05", "04"]);
    expect(list.some((b) => b.id === byHand.id)).toBe(true);
  });

  it("keeps a deleted backup listed for 30 days when it had been downloaded", async () => {
    const backups = make();
    const kept = await backups.make();
    now = day(11);
    const gone = await backups.make();
    users.logBackupDownload("u1", kept.id, day(11));
    await backups.remove(kept.id);
    await backups.remove(gone.id);
    expect(await backups.list()).toEqual([expect.objectContaining({ id: kept.id, deleted: true, downloadedAt: expect.any(String) })]);
    now = new Date(2026, 3, 12);
    expect(await backups.list()).toEqual([]);
  });
});

describe("restoring a household", () => {
  it("brings back the earlier rows, leaves everything else alone and makes a backup first", async () => {
    addAccount(households.ledger("home"), "Before");
    const other = households.create("Cabin");
    addAccount(households.ledger(other.id), "Jar");
    const backups = make();
    const made = await backups.make();
    addAccount(households.ledger("home"), "After");
    households.hold(other.id)();
    const usersFiles = () => ["users.db", "users.db-wal"].map((f) => (existsSync(join(data, f)) ? readFileSync(join(data, f)) : null));
    const usersBefore = usersFiles();
    const untouched = [readFileSync(join(data, other.file)), readFileSync(join(data, "households.json"))];
    const usersRows = () => q.all(users.db, "SELECT * FROM known_households");
    const before = usersRows();
    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, "home");
    expect(names(households.ledger("home"))).toEqual(["Before"]);
    expect(readFileSync(join(data, other.file))).toEqual(untouched[0]);
    expect(readFileSync(join(data, "households.json"))).toEqual(untouched[1]);
    expect(usersRows()).toEqual(before);
    expect(usersFiles()).toEqual(usersBefore);
    const restoreBackup = (await backups.list()).find((b) => b.kind === "restore")!;
    now = new Date(now.getTime() + 60_000);
    await backups.restore(restoreBackup.id, "home");
    expect(names(households.ledger("home"))).toEqual(["After", "Before"]);
  });

  it("refuses a household the backup doesn't hold", async () => {
    const backups = make();
    const made = await backups.make();
    const later = households.create("Later");
    await expect(backups.restore(made.id, later.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps only the newest five backups made before a restore", async () => {
    addAccount(households.ledger("home"), "Checking");
    const backups = make();
    const made = await backups.make();
    for (let i = 1; i <= 7; i++) {
      now = new Date(now.getTime() + 60_000);
      await backups.restore(made.id, "home");
    }
    expect((await backups.list()).filter((b) => b.kind === "restore")).toHaveLength(5);
  });

  for (const step of ["checkpointed", "linked", "renamed", "opened"] as const) {
    it(`leaves the household as it was when the swap fails after "${step}"`, async () => {
      addAccount(households.ledger("home"), "Before");
      const made = await make().make();
      addAccount(households.ledger("home"), "After");
      now = new Date(now.getTime() + 60_000);
      const backups = make({ onSwapStep: (s) => { if (s === step) throw new Error("boom"); } });
      await expect(backups.restore(made.id, "home")).rejects.toThrow();
      expect(names(households.ledger("home"))).toEqual(["After", "Before"]);
      expect(readdirSync(data).filter((f) => /restor/.test(f))).toEqual([]);
    });

    it(`starts with the whole old or new file when the process dies after "${step}"`, async () => {
      addAccount(households.ledger("home"), "Before");
      const made = await make().make();
      addAccount(households.ledger("home"), "After");
      now = new Date(now.getTime() + 60_000);
      const dead = join(root, `dead-${step}`);
      // The folder as it is at that moment is what a restarted server would find.
      await make({ onSwapStep: (s) => { if (s === step) cpSync(data, dead, { recursive: true }); } }).restore(made.id, "home");
      const again = new Households(dead);
      new Backups(again, users, { dir: join(dead, "backups") }).cleanup();
      expect(readdirSync(dead).filter((f) => /restor/.test(f))).toEqual([]);
      expect(names(again.ledger("home"))).toEqual(step === "checkpointed" || step === "linked" ? ["After", "Before"] : ["Before"]);
    });
  }

  it("keeps the household offline while it runs, and restores one whose file went missing", async () => {
    addAccount(households.ledger("home"), "Before");
    const backups = make();
    const made = await backups.make();
    now = new Date(now.getTime() + 60_000);
    const running = backups.restore(made.id, "home");
    expect(() => households.ledger("home")).toThrow(/being restored/);
    await running;

    households.hold("home")();
    rmSync(join(data, "ledger.db"));
    expect(() => households.ledger("home")).toThrow(/missing/);
    expect(existsSync(join(data, "ledger.db"))).toBe(false);
    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, "home");
    expect(names(households.ledger("home"))).toEqual(["Before"]);
  });

  it("refuses a backup with a flipped bit, even far from the end", async () => {
    addAccount(households.ledger("home"), "Before");
    const other = households.create("Big");
    const big = households.ledger(other.id);
    big.db.exec("CREATE TABLE filler (x BLOB)");
    big.db.prepare("INSERT INTO filler VALUES (randomblob(2000000))").run();
    const made = await make().make();
    addAccount(households.ledger("home"), "After");
    const path = (await make().file(made.id)).path;
    const bytes = readFileSync(path);
    bytes[bytes.length - 100_000]! ^= 1; // in the other household's random bytes: only the checksum can tell
    writeFileSync(path, bytes);
    now = new Date(now.getTime() + 60_000);
    await expect(make().restore(made.id, "home")).rejects.toThrow(/damaged/);
    expect(names(households.ledger("home"))).toEqual(["After", "Before"]);
  });

  it("sets aside a stray -wal left beside a missing file", async () => {
    addAccount(households.ledger("home"), "Before");
    const backups = make();
    const made = await backups.make();
    addAccount(households.ledger("home"), "After");
    const wal = readFileSync(join(data, "ledger.db-wal"));
    households.hold("home")();
    rmSync(join(data, "ledger.db"));
    writeFileSync(join(data, "ledger.db-wal"), wal);
    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, "home");
    expect(names(households.ledger("home"))).toEqual(["Before"]);
    expect(existsSync(join(data, "ledger.db-wal.orphan"))).toBe(true);
  });

  it("keeps today's AI switches and retention, and drops AI text kept longer", async () => {
    const L = households.ledger("home");
    q.run(L.db, "INSERT INTO ai_calls (id, feature, location, started_at, status, request_body, body_expires_at) VALUES ('c', 'ask', 'cloud', '2026-03-01T00:00:00.000Z', 'ok', 'secret text', '2026-04-01T00:00:00.000Z')");
    const backups = make();
    const made = await backups.make();
    const today = households.ledger("home").db;
    q.run(today, "INSERT INTO ai_settings (key, value) VALUES ('similar_guess', 'off'), ('log_retention_days', '0')");
    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, "home");
    const db = households.ledger("home").db;
    expect(Object.fromEntries(q.all(db, "SELECT key, value FROM ai_settings").map((r) => [r.key, r.value]))).toEqual({ similar_guess: "off", log_retention_days: "0" });
    expect(q.all(db, "SELECT request_body, body_expires_at FROM ai_calls")).toEqual([{ request_body: null, body_expires_at: null }]);
  });

  it("restores a damaged household and keeps the damaged file aside", async () => {
    const other = households.create("Cabin");
    addAccount(households.ledger(other.id), "Jar");
    const backups = make();
    const made = await backups.make();
    households.hold(other.id)();
    const path = join(data, other.file);
    const bytes = readFileSync(path);
    bytes.fill(0x5a, 4096, 4096 * 6);
    writeFileSync(path, bytes);
    const asides = () => readdirSync(join(data, "households")).filter((f) => f.includes(".damaged-") && !f.endsWith("-wal"));
    const failing = make({ onSwapStep: (s) => { if (s === "renamed") throw new Error("boom"); } });
    now = new Date(now.getTime() + 60_000);
    await expect(failing.restore(made.id, other.id)).rejects.toThrow(/as it was/);
    expect(readFileSync(path)).toEqual(bytes);
    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, other.id);
    expect(names(households.ledger(other.id))).toEqual(["Jar"]);
    backups.cleanup();
    expect(asides().length).toBeGreaterThan(0);
    for (const f of asides()) expect(readFileSync(join(data, "households", f))).toEqual(bytes);
  });

  const HARM: Record<string, (bytes: Buffer) => Buffer> = {
    "an overwritten header": (b) => b.fill(0x5a, 0, 100),
    "zeros": (b) => b.fill(0),
    "half of it cut off": (b) => b.subarray(0, b.length / 2),
    "all but one page cut off": (b) => b.subarray(0, 4096),
    "nothing in it": () => Buffer.alloc(0),
    "text in its place": () => Buffer.from("not a database\n"),
    "an unknown file format": (b) => b.fill(0xff, 44, 48),
  };
  it.each(Object.keys(HARM))("leaves out, leaves alone and restores a household file with %s", async (how) => {
    const other = households.create("Cabin");
    addAccount(households.ledger(other.id), "Jar");
    const backups = make();
    const made = await backups.make();
    households.hold(other.id)();
    const path = join(data, other.file);
    const bytes = HARM[how]!(readFileSync(path));
    writeFileSync(path, bytes);
    // A -wal left by a process that stopped: it must survive too.
    const wal = Buffer.alloc(64, 7);
    writeFileSync(`${path}-wal`, wal);
    now = new Date(now.getTime() + 60_000);
    expect((await backups.make()).missing).toEqual([other.id]);
    expect(readFileSync(path)).toEqual(bytes);
    expect(readFileSync(`${path}-wal`)).toEqual(wal);

    const failing = make({ onSwapStep: (s) => { if (s === "renamed") throw new Error("boom"); } });
    now = new Date(now.getTime() + 60_000);
    await expect(failing.restore(made.id, other.id)).rejects.toThrow(/as it was/);
    expect(readFileSync(path)).toEqual(bytes);
    expect(readFileSync(`${path}-wal`)).toEqual(wal);

    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, other.id);
    expect(names(households.ledger(other.id))).toEqual(["Jar"]);
    const kept = readdirSync(join(data, "households")).filter((f) => f.includes(".damaged-") && !f.endsWith("-wal"));
    expect(kept.length).toBeGreaterThan(0);
    for (const f of kept) {
      expect(readFileSync(join(data, "households", f))).toEqual(bytes);
      expect(readFileSync(join(data, "households", `${f}-wal`))).toEqual(wal);
    }
  });

  it.each([["middle pages", 4096], ["header", 0]] as const)("keeps an open household's file and -wal as they were (damaged %s)", async (_, from) => {
    const other = households.create("Cabin");
    addAccount(households.ledger(other.id), "Jar");
    const backups = make();
    const made = await backups.make();
    const path = join(data, other.file);
    households.ledger(other.id).db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    addAccount(households.ledger(other.id), "Tin");
    const bytes = readFileSync(path);
    bytes.fill(0x5a, from, from + (from ? 4096 * 5 : 100));
    writeFileSync(path, bytes);
    const wal = readFileSync(`${path}-wal`);
    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, other.id);
    const kept = readdirSync(join(data, "households")).find((f) => f.includes(".damaged-") && !f.endsWith("-wal"));
    if (kept) {
      expect(readFileSync(join(data, "households", kept))).toEqual(bytes);
      expect(readFileSync(join(data, "households", `${kept}-wal`))).toEqual(wal);
    }
    expect(kept).toBeDefined();
  });

  it("doesn't open an emptied household file as a new one", () => {
    const other = households.create("Cabin");
    households.hold(other.id)();
    writeFileSync(join(data, other.file), "");
    expect(() => households.ledger(other.id)).toThrow(/missing/);
  });

  it("changes nothing when the backup is from a newer version", async () => {
    addAccount(households.ledger("home"), "Before");
    households.ledger("home").db.prepare("INSERT INTO schema_migrations (version, applied_at, checksum, channel) VALUES (999, 'x', 'x', 'dev')").run();
    const backups = make();
    const made = await backups.make();
    households.ledger("home").db.exec("DELETE FROM schema_migrations WHERE version = 999");
    addAccount(households.ledger("home"), "After");
    now = new Date(now.getTime() + 60_000);
    await expect(backups.restore(made.id, "home")).rejects.toThrow(/newer/);
    expect(names(households.ledger("home"))).toEqual(["After", "Before"]);
  });

  it("never turns on what was turned off or reconnects what was removed", async () => {
    const L = households.ledger("home");
    const kept = L.createDataSource("simplefin", "Kept", "old-secret");
    const dropped = L.createDataSource("simplefin", "Dropped", "dropped-secret");
    const account = addAccount(L, "Checking").result as { id: string };
    q.run(L.db, "INSERT INTO source_accounts (data_source_id, external_account_id, account_id) VALUES (?, 'x', ?)", dropped, account.id);
    const feature = (name: string, enabled: number, provider: string) =>
      q.run(L.db, "INSERT OR REPLACE INTO ai_features (feature, enabled, provider_id, model, consent_provider_id, consent_provider_epoch, consent_manifest_version, consented_at, created_at, updated_at, version) VALUES (?, ?, ?, 'old-model', ?, 1, 1, 'then', 'then', 'then', 1)", name, enabled, provider, provider);
    feature("same", 1, "p1");
    feature("off_now", 1, "p1");
    feature("moved", 1, "p1");
    const backups = make();
    const made = await backups.make();

    const now2 = households.ledger("home");
    q.run(now2.db, "UPDATE data_sources SET credentials = 'new-secret' WHERE id = ?", kept);
    q.run(now2.db, "DELETE FROM source_accounts");
    q.run(now2.db, "DELETE FROM data_sources WHERE id = ?", dropped);
    q.run(now2.db, "UPDATE ai_features SET model = 'new-model' WHERE feature = 'same'");
    q.run(now2.db, "UPDATE ai_features SET enabled = 0 WHERE feature = 'off_now'");
    q.run(now2.db, "UPDATE ai_features SET provider_id = 'p2' WHERE feature = 'moved'");
    now = new Date(now.getTime() + 60_000);
    await backups.restore(made.id, "home");

    const db = households.ledger("home").db;
    expect(q.all(db, "SELECT name, credentials FROM data_sources")).toEqual([{ name: "Kept", credentials: "new-secret" }]);
    expect(q.all(db, "SELECT * FROM source_accounts")).toEqual([]);
    const rows = Object.fromEntries(q.all(db, "SELECT * FROM ai_features").map((r) => [r.feature, r]));
    expect(rows.same).toMatchObject({ enabled: 1, model: "new-model" });
    expect(rows.off_now).toMatchObject({ enabled: 0, consented_at: null });
    expect(rows.moved).toMatchObject({ enabled: 0, consent_provider_id: null });
  });
});

describe("restoring a feature that follows Ask Glen", () => {
  const set = (feature: string, over: object) => {
    const L = households.ledger("home");
    const version = q.get(L.db, "SELECT version FROM ai_features WHERE feature = ?", feature)?.version as number | undefined;
    L.execute({ type: "setAiFeature", feature, version, manifestVersion: 1, ...over } as any, "user");
  };
  const where = (location: "network" | "cloud") => ({ providerLocation: location, providerEpoch: 1, consent: true });
  const row = (feature: string) => q.get(households.ledger("home").db, "SELECT enabled, model, consent_provider_id FROM ai_features WHERE feature = ?", feature)!;
  const setUp = async () => {
    set("ask", { providerId: "cloud", model: "old", enabled: true, ...where("cloud") });
    set("categorize", { follow: true, followed: "cloud", enabled: true, ...where("cloud") });
    return make().make();
  };

  it("switches it off when Ask Glen has moved since the backup", async () => {
    const made = await setUp();
    set("ask", { providerId: "home-model", model: "tiny", enabled: true, ...where("network") });
    await make().restore(made.id, "home");
    expect(row("categorize")).toMatchObject({ enabled: 0, consent_provider_id: null });
  });

  it("keeps it on with today's model when the provider is the same, even with Ask Glen off", async () => {
    const made = await setUp();
    set("ask", { model: "new", enabled: false });
    await make().restore(made.id, "home");
    expect(row("categorize")).toMatchObject({ enabled: 1, consent_provider_id: "cloud" });
    expect(row("ask")).toMatchObject({ enabled: 0, model: "new" });
  });
});
