import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Households, Users } from "@gmoney/core";
import { toolSpecs } from "@gmoney/mcp";
import { mcpEnabled } from "../src/auth/assistants.ts";
import { createLimits } from "../src/auth/ratelimit.ts";
import { mcpRoute } from "../src/mcp.ts";
import { signedInApp } from "./helpers/auth.ts";
import { addMember } from "./helpers/members.ts";

const SHARED = "t".repeat(24);
const dirs: string[] = [];
const newDir = () => {
  const d = mkdtempSync(join(tmpdir(), "gmoney-assistants-"));
  dirs.push(d);
  return d;
};

/** A signed-in owner, and /mcp on the same users database, as the server mounts it. */
function setup() {
  const dir = newDir();
  const h = signedInApp({ dir });
  const limits = createLimits();
  const root = new Hono();
  root.route("/mcp", mcpRoute(h.households, h.users, limits));
  const token = h.users.createToken(h.owner.id, { name: "a", scope: "suggest", householdId: null, expiresInDays: 90 }).token;
  const mcp = (method = "POST", bearer = token) =>
    root.request("http://localhost/mcp", {
      method,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost", authorization: `Bearer ${bearer}` },
      body: method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) : undefined,
    });
  const get = async () => (await (await h.req("/auth/assistants")).json()) as { on: boolean; locked: boolean; shares: { id: string; label: string; example: string }[] };
  const put = (on: unknown, init: RequestInit = {}) => h.req("/auth/assistants", { method: "PUT", body: JSON.stringify({ on }), ...init });
  const logged = () => h.users.authLog().map((r) => r.kind).filter((k) => String(k).startsWith("assistants_"));
  return { ...h, token, mcp, get, put, logged };
}

/** The same data folder after a restart: users.db is closed and read from disk again. `h.users` is unusable afterwards. */
function restart(h: ReturnType<typeof setup>) {
  h.users.db.close();
  const households = new Households(h.dir);
  const root = new Hono();
  root.route("/mcp", mcpRoute(households, Users.open(h.dir, { env: {}, channel: "dev" }), createLimits()));
  return () =>
    root.request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost", authorization: `Bearer ${h.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
}

