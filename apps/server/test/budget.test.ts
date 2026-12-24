import { describe, expect, it } from "vitest";
import { signedInApp } from "./helpers/auth.ts";

describe("GET /budget", () => {
  it("answers with the envelopes, which commands change", async () => {
    const h = signedInApp();
    const ledger = h.households.ledger("home");
    const day = new Date().toISOString().slice(0, 10);
    ledger.execute({ type: "createAccount", name: "Checking", startingBalance: 10000, startingDate: day }, "user");
    const card = (ledger.execute({ type: "createAccount", name: "Card", accountType: "credit" }, "user").result as { id: string }).id;
    const food = (ledger.execute({ type: "createCategory", parentId: null, name: "Test Food" }, "user").result as { id: string }).id;
    ledger.execute({ type: "startBudget", date: day }, "user");
    ledger.execute({ type: "moveMoney", from: null, to: { categoryId: food }, amount: 2500, date: day, lastMoveId: null }, "user");

    const view = await (await h.req(`/budget?today=${day}`)).json();
    expect(view).toMatchObject({ style: "envelopes", toDistribute: { amount: 7500 } });
    expect((await (await h.req(`/budget/categories/${food}`)).json()).line).toMatchObject({ available: 2500 });
    expect((await (await h.req(`/budget/cards/${card}`)).json()).card).toMatchObject({ available: 0 });
    expect(await (await h.req(`/budget/suggestion?today=${day}`)).json()).toMatchObject({ nextPayday: null, items: [] });
    expect((await h.req("/budget/suggestion?until=soon")).status).toBe(400);
    expect((await h.req("/budget?today=soon")).status).toBe(400);
    expect((await h.req("/budget/categories/nope")).status).toBe(404);
    expect((await h.app.request("/budget")).status).toBe(401);
  });
});
