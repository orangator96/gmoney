import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, Secrets, openDb } from "@gmoney/core";
import { createApi } from "../src/app.ts";

let L: Ledger;
let api: ReturnType<typeof createApi>["api"];
let acct: string;
const A = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-12-01T00:00:00.000Z";

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  api.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const row = (id: string) => L.getTransaction(id)!;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  api = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-undo-")), "secret.key")) as any, { refreshWaiting: false }).api;
  acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
  const st = L.db.prepare("INSERT INTO transactions (id, account_id, date, amount, bank_description, pending, approved, created_at, updated_at) VALUES (?, ?, ?, -100, 'COFFEE', 0, 0, ?, ?)");
  for (let i = 0; i < 4; i++) st.run(`t${i}`, acct, `2026-11-0${i + 1}`, NOW, NOW);
});

describe("actions over the API", () => {
  it("one header across two batch calls is one action, undone in one go", async () => {
    const approve = (id: string) => ({ type: "approve", id, version: row(id).version });
    const r1 = await post("/commands/batch", { commands: [approve("t0"), approve("t1")] }, { "x-gmoney-action": A });
    const r2 = await post("/commands/batch", { commands: [approve("t2")] }, { "x-gmoney-action": A });
    const b1 = (await r1.json()) as any;
    const b2 = (await r2.json()) as any;
    expect(b1).toMatchObject({ actionId: A, undoable: true });
    expect(b2).toMatchObject({ actionId: A, undoable: true });
    expect(["t0", "t1", "t2", "t3"].map((id) => row(id).approved)).toEqual([true, true, true, false]);

    const u = await post("/commands", { type: "undoAction", actionId: A });
    expect(u.status).toBe(200);
    const ub = (await u.json()) as any;
    expect(ub.result).toEqual({ undone: 3 });
    expect(ub.actionId).not.toBe(A);
    expect(["t0", "t1", "t2"].map((id) => row(id).approved)).toEqual([false, false, false]);

    // Redo: undo the undo.
    const redo = await post("/commands", { type: "undoAction", actionId: ub.actionId });
    expect(redo.status).toBe(200);
    expect(["t0", "t1", "t2"].map((id) => row(id).approved)).toEqual([true, true, true]);
  });

  it("makes an id per request without the header, and says when nothing can be undone", async () => {
    const r = (await (await post("/commands", { type: "approve", id: "t0", version: row("t0").version })).json()) as any;
    expect(r.actionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.undoable).toBe(true);
    const same = (await (await post("/commands", { type: "setMemo", id: "t1", version: row("t1").version, memo: null })).json()) as any;
    expect(same.undoable).toBe(false);
    const batch = (await (await post("/commands/batch", { commands: [{ type: "approve", id: "t0", version: 1 }] })).json()) as any;
    expect(batch.undoable).toBe(false);
  });

  it("rejects a header that isn't a UUID with 400, and an undone id with 409", async () => {
    const bad = await post("/commands", { type: "approve", id: "t0", version: 1 }, { "x-gmoney-action": "not-a-uuid" });
    expect(bad.status).toBe(400);
    expect(row("t0").approved).toBe(false);
    const badBatch = await post("/commands/batch", { commands: [{ type: "approve", id: "t0", version: 1 }] }, { "x-gmoney-action": "x" });
    expect(badBatch.status).toBe(400);

    await post("/commands", { type: "approve", id: "t0", version: row("t0").version }, { "x-gmoney-action": A });
    await post("/commands", { type: "undoAction", actionId: A });
    const reuse = await post("/commands", { type: "approve", id: "t1", version: row("t1").version }, { "x-gmoney-action": A });
    expect(reuse.status).toBe(409);
    expect(await reuse.json()).toMatchObject({ code: "already_undone" });
    expect(row("t1").approved).toBe(false);
  });

  it("answers 404, 409 already_undone and 409 undo_conflict with the changed rows", async () => {
    const missing = await post("/commands", { type: "undoAction", actionId: "22222222-2222-4222-8222-222222222222" });
    expect(missing.status).toBe(404);

    await post("/commands", { type: "approve", id: "t0", version: row("t0").version }, { "x-gmoney-action": A });
    L.db.prepare("UPDATE transactions SET approved = 0 WHERE id = 't0'").run();
    const conflict = await post("/commands", { type: "undoAction", actionId: A });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "undo_conflict", changed: ["t0"] });

    L.db.prepare("UPDATE transactions SET approved = 1 WHERE id = 't0'").run();
    expect((await post("/commands", { type: "undoAction", actionId: A })).status).toBe(200);
    const again = await post("/commands", { type: "undoAction", actionId: A });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "already_undone" });
  });

  it("puts the action id on /changes events", async () => {
    await post("/commands", { type: "approve", id: "t0", version: row("t0").version }, { "x-gmoney-action": A });
    const ch = (await (await api.request("/changes?since=0")).json()) as any;
    expect(ch.events.find((e: any) => e.type === "transaction.approved").actionId).toBe(A);
  });
});

describe("undo in a shared household", () => {
  const as = (userId: string, body: unknown, extra: { tokenId?: string; header?: string } = {}) =>
    api.request("/commands", { method: "POST", headers: { "content-type": "application/json", ...(extra.header ? { "x-gmoney-action": extra.header } : {}) }, body: JSON.stringify(body) }, { userId, role: "member", tokenId: extra.tokenId });

  it("is for the person who made the change, their tokens included", async () => {
    await as("dana", { type: "approve", id: "t0", version: row("t0").version }, { tokenId: "k", header: A });
    const other = await as("sam", { type: "undoAction", actionId: A });
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ code: "not_yours" });
    expect(row("t0").approved).toBe(true);
    expect((await as("dana", { type: "undoAction", actionId: A })).status).toBe(200);
    expect(row("t0").approved).toBe(false);
  });

  it("leaves changes from before sign-in open to anyone", async () => {
    L.execute({ type: "approve", id: "t0", version: row("t0").version }, "user", A);
    expect((await as("sam", { type: "undoAction", actionId: A })).status).toBe(200);
  });
});
