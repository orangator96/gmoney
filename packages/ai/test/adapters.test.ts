import { describe, expect, it } from "vitest";
import { AiError, retryAfterMs, unreachableMessage, anthropicAdapter, openaiAdapter, type FetchLike } from "../src/index.ts";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const spy = (res: () => Response | Promise<Response>) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, init: init! });
    return res();
  };
  return { f, calls };
};
const req = { model: "m", system: "sys", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 50 };

describe("OpenAI-compatible adapter", () => {
  it("posts chat completions with the key and reads text, tool calls and usage", async () => {
    const { f, calls } = spy(() => reply({ choices: [{ message: { content: "hello", tool_calls: [{ id: "t1", function: { name: "lookup", arguments: '{"a":1}' } }] } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    const a = openaiAdapter({ baseUrl: "http://x/v1/", apiKey: "sk-1", fetch: f });
    const r = await a.chat({ ...req, tools: [{ name: "lookup", description: "d", parameters: { type: "object" } }], jsonSchema: { type: "object" } });
    expect(r).toEqual({ text: "hello", toolCalls: [{ id: "t1", name: "lookup", arguments: { a: 1 } }], usage: { input: 7, output: 3 }, stopReason: "other" });
    expect(calls[0].url).toBe("http://x/v1/chat/completions");
    expect((calls[0].init.headers as any).authorization).toBe("Bearer sk-1");
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.response_format.type).toBe("json_schema");
    expect(body.tools[0].function.name).toBe("lookup");
    expect(body.messages[0]).toEqual({ role: "system", content: "sys" });
  });

  it("lists models", async () => {
    const { f, calls } = spy(() => reply({ data: [{ id: "b" }, { id: "a" }] }));
    expect(await openaiAdapter({ baseUrl: "http://x/v1", fetch: f }).listModels()).toEqual(["a", "b"]);
    expect(calls[0].url).toBe("http://x/v1/models");
  });

  it("turns failures into plain messages", async () => {
    const err = async (res: () => Response | Promise<Response>) => openaiAdapter({ baseUrl: "http://x/v1", fetch: spy(res).f }).chat(req).catch((e) => e as AiError);
    expect(await err(() => reply({}, 401))).toMatchObject({ code: "bad_key" });
    expect(await err(() => reply({ error: { message: "no such model" } }, 404))).toMatchObject({ code: "unknown_model" });
    expect(await err(() => reply({}, 429))).toMatchObject({ code: "rate_limited" });
    expect(await err(() => { throw new Error("ECONNREFUSED"); })).toMatchObject({ code: "unreachable" });
    expect(await err(() => reply({ choices: [] }))).toMatchObject({ code: "bad_response" });
  });

  it("times out", async () => {
    const f: FetchLike = (_u, init) => new Promise((_, rej) => init!.signal!.addEventListener("abort", () => rej(new Error("aborted"))));
    const e = await openaiAdapter({ baseUrl: "http://x/v1", fetch: f, timeoutMs: 20 }).chat(req).catch((x) => x);
    expect(e).toMatchObject({ code: "timeout" });
  });
});

describe("cut-off replies and tool choice", () => {
  const tools = [{ name: "lookup", description: "d", parameters: { type: "object" } }];
  it("OpenAI-compatible: finish_reason length, and tool_choice none only with tools", async () => {
    const { f, calls } = spy(() => reply({ choices: [{ message: { content: "The larg" }, finish_reason: "length" }] }));
    const a = openaiAdapter({ baseUrl: "http://x/v1", fetch: f });
    expect((await a.chat({ ...req, tools, toolChoice: "none" })).stopReason).toBe("length");
    expect(JSON.parse(calls[0].init.body as string).tool_choice).toBe("none");
    expect(a.buildBody({ ...req, toolChoice: "none" })).not.toHaveProperty("tool_choice");
  });
  it("Anthropic: stop_reason max_tokens, and tool_choice none", async () => {
    const { f, calls } = spy(() => reply({ content: [{ type: "text", text: "The larg" }], stop_reason: "max_tokens" }));
    const a = anthropicAdapter({ baseUrl: "https://api.anthropic.com", fetch: f });
    expect((await a.chat({ ...req, tools, toolChoice: "none" })).stopReason).toBe("length");
    expect(JSON.parse(calls[0].init.body as string).tool_choice).toEqual({ type: "none" });
  });
});

describe("Anthropic adapter", () => {
  it("posts messages with the key header and reads text, tool use and usage", async () => {
    const { f, calls } = spy(() => reply({ content: [{ type: "text", text: "hi" }, { type: "tool_use", id: "u1", name: "lookup", input: { q: 2 } }], usage: { input_tokens: 4, output_tokens: 2 } }));
    const a = anthropicAdapter({ baseUrl: "https://api.anthropic.com/", apiKey: "k", fetch: f });
    const r = await a.chat({ ...req, tools: [{ name: "lookup", description: "d", parameters: { type: "object" } }] });
    expect(r).toEqual({ text: "hi", toolCalls: [{ id: "u1", name: "lookup", arguments: { q: 2 } }], usage: { input: 4, output: 2 }, stopReason: "other" });
    expect(calls[0].url).toBe("https://api.anthropic.com/v1/messages");
    expect(calls[0].init.headers).toMatchObject({ "x-api-key": "k", "anthropic-version": "2023-06-01" });
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.system).toBe("sys");
    expect(body.tools[0].input_schema).toEqual({ type: "object" });
  });

  it("lists models and maps a bad key", async () => {
    expect(await anthropicAdapter({ baseUrl: "https://a", fetch: spy(() => reply({ data: [{ id: "c1" }] })).f }).listModels()).toEqual(["c1"]);
    expect(await anthropicAdapter({ baseUrl: "https://a", fetch: spy(() => reply({}, 401)).f }).chat(req).catch((e) => e)).toMatchObject({ code: "bad_key" });
  });
});

describe("unreachable errors", () => {
  const cause = (c: object) => Object.assign(new TypeError("fetch failed"), { cause: c });
  it("says which of DNS, blocked access, a redirect or a certificate it was", () => {
    expect(unreachableMessage("openrouter.ai", cause({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" }))).toMatch(/didn't resolve.*\(ENOTFOUND\)|\(ENOTFOUND\).*didn't resolve/);
    expect(unreachableMessage("openrouter.ai", cause({ code: "UND_ERR_CONNECT_TIMEOUT" }))).toMatch(/nothing answered/);
    expect(unreachableMessage("openrouter.ai", cause({ code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }))).toMatch(/NODE_EXTRA_CA_CERTS/);
    expect(unreachableMessage("openrouter.ai", cause({ message: "unexpected redirect" }))).toMatch(/redirect/);
    expect(unreachableMessage("ollama:11434", cause({ code: "ECONNREFUSED" }))).toMatch(/refused/);
    expect(unreachableMessage("x", cause({ message: "something odd" }))).toMatch(/\(something odd\)/);
  });
});

it("says a key with a hidden character is the problem, not the network", async () => {
  const a = openaiAdapter({ baseUrl: "https://x.example/v1", apiKey: "sk-\u200babc", fetch: (u, i) => fetch(u, i) });
  await expect(a.listModels()).rejects.toMatchObject({ code: "bad_key" });
});

describe("model lists with prices", () => {
  it("reads OpenRouter's per-token prices as dollars per million, and leaves them out where a provider doesn't say", async () => {
    const f: FetchLike = async () =>
      Response.json({ data: [{ id: "b/cheap", pricing: { prompt: "0.00000025", completion: "0.000002" } }, { id: "a/free", pricing: { prompt: "0", completion: "0" } }, { id: "c/router", pricing: { prompt: "-1", completion: "-1" } }, { id: "d/plain" }] });
    expect(await openaiAdapter({ baseUrl: "http://x/v1", fetch: f }).listModelInfo()).toEqual([
      { id: "a/free", inPerM: 0, outPerM: 0 },
      { id: "b/cheap", inPerM: 0.25, outPerM: 2 },
      { id: "c/router" },
      { id: "d/plain" },
    ]);
  });

  it("reads Retry-After as seconds or a date", () => {
    expect(retryAfterMs("7")).toBe(7000);
    expect(retryAfterMs(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(retryAfterMs("soon")).toBeUndefined();
    expect(retryAfterMs(null)).toBeUndefined();
  });

  it("keeps the provider's Retry-After on a rate limit", async () => {
    const f: FetchLike = async () => new Response("{}", { status: 429, headers: { "retry-after": "3" } });
    await expect(openaiAdapter({ baseUrl: "http://x/v1", fetch: f }).chat({ model: "m", messages: [{ role: "user", content: "hi" }], maxTokens: 5 })).rejects.toMatchObject({ code: "rate_limited", retryAfterMs: 3000 });
  });
});
