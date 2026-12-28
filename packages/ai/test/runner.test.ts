import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, ProviderStore, Secrets, Users, importRetailOrders, itemsForModel, listAiCalls, getAiCall, openDb, pruneAiCalls, q } from "@gmoney/core";
import { AiRunner, FEATURES, itemRequest, markSynthetic, type FetchLike } from "../src/index.ts";

// Phase A's one feature isn't available yet; the tests register a stand-in so the runner's rules can be exercised.
const ask = FEATURES.find((f) => f.id === "ask")!;
const wasAvailable = ask.available;

let L: Ledger;
let users: Users;
let store: ProviderStore;
let secrets: Secrets;
let sent: { url: string; body: any; headers: any }[];
let now = new Date("2026-12-17T12:00:00Z");
let status = 200;

const fetchOk: FetchLike = async (url, init) => {
  sent.push({ url, body: init?.body ? JSON.parse(init.body as string) : null, headers: init?.headers });
  if (url.endsWith("/models")) return Response.json({ data: [{ id: "tiny" }] });
  if (status !== 200) return new Response("{}", { status });
  return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
};
const lookup = async (h: string) => (h === "home.lan" ? ["192.168.1.5"] : ["8.8.8.8"]);
const runner = (householdId = "home") => new AiRunner(L, secrets, { fetch: fetchOk, now: () => now, lookup, providers: store, householdId });

const addProvider = (over: object = {}, owner = "ann") =>
  store.create(owner, { name: "P", adapter: "openai", baseUrl: "http://home.lan:11434/v1", location: "network", key: { enc: secrets.encrypt("sk-secret") }, models: ["tiny"], ...over } as any).id as string;
const enable = (providerId: string, extra: object = {}) => {
  const p = store.get(providerId)!;
  return L.execute({ type: "setAiFeature", feature: "ask", providerId, model: "tiny", enabled: true, manifestVersion: ask.manifestVersion, providerLocation: p.location, providerEpoch: p.consent_epoch, ...extra } as any);
};
const request = (over: object = {}) => ({ messages: [{ role: "user" as const, content: "Paid card 4111 1111 1111 1111 at Blue Bottle" }], dataClasses: ["descriptions" as const], ...over });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  secrets = Secrets.ephemeral();
  users = Users.memory();
  for (const [id, hh] of [["ann", ["home", "work"]], ["bo", ["other"]]] as const) {
    users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES (?, ?, 't', 't')").run(id, id);
    for (const h of hh) users.addMembership(id, h, "member");
  }
  store = new ProviderStore(users.db, () => now);
  sent = [];
  status = 200;
  now = new Date("2026-12-17T12:00:00Z");
  ask.available = true;
});
import { afterAll } from "vitest";
afterAll(() => {
  ask.available = wasAvailable;
});

describe("AiRunner refusals", () => {
  it("refuses an unavailable feature, a switched-off one, and logs the refusal without sending", async () => {
    ask.available = false;
    await expect(runner().call("ask", request())).rejects.toMatchObject({ code: "refused" });
    ask.available = true;
    await expect(runner().call("ask", request())).rejects.toThrow(/switched off/);
    expect(sent).toHaveLength(0);
    expect(listAiCalls(L).map((c) => c.status)).toEqual(["refused", "refused"]);
  });

  it("refuses an eval call unless the data is the marked synthetic household", async () => {
    const p = addProvider();
    const other = new Ledger(openDb(":memory:"));
    await expect(runner().call("ask", request({ messages: [{ role: "user", content: "hi" }] }), { eval: { providerId: p, model: "tiny", data: other } })).rejects.toThrow(/made-up/);
    markSynthetic(other);
    await expect(runner().call("ask", request({ messages: [{ role: "user", content: "hi" }] }), { eval: { providerId: p, model: "tiny", data: other } })).resolves.toBeTruthy();
  });

  it("refuses data the feature never declared", async () => {
    enable(addProvider());
    await expect(runner().call("ask", request({ dataClasses: ["orderItems"] }))).rejects.toThrow(/declared/);
    expect(sent).toHaveLength(0);
  });

  it("needs consent for a cloud provider, checked against the address now", async () => {
    const id = addProvider({ baseUrl: "https://cloud.example.com/v1", location: "cloud", name: "C" });
    enable(id, { consent: true });
    expect((await runner().call("ask", request())).location).toBe("cloud");
    // A provider saved as "network" whose address now resolves outside is treated as cloud, and has no consent.
    const sneaky = addProvider({ baseUrl: "http://moved.example.com/v1", location: "network", name: "S" });
    enable(sneaky);
    await expect(runner().call("ask", request())).rejects.toThrow(/cloud/);
  });

  it("enforces calls per day and tokens per month", async () => {
    const id = addProvider({ limits: { callsPerDay: 2 } });
    enable(id);
    await runner().call("ask", request());
    await runner().call("ask", request());
    await expect(runner().call("ask", request())).rejects.toThrow(/call limit/);
    now = new Date("2026-12-18T12:00:00Z");
    await runner().call("ask", request());
    store.update("ann", id, { name: "P", adapter: "openai", baseUrl: "http://home.lan:11434/v1", location: "network", limits: { tokensPerMonth: 200 } });
    await expect(runner().call("ask", request())).rejects.toThrow(/token limit/);
  });
});

