import { createReadStream, createWriteStream, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { Backups, BackupError, BUILD, isDatabaseFile, HouseholdError, ProviderStore, scopeAtLeast, roleAtLeast, UsersError, type Role, MigrationGuardError, type MigrationIssue, type Households, type Secrets, type Users } from "@gmoney/core";
import { createApi } from "./app.ts";
import { Claim } from "./auth/claim.ts";
import { BAD_ORIGIN_MESSAGE, checkOrigin, insecureRefused } from "./auth/origin.ts";
import { bearerOf } from "./auth/bearer.ts";
import { createLimits, type Limits } from "./auth/ratelimit.ts";
import { createAuthRoutes } from "./auth/routes.ts";
import { checkTokenFormat } from "@gmoney/core";
import { currentSession, requireAuth, userOf, type Auth } from "./auth/session.ts";

export const HOUSEHOLD_COOKIE = "gmoney_household";
const MAX_FILE_BYTES = 500 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;

/** Streams a request's body to a new file only this server reads. Null, having stopped reading, once it passes `max`. */
async function saveBody(req: Request, path: string, max: number): Promise<number | null> {
  let size = 0;
  const over = new Error("too big");
  const counted = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length;
      done(size > max ? over : null, chunk);
    },
  });
  try {
    await pipeline(req.body ? Readable.fromWeb(req.body as any) : Readable.from([]), counted, createWriteStream(path, { mode: 0o600, flags: "wx" }));
  } catch (e) {
    if (e === over) return null;
    throw e;
  }
  return size;
}

const usersStatus = (code: UsersError["code"]) => {
  if (code === "forbidden") return 403;
  if (code === "not_found" || code === "no_such_person") return 404;
  if (["already_member", "name_taken", "last_owner", "stale", "sole_owner"].includes(code)) return 409;
  return 400;
};

/**
 * Run at start. A GMONEY_HOUSEHOLD that names nothing, or two households, is logged and nothing more: one person naming
 * a household must never stop the server for everyone.
 */
export function checkDefaultHousehold(households: Households, warn: (line: string) => void = console.warn) {
  try {
    households.defaultId();
  } catch (e) {
    warn(`[households] ${(e as Error).message}`);
  }
}

/** The household an id or a name (ignoring case) means among these. A name that means two is never picked. */
export function named<T extends { id: string; name: string }>(list: T[], want: string): T | undefined {
  const byId = list.find((x) => x.id === want);
  if (byId) return byId;
  const same = list.filter((x) => x.name.toLowerCase() === want.toLowerCase());
  if (same.length > 1) throw new HouseholdError(`${same.length} of your households are called "${want}". Use one of their ids: ${same.map((x) => x.id).join(", ")}.`, "ambiguous");
  return same[0];
}

/**
 * Households over HTTP. Sign-in comes first: /auth and /health are open, everything else needs a session. Each browser
 * picks its household with a cookie, but only among the households the signed-in user is a member of; every other
 * /api route is the normal ledger API for that household's database.
 */