beforeEach(() => {
  vi.stubEnv("GMONEY_MCP", undefined);
  vi.stubEnv("GMONEY_MCP_TOKEN", SHARED);
  vi.stubEnv("GMONEY_HOUSEHOLD", undefined);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("the switch and GMONEY_MCP", () => {
  // variable, stored choice, whether /mcp is on, whether the switch is locked
  it.each([
    [undefined, undefined, false, false],
    [undefined, true, true, false],
    [undefined, false, false, false],
    ["yes", undefined, false, false],
    ["1", undefined, true, false],
    ["1", true, true, false],
    ["1", false, false, false],
    ["0", undefined, false, true],
    ["0", true, false, true],
    ["0", false, false, true],
  ] as const)("GMONEY_MCP=%s with a stored %s: on %s, locked %s, after a restart too", async (env, stored, on, locked) => {
    const h = setup();
    if (stored !== undefined) h.users.setAssistants(h.owner.id, stored, false);
    vi.stubEnv("GMONEY_MCP", env);
    expect(await h.get()).toMatchObject({ on, locked });
    expect((await h.mcp()).status).toBe(on ? 200 : 404);
    expect((await restart(h)()).status).toBe(on ? 200 : 404);
  });

  it("takes effect on the next request; off is 404 for every method and revokes nothing", async () => {
    const h = setup();
    expect((await h.mcp()).status).toBe(404);
    expect((await h.put(true)).status).toBe(200);
    expect((await h.mcp()).status).toBe(200);
    expect((await h.mcp("POST", SHARED)).status).toBe(200);
    expect(await (await h.put(false)).json()).toMatchObject({ on: false, locked: false });
    for (const method of ["GET", "POST", "DELETE"]) {
      expect((await h.mcp(method)).status).toBe(404);
      expect((await h.mcp(method, SHARED)).status).toBe(404);
    }
    expect((await h.app.request("/state", { headers: { authorization: `Bearer ${h.token}` } })).status).toBe(200);
    await h.put(true);
    expect((await h.mcp()).status).toBe(200);
  });
});

describe("PUT /api/auth/assistants", () => {
  const refused = async (h: ReturnType<typeof setup>, res: Response, status: number, code: string) => {
    expect(res.status).toBe(status);
    expect(((await res.json()) as any).code).toBe(code);
    expect(h.users.assistantsChoice()).toBeUndefined();
    expect(h.logged()).toEqual([]);
  };

  it("is refused to someone who doesn't run the server, who can still read it", async () => {
    const h = setup();
    const sam = addMember(h, "Sam", ["home"], "owner");
    await refused(h, await sam.as("/auth/assistants", { method: "PUT", body: JSON.stringify({ on: true }) }), 403, "forbidden");
    expect((await sam.as("/auth/assistants")).status).toBe(200);
  });

  it("is refused to a write token, from another origin, without a session, and when locked", async () => {
    const h = setup();
    const write = h.users.createToken(h.owner.id, { name: "w", scope: "write", householdId: null, expiresInDays: 90 }).token;
    await refused(h, await h.put(true, { headers: { authorization: `Bearer ${write}` } }), 403, "session_required");
    await refused(h, await h.put(true, { headers: { origin: "http://evil.example" } }), 403, "bad_origin");
    await refused(h, await h.put(true, { headers: { cookie: "" } }), 401, "signed_out");
    vi.stubEnv("GMONEY_MCP", "0");
    await refused(h, await h.put(true), 409, "locked");
  });

  it("needs a real boolean", async () => {
    const h = setup();
    for (const on of ["true", 1, null, undefined]) await refused(h, await h.put(on), 400, "bad_request");
  });

  it("logs each change with who made it, and saying the same again stores it without a log line", async () => {
    const h = setup();
    await h.put(false);
    expect(h.users.assistantsChoice()).toBe(false);
    expect(h.logged()).toEqual([]);
    await h.put(true);
    await h.put(true);
    await h.put(false);
    expect(h.logged()).toEqual(["assistants_off", "assistants_on"]);
    expect(h.users.authLog()[0]).toMatchObject({ kind: "assistants_off", user_id: h.owner.id });
  });

  it("with GMONEY_MCP=1, switching on changes nothing and switching off stays off", async () => {
    vi.stubEnv("GMONEY_MCP", "1");
    const h = setup();
    await h.put(true);
    expect(h.logged()).toEqual([]);
    await h.put(false);
    expect(h.logged()).toEqual(["assistants_off"]);
    expect((await restart(h)()).status).toBe(404);
  });
});

describe("what it shares", () => {
  it("lists the data class of every tool an assistant can call, and household names", async () => {
    const { get } = setup();
    const ids = (await get()).shares.map((s) => s.id);
    const used = new Set(toolSpecs({ kind: "mcp" }, "suggest").flatMap((t) => t.dataClasses));
    expect(ids.toSorted()).toEqual([...used, "households"].toSorted());
    expect((await get()).shares.at(-1)).toEqual({ id: "households", label: "Household names", example: "Home" });
  });
});

describe("with the users database blocked", () => {
  it("is 503 under GMONEY_MCP=1, else 404", async () => {
    const app = new Hono();
    app.route("/mcp", mcpRoute(new Households(newDir()), undefined, createLimits()));
    for (const [env, status] of [["1", 503], [undefined, 404], ["0", 404]] as const) {
      vi.stubEnv("GMONEY_MCP", env);
      expect((await app.request("http://localhost/mcp", { method: "POST" })).status).toBe(status);
    }
    expect(mcpEnabled(undefined)).toBe(false);
  });
});
