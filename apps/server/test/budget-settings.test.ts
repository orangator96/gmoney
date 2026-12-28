import { describe, expect, it } from "vitest";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

type Ask = (path: string, init?: RequestInit) => Response | Promise<Response>;
const put = (body: unknown) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const read = async (ask: Ask) => (await (await ask("/budget/settings")).json()) as { for: string; settings: unknown };
const save = async (ask: Ask, settings: unknown) => ask("/budget/settings", put({ for: (await read(ask)).for, settings }));
const settings = { showBy: "quarter", toggled: ["cat-1"], seen: { "cat-2": { month: "2026-03", cards: { visa: { "2026-03-10": 200 } } } } };

describe("/budget/settings", () => {
  it("keeps each person's own, a view-only person's too, apart from their report settings", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "view-only");
    expect((await read(h.req)).settings).toEqual({ showBy: "month", toggled: [], seen: {} });
    await h.req("/reports/settings", put({ for: (await read(h.req)).for, last: { by: "week" } }));
    expect((await save(h.req, settings)).status).toBe(200);
    expect((await read(h.req)).settings).toEqual(settings);
    expect(await (await h.req("/reports/settings")).json()).toMatchObject({ last: { by: "week" } });
    expect((await read(kit.as)).settings).toMatchObject({ showBy: "month" });
    expect((await save(kit.as, settings)).status).toBe(200);
  });

  it("refuses a token, another person's answer and a shape it doesn't know", async () => {
    const h = signedInApp();
    const { token } = h.users.createToken(h.owner.id, { name: "t", scope: "write", householdId: null, expiresInDays: 30 });
    expect((await h.req("/budget/settings", { headers: { authorization: `Bearer ${token}` } })).status).toBe(403);
    expect((await h.req("/budget/settings", put({ for: "home/someone-else", settings }))).status).toBe(409);
    for (const bad of [{ ...settings, showBy: "decade" }, { ...settings, toggled: [3] }, { ...settings, seen: { a: { month: "2026-03" } } }, null])
      expect((await save(h.req, bad)).status, JSON.stringify(bad)).toBe(400);
  });
});
