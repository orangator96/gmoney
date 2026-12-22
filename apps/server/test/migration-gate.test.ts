import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Households, MIGRATIONS, migrate, openDbRaw } from "@gmoney/core";
import { signedInApp } from "./helpers/auth.ts";

// Tests run from source (a dev build). mise may set the override; clear it and restore it afterwards.
const saved = process.env.GMONEY_ALLOW_DEV_MIGRATION;
beforeEach(() => {
  delete process.env.GMONEY_ALLOW_DEV_MIGRATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.GMONEY_ALLOW_DEV_MIGRATION;
  else process.env.GMONEY_ALLOW_DEV_MIGRATION = saved;
});

/** "home" holds release data with migrations pending (blocked); "B" is a fresh, working household. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  const db = openDbRaw(join(dir, "ledger.db"));
  migrate(db, MIGRATIONS.slice(0, 1), { env: {}, channel: "release" });
  db.close();
  const households = new Households(dir);
  const b = households.create("B");
  const h = signedInApp({ dir, households });
  const req = (path: string, id: string, init?: RequestInit) => h.req(path, { ...init, household: id });
  return { households, b, req, syncDue: h.syncDue };
}

describe("migration gate", () => {
  it("blocks only the household that needs a decision", async () => {
    const { b, req } = setup();
    const blocked = await req("/state", "home");
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toMatchObject({ code: "migration_blocked", issues: [{ kind: "unreleased" }], build: { channel: "dev" } });
    expect(await (await req("/health", "home")).json()).toEqual({ ok: true, blocked: true });
    expect((await req("/households", "home")).status).toBe(200);
    expect((await req("/state", b.id)).status).toBe(200);
    expect(await (await req("/migration", "home")).json()).toMatchObject({ issues: [{ kind: "unreleased" }] });
    expect(await (await req("/migration", b.id)).json()).toMatchObject({ issues: [] });
  });

  it("accepting opens the household; the sync loop skips it until then", async () => {
    const { req, syncDue } = setup();
    expect(await syncDue()).toEqual([]);
    const refused = await req("/migration", "home", { method: "POST", body: JSON.stringify({ accept: [] }) });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "migration_blocked", issues: [{ kind: "unreleased" }] });
    const ok = await req("/migration", "home", { method: "POST", body: JSON.stringify({ accept: ["unreleased"] }) });
    expect(await ok.json()).toEqual({ ok: true });
    expect((await req("/state", "home")).status).toBe(200);
    // A second accept (another browser) finds nothing pending.
    expect(await (await req("/migration", "home", { method: "POST", body: JSON.stringify({ accept: ["unreleased"] }) })).json()).toEqual({ ok: true });
  });

  it("a household with two issues opens after accepting each in turn, even one at a time", async () => {
    const { households, req } = setup();
    households.get("home");
    const db = openDbRaw(join(households.dataDir, "ledger.db"));
    db.exec("INSERT INTO schema_migrations (version, applied_at, checksum, channel) VALUES (9999, 'x', 'x', 'release')");
    db.close();
    const post = (accept: string[]) => req("/migration", "home", { method: "POST", body: JSON.stringify({ accept }) });
    const first = await post(["newer"]);
    expect(first.status).toBe(409);
    expect((await first.json()).issues.map((i: any) => i.kind)).toEqual(["unreleased"]);
    expect(await (await post(["unreleased"])).json()).toEqual({ ok: true });
    expect((await req("/state", "home")).status).toBe(200);
  });

  it("cloning a blocked household answers 409 migration_blocked, not 500", async () => {
    const { req } = setup();
    const res = await req("/households/home/clone", "home", { method: "POST", body: JSON.stringify({ name: "Copy" }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "migration_blocked", issues: [{ kind: "unreleased" }] });
  });

  it("the daily sync still runs household B while A is blocked, and logs the skip once", async () => {
    const { households, b, syncDue } = setup();
    households.ledger(b.id).createDataSource("simplefin", "Bank", "not-a-real-link");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = await syncDue();
      await syncDue();
      expect(first.map((r) => r.household)).toEqual(["B"]);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes("skipping")).length).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });
});
