import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Makes the next writes of a matching file fail after writing part of it, as a full disk would. */
const disk = vi.hoisted(() => ({ full: undefined as ((path: string) => boolean) | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (path: string, data: any, opts?: any) => {
      if (!disk.full?.(String(path))) return fs.writeFileSync(path, data, opts);
      fs.writeFileSync(path, "partial", opts);
      throw new Error("ENOSPC: no space left on device");
    },
  };
});
const { Households } = await import("../src/index.ts");

afterEach(() => {
  disk.full = undefined;
  vi.restoreAllMocks();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "gmoney-rollback-"));
  const households = new Households(dir);
  households.ledger("home");
  const held = new Set<string>();
  const opts = { claim: (id: string) => void held.add(id), release: (id: string) => void held.delete(id) };
  const files = () => readdirSync(join(dir, "households")).sort();
  const listed = () => (JSON.parse(readFileSync(join(dir, "households.json"), "utf8")) as { id: string }[]).map((h) => h.id);
  /** Nothing of the household that failed is left: no claim, no listing (in memory or on disk), no file. */
  const nothingLeft = () => {
    expect([...held]).toEqual([]);
    expect(households.list().map((h) => h.id)).toEqual(["home"]);
    expect(listed()).toEqual(["home"]);
    expect(existsSync(join(dir, "households")) ? files() : []).toEqual([]);
  };
  return { households, opts, held, listed, nothingLeft };
}

const bundle = gzipSync(Buffer.from("SQLite format 3\u0000 and more"));

describe("a household that can't be made leaves nothing behind", () => {
  it("a bundle whose file can't be written, with the disk's own error", () => {
    const t = setup();
    disk.full = (p) => p.endsWith(".db");
    expect(() => t.households.openBundle(bundle, "B", t.opts)).toThrow("ENOSPC");
    t.nothingLeft();
  });

  it("a clone that fails part way", () => {
    const t = setup();
    const source = t.households.ledger("home");
    const exec = source.db.exec.bind(source.db);
    vi.spyOn(source.db, "exec").mockImplementation((sql: string) => {
      exec(sql);
      if (sql.startsWith("VACUUM INTO")) throw new Error("the copy failed");
    });
    expect(() => t.households.clone("home", "Copy", t.opts)).toThrow("the copy failed");
    t.nothingLeft();
  });

  it("a new household whose database can't be opened", () => {
    const t = setup();
    vi.spyOn(t.households, "ledger").mockImplementation(() => {
      throw new Error("no database");
    });
    expect(() => t.households.create("New", t.opts)).toThrow("no database");
    t.nothingLeft();
  });

  it("a list that can't be saved", () => {
    const t = setup();
    disk.full = (p) => p.endsWith("households.json.tmp");
    expect(() => t.households.create("New", t.opts)).toThrow("ENOSPC");
    t.nothingLeft();
  });

  it("reports the failed save even when taking the claim back fails too", () => {
    const t = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    disk.full = (p) => p.endsWith("households.json.tmp");
    const release = () => {
      throw new Error("release failed");
    };
    expect(() => t.households.create("New", { ...t.opts, release })).toThrow("ENOSPC");
  });

  it("keeps the claim when the list can't be cleaned up, and still reports the first failure", () => {
    const t = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(t.households, "ledger").mockImplementation(() => {
      disk.full = (p) => p.endsWith("households.json.tmp");
      throw new Error("no database");
    });
    expect(() => t.households.create("New", t.opts)).toThrow("no database");
    // Still listed on disk, so it keeps its owner: listed with none, it could be handed to someone else.
    expect(t.listed()).toHaveLength(2);
    expect(t.held.size).toBe(1);
  });
});
