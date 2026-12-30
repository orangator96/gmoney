import { UsersError } from "@gmoney/core";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { reportSettingsRoutes } from "../src/report-settings.ts";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

const put = (body: unknown) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const tile = { id: "t1", report: "in-and-out", settings: { dates: "last-6-months", accounts: "all" }, visual: "bars", width: "half" };
/** What a GET answers, apart from whose it is. */
const read = async (res: Response | Promise<Response>) => {
  const { for: _whose, ...rest } = (await (await res).json()) as Record<string, unknown>;
  return rest;
};

type Ask = (path: string, init?: RequestInit) => Response | Promise<Response>;
/** Saves as the app does, naming whose settings it last read. */
const save = async (ask: Ask, body: Record<string, unknown>) => ask("/reports/settings", put({ for: ((await (await ask("/reports/settings")).json()) as { for: string }).for, ...body }));

describe("/reports/settings", () => {
  it("keeps each person's own, writing only what is sent", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "view-only");
    expect(await read(h.req("/reports/settings"))).toEqual({ last: null, tiles: null });

    expect((await save(h.req, { tiles: [tile] })).status).toBe(200);
    expect((await save(h.req, { last: { by: "week" } })).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toEqual({ last: { by: "week" }, tiles: [tile] });
    // Removing every tile is a list of none, not "never pinned".
    await save(h.req, { tiles: [] });
    expect(await read(h.req("/reports/settings"))).toEqual({ last: { by: "week" }, tiles: [] });

    // Someone who can only view keeps their own, and sees nobody else's.
    expect(await read(kit.as("/reports/settings"))).toEqual({ last: null, tiles: null });
    expect((await save(kit.as, { tiles: [tile] })).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toMatchObject({ tiles: [] });
  });

  it("keeps a tile's category", async () => {
    const h = signedInApp();
    const food = { ...tile, settings: { categoryId: "cat-1", by: "month" } };
    expect((await save(h.req, { tiles: [food] })).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toMatchObject({ tiles: [food] });
    expect((await save(h.req, { tiles: [{ ...tile, settings: { categoryId: 3 } }] })).status).toBe(400);
  });

  it("keeps what a report is compared with", async () => {
    const h = signedInApp();
    const compared = { ...tile, settings: { against: { from: "2026-01-01", to: "2026-01-31" } } };
    expect((await save(h.req, { last: { against: "average-3" }, tiles: [compared] })).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toEqual({ last: { against: "average-3" }, tiles: [compared] });
    const changes = { id: "c", report: "what-changed", settings: { against: "average-3" }, visual: "changes", width: "full" };
    expect((await save(h.req, { tiles: [changes] })).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toMatchObject({ tiles: [changes] });
    for (const against of ["forever", 3, { from: "2026-01-01" }]) expect((await save(h.req, { last: { against } })).status).toBe(400);
  });

  it("saves the last report without its category, and a tile without payees or chart", async () => {
    const h = signedInApp();
    const flow = { ...tile, id: "t2", report: "money-flow", visual: "flow" };
    const stacked = { ...tile, id: "t3", visual: "stacked", settings: { payees: true, levels: true, chart: "spending" } };
    expect((await save(h.req, { last: { categoryId: "cat-1", payees: true, levels: true, chart: "spending" }, tiles: [flow, stacked] })).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toEqual({ last: { payees: true, levels: true, chart: "spending" }, tiles: [flow, { ...stacked, settings: {} }] });
    expect((await save(h.req, { tiles: [{ ...tile, visual: "flow" }] })).status).toBe(400);
    expect((await save(h.req, { tiles: [{ ...tile, report: "toString" }] })).status).toBe(400);
  });

  it("keeps the budget card's place and width among the tiles", async () => {
    const h = signedInApp();
    const card = { id: "budget", report: "budget", settings: {}, visual: "available", width: "half" };
    expect((await save(h.req, { tiles: [card, tile] })).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toMatchObject({ tiles: [card, tile] });
    expect((await save(h.req, { tiles: [{ ...card, visual: "bars" }] })).status).toBe(400);
    const twelve = Array.from({ length: 12 }, (_, i) => ({ ...tile, id: `t${i}` }));
    expect((await save(h.req, { tiles: [card, ...twelve] })).status).toBe(200);
    expect((await save(h.req, { tiles: [...twelve, { ...tile, id: "t12" }] })).status).toBe(400);
  });

  it("refuses a token, and a shape it doesn't know", async () => {
    const h = signedInApp();
    const { token } = h.users.createToken(h.owner.id, { name: "t", scope: "write", householdId: null, expiresInDays: 30 });
    const authorization = `Bearer ${token}`;
    expect((await h.app.request("/reports/settings", { headers: { authorization } })).status).toBe(403);
    expect((await h.app.request("/reports/settings", { ...put({ tiles: [] }), headers: { authorization, "content-type": "application/json" } })).status).toBe(403);
    for (const body of [
      [],
      { last: "soon" },
      { last: { dates: "soon" } },
      { last: { accounts: 3 } },
      { tiles: [{ ...tile, width: "huge" }] },
      { tiles: [{ ...tile, settings: null }] },
      { tiles: Array.from({ length: 13 }, (_, i) => ({ ...tile, id: `t${i}` })) },
    ])
      expect((Array.isArray(body) ? await h.req("/reports/settings", put(body)) : await save(h.req, body as Record<string, unknown>)).status, JSON.stringify(body)).toBe(400);
    expect(await read(h.req("/reports/settings"))).toEqual({ last: null, tiles: null });
  });

  it("survives a bad stored value, and goes with the person and the household", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "member");
    const rows = () => h.users.db.prepare("SELECT user_id FROM report_settings").all().length;
    await save(h.req, { tiles: [tile] });
    await save(kit.as, { tiles: [tile] });
    h.users.db.prepare("UPDATE report_settings SET tiles = 'not json', last = '{\"by\":\"hour\"}'").run();
    expect(await read(h.req("/reports/settings"))).toEqual({ last: null, tiles: null });

    expect(rows()).toBe(2);
    h.users.removeMember(h.owner.id, "home", kit.id);
    expect(rows()).toBe(1);
    h.users.forgetHousehold("home");
    expect(rows()).toBe(0);
  });

  it("shows the tiles it can read and keeps the ones it can't", async () => {
    const h = signedInApp();
    const newer = { ...tile, id: "t2", report: "money-flow" };
    await save(h.req, { tiles: [tile] });
    h.users.db.prepare("UPDATE report_settings SET tiles = ?").run(JSON.stringify([newer, tile]));
    expect(await read(h.req("/reports/settings"))).toMatchObject({ tiles: [tile] });
    const twelve = Array.from({ length: 12 }, (_, i) => ({ ...tile, id: `n${i}` }));
    expect((await save(h.req, { tiles: twelve })).status).toBe(400);
    await save(h.req, { tiles: [] });
    expect(JSON.parse(h.users.db.prepare("SELECT tiles FROM report_settings").get()!.tiles as string)).toEqual([newer]);
  });

  it("keeps households apart, and refuses a save for another one than it read", async () => {
    const h = signedInApp();
    const cabin = h.households.create("Cabin").id;
    h.users.addMembership(h.owner.id, cabin);
    const there: Ask = (path, init) => h.req(path, { ...init, household: cabin });
    const home = ((await (await h.req("/reports/settings")).json()) as { for: string }).for;
    await save(there, { tiles: [{ ...tile, id: "cabin" }] });
    expect(await read(h.req("/reports/settings"))).toEqual({ last: null, tiles: null });

    // A tab still showing Home, after another one switched the shared cookie to Cabin.
    expect((await there("/reports/settings", put({ for: home, tiles: [tile] }))).status).toBe(409);
    expect((await h.req("/reports/settings", put({ tiles: [tile] }))).status).toBe(409);
    expect(await read(there("/reports/settings"))).toMatchObject({ tiles: [{ id: "cabin" }] });
  });

  it("goes with an account removed from the server", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "member");
    await save(kit.as, { tiles: [tile] });
    h.users.removeUser(h.owner.id, kit.id, { confirm: "Kit" });
    expect(h.users.db.prepare("SELECT user_id FROM report_settings").all()).toEqual([]);
  });

  it("answers 404 where the membership went while the save was arriving", async () => {
    const api = new Hono();
    reportSettingsRoutes(api, {
      householdId: "home",
      get: () => ({ last: null, tiles: null }),
      save: () => {
        throw new UsersError("There's no household with that id.", "not_found");
      },
    });
    const res = await api.request("/reports/settings", put({ for: "home/u1", tiles: [tile] }), { userId: "u1" });
    expect(res.status).toBe(404);
  });

  it("writes nothing for someone taken out of the household while their save was arriving", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "member");
    h.users.removeMember(h.owner.id, "home", kit.id);
    expect(() => h.users.saveReportSettings(kit.id, "home", { tiles: [tile] })).toThrow("no household");
    expect(h.users.db.prepare("SELECT user_id FROM report_settings").all()).toEqual([]);
  });
});