export function createHouseholdApp(households: Households, secrets: Secrets, users: Users, opts: { onRaw?: (raw: unknown) => void; claim?: Claim; limits?: Limits; backups?: Backups; /** The category guess job's timing (tests). */ guesses?: NonNullable<Parameters<typeof createApi>[2]>["guesses"] } = {}) {
  const backups = opts.backups ?? new Backups(households, users, { dir: join(households.dataDir, "backups") });
  const claim = opts.claim ?? new Claim(users);
  const limits = opts.limits ?? createLimits();
  const providers = new ProviderStore(users.db);
  const apis = new Map<string, ReturnType<typeof createApi>>();
  const apiFor = (id: string) => {
    let a = apis.get(id);
    if (!a) {
      a = createApi(households.ledger(id), secrets, { onRaw: opts.onRaw, guesses: opts.guesses, refreshWaiting: households.get(id).origin !== "bundle", name: () => households.get(id).name,
        people: (userId, viewer) => {
          // A bare "user" is from before there was a sign-in, or the command line: the server owner's.
          const who = userId ?? users.owner()?.id;
          if (who === viewer) return null;
          // Unknown: a debug bundle opened as a household, or a file copied in from another server.
          return (who && users.byId(who)?.name) || "Someone";
        },
        visit: (userId) => users.recordVisit(userId, id),
        reportSettings: { householdId: id, get: (userId) => users.reportSettings(userId, id), save: (userId, patch) => users.saveReportSettings(userId, id, patch) },
        budgetSettings: { householdId: id, get: (userId) => users.budgetSettings(userId, id), save: (userId, value) => users.saveBudgetSettings(userId, id, value) },
        ai: {
          providers, householdId: id, serverOwnerId: () => users.owner()?.id,
          // A shared model used in a household you're not in must not reveal its name.
          householdName: (hid, viewerId) => {
            let name: string;
            try {
              name = households.get(hid).name;
            } catch {
              return "A removed household";
            }
            return users.roleIn(viewerId, hid) ? name : "Another household";
          },
        },
      });
      apis.set(id, a);
    }
    return a;
  };
  const warned = new Set<string>();
  // Kinds already accepted per household, so a household with two issues can be accepted one at a time.
  const accepted = new Map<string, Set<string>>();
  const KINDS = ["unreleased", "newer", "diverged"];
  const blockedBody = (issues: MigrationIssue[]) => ({ issues, build: BUILD });
  const ids = () => households.list().map((h) => h.id);
  // The households this user belongs to, in the list's order.
  const mine = (userId: string) => {
    const m = new Map(users.memberships(userId).map((x) => [x.householdId, x.role]));
    return households.list().filter((h) => m.has(h.id)).map((h) => ({ ...h, role: m.get(h.id)! }));
  };
  const noHousehold = () => new HouseholdError("You don't have a household yet. Start one.", "no_household");
  /**
   * The cookie's household if it is one of theirs, else their default. A cookie naming any other household, one they
   * were removed from or never in, is ignored, so the request is served from their own and reveals nothing.
   */
  const current = (cookie: string | undefined, userId: string, within?: string[]) => {
    const list = mine(userId).filter((h) => !within || within.includes(h.id));
    if (!list.length) throw noHousehold();
    if (cookie && list.some((h) => h.id === cookie)) return cookie;
    let def: string | undefined;
    try {
      def = households.defaultId(list.map((h) => h.id));
    } catch {
      def = undefined; // GMONEY_HOUSEHOLD names none (or two) of theirs: it isn't theirs to hear about
    }
    return (list.find((h) => h.id === def) ?? list[0]!).id;
  };
  /**
   * The household this request reads. A session uses the browser's cookie. A token never reads the cookie: it names
   * one with x-gmoney-household (an id, or a name ignoring case) among the households it reaches right now, and
   * otherwise uses its own household or the same default a session gets.
   */
  const pick = (c: Context): string => {
    const a = userOf(c);
    if (a.kind === "session") return current(getCookie(c, HOUSEHOLD_COOKIE), a.userId);
    const within = users.tokenHouseholds(a);
    const notFound = () => new HouseholdError("There's no household with that id.", "not_found");
    const want = c.req.header("x-gmoney-household");
    if (want) {
      const h = named(households.list().filter((x) => within.includes(x.id)), want);
      if (!h) throw notFound();
      return h.id;
    }
    if (!within.length) throw mine(a.userId).length ? notFound() : noHousehold();
    return current(undefined, a.userId, within);
  };
  /**
   * The household is a cookie, shared by every tab. A tab still showing another one names it in x-gmoney-household and
   * is refused before anything is read or written: a clone has the same ids and versions, so its edit would land here.
   * A token's use of the header is `pick`'s.
   */
  const switched = (c: Context, id: string) => {
    const shown = c.req.header("x-gmoney-household");
    return userOf(c).kind === "session" && !!shown && shown !== id;
  };
  const reloadFirst = (c: Context) => c.json({ error: "Another household was opened in this browser. Reload to continue.", code: "household_switched" }, 409);
  const sessionOnly: MiddlewareHandler = async (c, next) =>
    userOf(c).kind === "token" ? c.json({ error: "That needs you signed in to gmoney itself, not an API token.", code: "session_required" }, 403) : next();

  /** 404 (not 403) for a household the user isn't in, so its existence isn't revealed. */
  const member = (userId: string, id: string) => {
    if (!users.roleIn(userId, id)) throw new HouseholdError("There's no household with that id.", "not_found");
    return id;
  };

  /** For what only an owner may do to the household itself: 404 if they're not in it, else 403. */
  const owned = (userId: string, id: string) => {
    if (!roleAtLeast(users.roleIn(userId, member(userId, id)), "owner")) throw new HouseholdError("Only an owner of this household can do that.", "owner_only");
    return id;
  };

  // Is this caller still allowed? Checked at each ping of a live stream: the session may have ended, the person been
  // removed from the household, or the token been revoked or expired.
  const aliveFor = (c: Context, a: Auth, householdId: string) => {
    if (a.kind === "session") return () => !!users.lookupSession(a.token) && !!users.roleIn(a.userId, householdId);
    const secret = bearerOf(c) ?? "";
    return () => {
      const r = users.lookupToken(secret);
      return !!r?.ok && users.tokenHouseholds(r.token).includes(householdId);
    };
  };

  const app = new Hono();
  // A Bearer token never reaches the sign-in and account routes, cookie or not: a leaked token can't make or revoke
  // tokens, and a request with both can never get past the CSRF rule on a session route.
  app.use("*", async (c, next) => {
    if (bearerOf(c) !== undefined && /^(\/api)?\/auth(\/|$)/.test(c.req.path)) return c.json({ error: "That needs you signed in to gmoney itself, not an API token.", code: "session_required" }, 403);
    await next();
  });
  // Cross-site writes are refused next, for every route including sign-in. A Bearer request has no ambient
  // credential to abuse (a browser can't attach the header cross-site without a preflight, and gmoney answers no CORS).
  app.use("*", async (c, next) => {
    if (bearerOf(c) === undefined && !checkOrigin(c)) return c.json({ error: BAD_ORIGIN_MESSAGE, code: "bad_origin" }, 403);
    await next();
  });
  /** Removes a household and everything users.db knows about it. */
  const drop = (id: string) => {
    apis.get(id)?.stopJobs();
    households.remove(id);
    users.forgetHousehold(id);
    apis.delete(id);
  };
  /** For a removed person's household: if it can't be removed, at least stop it syncing their bank. */
  const dropForGone = (id: string) => {
    try {
      drop(id);
    } catch (e) {
      // Still listed means the removal itself failed, not the tidying after it.
      if (households.list().some((h) => h.id === id)) households.update(id, { autoSync: false });
      throw e;
    }
  };
  app.route("/auth", createAuthRoutes({ users, claim, limits, householdIds: ids, households: () => households.list().map((h) => ({ id: h.id, name: h.name })), removeHousehold: dropForGone }));
  // Health is open (the container's health check has no session); with a session or a good token it is the household's
  // answer. A bad token gets the bare answer and counts no failure.
  app.use("/health", async (c, next) => {
    const b = bearerOf(c);
    if (b !== undefined) return checkTokenFormat(b) && users.lookupToken(b)?.ok ? next() : c.json({ ok: true });
    return currentSession(c, users) ? next() : c.json({ ok: true });
  });
  app.use("*", requireAuth(users, limits));
  // A read or suggest token never writes over REST.
  app.use("*", async (c, next) => {
    const a = userOf(c);
    if (a.kind === "token" && !scopeAtLeast(a.scope, "write") && c.req.method !== "GET" && c.req.method !== "HEAD") {
      return c.json({ error: "This token can only read. Make a token with write access to change things.", code: "read_only_token" }, 403);
    }
    await next();
  });
  app.onError((err, c) => {
    if (err instanceof BackupError) return c.json({ error: err.message, code: err.code === "failed" ? "backup_failed" : err.code }, err.code === "busy" ? 409 : err.code === "not_found" ? 404 : err.code === "invalid" ? 400 : 500);
    if (err instanceof MigrationGuardError) return c.json({ code: "migration_blocked", error: err.message, ...blockedBody(err.issues) }, 409);
    if (err instanceof HouseholdError) return c.json({ error: err.message, code: err.code }, err.code === "not_found" || err.code === "no_household" ? 404 : err.code === "owner_only" ? 403 : err.code === "restoring" ? 503 : err.code === "missing" ? 500 : 400);
    if (err instanceof UsersError) return c.json({ error: err.message, code: err.code, ...(err.details as object | undefined) }, usersStatus(err.code));
    console.error(err);
    return c.json({ error: "Something went wrong on the server." }, 500);
  });

  const choose = (c: any, id: string) => setCookie(c, HOUSEHOLD_COOKIE, id, { path: "/", httpOnly: true, sameSite: "Lax", maxAge: 400 * 86400 });
  const body = async (c: any) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, any>;

  // The migration guard: a household whose data needs a decision is blocked on its own (see packages/core/src/migrate.ts).
  app.get("/migration", (c) => {
    const id = pick(c);
    if (switched(c, id)) return reloadFirst(c);
    const r = households.open(id);
    return c.json(blockedBody("issues" in r ? r.issues : []));
  });
  app.post("/migration", sessionOnly, async (c) => {
    const picked = pick(c);
    if (switched(c, picked)) return reloadFirst(c);
    const id = owned(userOf(c).userId, picked);
    const b = await body(c);
    const kinds = (Array.isArray(b.accept) ? b.accept : []).filter((k: string) => KINDS.includes(k));
    const all = accepted.get(id) ?? new Set<string>();
    for (const k of kinds) all.add(k);
    accepted.set(id, all);
    const r = households.accept(id, [...all] as MigrationIssue["kind"][]);
    if ("issues" in r) return c.json({ code: "migration_blocked", ...blockedBody(r.issues) }, 409);
    return c.json({ ok: true });
  });

  app.get("/households", (c) => {
    const a = userOf(c);
    const within = a.kind === "token" ? users.tokenHouseholds(a) : undefined;
    const list = mine(a.userId).filter((h) => !within || within.includes(h.id));
    // Someone with no household yet gets an empty list, which the app answers with "Start your own household".
    return c.json({ current: mine(a.userId).length ? pick(c) : null, households: list });
  });
  app.post("/households/switch", sessionOnly, async (c) => {
    const { id } = await body(c);
    households.get(id);
    choose(c, member(userOf(c).userId, id));
    return c.json({ ok: true });
  });
  // Names only need to differ among your own households: comparing with anyone else's would reveal them.
  const newFor = (userId: string) => ({
    among: users.memberships(userId).map((m) => m.householdId),
    claim: (id: string) => users.addMembership(userId, id, "owner"),
    release: (id: string) => users.forgetHousehold(id),
  });
  app.post("/households", sessionOnly, async (c) => {
    const h = households.create((await body(c)).name, newFor(userOf(c).userId));
    choose(c, h.id);
    return c.json(h);
  });
  app.post("/households/:id/clone", sessionOnly, async (c) => {
    const b = await body(c);
    const h = households.clone(owned(userOf(c).userId, c.req.param("id")), b.name, { includeConnections: !!b.includeConnections, ...newFor(userOf(c).userId) });
    choose(c, h.id);
    return c.json(h);
  });
  // A gmoney file or a debug bundle, told apart by its first bytes, opened as a new household.
  app.post("/households/bundle", sessionOnly, async (c) => {
    const tooBig = () => c.json({ error: "That file is over 500 MB, or a debug bundle over 200 MB." }, 413);
    if (Number(c.req.header("content-length") ?? 0) > MAX_FILE_BYTES) return tooBig();
    const dir = mkdtempSync(join(households.dataDir, ".opening-"));
    try {
      const path = join(dir, "upload");
      const size = await saveBody(c.req.raw, path, MAX_FILE_BYTES);
      if (size === null) return tooBig();
      const name = c.req.query("name") ?? "";
      let h;
      if (isDatabaseFile(path)) h = households.openFile(path, name, newFor(userOf(c).userId));
      else if (size > MAX_BUNDLE_BYTES) return tooBig();
      else h = households.openBundle(new Uint8Array(readFileSync(path)), name, newFor(userOf(c).userId));
      choose(c, h.id);
      return c.json(h);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  app.patch("/households/:id", sessionOnly, async (c) => {
    const id = owned(userOf(c).userId, c.req.param("id"));
    return c.json(households.update(id, await body(c), newFor(userOf(c).userId)));
  });
  app.delete("/households/:id", sessionOnly, (c) => {
    const id = owned(userOf(c).userId, c.req.param("id"));
    // Judged on the caller's own households: "the only one on the server" would say whether anyone else has one.
    if (mine(userOf(c).userId).length === 1) throw new HouseholdError("This is your only household, so it can't be removed.");
    drop(id);
    return c.json({ ok: true });
  });

  // ---------- members ----------

  app.get("/households/:id/members", sessionOnly, (c) => {
    const me = userOf(c).userId;
    return c.json(users.members(member(me, c.req.param("id"))).map((m) => ({ ...m, you: m.userId === me })));
  });
  app.post("/households/:id/members", sessionOnly, async (c) => {
    const me = userOf(c).userId;
    const id = owned(me, c.req.param("id"));
    const b = await body(c);
    const role = b.role as Role;
    if (b.userId !== undefined) return c.json(users.addMember(me, id, { userId: String(b.userId) }, role));
    const wait = limits.nameMiss.retryAfter(me);
    if (wait) {
      c.header("Retry-After", String(wait));
      return c.json({ error: `Too many tries. Try again in ${Math.ceil(wait / 60)} minutes.`, code: "rate_limited", retryAfter: wait }, 429);
    }
    try {
      return c.json(users.addMember(me, id, { name: String(b.name ?? "") }, role));
    } catch (e) {
      if (e instanceof UsersError && e.code === "no_such_person") limits.nameMiss.hit(me);
      throw e;
    }
  });
  app.patch("/households/:id/members/:userId", sessionOnly, async (c) => {
    const me = userOf(c).userId;
    const id = owned(me, c.req.param("id"));
    const b = await body(c);
    return c.json(users.setRole(me, id, c.req.param("userId"), b.role as Role, Number(b.version)));
  });
  app.delete("/households/:id/members/:userId", sessionOnly, (c) => {
    const me = userOf(c).userId;
    const who = c.req.param("userId");
    // Leaving needs only membership; removing someone else needs an owner.
    const id = who === me ? member(me, c.req.param("id")) : owned(me, c.req.param("id"));
    users.removeMember(me, id, who);
    return c.json({ ok: true });
  });

  // ---------- backups ----------
  // They cross households, so they are here. Errors speak of backups, never households; the list names a
  // left-out household only to its own people.

  const runsServer = (userId: string) => users.owner()?.id === userId;
  const serverOnly: MiddlewareHandler = async (c, next) =>
    runsServer(userOf(c).userId) ? next() : c.json({ error: "Only whoever runs this server can do that.", code: "forbidden" }, 403);

  app.get("/backups", sessionOnly, async (c) => {
    const me = userOf(c).userId;
    const server = runsServer(me);
    let open: string | undefined;
    try {
      open = pick(c);
    } catch (e) {
      if (!server) throw e; // the server owner may run a server without being in any household
    }
    const owns = !!open && roleAtLeast(users.roleIn(me, open), "owner");
    if (!server && !owns) throw new HouseholdError("Only an owner of this household can do that.", "owner_only");
    const all = await backups.list();
    // What a backup left out, naming only households the reader is in. The server owner also learns how many others.
    const readable = new Map(mine(me).filter((h) => server || h.id === open).map((h) => [h.id, h.name]));
    const leftOut = (ids: string[]) => {
      const names = ids.flatMap((id) => readable.get(id) ?? []);
      return { names, others: server ? ids.length - names.length : 0 };
    };
    const newest = all.find((b) => !b.deleted);
    const list = all
      .filter((b) => server || b.households.includes(open!) || b.missing.includes(open!))
      .map((b) => ({
        ...(b.missing.some((id) => server || id === open) ? { missing: leftOut(b.missing) } : {}), id: b.id, at: b.at, kind: b.kind, canRestore: owns && !b.deleted && b.households.includes(open!), downloadedAt: b.downloadedAt, deleted: b.deleted, ...(server && !b.deleted ? { bytes: b.bytes } : {}) }));
    return c.json({ backups: list, ...(server ? { server: { ...backups.settings(), sameDisk: backups.sameDisk(), keyFile: backups.keyFile(), running: backups.running, lastError: backups.lastError(), incomplete: newest?.missing.length ? { at: newest.at, ...leftOut(newest.missing) } : null } } : {}) });
  });
  app.post("/backups", sessionOnly, serverOnly, async (c) => {
    const b = await backups.make("manual");
    return c.json({ id: b.id, at: b.at });
  });
  app.patch("/backups/settings", sessionOnly, serverOnly, async (c) => c.json(backups.setSettings(await body(c))));
  app.get("/backups/:id/download", sessionOnly, serverOnly, async (c) => {
    if (insecureRefused(c)) return c.json({ error: "This is plain HTTP to a public address, so gmoney won't send a backup over it. Use HTTPS (see how to secure it), or continue without HTTPS on purpose.", code: "insecure" }, 403);
    const id = c.req.param("id");
    const f = await backups.file(id);
    // Noted before the first byte goes out, where every household owner sees it.
    users.logBackupDownload(userOf(c).userId, id);
    return c.body(Readable.toWeb(createReadStream(f.path)) as ReadableStream, 200, {
      "Content-Type": "application/gzip",
      "Content-Length": String(f.bytes),
      "Content-Disposition": `attachment; filename="${f.name}"`,
      "Cache-Control": "no-store",
    });
  });
  app.delete("/backups/:id", sessionOnly, serverOnly, async (c) => {
    await backups.remove(c.req.param("id"));
    return c.json({ ok: true });
  });
  // The household's owner, not the server's: the server owner can't roll back a household they couldn't open.
  app.post("/backups/:id/restore", sessionOnly, async (c) => {
    const me = userOf(c).userId;
    const id = owned(me, pick(c));
    const b = await body(c);
    // The dialog named a household: if another tab has switched since, don't restore the wrong one.
    if (b.household !== id) return c.json({ error: "You've switched households since this page loaded. Reload and try again.", code: "stale" }, 409);
    // Refused here, before anything is touched: from the restore call below, the household is offline and its API goes.
    if (backups.running) return c.json({ error: "A backup or restore is already running. Try again when it's done.", code: "busy" }, 409);
    const api = apis.get(id);
    if (api?.busy()) return c.json({ error: "This household is syncing with the bank or making a download. Try again when it's done.", code: "busy" }, 409);
    let restored = false;
    try {
      // Takes the household offline before it first waits, so no sync or change can start after the check above.
      api?.stopJobs();
      await backups.restore(c.req.param("id"), id);
      restored = true;
    } finally {
      // Its ledger was closed: the API and its streams go with it.
      apis.delete(id);
      await api?.end(restored);
    }
    return c.json({ ok: true });
  });

  // Everything else goes to the chosen household's ledger API.
  app.all("*", (c) => {
    const a = userOf(c);
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/^\/api/, "") || "/";
    const id = pick(c);
    if (url.pathname !== "/health" && switched(c, id)) return reloadFirst(c);
    const r = households.open(id);
    if ("issues" in r) {
      if (c.req.method === "GET" && url.pathname === "/health") return c.json({ ok: true, blocked: true });
      return c.json({ code: "migration_blocked", error: "This household's data needs a decision before it can be opened.", ...blockedBody(r.issues) }, 503);
    }
    return apiFor(id).api.fetch(new Request(url, c.req.raw), { userId: a.userId, role: users.roleIn(a.userId, id), ...(a.kind === "token" ? { tokenId: a.tokenId } : {}), alive: aliveFor(c, a, id) });
  });

  /** The daily budget run for every household, whether or not it syncs. */
  const fillDue = async () => {
    for (const h of households.list().filter((x) => !users.isAbandoned(x.id))) {
      if (households.held(h.id)) continue;
      try {
        if (!("issues" in households.open(h.id))) apiFor(h.id).fillBudget();
      } catch (e) {
        console.error(`[budget] skipping "${h.name}":`, (e as Error).message);
      }
    }
  };

  /** Daily sync for every household that has it on. */
  const syncDue = async () => {
    const out: { household: string; id: string; error?: string; summary?: any }[] = [];
    for (const h of households.list().filter((x) => x.autoSync && !users.isAbandoned(x.id))) {
      if (households.held(h.id)) continue;
      let r: ReturnType<typeof households.open>;
      try {
        r = households.open(h.id);
      } catch (e) {
        console.error(`[sync] skipping "${h.name}":`, (e as Error).message);
        continue;
      }
      if ("issues" in r) {
        if (!warned.has(h.id)) {
          warned.add(h.id);
          console.warn(`[sync] skipping "${h.name}": its data needs a decision first (${r.issues.map((i) => i.kind).join(", ")}). Open the app to review it.`);
        }
        continue;
      }
      warned.delete(h.id);
      for (const x of await apiFor(h.id).syncDue()) out.push({ household: h.name, ...(x as any) });
    }
    return out;
  };
  return { app, syncDue, fillDue, backups };
}
