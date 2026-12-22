import { Hono } from "hono";
import { addDays, allScenarios, fromEpoch, snapshot, type Scenario } from "@gmoney/corpus";

/**
 * A mock SimpleFIN server that replays corpus scenarios day by day.
 *
 * Protocol endpoints (what real SimpleFIN clients call):
 *   POST /claim/:scenario            setup-token claim, returns an access URL
 *   GET  /simplefin/info             protocol versions
 *   GET  /simplefin/accounts         accounts + transactions, Basic auth
 *
 * Test controls (not part of the protocol):
 *   GET  /                           scenarios, setup tokens and each scenario's current day
 *   POST /admin/:scenario/day        { "day": "YYYY-MM-DD" }
 *   POST /admin/:scenario/advance    { "days": 1 }
 *   POST /admin/:scenario/reset
 *
 * With autoAdvance on, every /accounts fetch moves that scenario forward one day,
 * which suits clients whose clock you cannot control.
 */
export function createMockSimplefin(opts: { scenarios?: Scenario[]; autoAdvance?: boolean; secret?: string } = {}) {
  const scenarios = new Map((opts.scenarios ?? allScenarios()).map((s) => [s.name, s]));
  const days = new Map<string, string>();
  const secret = opts.secret ?? "mock-secret";
  const autoAdvance = opts.autoAdvance ?? false;
  const dayOf = (name: string) => days.get(name) ?? scenarios.get(name)!.startDate;

  const app = new Hono();

  const base = (url: string) => {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  };

  app.get("/", (c) => {
    const root = base(c.req.url);
    return c.json({
      about: "Mock SimpleFIN server replaying the gmoney test corpus.",
      autoAdvance,
      scenarios: [...scenarios.values()].map((s) => ({
        name: s.name,
        description: s.description,
        startDate: s.startDate,
        endDate: s.endDate,
        day: dayOf(s.name),
        setupToken: Buffer.from(`${root}/claim/${s.name}`).toString("base64"),
      })),
    });
  });

  app.post("/claim/:scenario", (c) => {
    const name = c.req.param("scenario");
    if (!scenarios.has(name)) return c.text("Forbidden", 403);
    const u = new URL(c.req.url);
    return c.text(`${u.protocol}//${encodeURIComponent(name)}:${secret}@${u.host}/simplefin`);
  });

  app.get("/simplefin/info", (c) => c.json({ versions: ["1.0"] }));

  app.get("/simplefin/accounts", (c) => {
    const auth = c.req.header("authorization") ?? "";
    const [user, pass] = auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString().split(":") : [];
    const name = user ? decodeURIComponent(user) : "";
    if (!scenarios.has(name) || pass !== secret) return c.text("Forbidden", 403);
    const s = scenarios.get(name)!;
    const day = dayOf(name);
    const qs = c.req.query();
    const set = snapshot(s, day, {
      startDate: qs["start-date"] ? fromEpoch(Number(qs["start-date"])) : undefined,
      endDate: qs["end-date"] ? fromEpoch(Number(qs["end-date"])) : undefined,
      pending: qs.pending === "1",
      balancesOnly: qs["balances-only"] === "1",
      accountIds: c.req.queries("account"),
    });
    if (autoAdvance && day < s.endDate) days.set(name, addDays(day, 1));
    c.header("X-Mock-Day", day);
    return c.json(set);
  });

  app.post("/admin/:scenario/day", async (c) => {
    const name = c.req.param("scenario");
    if (!scenarios.has(name)) return c.json({ error: "unknown scenario" }, 404);
    const { day } = (await c.req.json()) as { day: string };
    days.set(name, day);
    return c.json({ scenario: name, day });
  });

  app.post("/admin/:scenario/advance", async (c) => {
    const name = c.req.param("scenario");
    if (!scenarios.has(name)) return c.json({ error: "unknown scenario" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { days?: number };
    days.set(name, addDays(dayOf(name), body.days ?? 1));
    return c.json({ scenario: name, day: dayOf(name) });
  });

  app.post("/admin/:scenario/reset", (c) => {
    const name = c.req.param("scenario");
    days.delete(name);
    return c.json({ scenario: name, day: dayOf(name) });
  });

  return {
    app,
    setDay: (name: string, day: string) => days.set(name, day),
    getDay: dayOf,
  };
}
