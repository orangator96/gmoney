import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, ProviderStore, Secrets, Users, listAiCalls, openDb, proposer, type Command } from "@gmoney/core";
import { ask, cleanAnswer, forModel, AiRunner, ASK_MAX_TOKENS, DATA_CLASS_IDS, FEATURES, MAX_TOOL_CALLS, type FetchLike } from "../src/index.ts";

let L: Ledger;
let store: ProviderStore;
let secrets: Secrets;
let bodies: any[];
let script: any[];
let txId: string;

const toolCall = (name: string, args: object, id = `c${Math.random()}`) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const reply = (content: string, calls: any[] = [], finish_reason = calls.length ? "tool_calls" : "stop") => ({ choices: [{ message: { content, tool_calls: calls.length ? calls : undefined }, finish_reason }], usage: { prompt_tokens: 50, completion_tokens: 10 } });
const fakeFetch: FetchLike = async (_url, init) => {
  bodies.push(JSON.parse(init!.body as string));
  const next = script.shift();
  if (!next) throw new Error("the script ran out");
  return Response.json(next);
};
const lookup = async () => ["192.168.1.5"];
const households = { list: () => [{ id: "h1", name: "Secret Family Name" }], current: () => "h1" };
const go = (question: string, extra: object = {}) =>
  ask({ question, ctx: { ledger: L, households }, runner: new AiRunner(L, secrets, { fetch: fakeFetch, lookup, providers: store, householdId: "h1" }), today: "2026-12-17", ...extra });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  secrets = Secrets.ephemeral();
  bodies = [];
  script = [];
  const acct = (L.execute({ type: "createAccount", name: "Checking", startingBalance: 0, startingDate: "2026-01-01" } as Command).result as any).id;
  txId = (L.execute({ type: "addTransaction", accountId: acct, date: "2026-11-05", amount: -123456789, payee: "Blue Bottle" } as Command).result as any).id;
  const users = Users.memory();
  users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES ('u', 'u', 't', 't')").run();
  users.addMembership("u", "h1", "member");
  store = new ProviderStore(users.db);
  const p = store.create("u", { name: "Home", adapter: "openai", baseUrl: "http://home.lan:11434/v1", location: "network", models: ["m"] }).id;
  L.execute({ type: "setAiFeature", feature: "ask", providerId: p, model: "m", enabled: true, manifestVersion: FEATURES[0].manifestVersion, providerLocation: "network", providerEpoch: 1 } as any);
});

