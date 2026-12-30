import { describe, expect, it } from "vitest";
import { signedInApp } from "./helpers/auth.ts";

describe("GET /reports/in-and-out", () => {
  it("answers for the settings in the address, and lists the rows behind a number", async () => {
    const h = signedInApp();
    const ledger = h.households.ledger("home");
    const accountId = (ledger.execute({ type: "createAccount", name: "Checking" }, "user").result as { id: string }).id;
    ledger.execute({ type: "addTransaction", accountId, date: "2026-11-05", amount: -1250, payee: "Corner Cafe" }, "user");

    const res = await h.req("/reports/in-and-out?dates=last-3-months&by=month&today=2026-12-23&before=1");
    expect(res.status).toBe(200);
    const report = await res.json();
    expect(report).toMatchObject({ from: "2026-10-01", to: "2026-12-31", interval: "month", totals: { in: 0, out: 1250, net: -1250 }, before: { from: "2026-07-01", to: "2026-09-30" } });

    const list = await (await h.req("/transactions?counted=out&category=uncategorized&exact=1&from=2026-10-01&to=2026-12-31")).json();
    expect(list.total).toBe(1);

    expect((await h.req("/reports/in-and-out?dates=someday")).status).toBe(400);
    expect((await h.req("/reports/in-and-out?today=yesterday")).status).toBe(400);
    expect((await h.req("/reports/in-and-out?today=9999-12-31")).status).toBe(400);
    expect((await h.req("/reports/in-and-out?dates=2026-01-01..9999-12-31")).status).toBe(400);
    expect((await h.req("/reports/in-and-out?category=nope")).status).toBe(404);
    expect((await h.req("/transactions?counted=some")).status).toBe(400);
    expect((await h.app.request("/reports/in-and-out")).status).toBe(401);
  });
});

describe("GET /reports/what-changed", () => {
  it("compares the dates in the address with what `against` names", async () => {
    const h = signedInApp();
    const ledger = h.households.ledger("home");
    const accountId = (ledger.execute({ type: "createAccount", name: "Checking" }, "user").result as { id: string }).id;
    for (const [date, amount] of [["2026-11-05", -1000], ["2026-12-05", -1250]] as const) ledger.execute({ type: "addTransaction", accountId, date, amount, payee: "Corner Cafe" }, "user");

    const res = await h.req("/reports/what-changed?dates=this-month&today=2026-12-23");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ now: { from: "2026-12-01", to: "2026-12-23" }, against: "before", earlier: [{ from: "2026-11-01", to: "2026-11-23" }], totals: { now: 1250, before: 1000, change: 250 } });
    expect((await h.req("/reports/what-changed?against=sometime")).status).toBe(400);
    expect((await h.req("/reports/what-changed?today=soon")).status).toBe(400);
    expect((await h.app.request("/reports/what-changed")).status).toBe(401);
  });
});
