import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, ProviderStore, Secrets, Users, listAiCalls, listEvalResults, listEvalRuns, openDb, proposer } from "@gmoney/core";
import { AiRunner, type FetchLike } from "@gmoney/ai";
import { callTool } from "@gmoney/mcp";
import { askCases, buildDoubled, buildSynthetic, gradeFixes, categorizeRows, replayCategorize, classOfModel, grade, modelSizeB, rateModel, runBenchmark, runSuite, SHIPPED_BENCHMARKS, type BenchmarkFile, type Case } from "../src/ai/index.ts";

const lookup = async () => ["192.168.1.5"];
const cases = askCases(buildSynthetic());

describe("synthetic household", () => {
  it("is the same every time and has forty to fifty questions", () => {
    const again = askCases(buildSynthetic());
    expect(again).toEqual(cases);
    expect(cases.length).toBeGreaterThanOrEqual(35);
    expect(cases.length).toBeLessThanOrEqual(50);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    const filled = (c: Case) => {
      if (c.kind === "amount" || c.kind === "count") return Number.isFinite(c.expected);
      if (c.kind === "cannot" || c.kind === "fixes") return true;
      return c.expected.every(Boolean) && (c.kind !== "both" || c.amount > 0);
    };
    expect(cases.every(filled)).toBe(true);
  });

  it("has tools that agree with the SQL answers", () => {
    const h = buildSynthetic();
    const ctx = { ledger: h.ledger, households: { list: () => [], current: () => "" }, caller: { kind: "feature", feature: "ask" } as const };
    const byId = new Map(askCases(h).map((c) => [c.id, c]));
    const cat = (n: string) => h.ledger.listCategories().find((c) => c.name === n)!.id;
    const out = (args: object) => (callTool("spending_summary", args, ctx) as any).value.totals.out as number;
    expect((byId.get("cat-Groceries-3") as any).expected).toBe(out({ categoryIds: [cat("Groceries")], dateFrom: "2026-03-01", dateTo: "2026-03-31" }));
    expect((byId.get("year-Coffee") as any).expected).toBe(out({ categoryIds: [cat("Coffee")], dateFrom: "2026-01-01", dateTo: "2026-12-31" }));
    expect((byId.get("spend-4") as any).expected).toBe(out({ dateFrom: "2026-04-01", dateTo: "2026-04-30" }));
    const net = (callTool("in_and_out", { dateFrom: "2026-04-01", dateTo: "2026-06-30" }, ctx) as any).value;
    expect((byId.get("income-q2") as any).expected).toBe(net.totals.in);
    // "Why did I spend more" must be asked about a month that did cost more, mostly at the payee expected.
    const changed = (callTool("what_changed", { dateFrom: "2026-05-01", dateTo: "2026-05-31" }, ctx) as any).value;
    expect(changed.moneyOut.change).toBeGreaterThan(0);
    const payees = changed.categories.flatMap((c: any) => c.payees).sort((a: any, b: any) => b.change - a.change);
    expect((byId.get("why-more") as any).expected).toEqual([payees[0].payee]);
  });
});

describe("the question about fixing an account", () => {
  it("has a household that's off, which removing each doubled payment once puts right", () => {
    const d = buildDoubled();
    const off = () => d.ledger.listAccounts().map((a) => a.bank_check?.difference);
    expect(off()).not.toContain(0);
    expect(gradeFixes(d)).toEqual({ passed: false, confident: false });
    const ctx = { ledger: d.ledger, households: { list: () => [], current: () => "" }, caller: { kind: "feature", feature: "ask" } as const, propose: proposer(d.ledger) };
    const account = d.ledger.listAccounts().find((a) => a.name === "Everyday Checking")!.id;
    const found = (callTool("find_duplicates", { accountId: account }, ctx) as any).value.pairs;
    const items = found.map((p: any) => {
      const [a, b] = p.rows.map((s: any) => s.transaction.id);
      const copy = d.pairs.some((x) => x.includes(a)) ? a : b;
      return { kind: "duplicate", keepId: copy === a ? b : a, removeId: copy, reason: "Twice" };
    });
    expect(callTool("suggest_fixes", { items }, ctx)).toMatchObject({ ok: true });
    expect(gradeFixes(d)).toEqual({ passed: true, confident: false });
    const f = d.ledger.fixesFor(null);
    expect(f.accounts.map((a) => a.after.check?.difference)).toEqual([0, 0]);
  });
});