describe("Ask Glen", () => {
  it("declares only known data classes, never household names", () => {
    const ask = FEATURES.find((f) => f.id === "ask")!;
    for (const c of ask.dataClasses) expect(DATA_CLASS_IDS).toContain(c);
    expect(ask.dataClasses).toContain("amounts");
  });

  it("answers a how-to from app_help, which carries none of the user's data", async () => {
    script = [reply("", [toolCall("app_help", { topic: "export-and-backups" }, "a")]), reply("Settings, then Backups and data, then **Download**.")];
    const r = await go("Where do I download a copy of my data?");
    expect(bodies[0].messages[0].content).toContain("app_help");
    expect(bodies[1].messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringContaining("Backups and data") });
    expect(r.tools).toEqual([{ name: "app_help", dataClasses: [] }]);
    expect(r.text).toContain("Backups and data");
  });

  it("runs tools, cites a transaction it saw, and logs one call per round trip", async () => {
    script = [
      reply("", [toolCall("spending_summary", { groupBy: "payee" }, "a"), toolCall("list_transactions", { limit: 5 }, "b")]),
      reply(`You spent **$1,234,567.89** at Blue Bottle [tx:${txId}] and [tx:made-up-id]. See [more](https://evil.example/x?d=1) ![t](https://evil.example/p.png)`),
    ];
    const r = await go("What did I spend at Blue Bottle?");
    expect(r.tools.map((t) => t.name)).toEqual(["spending_summary", "list_transactions"]);
    expect(r.citations).toEqual([txId]);
    expect(r.text).toContain("**$1,234,567.89**");
    expect(r.text).not.toMatch(/https?:|\[tx|!\[/);
    expect(r.text).toContain("more");
    expect(r.model).toBe("m");
    expect(r.location).toBe("network");
    const calls = listAiCalls(L).filter((c) => c.feature === "ask");
    expect(calls).toHaveLength(2);
    // The tool result reached the model as dollar text, not a digit run that would be scrubbed to "#".
    const toolMsg = bodies[1].messages.filter((m: any) => m.role === "tool").map((m: any) => m.content).join(" ");
    expect(toolMsg).toContain("$1,234,567.89");
    expect(toolMsg).not.toContain("#");
    expect(calls.find((c) => c.data_classes.length)?.data_classes).toEqual(expect.arrayContaining(["amounts"]));
  });

  it("keeps the last two reports for the app's tiles, and never shows the model the tile", async () => {
    script = [
      reply("", [toolCall("in_and_out", { dates: "last-year" }, "a"), toolCall("in_and_out", { dates: "last-month" }, "b"), toolCall("in_and_out", { dates: "this-month", by: "week" }, "c")]),
      reply("Here you go."),
    ];
    const r = await go("How are we doing?");
    expect(r.reports).toEqual([
      { report: "in-and-out", settings: { dates: "last-month" }, days: { from: "2026-11-01", to: "2026-11-30" }, visual: "bars" },
      { report: "in-and-out", settings: { dates: "this-month", by: "week" }, days: { from: "2026-12-01", to: "2026-12-31" }, visual: "over-time" },
    ]);
    const seen = bodies[1].messages.filter((m: any) => m.role === "tool").map((m: any) => m.content);
    expect(seen).toHaveLength(3);
    for (const content of seen) expect(content).not.toContain("forUser");
    // The November coffee, as the tool's text: the numbers the tile will draw.
    expect(seen[1]).toContain("$1,234,567.89");
    expect(r.changes).toBeUndefined();
  });

  it("leaves fixes for someone who can edit, and tells the app which accounts to open", async () => {
    const accountId = L.listAccounts()[0]!.id;
    const call = toolCall("suggest_fixes", { items: [{ kind: "add", accountId, date: "2026-10-01", amount: -500, payee: "Adjustment", reason: "Missing history" }] }, "f");
    script = [reply("", [call]), reply("It waits in **Reconcile**.")];
    const r = await go("Why is Checking off?", { propose: proposer(L), actor: "user:u" });
    expect(bodies[0].tools.map((t: any) => t.function.name)).toContain("suggest_fixes");
    expect(bodies[0].messages[0].content).toContain("suggest_fixes");
    expect(r.fixes).toEqual([{ accountId, count: 1 }]);
    expect(JSON.stringify(bodies[1].messages)).not.toContain("forUser");
    const [fix] = L.fixesFor(null).fixes;
    expect(fix!.origin).toEqual({ kind: "feature", name: "ask", model: "m" });
    expect(listAiCalls(L).map((c) => c.id)).toContain((L.db.prepare("SELECT ai_call_id AS id FROM proposals").get() as { id: string }).id);
  });

  it("offers no fixes to someone who can't edit, and refuses them if asked for anyway", async () => {
    const accountId = L.listAccounts()[0]!.id;
    script = [reply("", [toolCall("suggest_fixes", { items: [{ kind: "add", accountId, date: "2026-10-01", amount: -500, payee: "x", reason: "x" }] }, "f")]), reply("I can't.")];
    const r = await go("Fix Checking");
    expect(bodies[0].tools.map((t: any) => t.function.name)).not.toContain("suggest_fixes");
    expect(bodies[0].messages[0].content).not.toContain("suggest_fixes");
    expect(r.fixes).toBeUndefined();
    expect(L.fixesFor(null).fixes).toEqual([]);
  });

  it("never offers list_households and refuses it if asked for", async () => {
    script = [reply("", [toolCall("list_households", {}, "x")]), reply("I can't see that.")];
    const r = await go("Which households are there?");
    expect(bodies[0].tools.map((t: any) => t.function.name)).not.toContain("list_households");
    expect(JSON.stringify(bodies[1].messages)).not.toContain("Secret Family Name");
    expect(r.text).toBe("I can't see that.");
  });

  it("stops after eight tool calls and asks for an answer without tools", async () => {
    for (let i = 0; i < 4; i++) script.push(reply("", [toolCall("list_categories", {}, `a${i}`), toolCall("find_payees", {}, `b${i}`)]));
    script.push(reply("Here's what I have."));
    const r = await go("Everything please");
    expect(r.tools).toHaveLength(MAX_TOOL_CALLS);
    // Tools stay declared (a conversation with tool results needs them) but the model has to answer in text.
    expect(bodies.at(-1).tool_choice).toBe("none");
    expect(bodies.at(-1).messages.at(-1).content).toMatch(/all the lookups/);
    expect(r.text).toBe("Here's what I have.");
  });

  it("runs every tool call of one turn, so several spellings are looked up at once", async () => {
    script = [reply("", [toolCall("find_payees", { query: "Chaminade" }, "a"), toolCall("find_payees", { query: "CJ" }, "b"), toolCall("list_transactions", { limit: 5 }, "c")]), reply("Found them.")];
    const r = await go("How much at CJ and Chaminade?");
    expect(r.tools.map((t) => t.name)).toEqual(["find_payees", "find_payees", "list_transactions"]);
    expect(bodies[1].messages.filter((m: any) => m.role === "tool")).toHaveLength(3);
    expect(bodies[0].max_tokens).toBe(ASK_MAX_TOKENS);
    expect(r.usage.calls).toBe(2);
  });

  it("asks once more, tools off, when the model stops after its lookups without writing an answer", async () => {
    script = [reply("", [toolCall("find_payees", { query: "Chaminade" }, "a"), toolCall("list_transactions", { limit: 5 }, "b")]), reply(""), reply("You spent **$1,234,567.89** there.")];
    const r = await go("Look for other variations of Chaminade");
    expect(r.text).toBe("You spent **$1,234,567.89** there.");
    expect(bodies).toHaveLength(3);
    expect(bodies[2].tool_choice).toBe("none");
    expect(bodies[2].messages.filter((m: any) => m.role === "tool")).toHaveLength(2);
    expect(bodies[2].messages.at(-1)).toMatchObject({ role: "user", content: expect.stringMatching(/from what the tools returned/) });
  });

  it("continues an answer cut off by the token limit instead of showing half a word", async () => {
    script = [reply("", [toolCall("spending_summary", { groupBy: "payee" }, "a")]), reply("We've spent a lot.\n\nThe larg", [], "length"), reply("est was Blue Bottle.")];
    const r = await go("How much?");
    expect(r.text).toBe("We've spent a lot.\n\nThe largest was Blue Bottle.");
    expect(bodies[2].messages.at(-2)).toMatchObject({ role: "assistant", content: "We've spent a lot.\n\nThe larg" });
    expect(bodies[2].messages.at(-1).content).toMatch(/cut off/);
  });

  it("retries with more room when thinking used up the limit before any text", async () => {
    script = [reply("", [], "length"), reply("All good.")];
    const r = await go("hi");
    expect(bodies[1].max_tokens).toBe(ASK_MAX_TOKENS * 2);
    expect(r.text).toBe("All good.");
  });

  it("answers more than eight calls in one turn with 'no more lookups', then asks for the answer", async () => {
    script = [reply("", Array.from({ length: 10 }, (_, i) => toolCall("list_categories", {}, `p${i}`))), reply("Done.")];
    const r = await go("lots");
    expect(r.tools).toHaveLength(MAX_TOOL_CALLS);
    const tools = bodies[1].messages.filter((m: any) => m.role === "tool");
    expect(tools).toHaveLength(10);
    expect(tools.slice(8).every((m: any) => /No more lookups/.test(m.content))).toBe(true);
    expect(bodies[1].tool_choice).toBe("none");
    expect(r.text).toBe("Done.");
  });

  it("keeps a cut-off tool turn when the model refuses the bigger retry", async () => {
    const bad: FetchLike = async (_u, init) => {
      const b = JSON.parse(init!.body as string);
      bodies.push(b);
      if (b.max_tokens > ASK_MAX_TOKENS) return Response.json({ error: { message: "max_tokens is too large" } }, { status: 400 });
      const next = script.shift();
      return Response.json(next);
    };
    script = [reply("", [toolCall("list_categories", {}, "k")], "length"), reply("Here you go.")];
    const r = await ask({ question: "q", ctx: { ledger: L, households }, runner: new AiRunner(L, secrets, { fetch: bad, lookup, providers: store, householdId: "h1" }), today: "2026-12-17" });
    expect(bodies[1].max_tokens).toBe(ASK_MAX_TOKENS * 2);
    expect(r.tools.map((t) => t.name)).toEqual(["list_categories"]);
    expect(r.text).toBe("Here you go.");
  });

  it("says so when an answer is still cut off after continuing", async () => {
    script = [reply("One", [], "length"), reply(" two", [], "length"), reply(" three", [], "length")];
    const r = await go("count");
    expect(r.text).toMatch(/^One two three …\s+\(The answer was cut off here\.\)$/);
  });

  it("reports a bad tool call to the model instead of crashing", async () => {
    script = [reply("", [toolCall("spending_summary", { groupBy: "nonsense" }, "z")]), reply("Sorry, let me say that plainly.")];
    const r = await go("hmm");
    expect(bodies[1].messages.find((m: any) => m.role === "tool").content).toMatch(/^Error:/);
    expect(r.text).toMatch(/plainly/);
  });

  it("refuses when the feature is off", async () => {
    L.execute({ type: "setAiFeature", feature: "ask", enabled: false } as any);
    await expect(go("hi")).rejects.toThrow(/switched off/);
  });
});

describe("answer cleanup", () => {
  it("keeps tables and lists, drops links, images, html and heading marks", () => {
    const t = cleanAnswer("# Totals\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n- two <script>x</script> [l](http://x.y) www.evil.com");
    expect(t).toContain("**Totals**");
    expect(t).toContain("| a | b |");
    expect(t).toContain("- one");
    expect(t).not.toMatch(/<|http|www|\]\(/);
  });

  it("turns large cents into dollar text and drops a number that has a text twin", () => {
    expect(forModel({ balance: 12345678, balanceText: "$123,456.78", n: 1234567, other: 1500000 })).toEqual({ balanceText: "$123,456.78", n: 1234567, other: "$15,000.00" });
  });
});

describe("Ask Glen proposes changes", () => {
  it("hands the preview to the app, tells the model only how many, and changes nothing", async () => {
    script = [
      reply("", [toolCall("propose_changes", { summary: "Name the coffee", changes: [{ transactionId: txId, payee: "Blue Bottle Coffee", memo: "beans" }] }, "p")]),
      reply("I've lined up 1 change for you to review."),
    ];
    const seq = L.latestSeq();
    const r = await go("Rename Blue Bottle to Blue Bottle Coffee");
    expect(r.changes?.summary).toBe("Name the coffee");
    expect(r.changes?.rows).toHaveLength(1);
    expect(r.changes?.rows[0]).toMatchObject({ id: txId, payee: { from: "Blue Bottle", to: "Blue Bottle Coffee" }, memo: { from: null, to: "beans" } });
    const toolMsg = bodies[1].messages.find((m: any) => m.role === "tool").content;
    expect(toolMsg).toContain('"inPreview":1');
    expect(toolMsg).not.toContain("forUser");
    expect(toolMsg).not.toContain("Blue Bottle Coffee");
    expect(L.latestSeq()).toBe(seq);
    expect(L.getTransaction(txId)?.payee).toBe("Blue Bottle");
  });
});
