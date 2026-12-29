import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, ProviderStore, Secrets, Users, openDb, q } from "@gmoney/core";
import { createApi } from "../src/app.ts";

let L: Ledger;
let secrets: Secrets;
let api: ReturnType<typeof createApi>["api"];
let apiOther: ReturnType<typeof createApi>["api"];
let users: Users;
let store: ProviderStore;
const lookup = async (h: string) => {
  if (slowLookup) await slowLookup;
  return h === "ollama" || h === "localhost" ? ["172.18.0.2"] : ["8.8.8.8"];
};
let chat: ((body: any) => object) | null = null;
/** While set, a name lookup waits for it. */
let slowLookup: Promise<void> | null = null;
/** While set, model calls wait for it (to hold a built-in test mid-run). */
let gate: Promise<void> | null = null;
const fetchStub = async (url: string, init?: RequestInit) => {
  if (chat && url.endsWith("/chat/completions")) {
    if (gate) await gate;
    return Response.json(chat(JSON.parse(init!.body as string)));
  }
  if (url.endsWith("/api/version")) return Response.json({ version: "0.9" });
  if (url.endsWith("/api/ps")) return Response.json({ models: [{ size_vram: 5 }] });
  if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: "tiny:latest" }] });
  if (url.endsWith("/models")) return Response.json({ data: [{ id: "tiny" }] });
  return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
};
// Requests carry the signed-in user the way the household app passes it (c.env.userId), so no password hashing is involved.
const send = (method: string, path: string, body?: unknown, as = "ann", to = api) =>
  Promise.resolve(to.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, { userId: as }));
const json = async (r: Response) => (await r.json()) as any;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  secrets = Secrets.ephemeral();
  chat = null;
  gate = null;
  slowLookup = null;
  users = Users.memory();
  // ann and bo share the home household; cy is only in "other" (another household on the same server).
  for (const [id, hh] of [["ann", ["home"]], ["bo", ["home"]], ["cy", ["other"]]] as const) {
    users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES (?, ?, 't', 't')").run(id, id);
    for (const h of hh) users.addMembership(id, h, "member");
  }
  store = new ProviderStore(users.db);
  const ai = (householdId: string) => ({ providers: store, householdId, serverOwnerId: () => "ann", householdName: (id: string) => (id === "home" ? "Home" : "Other") });
  api = createApi(L, secrets, { refreshWaiting: false, fetch: fetchStub as any, lookup, ai: ai("home") }).api;
  apiOther = createApi(new Ledger(openDb(":memory:")), secrets, { refreshWaiting: false, fetch: fetchStub as any, lookup, ai: ai("other") }).api;
});