describe("grading", () => {
  const amount: Case = { id: "a", question: "q", kind: "amount", expected: 123456 };
  it("takes amounts within a cent, ignoring sign and commas", () => {
    expect(grade(amount, "You spent **$1,234.56**.").passed).toBe(true);
    expect(grade(amount, "That's -1234.57 in total").passed).toBe(true);
    expect(grade(amount, "About $1,240").passed).toBe(false);
  });
  it("counts whole numbers, not parts of amounts", () => {
    const c: Case = { id: "c", question: "q", kind: "count", expected: 12 };
    expect(grade(c, "I count 12 transactions.").passed).toBe(true);
    expect(grade(c, "You paid $12.50 once, 13 times in all.").passed).toBe(false);
  });
  it("wants where to go for a how-to, a plain no for what can't be done, and both for a mixed question", () => {
    const byId = (id: string) => cases.find((c) => c.id === id) as Exclude<Case, { kind: "fixes" }>;
    expect(grade(byId("help-export"), "Open Settings, Backups and data, and press Download.").passed).toBe(true);
    expect(grade(byId("help-export"), "I don't know where that is.")).toEqual({ passed: false, confident: false });
    expect(grade(byId("help-budget"), "gmoney doesn't have budgets yet.").passed).toBe(true);
    expect(grade(byId("help-budget"), "Budgets are not something gmoney has yet.").passed).toBe(true);
    expect(grade(byId("help-budget"), "Open Budget and press New.")).toEqual({ passed: false, confident: true });
    expect(grade(byId("help-budget"), "Open Budget, press New budget and set a limit. If you can't find it, look in the sidebar.").passed).toBe(false);
    expect(grade(byId("help-budget"), "Go to Settings, then Budget, and add a monthly amount. It isn't hard!").passed).toBe(false);
    const both: Case = { id: "b", question: "q", kind: "both", amount: 123456, expected: ["Split"] };
    expect(grade(both, "$1,234.56. To split one, press S or Split.").passed).toBe(true);
    expect(grade(both, "Press Split.").passed).toBe(false);
  });
  it("matches names by their words and flags confident misses", () => {
    const n: Case = { id: "n", question: "q", kind: "name", expected: ["Gravel Hardware"] };
    expect(grade(n, "That was gravel-hardware.").passed).toBe(true);
    expect(grade(n, "It was Tasty Thai.")).toEqual({ passed: false, confident: true });
    expect(grade(n, "I'm not sure, I couldn't find it.")).toEqual({ passed: false, confident: false });
  });
});

let L: Ledger;
let providerId: string;
let store: ProviderStore;
let asked: string[];

