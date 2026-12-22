import { describe, expect, it } from "vitest";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

const look = (req: (path: string, init?: RequestInit) => Response | Promise<Response>, headers: Record<string, string> = {}) => req("/today/visit", { method: "POST", headers });

describe("POST /today/visit", () => {
  it("shows what arrived since the visit before, to a person in the browser only", async () => {
    const h = signedInApp();
    const visits = () => h.users.db.prepare("SELECT user_id FROM visits").all();
    const ledger = h.households.ledger("home");
    const accountId = (ledger.execute({ type: "createAccount", name: "Brokerage", accountType: "investment" }, "user").result as { id: string }).id;

    const { token } = h.users.createToken(h.owner.id, { name: "t", scope: "write", householdId: null, expiresInDays: 30 });
    const viaToken = await h.app.request("/today/visit", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(await viaToken.json()).toEqual({ accounts: [] });
    expect(visits()).toEqual([]);

    expect(await (await look(h.req)).json()).toEqual({ accounts: [] });
    // As if that look was yesterday, with a row arriving after it.
    h.users.db.prepare("UPDATE visits SET last_seen_at = ?").run(new Date(Date.now() - 86_400_000).toISOString());
    ledger.importBatch({ source: "simplefin:x", accounts: [{ accountId, transactions: [{ externalId: "1", date: "2026-11-05", amount: 1840, description: "Dividend", pending: false }] }] });
    const second = await (await look(h.req)).json();
    expect(second.accounts).toMatchObject([{ name: "Brokerage", count: 1, moneyIn: 1840 }]);
    expect(await (await look(h.req)).json()).toEqual(second);
    expect(await (await look(h.req)).json()).toEqual(second);
  });

  it("is open to someone who can only view the household", async () => {
    const h = signedInApp();
    const kit = addMember(h, "Kit", ["home"], "view-only");
    const res = await kit.as("/today/visit", { method: "POST" });
    expect(res.status).toBe(200);
  });
});
