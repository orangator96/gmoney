import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { BUILD, MigrationGuardError, ProviderStore, type Backups, type Users } from "@gmoney/core";
import { openBackupsFromEnv, openHouseholdsFromEnv, openUsersFromEnv, snapshotWriter } from "@gmoney/core/config";
import { Claim } from "./auth/claim.ts";
import { createLimits } from "./auth/ratelimit.ts";
import { checkDefaultHousehold, createHouseholdApp } from "./households.ts";
import { mcpEnabled, mcpLocked } from "./auth/assistants.ts";
import { mcpRoute, mcpToken } from "./mcp.ts";
import { hourlyRun } from "./schedule.ts";

const { secrets, dataDir, households } = openHouseholdsFromEnv();
console.log(`gmoney ${BUILD.channel} build ${BUILD.commit}`);
checkDefaultHousehold(households);
// Open each auto-sync household now, so a household that needs a decision shows in the log rather than at 6am.
for (const h of households.list().filter((x) => x.autoSync)) {
  try {
    const r = households.open(h.id);
    if ("issues" in r) {
      console.warn(`[migration] household "${h.name}" is blocked until someone decides (open the app):`);
      for (const i of r.issues) console.warn(`  - ${i.kind}: ${i.message} (headless override: ${i.env}=1)`);
    }
  } catch (e) {
    console.error(`[households] couldn't open "${h.name}":`, (e as Error).message);
  }
}
const port = Number(process.env.PORT ?? 3000);

// The users database has the same migration guard as a household's, but nobody can sign in to decide, so a blocked
// one is decided headless only: log it and answer 503 users_blocked everywhere except health.
let users: Users | undefined;
try {
  users = openUsersFromEnv(dataDir);
} catch (e) {
  if (!(e instanceof MigrationGuardError)) throw e;
  console.warn("[migration] users.db is blocked until it is decided here (the app can't ask, since nobody can sign in):");
  for (const i of e.issues) console.warn(`  - ${i.kind}: ${i.message} (headless override: ${i.env}=1)`);
}

// One set of rate limits for /api and /mcp, so failed tokens count together.
const limits = createLimits();
let syncDue: () => Promise<any[]> = async () => [];
let fillDue: () => Promise<void> = async () => {};
let backups: Backups | undefined;
const app = new Hono();
if (users) {
  const claim = new Claim(users);
  claim.announce();
  // Households nobody owns (added by hand, or copied in from another install) go to the owner.
  const given = users.assignOrphans(households.list().map((h) => h.id));
  if (given.length) console.log(`[auth] gave ${given.length} household(s) without an owner to the owner.`);
  // Models saved in a household before they were set up once per server move over to the owner (once; harmless to repeat).
  try {
    const moved = new ProviderStore(users.db).moveFromHouseholds(households, secrets, users.owner()?.id);
    if (moved) console.log(`[ai] moved ${moved} model provider(s) from household databases to the server.`);
  } catch (e) {
    console.error("[ai] couldn't move model providers to the server:", e);
  }
  users.deleteExpired();
  setInterval(() => users!.deleteExpired(), 60 * 60 * 1000).unref();
  backups = openBackupsFromEnv(households, users);
  backups.cleanup();
  const made = createHouseholdApp(households, secrets, users, { onRaw: snapshotWriter(dataDir), claim, limits, backups });
  syncDue = made.syncDue;
  fillDue = made.fillDue;
  app.route("/api", made.app);
} else {
  const blocked = new Hono();
  blocked.get("/health", (c) => c.json({ ok: true, blocked: "users" }));
  blocked.all("*", (c) => c.json({ code: "users_blocked", error: "gmoney's user database needs a decision before anyone can sign in. See the server log." }, 503));
  app.route("/api", blocked);
}
// Registered before the static handler so /mcp never falls through to index.html; answers 404 while it's off.
app.route("/mcp", mcpRoute(households, users, limits));
// Said once at start; the switch in Settings takes effect on the next request without a restart.
const why = mcpLocked() ? "kept off by GMONEY_MCP=0" : users?.assistantsChoice() !== undefined ? "set in Settings" : process.env.GMONEY_MCP === "1" ? "GMONEY_MCP=1" : "not switched on";
console.log(
  mcpEnabled(users)
    ? `MCP: on /mcp, ${why} (personal API tokens from Settings)${mcpToken() ? "; the shared GMONEY_MCP_TOKEN is also accepted, read-only" : ""}`
    : `MCP: off, ${why}`,
);

// Serve the built web app when present (pnpm build). In development, Vite serves it instead.
// The container sets GMONEY_WEB_DIST, since the bundled server no longer sits next to apps/web.
const webDist = resolve(process.env.GMONEY_WEB_DIST ?? resolve(import.meta.dirname, "../../web/dist"));
if (existsSync(webDist)) {
  const root = relative(process.cwd(), webDist);
  app.use("/*", serveStatic({ root }));
  app.get("*", serveStatic({ path: join(root, "index.html") }));
}

// Every hour: the backup if one is due, then the daily sync of any source not yet synced today, both after SYNC_HOUR
// (default 6). The backup goes first, so there is always a copy from before the day's bank rows. Then the budget's
// automatic filling, for money the sync brought or that was already there.
const syncHour = Number(process.env.SYNC_HOUR ?? 6);
const tick = async () => {
  const results = await hourlyRun({ syncHour, autoSync: process.env.AUTO_SYNC !== "0", backup: async () => backups?.runDue(syncHour), sync: syncDue, fill: fillDue });
  for (const r of results) console.log(`[sync] ${r.household} ${r.id}: ${"error" in r ? `failed: ${r.error}` : `${r.summary?.created ?? 0} new, ${r.summary?.autoMatched ?? 0} matched`}`);
};
setInterval(tick, 60 * 60 * 1000);
setTimeout(tick, 5_000);

serve({ fetch: app.fetch, port }, () => {
  console.log(`gmoney running on http://localhost:${port}`);
  console.log(`Data folder: ${dataDir}`);
});