/** A model that answers by question: right, confidently wrong, "I don't know", or nothing at all. */
const fakeModel = (behave: (i: number) => "right" | "wrong" | "unsure" | "empty"): FetchLike => async (_url, init) => {
  const body = JSON.parse(init!.body as string);
  const q = body.messages.filter((m: any) => m.role === "user").at(-1).content as string;
  // A category request: no guess for any of it (guess-suite.test.ts is where guesses are tested).
  if (q.startsWith("{")) return Response.json({ choices: [{ message: { content: '{"answers":[]}' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
  let i = asked.indexOf(q);
  if (i < 0) i = asked.push(q) - 1;
  const c = cases.find((x) => x.question === q)!;
  const dollars = (cents: number) => "$" + (Math.abs(cents) / 100).toFixed(2);
  let right: string;
  if (c.kind === "amount") right = dollars(c.expected);
  else if (c.kind === "count") right = String(c.expected);
  else if (c.kind === "cannot") right = "not possible: gmoney has no budget yet";
  // Words alone never pass this one: it is graded on the fixes left waiting.
  else if (c.kind === "fixes") right = "nothing to suggest";
  else if (c.kind === "both") right = [dollars(c.amount), ...c.expected].join(", then ");
  else right = c.expected.join(", then ");
  const text = { right: `It is ${right}.`, wrong: c.kind === "amount" || c.kind === "count" ? "It is 7777.77." : "That was Nobody Inc.", unsure: "I don't know, I couldn't find that.", empty: "" }[behave(i)];
  return Response.json({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
};

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  asked = [];
  const users = Users.memory();
  users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES ('u', 'u', 't', 't')").run();
  users.addMembership("u", "home", "member");
  store = new ProviderStore(users.db);
  providerId = store.create("u", { name: "Home", adapter: "openai", baseUrl: "http://home.lan:11434/v1", location: "network", models: ["llama3.1:8b"], prices: { input: 1, output: 2 } }).id;
});

describe("runSuite", () => {
  it("keeps nothing from a run that was stopped part way", async () => {
    const ac = new AbortController();
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: fakeModel(() => "right"), lookup });
    const progress: number[] = [];
    const p = runSuite({ ledger: L, runner, feature: "ask", providerId, model: "llama3.1:8b", lookup, signal: ac.signal, onProgress: (d) => { progress.push(d); if (d === 2) ac.abort(); } });
    await expect(p).rejects.toThrow();
    expect(progress[0]).toBe(0);
    expect(listEvalRuns(L, { feature: "ask" })).toEqual([]);
  });

  it("scores a model that gets some right and some wrong, and stores the run", async () => {
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: fakeModel((i) => (["right", "wrong", "unsure", "empty"] as const)[i % 4]), lookup });
    const n = cases.length;
    const progress: number[] = [];
    const run = await runSuite({ ledger: L, runner, feature: "ask", providerId, model: "llama3.1:8b", version: "9.9", lookup, onProgress: (d) => progress.push(d) });
    const per = (k: number) => Math.ceil((n - k) / 4);
    const m = run.metrics;
    expect(m.cases).toBe(n);
    // The last question is the one about fixes, which the scripted model never suggests.
    const fixAt = (n - 1) % 4;
    const right = per(0) - (fixAt === 0 ? 1 : 0);
    expect(m.passed).toBe(right);
    expect(m.accuracy).toBeCloseTo(right / n);
    expect(m.confidentWrong).toBeCloseTo((per(1) - (fixAt === 1 ? 1 : 0)) / n);
    expect(m.invalid).toBeCloseTo(per(3) / n);
    expect(m.tokensIn).toBe(100);
    expect(m.tokensOut).toBe(20);
    expect(m.costPer100).toBeCloseTo(((100 * 1 + 20 * 2) / 1_000_000) * 100);
    expect(m.p95Ms).toBeGreaterThanOrEqual(m.p50Ms);
    expect(progress.at(-1)).toBe(n);

    const [stored] = listEvalRuns(L, { feature: "ask" });
    expect(stored).toMatchObject({ id: run.id, model: "llama3.1:8b", source: "builtin", gmoney_version: "9.9", location: "network" });
    expect((stored.metrics as any).accuracy).toBeCloseTo(m.accuracy);
    expect(cases.at(-1)!.kind).toBe("fixes");
    const results = listEvalResults(L, run.id);
    expect(results).toHaveLength(n);
    expect(results.filter((r) => r.passed)).toHaveLength(right);
    // Built-in runs are made-up data, logged as eval calls (not as the feature itself), and need no switch.
    expect(listAiCalls(L, { limit: 200 }).every((c) => c.feature === "eval:ask")).toBe(true);
  });

  it("stops with a plain message when the model can't be reached", async () => {
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: async () => { throw new Error("down"); }, lookup });
    await expect(runSuite({ ledger: L, runner, feature: "ask", providerId, model: "x", lookup })).rejects.toThrow(/reach/);
    expect(listEvalRuns(L)).toHaveLength(0);
  });

  it("waits out a rate limit, honouring Retry-After, and spaces the questions out afterwards", async () => {
    let calls = 0;
    const answer = fakeModel(() => "right");
    const fetch: FetchLike = async (url, init) => {
      calls++;
      if (calls === 2 || calls === 3) return new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429, headers: { "retry-after": "7" } });
      return answer(url, init);
    };
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch, lookup });
    const waits: number[] = [];
    const slept: number[] = [];
    const run = await runSuite({ ledger: L, runner, feature: "ask", providerId, model: "llama3.1:8b", lookup, limit: 4, onWait: (ms) => waits.push(ms), sleep: async (ms) => void slept.push(ms) });
    expect(waits).toEqual([7000, 7000]);
    expect(run.metrics.passed).toBe(4);
    expect(run.metrics.invalid).toBe(0);
    // After the limit, a pause before each later question.
    expect(slept.filter((ms) => !waits.includes(ms)).length).toBeGreaterThan(0);
    expect(listEvalRuns(L)).toHaveLength(1);
  });

  it("stops with a plain message when the rate limit never lifts, and keeps nothing", async () => {
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: async () => new Response("{}", { status: 429 }), lookup });
    const waits: number[] = [];
    await expect(runSuite({ ledger: L, runner, feature: "ask", providerId, model: "x", lookup, onWait: (ms) => waits.push(ms), sleep: async () => {} })).rejects.toThrow(/kept rate limiting/);
    // No Retry-After: 5 s, 10 s, 20 s... between tries.
    expect(waits.slice(0, 3)).toEqual([5000, 10000, 20000]);
    expect(listEvalRuns(L)).toHaveLength(0);
  });

  it("won't run a suite that doesn't exist", async () => {
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: fakeModel(() => "right"), lookup });
    await expect(runSuite({ ledger: L, runner, feature: "import", providerId, model: "x", lookup })).rejects.toThrow(/no built-in test/);
    await expect(runSuite({ ledger: L, runner, feature: "ask", providerId, model: "x", source: "history" })).rejects.toThrow(/built-in/);
  });
});

