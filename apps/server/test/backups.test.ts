import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";
import { createLimits } from "../src/auth/ratelimit.ts";
import { mcpRoute } from "../src/mcp.ts";

const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>;
const post = (body: unknown = {}) => ({ method: "POST", body: JSON.stringify(body) });

/** The owner runs the server and owns Home. Sam owns a household of their own, and is a member of Home. */
async function setup() {
  const h = signedInApp();
  const private_ = h.households.create("Sam's secret place");
  const sam = addMember(h, "Sam", [private_.id], "owner");
  h.users.addMembership(sam.id, "home", "member");
  h.households.ledger("home").execute({ type: "createAccount", name: "Before", accountType: "checking" } as any, "user");
  const made = await json(h.req("/backups", post()));
  return { h, sam, private: private_.id, id: made.id as string };
}

describe("backup routes", () => {
  it("lets only whoever runs the server make, set, download and delete backups", async () => {
    const { h, sam, private: theirs, id } = await setup();
    for (const [path, init] of [["/backups", post()], ["/backups/settings", { method: "PATCH", body: "{}" }], [`/backups/${id}/download`, {}], [`/backups/${id}`, { method: "DELETE" }]] as const) {
      const res = await sam.as(path, { ...init, household: theirs });
      expect([path, res.status]).toEqual([path, 403]);
    }
    expect((await json(h.req("/backups/settings", { method: "PATCH", body: JSON.stringify({ every: "week", keep: 14 }) })))).toEqual({ every: "week", keep: 14 });
    expect((await h.req("/backups/settings", { method: "PATCH", body: JSON.stringify({ keep: 9 }) })).status).toBe(400);
    for (const bad of ["..%2Fusers", "nothing"]) expect((await h.req(`/backups/${bad}/download`)).status).toBe(404);
  });

  it("refuses tokens everywhere", async () => {
    const { h, id } = await setup();
    const { token } = h.users.createToken(h.owner.id, { name: "t", scope: "write", householdId: null, expiresInDays: null });
    const auth = { headers: { authorization: `Bearer ${token}` } };
    for (const [path, method] of [["/backups", "GET"], ["/backups", "POST"], [`/backups/${id}/download`, "GET"], [`/backups/${id}/restore`, "POST"]] as const) {
      const res = await h.app.request(path, { method, ...auth });
      expect([path, method, res.status]).toEqual([path, method, 403]);
    }
  });

  it("shows a household owner only their household's backups, with no sizes and no other household", async () => {
    const { h, sam, private: theirs, id } = await setup();
    const mine = await json(sam.as("/backups", { household: theirs }));
    expect(mine.server).toBeUndefined();
    expect(mine.backups).toEqual([{ id, at: expect.any(String), kind: "manual", canRestore: true, downloadedAt: null, deleted: false }]);
    expect(JSON.stringify(mine)).not.toContain(theirs);
    // A member of Home isn't an owner of it.
    expect((await sam.as("/backups", { household: "home" })).status).toBe(403);
    const all = await json(h.req("/backups"));
    expect(all.server).toMatchObject({ every: "day", keep: 7, running: false, lastError: null });
    expect(all.backups[0].bytes).toBeGreaterThan(0);
    expect(JSON.stringify(all)).not.toContain(theirs);
  });

  it("logs a download before sending it, and every household owner sees it, also after the backup is deleted", async () => {
    const { h, sam, private: theirs, id } = await setup();
    const res = await h.req(`/backups/${id}/download`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="gmoney-backup-${id}.tar.gz"`);
    expect((await res.arrayBuffer()).byteLength).toBe(Number(res.headers.get("content-length")));
    expect(h.users.authLog(5).some((e: any) => e.kind === "backup_downloaded")).toBe(true);
    expect((await json(sam.as("/backups", { household: theirs }))).backups[0].downloadedAt).toEqual(expect.any(String));
    expect((await h.req(`/backups/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await json(sam.as("/backups", { household: theirs }))).backups).toEqual([expect.objectContaining({ id, deleted: true, canRestore: false, downloadedAt: expect.any(String) })]);
  });

  it("refuses a download over plain HTTP at a public address", async () => {
    const { h, id } = await setup();
    const res = await h.req(`http://money.example.com/backups/${id}/download`, { headers: { origin: "http://money.example.com", host: "money.example.com" } });
    expect(res.status).toBe(403);
    expect((await json(res.clone())).code).toBe("insecure");
    expect(h.users.backupDownloads().size).toBe(0);
  });

  it("restores only for an owner of the open household, and tells its open tabs", async () => {
    const { h, sam, private: theirs, id } = await setup();
    // The server owner isn't a member of Sam's household, and a cookie naming it is ignored.
    const other = await h.req(`/backups/${id}/restore`, { ...post({ household: theirs }), household: theirs });
    expect(other.status).toBe(409);
    expect((await sam.as(`/backups/${id}/restore`, { ...post({ household: "home" }), household: "home" })).status).toBe(403);

    h.households.ledger("home").execute({ type: "createAccount", name: "After", accountType: "checking" } as any, "user");
    const stream = await h.req("/stream");
    const reader = stream.body!.getReader();
    await reader.read(); // the sequence number it starts with
    expect((await h.req(`/backups/${id}/restore`, post({ household: "home" }))).status).toBe(200);
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain("event: restored");
    const state = await json(h.req("/state"));
    expect(state.accounts.map((a: any) => a.name)).toEqual(["Before"]);
  });

  it("refuses a restore while the bank is being connected or synced", async () => {
    const { h, id } = await setup();
    let answer!: (r: Response) => void;
    const asked = vi.fn(() => new Promise<Response>((r) => (answer = r)));
    vi.stubGlobal("fetch", asked);
    try {
      const connecting = h.req("/sources/simplefin", post({ setupToken: Buffer.from("https://bridge.example/claim/x").toString("base64") }));
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      const res = await h.req(`/backups/${id}/restore`, post({ household: "home" }));
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("busy");
      answer(new Response("no", { status: 403 }));
      await connecting;
    } finally {
      vi.unstubAllGlobals();
    }
    expect((await h.req(`/backups/${id}/restore`, post({ household: "home" }))).status).toBe(200);
  });

  it("leaves the household's open streams alone when a restore is refused as busy", async () => {
    const { h, id } = await setup();
    const stream = await h.req("/stream");
    const reader = stream.body!.getReader();
    await reader.read(); // the sequence number it starts with
    const backing = h.req("/backups", post());
    await vi.waitFor(() => expect(h.backups.running).toBe(true), { interval: 1 });
    expect((await h.req(`/backups/${id}/restore`, post({ household: "home" }))).status).toBe(409);
    await backing;
    // A change still reaches the stream, so it was never closed.
    h.households.ledger("home").execute({ type: "createAccount", name: "After", accountType: "checking" } as any, "user");
    const next = await reader.read();
    expect(next.done).toBe(false);
    expect(new TextDecoder().decode(next.value)).toContain("event: seq");
    await reader.cancel();
  });

  it("says which household a backup left out, only to someone who is in it", async () => {
    const { h, sam, private: theirs } = await setup();
    h.households.hold(theirs)();
    rmSync(join(h.dir, h.households.get(theirs).file));
    await h.req("/backups", post());
    const owner = await json(h.req("/backups"));
    expect(owner.server.incomplete).toMatchObject({ names: [], others: 1 });
    expect(JSON.stringify(owner)).not.toContain("secret place");
    const mine = await json(sam.as("/backups", { household: theirs }));
    expect(mine.backups[0]).toMatchObject({ canRestore: false, missing: { names: ["Sam's secret place"], others: 0 } });
  });

  it("answers an assistant 503 while the household is being restored", async () => {
    const { h } = await setup();
    const { token } = h.users.createToken(h.owner.id, { name: "a", scope: "read", householdId: null, expiresInDays: null });
    vi.stubEnv("GMONEY_MCP", "1");
    const release = h.households.hold("home");
    try {
      const res = await mcpRoute(h.households, h.users, createLimits()).request("/", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(res.status).toBe(503);
      expect((await json(res)).code).toBe("restoring");
    } finally {
      release();
      vi.unstubAllEnvs();
    }
  });

  it("answers 503 for a household while it is being restored, and leaves the others alone", async () => {
    const { h, sam, private: theirs } = await setup();
    const release = h.households.hold("home");
    const res = await h.req("/state");
    expect(res.status).toBe(503);
    expect((await json(res.clone())).code).toBe("restoring");
    expect((await sam.as("/state", { household: theirs })).status).toBe(200);
    release();
    expect((await h.req("/state")).status).toBe(200);
  });
});