describe("AiRunner and shared providers", () => {
  it("refuses a provider that isn't usable in this household, until it is shared", async () => {
    const id = addProvider();
    enable(id);
    // The same feature row in a household its owner isn't in.
    await expect(runner("other").call("ask", request())).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(sent).toHaveLength(0);
    expect(listAiCalls(L)[0]).toMatchObject({ status: "refused" });
    store.setShared("ann", id, true);
    await expect(runner("other").call("ask", request())).resolves.toBeTruthy();
    // Unshared again: nothing was switched off, the next call just refuses.
    store.setShared("ann", id, false);
    expect(L.db.prepare("SELECT enabled FROM ai_features").get()).toEqual({ enabled: 1 });
    await expect(runner("other").call("ask", request())).rejects.toMatchObject({ code: "provider_unavailable" });
  });

  it("counts limits across households and records usage", async () => {
    const id = addProvider({ limits: { callsPerDay: 2 } });
    store.setShared("ann", id, true);
    enable(id);
    await runner("home").call("ask", request());
    store.recordUsage(id, "work", now, 1, 0, 0);
    await expect(runner("home").call("ask", request())).rejects.toThrow(/call limit/);
    expect(store.usage(id, now)).toEqual({ callsToday: 2, tokensMonth: 120 });
  });

  it("asks for cloud consent again when the provider's address changed", async () => {
    const id = addProvider({ baseUrl: "https://cloud.example.com/v1", location: "cloud", name: "C" });
    enable(id, { consent: true });
    await expect(runner().call("ask", request())).resolves.toBeTruthy();
    store.update("ann", id, { name: "C", adapter: "openai", baseUrl: "https://elsewhere.example.com/v1", location: "cloud", key: "keep" });
    await expect(runner().call("ask", request())).rejects.toThrow(/allowed/);
  });
});

describe("AiRunner calls", () => {
  it("scrubs digits, sends the key only as a header, and logs the call with cost", async () => {
    const id = addProvider({ prices: { input: 1, output: 2 } });
    enable(id);
    const r = await runner().call("ask", request());
    expect(r.text).toBe("OK");
    const body = JSON.stringify(sent[0].body);
    expect(body).not.toContain("4111");
    expect(body).toContain("Blue Bottle");
    expect(sent[0].headers.authorization).toBe("Bearer sk-secret");
    const log = getAiCall(L, r.callId)!;
    expect(log).toMatchObject({ feature: "ask", model: "tiny", location: "network", status: "ok", tokens_in: 100, tokens_out: 20, data_classes: ["descriptions"] });
    expect(log.cost_estimate).toBeCloseTo(0.00014);
    expect(log.request_body).not.toContain("sk-secret");
    expect(log.request_body).not.toContain("4111");
    expect(log.body_expires_at).toBe("2027-01-16T12:00:00.000Z");
  });

  it("logs failures too", async () => {
    enable(addProvider());
    status = 401;
    await expect(runner().call("ask", request())).rejects.toMatchObject({ code: "bad_key" });
    expect(listAiCalls(L)[0]).toMatchObject({ status: "error", error: expect.stringContaining("key") });
  });

  it("keeps bodies per the retention setting: 0 never, N days then pruned", async () => {
    enable(addProvider());
    L.execute({ type: "setAiSetting", key: "log_retention_days", value: "0" });
    const a = await runner().call("ask", request());
    expect(getAiCall(L, a.callId)!.request_body).toBeNull();
    L.execute({ type: "setAiSetting", key: "log_retention_days", value: "2" });
    const b = await runner().call("ask", request());
    expect(getAiCall(L, b.callId)!.request_body).not.toBeNull();
    expect(pruneAiCalls(L, new Date("2026-12-20T00:00:00Z"))).toBe(1);
    expect(getAiCall(L, b.callId)).toMatchObject({ request_body: null, status: "ok" });
  });
});

