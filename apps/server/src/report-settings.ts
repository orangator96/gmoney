/**
 * `/api/reports/settings`: the report settings a person last looked at and the tiles they pinned to Today, per person and
 * household (docs/specs/2026-12-23-reports). Kept in users.db; only the shape is checked here.
 */
import { BY_CHOICES, CommandError, UsersError, parseReportSettings, type ReportSettings } from "@gmoney/core";
import type { Hono } from "hono";

export interface ReportSettingsStore {
  /** The household these are kept for. */
  householdId: string;
  get(userId: string): { last: unknown; tiles: unknown };
  save(userId: string, patch: { last?: unknown; tiles?: unknown }): void;
}

const MAX_TILES = 12;
/** Each report and how its tile can be drawn. `budget` is Today's "Available to spend" card. */
const VISUALS: Record<string, string[]> = { "in-and-out": ["bars", "over-time", "running-total", "stacked"], "money-flow": ["flow"], "what-changed": ["changes"], budget: ["available"] };
const WIDTHS = ["quarter", "half", "full"];

/** The budget's card doesn't count: it is one, and isn't shown while nobody budgets. */
const tooMany = (list: unknown[]) => list.filter((t) => !(isObject(t) && t.report === "budget")).length > MAX_TILES || list.length > MAX_TILES + 1;

const bad = (message: string) => new CommandError(message, "bad_query");
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 100) => typeof v === "string" && v.length > 0 && v.length <= max;

/** A report's settings as sent, held to what the report's own route takes. */
function settings(value: unknown): ReportSettings {
  if (!isObject(value)) throw bad("A report's settings must be an object");
  const { dates, accounts, by, categoryId, payees, levels, chart, against } = value;
  const list = Array.isArray(accounts) && accounts.every((a) => text(a) && !(a as string).includes(","));
  if (accounts !== undefined && !list && !["on-budget", "all", "tracking"].includes(accounts as string)) throw bad("accounts must be a preset or a list of ids");
  if (by !== undefined && !(BY_CHOICES as readonly string[]).includes(by as string)) throw bad(`by must be ${BY_CHOICES.join(", ")}`);
  if (dates !== undefined && typeof dates !== "string" && !(isObject(dates) && text(dates.from) && text(dates.to))) throw bad("dates must be a preset or { from, to }");
  if (categoryId !== undefined && !text(categoryId)) throw bad("categoryId must be a category's id");
  // Off is left out, so only the other value is sent.
  if (payees !== undefined && typeof payees !== "boolean") throw bad("payees must be true or false");
  if (levels !== undefined && typeof levels !== "boolean") throw bad("levels must be true or false");
  if (chart !== undefined && chart !== "spending") throw bad("chart must be spending");
  if (against !== undefined && typeof against !== "string" && !(isObject(against) && text(against.from) && text(against.to))) throw bad("against must be a name or { from, to }");
  return parseReportSettings({
    dates: isObject(dates) ? `${dates.from as string}..${dates.to as string}` : (dates as string | undefined),
    accounts: list ? (accounts as string[]).join(",") : (accounts as string | undefined),
    by: by as string | undefined,
    category: categoryId as string | undefined,
    payees: payees ? "1" : undefined,
    levels: levels ? "1" : undefined,
    chart: chart as string | undefined,
    against: isObject(against) ? `${against.from as string}..${against.to as string}` : (against as string | undefined),
  });
}

/** What the sidebar's Reports opens never starts inside a category: every report opens on the top-level ones. */
function lastSettings(value: unknown): ReportSettings {
  const { categoryId: _, ...rest } = settings(value);
  return rest;
}

/** How a tile is drawn is its visual's to say, and it has no room for payees or every level. */
function tileSettings(value: unknown): ReportSettings {
  const { payees: _, levels: __, chart: ___, ...rest } = settings(value);
  return rest;
}

function tile(t: unknown) {
  if (!isObject(t) || !text(t.id) || !Object.hasOwn(VISUALS, t.report as string) || !VISUALS[t.report as string]!.includes(t.visual as string) || !WIDTHS.includes(t.width as string)) throw bad("A tile needs an id, a report, a visual and a width");
  return { id: t.id as string, report: t.report as string, settings: tileSettings(t.settings), visual: t.visual as string, width: t.width as string };
}

function tiles(value: unknown) {
  if (!Array.isArray(value) || tooMany(value)) throw bad(`tiles must be a list of at most ${MAX_TILES}`);
  return value.map(tile);
}

/**
 * The stored tiles, each checked on its own. One this version can't read (a newer one's, say) isn't shown, and is kept
 * as it is through every save.
 */
function storedTiles(value: unknown) {
  if (!Array.isArray(value)) return null;
  const readable: ReturnType<typeof tile>[] = [];
  const unread: unknown[] = [];
  for (const t of value) {
    try {
      readable.push(tile(t));
    } catch {
      unread.push(t);
    }
  }
  return { readable, unread };
}

/** What was stored, or null where it no longer has the shape. */
const kept = <T>(value: unknown, check: (v: unknown) => T): T | null => {
  if (value === null) return null;
  try {
    return check(value);
  } catch {
    return null;
  }
};

export function reportSettingsRoutes(api: Hono, store: ReportSettingsStore | undefined) {
  // They belong to a person in the browser: an API token neither reads nor changes them.
  const person = (env: unknown) => {
    const e = env as { userId?: string; tokenId?: string } | undefined;
    return { userId: e?.userId, token: !!e?.tokenId };
  };
  const refused = { error: "Report settings belong to someone signed in to the app; an API token can't use them.", code: "forbidden" };

  // Whose settings an answer holds. The browser's tabs share their sign-in and household, so a save says which it read.
  const owner = (userId: string | undefined) => `${store?.householdId}/${userId}`;

  api.get("/reports/settings", (c) => {
    const { userId, token } = person(c.env);
    if (token) return c.json(refused, 403);
    const saved = (userId && store?.get(userId)) || { last: null, tiles: null };
    return c.json({ for: owner(userId), last: kept(saved.last, lastSettings), tiles: storedTiles(saved.tiles)?.readable ?? null });
  });

  api.put("/reports/settings", async (c) => {
    const { userId, token } = person(c.env);
    if (token) return c.json(refused, 403);
    const body = (await c.req.json().catch(() => null)) as unknown;
    if (!isObject(body)) throw bad("Send what changed: last, tiles, or both");
    if (body.for !== owner(userId)) return c.json({ error: "You've since changed household or who is signed in, so this wasn't saved.", code: "conflict" }, 409);
    const last = body.last === undefined ? undefined : lastSettings(body.last);
    const sent = body.tiles === undefined ? undefined : tiles(body.tiles);
    if (!userId || !store) return c.json({ ok: true });
    const unread = sent ? (storedTiles(store.get(userId).tiles)?.unread ?? []) : [];
    // The ones kept unread count too, so a newer version never finds more than it can save.
    if (sent && tooMany([...sent, ...unread])) throw bad(`Today holds ${MAX_TILES} tiles, counting ones a newer version saved`);
    try {
      store.save(userId, { last, tiles: sent && [...sent, ...unread] });
    } catch (e) {
      // Taken out of the household while the request was arriving.
      if (e instanceof UsersError) return c.json({ error: e.message, code: e.code }, 404);
      throw e;
    }
    return c.json({ ok: true });
  });
}
