/**
 * `/api/budget/settings`: how a person looks at a household's budget (docs/specs/2026-12-24-envelopes): the period,
 * the rows they opened or closed, and the notices they answered. Kept in users.db; none of it changes a balance.
 */
import { CommandError, UsersError } from "@gmoney/core";
import type { Hono } from "hono";

export interface BudgetSettingsStore {
  householdId: string;
  get(userId: string): unknown;
  save(userId: string, value: unknown): void;
}

export const SHOW_BY = ["30-days", "week", "two-weeks", "half-month", "month", "quarter", "year"] as const;

export interface BudgetSettings {
  showBy: (typeof SHOW_BY)[number];
  /** Rows the person opened or closed: a group is open to begin with, and what is under an envelope is closed. */
  toggled: string[];
  /** By category: how much of a month's overages, by card and day, was covered or answered with OK. */
  seen: Record<string, Answered>;
}

interface Answered {
  month: string;
  cards: Record<string, Record<string, number>>;
}

const MAX_ROWS = 2000;
const DEFAULTS: BudgetSettings = { showBy: "month", toggled: [], seen: {} };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const id = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 100;

/** The settings as sent or stored, or null where they don't have the shape. */
function parse(value: unknown): BudgetSettings | null {
  if (!isObject(value)) return null;
  const { showBy, toggled, seen } = value;
  if (!(SHOW_BY as readonly unknown[]).includes(showBy)) return null;
  if (!Array.isArray(toggled) || toggled.length > MAX_ROWS || !toggled.every(id)) return null;
  if (!isObject(seen)) return null;
  const entries = Object.entries(seen);
  const answered = (v: unknown) => isObject(v) && id(v.month) && isObject(v.cards) && Object.entries(v.cards).every(([card, days]) => id(card) && isObject(days) && Object.entries(days).every(([day, n]) => id(day) && Number.isSafeInteger(n)));
  if (entries.length > MAX_ROWS || !entries.every(([k, v]) => id(k) && answered(v))) return null;
  return {
    showBy: showBy as BudgetSettings["showBy"],
    toggled: toggled as string[],
    seen: Object.fromEntries(entries.map(([k, v]) => [k, { month: (v as Answered).month, cards: { ...(v as Answered).cards } }])),
  };
}

export function budgetSettingsRoutes(api: Hono, store: BudgetSettingsStore | undefined) {
  // They belong to a person in the browser, as report settings do.
  const person = (env: unknown) => {
    const e = env as { userId?: string; tokenId?: string } | undefined;
    return { userId: e?.userId, token: !!e?.tokenId };
  };
  const refused = { error: "Budget settings belong to someone signed in to the app; an API token can't use them.", code: "forbidden" };
  const owner = (userId: string | undefined) => `${store?.householdId}/${userId}`;

  api.get("/budget/settings", (c) => {
    const { userId, token } = person(c.env);
    if (token) return c.json(refused, 403);
    return c.json({ for: owner(userId), settings: (userId && parse(store?.get(userId))) || DEFAULTS });
  });

  api.put("/budget/settings", async (c) => {
    const { userId, token } = person(c.env);
    if (token) return c.json(refused, 403);
    const body = (await c.req.json().catch(() => null)) as unknown;
    const settings = isObject(body) ? parse(body.settings) : null;
    if (!isObject(body) || !settings) throw new CommandError("Send the budget settings", "bad_query");
    if (body.for !== owner(userId)) return c.json({ error: "You've since changed household or who is signed in, so this wasn't saved.", code: "conflict" }, 409);
    try {
      if (userId) store?.save(userId, settings);
    } catch (e) {
      if (e instanceof UsersError) return c.json({ error: e.message, code: e.code }, 404);
      throw e;
    }
    return c.json({ ok: true });
  });
}