describe("test connection and preview", () => {
  it("sends only a fixed prompt, lists models, logs as feature test, and needs no consent for cloud", async () => {
    const id = addProvider({ baseUrl: "https://cloud.example.com/v1", location: "cloud", models: null });
    const t = await runner().testConnection(id);
    expect(t).toMatchObject({ ok: true, models: ["tiny"], location: "cloud" });
    const chat = sent.find((s) => s.url.endsWith("/chat/completions"))!;
    expect(JSON.stringify(chat.body)).toContain("Reply with OK.");
    expect(q.get(L.db, "SELECT feature, data_classes FROM ai_calls WHERE id = ?", t.callId)).toMatchObject({ feature: "test", data_classes: "[]" });
  });

  it("never tests with an arbitrary model from a long cloud list, and says what it checked", async () => {
    const many: FetchLike = async (url, init) => {
      sent.push({ url, body: init?.body ? JSON.parse(init.body as string) : null, headers: init?.headers });
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "pricey-big" }, { id: "openai/gpt-6-luna" }, { id: "other" }] });
      return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    };
    const r = new AiRunner(L, secrets, { fetch: many, lookup: async () => ["8.8.8.8"], providers: store, householdId: "home" });
    // An unknown cloud host: nothing chosen, so no chat at all.
    const unknown = addProvider({ baseUrl: "https://cloud.example.com/v1", location: "cloud", models: null });
    const t1 = await r.testConnection(unknown);
    expect(t1.ok).toBe(true);
    expect([...t1.models].sort()).toEqual(["openai/gpt-6-luna", "other", "pricey-big"]);
    expect(t1.message).toMatch(/found 3 models\. Choose one/);
    expect(sent.some((x) => x.url.endsWith("/chat/completions"))).toBe(false);
    // A host gmoney knows: its suggested model answers, not the first listed.
    const known = addProvider({ baseUrl: "https://openrouter.ai/api/v1", location: "cloud", models: null });
    const t2 = await r.testConnection(known);
    expect(t2.message).toMatch(/address and the key both work\. openai\/gpt-6-luna answered/);
    expect(sent.find((x) => x.url.endsWith("/chat/completions"))!.body.model).toBe("openai/gpt-6-luna");
  });

  it("tells a wrong address from a wrong key", async () => {
    const id = addProvider({ baseUrl: "https://cloud.example.com/wrong", location: "cloud", models: null });
    const notFound = new AiRunner(L, secrets, { fetch: async () => new Response("{}", { status: 404 }), lookup: async () => ["8.8.8.8"], providers: store, householdId: "home" });
    expect((await notFound.testConnection(id)).message).toMatch(/address looks wrong/);
    const denied = new AiRunner(L, secrets, { fetch: async () => new Response("{}", { status: 401 }), lookup: async () => ["8.8.8.8"], providers: store, householdId: "home" });
    expect((await denied.testConnection(id)).message).toMatch(/didn't accept the key/);
  });

  it("reports an unreachable provider plainly", async () => {
    const id = addProvider();
    const r = new AiRunner(L, secrets, { fetch: async () => { throw new Error("refused"); }, lookup, providers: store, householdId: "home" });
    const t = await r.testConnection(id);
    expect(t.ok).toBe(false);
    expect(t.message).toMatch(/Couldn't reach/);
  });

  it("previews nothing while no feature builds a request", () => {
    ask.available = false;
    expect(runner().preview("ask")).toMatchObject({ request: null, dataClasses: ask.dataClasses });
  });
});

describe("what an item request holds", () => {
  it("is item names and numbered categories, nothing about the order or the charge", () => {
    const { id: account } = L.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
    L.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId: "1", date: "2026-03-04", amount: -4321, description: "AMAZON MKTPL*QZ9", pending: false }] }] });
    importRetailOrders(L, {
      retailer: "amazon",
      orders: [{ orderRef: "112-9999999-8888888", date: "2026-03-02", total: 4321, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, items: [{ name: "Desk lamp", quantity: 1, amount: 4321, total: 4321 }], raw: [{}] }],
      refunds: [],
    });
    const { request, categoryIds } = itemRequest(L, itemsForModel(L));
    expect(request.dataClasses).toEqual(["categories", "orderItems"]);
    const content = JSON.parse(request.messages[0].content as string);
    expect(Object.keys(content)).toEqual(["categories", "examples", "questions"]);
    expect(content.questions).toEqual([{ q: 1, item: "Desk lamp" }]);
    expect(content.categories.map((c: object) => Object.keys(c))).toEqual(categoryIds.map(() => ["n", "name"]));
    expect(JSON.stringify(request)).not.toMatch(/9999999|4321|43\.21|AMAZON|MKTPL|2026-03/i);
  });
});
