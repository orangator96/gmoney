import { describe, expect, it } from "vitest";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

const put = (body: unknown) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const tile = { id: "t1", report: "in-and-out", settings: { dates: "last-6-months", accounts: "all" }, visual: "bars", width: "half" };
const read = async (res: Response | Promise<Response>) => (await res).json();

describe("/reports/settings", () => {
  it("keeps each person's own, writing only what is sent", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "view-only");
    expect(await read(h.req("/reports/settings"))).toEqual({ last: null, tiles: null });

    expect((await h.req("/reports/settings", put({ tiles: [tile] }))).status).toBe(200);
    expect((await h.req("/reports/settings", put({ last: { by: "week" } }))).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toEqual({ last: { by: "week" }, tiles: [tile] });
    // Removing every tile is a list of none, not "never pinned".
    await h.req("/reports/settings", put({ tiles: [] }));
    expect(await read(h.req("/reports/settings"))).toEqual({ last: { by: "week" }, tiles: [] });

    // Someone who can only view keeps their own, and sees nobody else's.
    expect(await read(kit.as("/reports/settings"))).toEqual({ last: null, tiles: null });
    expect((await kit.as("/reports/settings", put({ tiles: [tile] }))).status).toBe(200);
    expect(await read(h.req("/reports/settings"))).toMatchObject({ tiles: [] });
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
      expect((await h.req("/reports/settings", put(body))).status, JSON.stringify(body)).toBe(400);
    expect(await read(h.req("/reports/settings"))).toEqual({ last: null, tiles: null });
  });

  it("survives a bad stored value, and goes with the person and the household", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "member");
    const rows = () => h.users.db.prepare("SELECT user_id FROM report_settings").all().length;
    await h.req("/reports/settings", put({ tiles: [tile] }));
    await kit.as("/reports/settings", put({ tiles: [tile] }));
    h.users.db.prepare("UPDATE report_settings SET tiles = 'not json', last = '{\"by\":\"hour\"}'").run();
    expect(await read(h.req("/reports/settings"))).toEqual({ last: null, tiles: null });

    expect(rows()).toBe(2);
    h.users.removeMember(h.owner.id, "home", kit.id);
    expect(rows()).toBe(1);
    h.users.forgetHousehold("home");
    expect(rows()).toBe(0);
  });
});