describe("AI routes", () => {
  it("classifies the address itself, encrypts the key, and never returns it", async () => {
    const r = await json(await send("POST", "/ai/providers", { name: "Cloud", adapter: "openai", baseUrl: "https://api.example.com/v1", apiKey: "sk-1", location: "network" }));
    expect(r.providers[0]).toMatchObject({ name: "Cloud", location: "cloud", has_key: true });
    expect(JSON.stringify(r)).not.toContain("sk-1");
    const stored = q.get(store["db"], "SELECT api_key_enc FROM ai_providers")!.api_key_enc as string;
    expect(secrets.decrypt(stored)).toBe("sk-1");
    const local = await json(await send("POST", "/ai/providers", { name: "Ollama", adapter: "openai", baseUrl: "http://ollama:11434/v1" }));
    expect(local.providers.find((p: any) => p.name === "Ollama")).toMatchObject({ location: "network", has_key: false });
  });

  it("suggests models for a cloud provider it knows, and none for others", async () => {
    const r = await json(await send("POST", "/ai/providers", { name: "Anthropic", adapter: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "k" }));
    expect(r.providers[0].suggested.length).toBeGreaterThan(0);
    expect(r.providers[0].suggested[0]).toMatchObject({ model: expect.any(String), why: expect.any(String) });
    const l = await json(await send("POST", "/ai/providers", { name: "Ollama", adapter: "openai", baseUrl: "http://ollama:11434/v1" }));
    expect(l.providers.find((p: any) => p.name === "Ollama").suggested).toEqual([]);
  });

  it("lists a provider's models with their prices, only for a household that can use it", async () => {
    const r = await json(await send("POST", "/ai/providers", { name: "Ollama", adapter: "openai", baseUrl: "http://ollama:11434/v1" }));
    const id = r.providers[0].id;
    expect(await json(await send("GET", `/ai/providers/${id}/models`))).toEqual({ models: ["tiny"], info: [{ id: "tiny" }] });
    expect((await send("GET", `/ai/providers/${id}/models`, undefined, "cy", apiOther)).status).toBe(404);
  });

  it("doesn't wait for a slow name lookup to load the page, and stores the answer when it comes", async () => {
    await send("POST", "/ai/providers", { name: "Ollama", adapter: "openai", baseUrl: "http://ollama:11434/v1" });
    store["db"].prepare("UPDATE ai_providers SET location = 'cloud'").run();
    let answer!: () => void;
    slowLookup = new Promise((r) => (answer = r));
    expect((await json(await send("GET", "/ai"))).providers[0].location).toBe("cloud");
    answer();
    await new Promise((r) => setTimeout(r, 10));
    slowLookup = null;
    expect(q.get(store["db"], "SELECT location FROM ai_providers")!.location).toBe("network");
  });

  it("ignores a late answer for an address the provider no longer has", async () => {
    const id = (await json(await send("POST", "/ai/providers", { name: "Home", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0].id;
    // Stored as "cloud", so the old address's late "network" would be written if it weren't checked.
    store["db"].prepare("UPDATE ai_providers SET location = 'cloud'").run();
    let answer!: () => void;
    slowLookup = new Promise((r) => (answer = r));
    await send("GET", "/ai");
    slowLookup = null;
    await send("PATCH", `/ai/providers/${id}`, { baseUrl: "https://api.example.com/v1" });
    answer();
    await new Promise((r) => setTimeout(r, 10));
    expect(q.get(store["db"], "SELECT location FROM ai_providers")!.location).toBe("cloud");
  });

  it("cleans a pasted key and refuses one that can't go in a request header", async () => {
    const r = await json(await send("POST", "/ai/providers", { name: "OR", adapter: "openai", baseUrl: "https://openrouter.ai/api/v1", apiKey: " sk-or-\u200babc\n" }));
    const stored = q.get(store["db"], "SELECT api_key_enc FROM ai_providers")!.api_key_enc as string;
    expect(secrets.decrypt(stored)).toBe("sk-or-abc");
    expect(r.providers).toHaveLength(1);
    expect((await send("POST", "/ai/providers", { name: "Bad", adapter: "openai", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk\u2013or" })).status).toBe(400);
  });

  it("keeps the key on update and removes it on request", async () => {
    const r = await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1", apiKey: "k" }));
    const id = r.providers[0].id;
    await send("PATCH", `/ai/providers/${id}`, { name: "Renamed" });
    expect(q.get(store["db"], "SELECT name, api_key_enc FROM ai_providers")).toMatchObject({ name: "Renamed", api_key_enc: expect.any(String) });
    await send("PATCH", `/ai/providers/${id}`, { clearKey: true });
    expect(q.get(store["db"], "SELECT api_key_enc AS k FROM ai_providers")!.k).toBeNull();
  });

  it("shares a model with everyone on the server: others use it, never see its key, and only the owner changes it", async () => {
    const mine = (await json(await send("POST", "/ai/providers", { name: "Cloud", adapter: "openai", baseUrl: "https://api.example.com/v1", apiKey: "sk-secret-1" }))).providers[0];
    // Private: nobody else sees it, in this household or another.
    expect((await json(await send("GET", "/ai", undefined, "bo"))).providers).toEqual([]);
    expect((await json(await send("GET", "/ai", undefined, "cy", apiOther))).providers).toEqual([]);
    expect((await send("PATCH", `/ai/providers/${mine.id}`, { name: "Mine now" }, "bo")).status).toBe(404);
    expect((await send("PATCH", `/ai/providers/${mine.id}/share`, { shared: true }, "bo")).status).toBe(404);
    expect((await send("DELETE", `/ai/providers/${mine.id}`, undefined, "bo")).status).toBe(404);
    // A feature in another household can't pick it until it's shared.
    expect((await send("POST", "/ai/features/ask", { providerId: mine.id, model: "tiny" }, "cy", apiOther)).status).toBe(404);
    await send("PATCH", `/ai/providers/${mine.id}/share`, { shared: true });
    const seen = await json(await send("GET", "/ai", undefined, "cy", apiOther));
    expect(seen.providers[0]).toMatchObject({ name: "Cloud", location: "cloud", mine: false, shared_by: "ann", usable: true, has_key: true });
    for (const who of ["ann", "bo", "cy"]) expect(JSON.stringify(await json(await send("GET", "/ai", undefined, who, who === "cy" ? apiOther : api)))).not.toContain("sk-secret");
    // Others can use it but not edit it, test it (that spends the owner's key) or read its usage.
    expect((await send("PATCH", `/ai/providers/${mine.id}`, { name: "Hijack" }, "cy", apiOther)).status).toBe(404);
    expect((await send("POST", `/ai/providers/${mine.id}/test`, {}, "cy", apiOther)).status).toBe(404);
    expect((await send("GET", `/ai/providers/${mine.id}/usage`, undefined, "cy", apiOther)).status).toBe(404);
    // Consent stays per household: the other household has to agree for itself.
    const on = await send("POST", "/ai/features/ask", { enabled: true, providerId: mine.id, model: "tiny" }, "cy", apiOther);
    expect(on.status).toBe(400);
    expect((await json(on)).code).toBe("consent_required");
    const ok = await json(await send("POST", "/ai/features/ask", { enabled: true, providerId: mine.id, model: "tiny", consent: true }, "cy", apiOther));
    expect(ok.features[0]).toMatchObject({ enabled: true, consented: true, providerName: "Cloud", providerSharedBy: "ann", providerUnavailable: false });
    // The owner sees usage per household, by name.
    chat = () => ({ choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
    await (await send("POST", "/ai/ask", { question: "How are we doing?" }, "cy", apiOther)).text();
    const usage = await json(await send("GET", `/ai/providers/${mine.id}/usage`));
    expect(usage.usage[0]).toMatchObject({ household: "Other", calls: 1 });
    expect(JSON.stringify(usage)).not.toMatch(/How are we doing|other-id/);
    // Unsharing doesn't switch the feature off; it says so, and refuses to run.
    await send("PATCH", `/ai/providers/${mine.id}/share`, { shared: false });
    const after = await json(await send("GET", "/ai", undefined, "cy", apiOther));
    expect(after.providers).toEqual([]);
    expect(after.features[0]).toMatchObject({ enabled: true, providerUnavailable: true, consented: false });
    const asked = await send("POST", "/ai/ask", { question: "again" }, "cy", apiOther);
    expect(asked.status).toBe(409);
    expect((await json(asked)).code).toBe("provider_unavailable");
  });

  it("lets the server's owner remove a shared provider, but not a private one", async () => {
    const a = (await json(await send("POST", "/ai/providers", { name: "Bo's", adapter: "openai", baseUrl: "http://ollama:11434/v1" }, "bo"))).providers[0];
    expect((await send("DELETE", `/ai/providers/${a.id}`)).status).toBe(404);
    await send("PATCH", `/ai/providers/${a.id}/share`, { shared: true }, "bo");
    expect((await send("DELETE", `/ai/providers/${a.id}`, undefined, "cy", apiOther)).status).toBe(404);
    expect((await send("DELETE", `/ai/providers/${a.id}`)).status).toBe(200);
    expect(store.get(a.id)).toBeUndefined();
  });

  it("won't take AI settings through the generic commands route", async () => {
    const r = await send("POST", "/commands", { type: "saveAiProvider", name: "x", adapter: "openai", baseUrl: "http://a", location: "network", key: { enc: "x" } });
    expect(r.status).toBe(400);
    expect((await send("POST", "/commands/batch", { commands: [{ type: "setAiSetting", key: "a", value: "b" }] })).status).toBe(400);
  });

  it("lists the features, with Ask Glen available and rated", async () => {
    const v = await json(await send("GET", "/ai"));
    expect(v.features[0]).toMatchObject({ id: "ask", name: "Ask Glen", available: true, enabled: false, rating: { rating: "unrated" } });
    expect(v.features[0].dataClasses.map((d: any) => d.label)).toContain("Bank descriptions");
    expect(v.neverSent.length).toBeGreaterThan(0);
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    const r = await json(await send("POST", "/ai/features/ask", { enabled: true, providerId: p.id, model: "tiny" }));
    expect(r.features[0]).toMatchObject({ enabled: true, model: "tiny" });
    expect((await json(await send("GET", "/ai/features/ask/preview"))).request.tools).toContain("spending_summary");
  });

  it("answers a question over SSE, citing only what a tool returned, and says why when it can't", async () => {
    const no = await send("POST", "/ai/ask", { question: "hi" });
    expect(no.status).toBe(409);
    expect((await json(no)).code).toBe("ask_off");
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    expect((await json(await send("POST", "/ai/ask", { question: "hi" }))).code).toBe("ask_off");
    await send("POST", "/ai/features/ask", { enabled: true, providerId: p.id, model: "tiny" });
    chat = (b) =>
      b.messages.some((m: any) => m.role === "tool")
        ? { choices: [{ message: { content: "Nothing yet. [tx:not-real]" } }], usage: { prompt_tokens: 5, completion_tokens: 5 } }
        : { choices: [{ message: { content: "", tool_calls: [{ id: "1", type: "function", function: { name: "in_and_out", arguments: "{}" } }] } }], usage: { prompt_tokens: 5, completion_tokens: 5 } };
    const r = await send("POST", "/ai/ask", { question: "How are we doing?", today: "2026-03-10" });
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const text = await r.text();
    expect(text).toContain("event: step");
    expect(text).toContain('"name":"in_and_out"');
    const answer = JSON.parse(/event: answer\ndata: (.*)/.exec(text)![1]);
    expect(answer).toMatchObject({ text: "Nothing yet.", citations: [], model: "tiny", location: "network" });
    // The tile reaches the app beside the answer.
    expect(answer.reports).toMatchObject([{ report: "in-and-out", settings: {}, days: { from: "2026-03-01", to: "2026-03-31" }, visual: "bars" }]);
    expect(answer.tools[0]).toMatchObject({ name: "in_and_out", dataClasses: ["amounts", "dates", "categories", "accounts"] });
    const calls = (await json(await send("GET", "/ai/calls"))).filter((c: any) => c.feature === "ask");
    expect(calls).toHaveLength(2);
    expect((await send("POST", "/ai/ask", { question: "  " })).status).toBe(400);
  });

  it("runs the built-in test over SSE, rates the model, and asks once before switching on a Not recommended one", async () => {
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    chat = () => ({ choices: [{ message: { content: "I don't know." } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
    const r = await send("POST", "/ai/evals", { feature: "ask", providerId: p.id, model: "tiny" });
    const text = await r.text();
    expect(text).toContain("event: progress");
    const done = JSON.parse(/event: done\ndata: (.*)/.exec(text)![1]);
    expect(done.run.metrics.accuracy).toBe(0);
    expect(done.rating.rating).toBe("not_recommended");
    const list = await json(await send("GET", "/ai/evals"));
    expect(list.runs[0]).toMatchObject({ feature: "ask", model: "tiny", source: "builtin" });
    expect(list.benchmarks.results).toEqual([]);
    const ask = await send("POST", "/ai/features/ask", { enabled: true, providerId: p.id, model: "tiny" });
    expect(ask.status).toBe(409);
    expect((await json(ask)).code).toBe("not_recommended");
    const yes = await send("POST", "/ai/features/ask", { enabled: true, providerId: p.id, model: "tiny", acceptRating: true });
    expect(yes.status).toBe(200);
    const t = await json(await send("POST", `/ai/providers/${p.id}/test`, { model: "tiny" }));
    expect(t.ratings.ask.rating).toBe("not_recommended");
  });

  it("keeps the built-in test running after the page that started it goes away, and picks it up again", async () => {
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    chat = () => ({ choices: [{ message: { content: "I don't know." } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const started = await send("POST", "/ai/evals", { feature: "ask", providerId: p.id, model: "tiny" });
    const reader = started.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: running");
    await reader.cancel(); // leaving Settings
    expect((await send("POST", "/ai/evals", { feature: "ask", providerId: p.id, model: "tiny" })).status).toBe(409);
    const back = send("GET", "/ai/evals/running").then((r) => r.text());
    open();
    gate = null;
    const text = await back;
    expect(text).toContain("event: running");
    expect(text).toContain('"model":"tiny"');
    expect(text).toContain("event: done");
    expect((await json(await send("GET", "/ai/evals"))).runs).toHaveLength(1);
    expect((await send("GET", "/ai/evals/running")).status).toBe(204);
  });

  it("stops the built-in test only when asked, saving nothing", async () => {
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    chat = () => ({ choices: [{ message: { content: "I don't know." } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const stream = send("POST", "/ai/evals", { feature: "ask", providerId: p.id, model: "tiny" }).then((r) => r.text());
    await new Promise((r) => setTimeout(r, 20));
    expect((await send("DELETE", "/ai/evals/running")).status).toBe(200);
    open();
    expect(await stream).toContain("event: stopped");
    expect((await json(await send("GET", "/ai/evals"))).runs).toHaveLength(0);
  });

  it("tests a connection and lists the call in the activity log", async () => {
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    const t = await json(await send("POST", `/ai/providers/${p.id}/test`, {}));
    expect(t).toMatchObject({ ok: true, models: ["tiny"], location: "network" });
    const calls = await json(await send("GET", "/ai/calls"));
    expect(calls[0]).toMatchObject({ feature: "test", status: "ok" });
    const one = await json(await send("GET", `/ai/calls/${calls[0].id}`));
    expect(one.request_body).toContain("Reply with OK.");
  });

  it("looks again on page load at where a provider is, so a model saved before its container was up stops saying Cloud", async () => {
    let up = false;
    const flaky = async (h: string) => {
      if (h === "ollama" && !up) throw new Error("ENOTFOUND");
      return lookup(h);
    };
    const a = createApi(L, secrets, { refreshWaiting: false, fetch: fetchStub as any, lookup: flaky, ai: { providers: store, householdId: "home", serverOwnerId: () => "ann" } }).api;
    const saved = await json(await send("POST", "/ai/providers", { name: "Ollama", adapter: "openai", baseUrl: "http://ollama:11434/v1" }, "ann", a));
    expect(saved.providers[0].location).toBe("cloud");
    const epoch = q.get(store["db"], "SELECT consent_epoch AS e FROM ai_providers")!.e as number;
    up = true;
    expect((await json(await send("GET", "/ai", undefined, "ann", a))).providers[0].location).toBe("network");
    // A move between network and cloud asks for consent again, whichever way it goes.
    expect(q.get(store["db"], "SELECT consent_epoch AS e FROM ai_providers")!.e).toBe(epoch + 1);
  });

  it("measures a model's speed on a fixed prompt and says what it means", async () => {
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    chat = () => ({ choices: [{ message: { content: "one, two, three" } }], usage: { prompt_tokens: 20, completion_tokens: 100 } });
    const r = await json(await send("POST", `/ai/providers/${p.id}/speed`, { model: "tiny" }));
    expect(r).toMatchObject({ ok: true, model: "tiny", verdict: { level: "fast" } });
    expect(r.tokensPerSecond).toBeGreaterThan(0);
    const calls = await json(await send("GET", "/ai/calls"));
    expect(calls[0]).toMatchObject({ feature: "test", status: "ok", tokens_out: 100, data_classes: [] });
    expect((await send("POST", `/ai/providers/${p.id}/speed`, { model: "tiny" }, "bo")).status).toBe(404);
  });

  it("rates the model that answered the test, and none when no model was chosen", async () => {
    // A feature's model wins over the first one listed.
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1", models: ["first", "tiny"] }))).providers[0];
    await send("POST", "/ai/features/ask", { providerId: p.id, model: "tiny" });
    const t = await json(await send("POST", `/ai/providers/${p.id}/test`, {}));
    expect(t.model).toBe("tiny");
    expect(Object.keys(t.ratings)).toContain("ask");
    // A cloud host that lists a single model: that one is the only choice, so it answers. (A long list with nothing
    // chosen sends no chat at all: packages/ai/test/runner.test.ts.)
    const c = (await json(await send("POST", "/ai/providers", { name: "C", adapter: "openai", baseUrl: "https://api.example.com/v1", apiKey: "k" }))).providers.find((x: any) => x.name === "C");
    expect((await json(await send("POST", `/ai/providers/${c.id}/test`, {}))).model).toBe("tiny");
  });

  it("validates retention and reports hardware and a detected Ollama", async () => {
    expect((await send("PATCH", "/ai/settings", { log_retention_days: 999 })).status).toBe(400);
    const s = await json(await send("PATCH", "/ai/settings", { log_retention_days: 7 }));
    expect(s.settings.log_retention_days).toBe("7");
    const hw = await json(await send("GET", "/ai/hardware"));
    expect(hw).toMatchObject({ gpu: true, tooSlow: false, ollama: { version: "0.9" }, installed: ["tiny:latest"], ollamaElsewhere: false });
    expect(typeof hw.memoryBytes).toBe("number");
    expect((await send("POST", "/ai/ollama/pull", { model: "bad name!" })).status).toBe(400);
  });
});

describe("Ask Glen's suggested fixes", () => {
  it("leaves one for a member, as that person, and none for someone who can only view", async () => {
    const p = (await json(await send("POST", "/ai/providers", { name: "P", adapter: "openai", baseUrl: "http://ollama:11434/v1" }))).providers[0];
    await send("POST", "/ai/features/ask", { enabled: true, providerId: p.id, model: "tiny" });
    const accountId = (L.execute({ type: "createAccount", name: "Checking", startingBalance: 0, startingDate: "2026-01-01" } as any).result as { id: string }).id;
    const call = { id: "1", type: "function", function: { name: "suggest_fixes", arguments: JSON.stringify({ items: [{ kind: "add", accountId, date: "2026-03-01", amount: -500, payee: "Adjustment", reason: "Missing history" }] }) } };
    let offered: string[] = [];
    chat = (b) => {
      offered = b.tools.map((t: any) => t.function.name);
      return b.messages.some((m: any) => m.role === "tool")
        ? { choices: [{ message: { content: "Done looking." } }], usage: { prompt_tokens: 5, completion_tokens: 5 } }
        : { choices: [{ message: { content: "", tool_calls: [call] } }], usage: { prompt_tokens: 5, completion_tokens: 5 } };
    };
    const ask = async (role: string) => {
      const r = await api.request("/ai/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "Why is Checking off?" }) }, { userId: "ann", role });
      return JSON.parse(/event: answer\ndata: (.*)/.exec(await r.text())![1]!);
    };

    expect((await ask("view-only")).fixes).toBeUndefined();
    expect(offered).not.toContain("suggest_fixes");
    expect(q.all(L.db, "SELECT 1 FROM proposals")).toEqual([]);

    expect((await ask("member")).fixes).toEqual([{ accountId, count: 1 }]);
    expect(offered).toContain("suggest_fixes");
    expect(q.all(L.db, "SELECT actor FROM events WHERE type LIKE 'proposal.%'")).toEqual([{ actor: "user:ann" }]);
  });
});
