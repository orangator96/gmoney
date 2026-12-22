import { describe, expect, it } from "vitest";
import { Ledger, openDb } from "@gmoney/core";
import { createApi } from "../src/app.ts";
import { freshApp, signedInApp } from "./helpers/auth.ts";

type R = { method: string; path: string };
const walk = (routes: R[]) => {
  const seen = new Set<string>();
  return routes
    .filter((r) => r.method !== "ALL" && r.path !== "*" && !r.path.endsWith("/*"))
    .filter((r) => (seen.has(r.method + r.path) ? false : (seen.add(r.method + r.path), true)));
};
const fill = (p: string) => p.replace(/:[A-Za-z]+/g, "x");

// Open without a session: the auth routes that make a session, and a bare health check.
const PUBLIC = new Set(["GET /auth/status", "POST /auth/setup/check", "POST /auth/setup/open", "POST /auth/setup/password", "POST /auth/setup/passkey/options", "POST /auth/setup/passkey/verify", "POST /auth/passkey/options", "POST /auth/passkey/verify", "POST /auth/password"]);

describe("everything is behind sign-in", () => {
  it("every route of createApi, called without a session, is 401 signed_out (health says only ok)", async () => {
    const h = freshApp();
    const inner = createApi(new Ledger(openDb(":memory:")), h.secrets, { refreshWaiting: false });
    const routes = walk(inner.api.routes as R[]);
    expect(routes.length).toBeGreaterThan(30);
    for (const r of routes) {
      const res = await h.call(fill(r.path), { method: r.method, body: r.method === "GET" ? undefined : "{}" });
      if (r.path === "/health") {
        expect(await res.json()).toEqual({ ok: true });
        continue;
      }
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
      expect((await res.json()).code, `${r.method} ${r.path}`).toBe("signed_out");
    }
  });

  it("every route of the household app is 401 signed_out unless it is a sign-in route", async () => {
    const h = signedInApp();
    const routes = walk(h.app.routes as R[]).filter((r) => r.path !== "/health");
    expect(routes.length).toBeGreaterThan(12);
    for (const r of routes) {
      const res = await h.req(fill(r.path), { method: r.method, body: r.method === "GET" ? undefined : "{}", headers: { cookie: "" } });
      const body = await res.json().catch(() => ({}));
      if (PUBLIC.has(`${r.method} ${r.path}`)) expect(body.code, `${r.method} ${r.path}`).not.toBe("signed_out");
      else {
        expect(res.status, `${r.method} ${r.path}`).toBe(401);
        expect(body.code, `${r.method} ${r.path}`).toBe("signed_out");
      }
    }
    // an unknown path is no way around it, and a garbage or expired cookie is no session
    expect((await h.req("/nothing/here", { headers: { cookie: "" } })).status).toBe(401);
    expect((await h.req("/state", { headers: { cookie: "gmoney_session=garbage" } })).status).toBe(401);
    expect((await h.req("/state")).status).toBe(200);
    expect(await (await h.req("/health", { headers: { cookie: "" } })).json()).toEqual({ ok: true });
  });
});

describe("read and suggest tokens never write", () => {
  const reach = async (scope: "read" | "suggest") => {
    const h = signedInApp();
    const t = h.users.createToken(h.owner.id, { name: `scope-${scope}`, scope, householdId: null, expiresInDays: null }).token;
    const call = (path: string, method: string) => h.app.request(path, { method, body: method === "GET" || method === "HEAD" ? undefined : "{}", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" } });
    return { h, call };
  };

  for (const scope of ["read", "suggest"] as const) {
    it(`a ${scope} token gets 403 read_only_token on every non-GET route of createApi and the household app`, async () => {
      const { h, call } = await reach(scope);
      const inner = createApi(new Ledger(openDb(":memory:")), h.secrets, { refreshWaiting: false });
      const routes = [...walk(inner.api.routes as R[]), ...walk(h.app.routes as R[])].filter((r) => r.method !== "GET" && r.method !== "HEAD" && r.path !== "/health");
      expect(routes.length).toBeGreaterThan(30);
      for (const r of routes) {
        const res = await call(fill(r.path), r.method);
        const body = await res.json().catch(() => ({}));
        expect(res.status, `${r.method} ${r.path}`).toBe(403);
        // /auth/* refuses any Bearer header first; everything else is the scope check
        expect(body.code, `${r.method} ${r.path}`).toBe(r.path.startsWith("/auth") ? "session_required" : "read_only_token");
      }
      for (const path of ["/state", "/accounts", "/households", "/categories"]) expect((await call(path, "GET")).status, path).toBe(200);
    });
  }

  it("a write token is let through the scope check", async () => {
    const h = signedInApp();
    const t = h.users.createToken(h.owner.id, { name: "w", scope: "write", householdId: null, expiresInDays: null }).token;
    const res = await h.app.request("/commands", { method: "POST", body: JSON.stringify({ type: "createAccount", name: "Checking" }), headers: { authorization: `Bearer ${t}`, "content-type": "application/json" } });
    expect(res.status).toBe(200);
  });
});

describe("who did it", () => {
  it("commands from a signed-in user are recorded as user:<id>", async () => {
    const h = signedInApp();
    const res = await h.req("/commands", { method: "POST", body: JSON.stringify({ type: "createAccount", name: "Checking" }) });
    expect(res.status).toBe(200);
    const actors = h.households.ledger("home").db.prepare("SELECT DISTINCT actor FROM events WHERE type LIKE 'account.%'").all() as { actor: string }[];
    expect(actors.map((a) => a.actor)).toEqual([`user:${h.owner.id}`]);
    const batch = await h.req("/commands/batch", { method: "POST", body: JSON.stringify({ commands: [{ type: "createAccount", name: "Savings" }] }) });
    expect(batch.status).toBe(200);
    const all = h.households.ledger("home").db.prepare("SELECT DISTINCT actor FROM events").all() as { actor: string }[];
    expect(all.every((a) => a.actor === `user:${h.owner.id}` || a.actor === "system")).toBe(true);
  });
});