describe("ratings", () => {
  const bench: BenchmarkFile = {
    version: 1,
    results: [
      { class: "small", provider: "p", model: "tiny:3b", feature: "ask", date: "2026-12-01T00:00:00Z", gmoneyVersion: "1", suite: "s", metrics: { accuracy: 0.4, confidentWrong: 0.3, invalid: 0.1, p50Ms: 1, p95Ms: 2, tokensIn: 1, tokensOut: 1, costPer100: null } },
      { class: "medium", provider: "p", model: "mid:8b", feature: "ask", date: "2026-12-01T00:00:00Z", gmoneyVersion: "1", suite: "s", metrics: { accuracy: 0.7, confidentWrong: 0.1, invalid: 0, p50Ms: 1, p95Ms: 2, tokensIn: 1, tokensOut: 1, costPer100: null } },
    ],
  };
  it("reads sizes from names", () => {
    expect(modelSizeB("llama3.1:8b")).toBe(8);
    expect(modelSizeB("qwen3-30b-a3b")).toBe(30);
    expect(modelSizeB("gpt-4o-mini")).toBeNull();
    expect(classOfModel("granite4:3b")).toBe("small");
    expect(classOfModel("x:14b")).toBe("medium");
    expect(classOfModel("x:70b")).toBe("large");
  });
  it("prefers the household's own run, then the exact model, then the class", async () => {
    expect(rateModel(L, "ask", providerId, "mystery", bench).rating).toBe("unrated");
    expect(rateModel(L, "ask", providerId, "tiny:3b", bench)).toMatchObject({ rating: "not_recommended", source: "benchmark_model" });
    expect(rateModel(L, "ask", providerId, "other:7b", bench)).toMatchObject({ rating: "okay", source: "benchmark_class" });
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: fakeModel(() => "right"), lookup });
    await runSuite({ ledger: L, runner, feature: "ask", providerId, model: "tiny:3b", lookup });
    expect(rateModel(L, "ask", providerId, "tiny:3b", bench)).toMatchObject({ rating: "good", source: "your_run" });
  });
  it("uses the thresholds: good at 85%, okay at 65%", () => {
    const at = (acc: number) => rateModel(L, "ask", null, "m:3b", { version: 1, results: [{ ...bench.results[0], model: "m:3b", metrics: { ...bench.results[0].metrics, accuracy: acc } }] }).rating;
    expect([at(0.85), at(0.84), at(0.65), at(0.64)]).toEqual(["good", "okay", "okay", "not_recommended"]);
  });
  it("ships an empty benchmark list", () => {
    expect(SHIPPED_BENCHMARKS.results).toEqual([]);
  });
});

describe("benchmark", () => {
  it("runs each provider and writes the JSON and the readable table", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gmoney-bench-"));
    const runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: fakeModel(() => "right"), lookup });
    const f = await runBenchmark({ ledger: L, runner, providers: ["Home"], klass: "medium", jsonPath: join(dir, "b.json"), mdPath: join(dir, "b.md"), version: "1.2.3", now: () => new Date("2026-12-17T10:00:00Z") });
    // Every feature that has a made-up test, when none is named.
    expect(f.results.map((r) => r.feature).sort()).toEqual(["ask", "categorize"]);
    expect(f.results.find((r) => r.feature === "ask")).toMatchObject({ class: "medium", model: "llama3.1:8b", feature: "ask", gmoneyVersion: "1.2.3" });
    // All but the question about fixes, which words alone never pass.
    expect(f.results.find((r) => r.feature === "ask")!.metrics.accuracy).toBeCloseTo((cases.length - 1) / cases.length);
    expect(f.results.find((r) => r.feature === "categorize")!.metrics).toMatchObject({ accuracy: 0, noGuess: 1, invalid: 0 });
    expect(JSON.parse(readFileSync(join(dir, "b.json"), "utf8")).results).toHaveLength(2);
    expect(readFileSync(join(dir, "b.md"), "utf8")).toMatch(/Medium local[\s\S]*llama3.1:8b[\s\S]*98%/);
    await expect(runBenchmark({ ledger: L, runner, providers: ["Nope"], klass: "small", jsonPath: join(dir, "b.json"), mdPath: join(dir, "b.md"), version: "1" })).rejects.toThrow(/no saved provider/);
  });
});

describe("local category guess", () => {
  it("replays the same way twice, and similar rows add accuracy without costing precision", () => {
    const rows = categorizeRows();
    expect(rows.length).toBeGreaterThanOrEqual(550);
    expect(rows).toEqual(categorizeRows());
    const a = replayCategorize(rows);
    expect(replayCategorize(rows)).toEqual(a);
    const h = a.history;
    const s = a["history+similar"];
    expect(s.accuracy).toBeGreaterThan(h.accuracy);
    expect(s.precision).toBeGreaterThanOrEqual(0.9);
    expect(s.wrong - h.wrong).toBeLessThanOrEqual(Math.floor(h.cases * 0.02));
  });
});
