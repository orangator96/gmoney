import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Backups, Households, Users } from "../src/index.ts";

/** Set while the disk the restored copy is written to is "full". */
const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const { Writable } = await import("node:stream");
  return {
    ...fs,
    createWriteStream: (path: string, opts: any) =>
      disk.full && path.endsWith(".restoring")
        ? new Writable({ write: (_chunk, _enc, done) => done(Object.assign(new Error("no space left"), { code: "ENOSPC" })) })
        : fs.createWriteStream(path, opts),
  };
});

describe("restoring onto a full disk", () => {
  it("says the disk is full, not that the backup is damaged, and changes nothing", async () => {
    const data = mkdtempSync(join(tmpdir(), "gmoney-full-"));
    try {
      writeFileSync(join(data, "secret.key"), "a".repeat(44));
      const households = new Households(data);
      households.ledger("home").execute({ type: "createAccount", name: "Before", accountType: "checking" } as any, "user");
      const backups = new Backups(households, Users.open(data), { dir: join(data, "backups") });
      const made = await backups.make();
      households.ledger("home").execute({ type: "createAccount", name: "After", accountType: "checking" } as any, "user");
      vi.spyOn(console, "error").mockImplementation(() => {});
      disk.full = true;
      await expect(backups.restore(made.id, "home")).rejects.toThrow("Nothing was changed: the disk is full.");
      expect(households.ledger("home").listAccounts().map((a) => a.name).sort()).toEqual(["After", "Before"]);
    } finally {
      disk.full = false;
      rmSync(data, { recursive: true, force: true });
    }
  });
});
