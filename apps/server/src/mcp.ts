import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { randomUUID } from "node:crypto";
import { capScope, HouseholdError, MigrationGuardError, logAiCall, proposer, type Households, type TokenScope, type Users } from "@gmoney/core";
import { createMcpServer, type ToolLogEntry } from "@gmoney/mcp";
import { badToken, bearerLimited, bearerOf, resolveBearer } from "./auth/bearer.ts";
import { named } from "./households.ts";
import type { Limits } from "./auth/ratelimit.ts";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

/** GMONEY_MCP=1 turns /mcp on; what a client may do is its token's access level (read, or read and suggest). */
export const mcpEnabled = () => process.env.GMONEY_MCP === "1";

/** The client name an HTTP client may send when it has none to give at connect time (stateless requests carry none). */
const clientHeader = (v: string | undefined) => {
  const t = (v ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return t || undefined;
};

/** The optional shared fallback token, sent as `Authorization: Bearer <token>`; at least 24 characters, or it is ignored. */
const MIN_TOKEN = 24;
export const mcpToken = () => {
  const t = process.env.GMONEY_MCP_TOKEN ?? "";
  return t.length >= MIN_TOKEN ? t : undefined;
};
const sha = (s: string) => createHash("sha256").update(s).digest();
const tokenMatches = (header: string | undefined, token: string) => {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? "");
  return !!m && timingSafeEqual(sha(m[1].trim()), sha(token));
};

export const SHARED_TOKEN_HINT = "[mcp] a client used the shared GMONEY_MCP_TOKEN; make a personal token in Settings → API tokens and switch to it.";

/**
 * The MCP endpoint (POST /mcp), stateless: a new server and transport per request. Off unless GMONEY_MCP=1, and then
 * 404 for every method, so it never falls through to the web app. A client sends a personal API token as
 * `Authorization: Bearer gm_...` (made in Settings → API tokens): it acts as its user, in the households that token
 * reaches, with its access level. The shared GMONEY_MCP_TOKEN still works as a read-only fallback acting as the owner.
 * Failed tokens count against the same per-IP limit as /api. No users database (blocked): 503 users_blocked.
 */
export function mcpRoute(households: Households, users: Users | undefined, limits: Limits) {
  const app = new Hono();
  const json = (c: any, status: number, body: Record<string, unknown>) => c.json(body, status);
  let hinted = false;

  app.all(
    "*",
    async (c, next) => {
      if (!mcpEnabled()) return json(c, 404, { error: "Not found.", code: "not_found" });
      return next();
    },
    async (c, next) => {
      // DNS rebinding guard (required by the MCP spec): a browser-sent Origin must be the host it reached.
      const origin = c.req.header("origin");
      if (origin) {
        let host = "";
        try {
          host = new URL(origin).host;
        } catch {
          /* falls through to the refusal */
        }
        if (!host || host !== c.req.header("host")) return json(c, 403, { error: "That origin isn't allowed.", code: "forbidden_origin" });
      }
      if (c.req.method !== "POST") return c.body(null, 405, { Allow: "POST" });
      if (!users) return json(c, 503, { error: "gmoney's user database needs a decision before anyone can sign in. See the server log.", code: "users_blocked" });
      const secret = bearerOf(c);
      let who: { userId: string; tokenId?: string; scope: TokenScope; householdId: string | null };
      if (secret?.startsWith("gm_")) {
        const r = resolveBearer(c, users, limits, "mcp");
        if (!r.ok) return r.response;
        who = { userId: r.token.userId, tokenId: r.token.id, scope: r.token.scope, householdId: r.token.householdId };
      } else {
        const limited = bearerLimited(c, limits);
        if (limited) return limited;
        const shared = mcpToken();
        const owner = shared && secret !== undefined && tokenMatches(`Bearer ${secret}`, shared) ? users.owner() : undefined;
        if (!owner) return badToken(c, limits);
        if (!hinted) {
          hinted = true;
          console.warn(SHARED_TOKEN_HINT);
        }
        who = { userId: owner.id, scope: "read", householdId: null };
      }
      c.set("who" as never, who as never);
      return next();
    },
    bodyLimit({ maxSize: 1024 * 1024, onError: (c) => json(c, 413, { error: "That request is over 1 MB.", code: "too_large" }) }),
    async (c) => {
      const who = (c as any).get("who") as { userId: string; tokenId?: string; scope: TokenScope; householdId: string | null };
      const within = new Set(users!.tokenHouseholds(who));
      const allowed = () => households.list().filter((h) => within.has(h.id));
      const notFound = () => json(c, 404, { error: "There's no household with that id or name.", code: "not_found" });
      const want = c.req.header("x-gmoney-household") ?? c.req.query("household");
      let id: string;
      if (want) {
        let h;
        try {
          h = named(allowed(), want);
        } catch (e) {
          if (e instanceof HouseholdError) return json(c, 400, { error: e.message, code: e.code });
          throw e;
        }
        if (!h) return notFound();
        id = h.id;
      } else {
        const list = allowed();
        if (!list.length) return notFound();
        let def: string | undefined;
        try {
          def = households.defaultId(list.map((h) => h.id));
        } catch {
          def = undefined;
        }
        id = (list.find((h) => h.id === def) ?? list[0]!).id;
      }
      let opened;
      try {
        opened = households.open(id);
      } catch (e) {
        if (e instanceof MigrationGuardError) return json(c, 503, { error: e.message, code: "migration_blocked" });
        // Being restored, or its file is gone.
        if (e instanceof HouseholdError) return json(c, e.code === "restoring" ? 503 : 500, { error: e.message, code: e.code });
        throw e;
      }
      if ("issues" in opened) return json(c, 503, { error: "This household needs a decision in the app before it can be read.", code: "migration_blocked" });
      const ledger = opened.ledger;
      // Every outside tool call is one row in the AI call log (feature "mcp": the client in `client`, the tool in `model`).
      const log = (e: ToolLogEntry) =>
        logAiCall(ledger, {
          id: randomUUID(), feature: "mcp", provider_id: null, model: e.tool, location: null, client: e.client, started_at: new Date().toISOString(),
          duration_ms: e.durationMs, tokens_in: null, tokens_out: null, cost_estimate: null, status: e.ok ? "ok" : "error", data_classes: e.dataClasses,
        });
      // Suggest-scope tokens leave proposals through the household's live ledger, so open browsers hear about them. The
      // actor is the token's (user:<id>/token:<tid>), so the history can say which token an assistant used.
      const actor = `user:${who.userId}${who.tokenId ? `/token:${who.tokenId}` : ""}`;
      const server = createMcpServer({
        ledger,
        // Never beyond the person's role here: for view-only the suggest and write tools are refused and unlisted.
        scope: capScope(who.scope, users!.roleIn(who.userId, id)),
        households: { list: allowed, current: () => id },
        log,
        actor,
        propose: proposer(ledger),
        caller: { kind: "mcp", client: clientHeader(c.req.header("x-gmoney-client")) },
      });
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      try {
        await server.connect(transport);
        return await transport.handleRequest(c.req.raw);
      } finally {
        await transport.close().catch(() => {});
        await server.close().catch(() => {});
      }
    },
  );
  return app;
}
