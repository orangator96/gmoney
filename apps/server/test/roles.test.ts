import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Ledger, Secrets, openDb, type Role } from "@gmoney/core";
import { OWNER_ONLY, PERSONAL_WRITES, createApi } from "../src/app.ts";
import { SESSION_COOKIE } from "../src/auth/session.ts";
import { checkDefaultHousehold } from "../src/households.ts";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

const offline = async () => {
  throw new Error("no network in tests");
};
const ledgerApi = () => {
  const L = new Ledger(openDb(":memory:"));
  return createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-roles-")), "secret.key")), { fetch: offline as any, refreshWaiting: false }).api;
};
/** Every route of the ledger API, with its parameters filled in. A new one is picked up by itself. */
const routes = (api: ReturnType<typeof ledgerApi>) => [...new Set(api.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path.replace(/:\w+/g, "x")}`))].map((x) => x.split(" ") as [string, string]);

describe("what each role may do", () => {
  it("gates every route of the ledger API, including ones added later", async () => {
    const api = ledgerApi();
    const list = routes(api);
    expect(list.length).toBeGreaterThan(50);
    // The patterns still name real routes.
    for (const p of [...OWNER_ONLY, ...PERSONAL_WRITES]) expect(list.some(([, path]) => p.test(path)), String(p)).toBe(true);

    for (const role of ["view-only", "member", "owner"] as Role[]) {
      for (const [method, path] of list) {
        const ownerOnly = OWNER_ONLY.some((p) => p.test(path));
        const write = method !== "GET" && !PERSONAL_WRITES.some((p) => p.test(path));
        const want = role === "owner" ? null : ownerOnly ? "owner_only" : write && role === "view-only" ? "view_only" : null;
        // Allowed reads need no request; the live stream would never end.
        if (!want && method === "GET") continue;
        const res = await api.request(path, { method, headers: { "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }) }, { userId: "u", role });
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        const got = body.code === "owner_only" || body.code === "view_only" ? body.code : null;
        expect(got, `${role} ${method} ${path}`).toBe(want);
        if (want) expect(res.status).toBe(403);
      }
    }
  });

  it("applies the signed-in person's role, their token's too, and keeps household admin for owners", async () => {
    const h = signedInApp();
    const b = h.households.create("B");
    h.users.addMembership(h.owner.id, b.id, "owner");
    const vic = addMember(h, "Vic", ["home"], "view-only");
    const sam = addMember(h, "Sam", ["home"], "member");
    const code = async (r: Response | Promise<Response>) => ((await (await r).json()) as any).code;
    const createAccount = { method: "POST", body: JSON.stringify({ type: "createAccount", name: "Checking" }) };

    expect(await code(vic.as("/commands", createAccount))).toBe("view_only");
    expect((await sam.as("/commands", createAccount)).status).toBe(200);
    expect((await vic.as("/state")).status).toBe(200);

    // A write token never goes beyond the role of the person it belongs to.
    const { token } = h.users.createToken(vic.id, { name: "t", scope: "write", householdId: null, expiresInDays: 30 });
    const bearer = (path: string, init: RequestInit = {}) => h.app.request(path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });
    expect(await code(bearer("/commands", createAccount))).toBe("view_only");
    expect(await code(bearer("/debug-bundle", { method: "POST" }))).toBe("owner_only");

    for (const who of [vic, sam]) {
      for (const [method, path] of [["PATCH", "/households/home"], ["DELETE", "/households/home"], ["POST", "/households/home/clone"], ["POST", "/migration"], ["POST", "/debug-bundle"]]) {
        const res = await who.as(path, { method, body: JSON.stringify({ name: "Mine" }) });
        expect([res.status, await code(res)], `${method} ${path}`).toEqual([403, "owner_only"]);
      }
    }
    expect((await h.req("/households/home", { method: "PATCH", body: JSON.stringify({ name: "Ours" }) })).status).toBe(200);
  });

  it("shows a shared model's usage by name only for households the model's owner is in", async () => {
    const h = signedInApp();
    const theirs = h.households.create("Secret");
    h.users.db
      .prepare("INSERT INTO ai_providers (id, owner_user_id, name, adapter, base_url, location, shared, created_at, updated_at) VALUES ('p', ?, 'M', 'openai', 'http://x', 'network', 1, 'now', 'now')")
      .run(h.owner.id);
    const day = new Date().toISOString().slice(0, 10);
    for (const id of ["home", theirs.id]) h.users.db.prepare("INSERT INTO ai_provider_usage (provider_id, household_id, day, calls) VALUES ('p', ?, ?, 1)").run(id, day);
    const res = await h.req("/ai/providers/p/usage");
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).usage.map((u: any) => u.household).sort()).toEqual(["Another household", "Home"]);
  });
});

describe("a household you're not in", () => {
  it("is out of reach of the server owner too, even with its cookie set by hand", async () => {
    const h = signedInApp();
    const robin = addMember(h, "Robin", [], "owner");
    const made = (await (await robin.as("/households", { method: "POST", body: JSON.stringify({ name: "Robin's" }) })).json()) as any;
    expect((await robin.as("/commands", { method: "POST", body: JSON.stringify({ type: "createAccount", name: "PiggyBank" }), household: made.id })).status).toBe(200);

    for (const [method, path] of [["PATCH", ""], ["DELETE", ""], ["POST", "/clone"]]) {
      expect((await h.req(`/households/${made.id}${path}`, { method, body: JSON.stringify({ name: "Peek" }) })).status, `${method} ${path}`).toBe(404);
    }
    expect((await h.req("/households/switch", { method: "POST", body: JSON.stringify({ id: made.id }) })).status).toBe(404);
    const listed = (await (await h.req("/households", { household: made.id })).json()) as any;
    expect(listed).toMatchObject({ current: "home", households: [{ id: "home" }] });
    for (const path of ["/state", "/transactions", "/changes?since=0"]) expect(await (await h.req(path, { household: made.id })).text(), path).not.toContain("PiggyBank");
    const bundle = (await (await h.req("/debug-bundle", { method: "POST", household: made.id })).json()) as any;
    expect(bundle.id).toBeTruthy();

    // A restart never hands it over.
    expect(h.users.assignOrphans(h.households.list().map((x) => x.id))).toEqual([]);
    expect(h.users.roleIn(h.owner.id, made.id)).toBeUndefined();
  });

  it("never reveals another household by refusing its name", async () => {
    const h = signedInApp();
    const robin = addMember(h, "Robin", [], "owner");
    const make = (name: string) => robin.as("/households", { method: "POST", body: JSON.stringify({ name }) });
    const made = (await (await make("Secret")).json()) as any;
    expect((await make("Home")).status).toBe(200); // the owner's "Home" is no business of theirs
    expect((await make("secret")).status).toBe(400); // their own names still differ
    expect((await h.req("/households", { method: "POST", body: JSON.stringify({ name: "Secret" }) })).status).toBe(200);
    expect((await h.req("/households/home", { method: "PATCH", body: JSON.stringify({ name: "Secret 2" }) })).status).toBe(200);
    expect(h.users.roleIn(robin.id, made.id)).toBe("owner");
  });

  it("finds the default and a named household only among the caller's own", async () => {
    const saved = process.env.GMONEY_HOUSEHOLD;
    try {
      const h = signedInApp();
      const cabin = h.households.create("Cabin");
      h.users.addMembership(h.owner.id, cabin.id, "owner");
      process.env.GMONEY_HOUSEHOLD = "Cabin";
      const robin = addMember(h, "Robin", [], "owner");
      await robin.as("/households", { method: "POST", body: JSON.stringify({ name: "Cabin" }) });
      expect(((await (await h.req("/households")).json()) as any).current).toBe(cabin.id);
      const { token } = h.users.createToken(h.owner.id, { name: "t", scope: "read", householdId: null, expiresInDays: 30 });
      const bearer = (household?: string) => h.app.request("/households", { headers: { authorization: `Bearer ${token}`, ...(household ? { "x-gmoney-household": household } : {}) } });
      expect(((await (await bearer()).json()) as any).current).toBe(cabin.id);
      expect(((await (await bearer("cabin")).json()) as any).current).toBe(cabin.id);
      // Two of their own with one name (as joining by invite will allow) is never guessed.
      h.users.addMembership(h.owner.id, h.households.create("Cabin", { among: [] }).id, "owner");
      const res = await bearer("Cabin");
      expect([res.status, ((await res.json()) as any).code]).toEqual([400, "ambiguous"]);
    } finally {
      if (saved === undefined) delete process.env.GMONEY_HOUSEHOLD;
      else process.env.GMONEY_HOUSEHOLD = saved;
    }
  });

  it("starts with a configured name that means two, and logs both ids", () => {
    const saved = process.env.GMONEY_HOUSEHOLD;
    try {
      const h = signedInApp();
      const ids = [h.households.create("Cabin").id, h.households.create("Cabin", { among: [] }).id];
      process.env.GMONEY_HOUSEHOLD = "Cabin";
      const lines: string[] = [];
      expect(() => checkDefaultHousehold(h.households, (l) => lines.push(l))).not.toThrow();
      expect(lines).toHaveLength(1);
      for (const id of ids) expect(lines[0]).toContain(id);
    } finally {
      if (saved === undefined) delete process.env.GMONEY_HOUSEHOLD;
      else process.env.GMONEY_HOUSEHOLD = saved;
    }
  });

  it("says the same about removing your last household whether or not others exist", async () => {
    const h = signedInApp();
    addMember(h, "Robin", [h.households.create("Robin's").id], "owner");
    const res = await h.req("/households/home", { method: "DELETE" });
    expect([res.status, ((await res.json()) as any).error]).toEqual([400, "This is your only household, so it can't be removed."]);
  });

  it("doesn't show a token's household by name to someone who has left it", async () => {
    const h = signedInApp();
    const sam = addMember(h, "Sam", ["home"]);
    h.users.createToken(sam.id, { name: "t", scope: "read", householdId: "home", expiresInDays: 30 });
    h.users.db.prepare("DELETE FROM memberships WHERE user_id = ?").run(sam.id);
    expect(((await (await sam.as("/auth/tokens")).json()) as any).tokens[0].household.name).toBe("Another household");
  });

  it("answers no_household for someone who has none, and an empty list", async () => {
    const h = signedInApp();
    const robin = addMember(h, "Robin", []);
    expect(await (await robin.as("/households")).json()).toEqual({ current: null, households: [] });
    for (const path of ["/state", "/migration", "/health"]) {
      const res = await robin.as(path);
      expect([res.status, ((await res.json()) as any).code], path).toEqual([404, "no_household"]);
    }
    const signOut = await h.app.request("/auth/methods", { headers: { cookie: `${SESSION_COOKIE}=token-Robin` } });
    expect(signOut.status).toBe(200);
  });

  it("closes the live stream of someone removed from the household", async () => {
    vi.useFakeTimers();
    try {
      const h = signedInApp();
      const sam = addMember(h, "Sam", ["home"]);
      const reader = (await sam.as("/stream")).body!.getReader();
      await reader.read();
      h.users.db.prepare("DELETE FROM memberships WHERE user_id = ?").run(sam.id);
      const next = reader.read();
      await vi.advanceTimersByTimeAsync(26_000);
      expect((await next).done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
