import { describe, expect, it } from "vitest";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

describe("removing someone whose AI model was in use", () => {
  it("leaves each household that used it without a model, and never switches to another", async () => {
    const h = signedInApp();
    const cabin = h.households.create("Cabin");
    h.users.addMembership(h.owner.id, cabin.id, "owner");
    const sam = addMember(h, "Sam", ["home", cabin.id]);
    const provider = (id: string, owner: string) =>
      h.users.db
        .prepare("INSERT INTO ai_providers (id, owner_user_id, name, adapter, base_url, location, shared, created_at, updated_at) VALUES (?, ?, ?, 'openai', 'http://127.0.0.1:9', 'network', 1, 't', 't')")
        .run(id, owner, id);
    provider("sams", sam.id);
    provider("other", h.owner.id); // another model that's there to be chosen
    const used = (id: string, household: string) => h.users.db.prepare("INSERT INTO ai_provider_usage (provider_id, household_id, day, calls) VALUES (?, ?, '2026-12-01', 1)").run(id, household);
    used("sams", "home");
    used("other", "home");

    const post = (path: string, body: unknown, household: string) => h.req(path, { method: "POST", body: JSON.stringify(body), household });
    for (const household of ["home", cabin.id]) expect((await post("/ai/features/ask", { enabled: true, providerId: "sams", model: "m" }, household)).status, household).toBe(200);

    h.users.removeUser(h.owner.id, sam.id, { confirm: "Sam" });

    for (const household of ["home", cabin.id]) {
      const ask = ((await (await h.req("/ai", { household })).json()) as any).features.find((f: any) => f.id === "ask");
      expect(ask, household).toMatchObject({ providerId: "sams", providerName: null, providerUnavailable: true, consented: false });
      const res = await post("/ai/ask", { question: "How much?" }, household);
      expect(res.status, household).toBe(409);
    }
    expect(h.users.db.prepare("SELECT provider_id FROM ai_provider_usage").all()).toEqual([{ provider_id: "other" }]);
  });
});
