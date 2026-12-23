import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, ProviderStore, Secrets, Users, guessTestRows, listEvalResults, listEvalRuns, openDb } from "@gmoney/core";
import { AiRunner, FEATURES, type FetchLike } from "@gmoney/ai";
import { buildGuessHousehold, guessCases, rateModel, runSuite, withoutModel, type BenchmarkFile } from "../src/ai/index.ts";

const lookup = async (h: string) => (h === "home.lan" ? ["192.168.1.5"] : ["8.8.8.8"]);
const none: BenchmarkFile = { version: 1, results: [] };

/** Every request a model got. */
let sent: any[];
/** The category path a model picks for a question, or nothing. */
let pick: (question: any) => string | undefined;
const fetchStub: FetchLike = async (_url, init) => {
  const content = JSON.parse(JSON.parse(init!.body as string).messages.at(-1).content);
  sent.push(content);
  const answers = content.questions.map((x: any) => ({ q: x.q, category: content.categories.find((c: any) => c.name.endsWith(pick(x) ?? "\0"))?.n ?? 0 }));
  return Response.json({ choices: [{ message: { content: JSON.stringify({ answers }) } }], usage: { prompt_tokens: 200, completion_tokens: 40 } });
};

let L: Ledger;
let store: ProviderStore;
let local: string;
let cloud: string;
let runner: AiRunner;
/** The person's own payees and the category each is filed under. */
let mine: Map<string, string>;

const run = (c: any) => L.execute(c).result as any;
const category = (ledger: Ledger, name: string) => ledger.listCategories().find((c) => c.name === name)!.id;

/** `n` payees with one approved row each, on a card. */
function fill(n: number) {
  const card = run({ type: "createAccount", name: "Card", accountType: "credit" }).id;
  for (let i = 0; i < n; i++) {
    const letter = String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26));
    const payee = `Shop ${letter}`;
    const name = i % 2 ? "Groceries" : "Coffee";
    mine.set(payee, name);
    run({ type: "addTransaction", accountId: card, date: "2026-05-01", amount: -1000 - i, payee, categoryId: category(L, name) });
  }
  return card as string;
}

const suite = (providerId: string, o: Partial<Parameters<typeof runSuite>[0]> = {}) => runSuite({ ledger: L, runner, feature: "categorize", providerId, model: "tiny", lookup, sleep: async () => {}, ...o });
const yes = () => ({ providerId: cloud, epoch: store.get(cloud)!.consent_epoch as number });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  const users = Users.memory();
  users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES ('u', 'u', 't', 't')").run();
  users.addMembership("u", "home", "owner");
  store = new ProviderStore(users.db);
  local = store.create("u", { name: "Home", adapter: "openai", baseUrl: "http://home.lan:11434/v1", location: "network", models: ["tiny"] }).id;
  cloud = store.create("u", { name: "Cloud", adapter: "openai", baseUrl: "https://api.example.com/v1", location: "cloud", models: ["tiny"] }).id;
  runner = new AiRunner(L, Secrets.ephemeral(), { providers: store, householdId: "home", fetch: fetchStub, lookup });
  sent = [];
  mine = new Map();
  pick = () => undefined;
});

describe("the made-up test", () => {
  it("is 60 rows on a made-up household, the same every time, with no filed payee among them", () => {
    const a = guessCases("builtin", L);
    expect(a.cases).toHaveLength(60);
    const filed = new Set(buildGuessHousehold().listPayees().map((p) => p.name));
    expect(a.cases.filter((c) => filed.has(c.payee))).toEqual([]);
    expect(guessCases("builtin", L).cases.map((c) => [c.id, c.description])).toEqual(a.cases.map((c) => [c.id, c.description]));
    expect(withoutModel("builtin", L)!.cases).toBe(60);
  });

  it("sends a cloud provider only made-up data without any permission, and counts right, wrong and no guess", async () => {
    fill(3);
    const made = guessCases("builtin", L);
    const names = new Map(made.ledger.listCategories().map((c) => [c.id, c.name]));
    const payees = made.cases.map((c) => c.payee);
    // Right for the first thirty, wrong for the next ten, nothing for the rest.
    pick = (x) => {
      const i = payees.indexOf(x.payee);
      return i < 30 ? names.get(made.cases[i]!.categoryId) : i < 40 ? "Emergency Fund" : undefined;
    };
    const done = await suite(cloud);
    expect(done.metrics).toMatchObject({ cases: 60, passed: 30, accuracy: 0.5, confidentWrong: 10 / 60, noGuess: 20 / 60, invalid: 0 });
    expect(sent).toHaveLength(3);
    expect(JSON.stringify(sent)).not.toContain("Shop ");
    expect(sent[0].examples.length).toBeGreaterThan(0);
    const [first] = listEvalResults(L, done.id);
    expect(first!.output).toEqual({ guess: "Everyday › Groceries", right: "Everyday › Groceries" });
  });
});

describe("a test on your own rows", () => {
  it("needs twenty payees, approved and with a category that isn't hidden", async () => {
    const card = fill(20);
    run({ type: "addTransaction", accountId: card, date: "2026-05-02", amount: -100, payee: "No Category" });
    const hidden = category(L, "Gifts");
    run({ type: "addTransaction", accountId: card, date: "2026-05-02", amount: -100, payee: "Old Shop", categoryId: hidden });
    run({ type: "setCategoryHidden", id: hidden, version: L.listCategories().find((c) => c.id === hidden)!.version, hidden: true });
    L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [{ externalId: "1", date: "2026-05-03", amount: -500, description: "WAITING SHOP", pending: false }] }] });
    expect(guessTestRows(L).map((r) => r.payee).sort()).toEqual([...mine.keys()].sort());

    const few = new Ledger(openDb(":memory:"));
    await expect(runSuite({ ledger: few, runner, feature: "categorize", providerId: local, model: "tiny", source: "history", lookup })).rejects.toThrow(/20 payees/);
  });

  it("is refused for a cloud provider without permission, and one run's yes isn't kept", async () => {
    fill(22);
    await expect(suite(cloud, { source: "history" })).rejects.toThrow(/haven't allowed/);
    expect(sent).toHaveLength(0);
    expect(listEvalRuns(L, { feature: "categorize" })).toEqual([]);
    await suite(cloud, { source: "history", allowed: yes() });
    expect(sent.length).toBeGreaterThan(0);
    const after = sent.length;
    await expect(suite(cloud, { source: "history" })).rejects.toThrow(/haven't allowed/);
    // A yes given for the provider as it was doesn't count once it has moved.
    await expect(suite(cloud, { source: "history", allowed: { providerId: cloud, epoch: yes().epoch - 1 } })).rejects.toThrow(/haven't allowed/);
    await expect(suite(cloud, { source: "history", allowed: { providerId: local, epoch: yes().epoch } })).rejects.toThrow(/haven't allowed/);
    expect(sent).toHaveLength(after);
  });

  it("runs on the feature's stored permission, until the provider or what is shared changes", async () => {
    fill(22);
    const def = FEATURES.find((f) => f.id === "categorize")!;
    run({ type: "setAiFeature", feature: "categorize", providerId: cloud, model: "tiny", consent: true, manifestVersion: def.manifestVersion, providerLocation: "cloud", providerEpoch: yes().epoch });
    await suite(cloud, { source: "history" });
    expect(sent.length).toBeGreaterThan(0);
    const after = sent.length;
    def.manifestVersion++;
    try {
      await expect(suite(cloud, { source: "history" })).rejects.toThrow(/haven't allowed/);
    } finally {
      def.manifestVersion--;
    }
    // A new address is a new place to send to.
    const p = store.get(cloud)!;
    store.update("u", cloud, { name: p.name as string, adapter: "openai", baseUrl: "https://other.example.com/v1", location: "cloud", key: "keep", models: ["tiny"] });
    await expect(suite(cloud, { source: "history" })).rejects.toThrow(/haven't allowed/);
    expect(sent).toHaveLength(after);
  });

  it("never shows a payee among its own batch's examples, keeps ids only and changes nothing", async () => {
    fill(45);
    pick = (x) => mine.get(x.payee);
    const before = L.latestSeq();
    const done = await suite(local, { source: "history" });
    expect(done.metrics).toMatchObject({ cases: 45, passed: 45, accuracy: 1 });
    expect(sent).toHaveLength(3);
    for (const request of sent) {
      const asked = new Set(request.questions.map((x: any) => x.payee));
      expect(request.examples.length).toBeGreaterThan(0);
      expect(request.examples.filter((e: any) => asked.has(e.payee))).toEqual([]);
    }
    expect(L.latestSeq()).toBe(before);
    const rows = new Map(guessTestRows(L).map((r) => [r.id, r]));
    for (const r of listEvalResults(L, done.id)) {
      const row = rows.get(r.case_id as string)!;
      expect(r.output).toEqual({ guess: row.categoryId, right: row.categoryId });
    }
  });

  it("guesses without a model with the payee left out of what it learns", () => {
    const card = fill(20);
    // One payee with plenty of rows: with them left in, the similar-rows guess would get it from its own history.
    for (let i = 0; i < 40; i++) run({ type: "addTransaction", accountId: card, date: "2026-06-01", amount: -777, payee: "Zebra Outfitters", categoryId: category(L, "Shopping") });
    const only = new Ledger(openDb(":memory:"));
    const a = only.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as any;
    for (let i = 0; i < 40; i++) only.execute({ type: "addTransaction", accountId: a.id, date: "2026-06-01", amount: -777, payee: "Zebra Outfitters", categoryId: category(only, "Shopping") });
    expect(withoutModel("history", only)).toMatchObject({ cases: 1, accuracy: 0 });
  });
});

describe("rating category guesses", () => {
  const bench = (accuracy: number, wrong: number): BenchmarkFile => ({
    version: 1,
    results: [{ class: "small", provider: "p", model: "tiny:3b", feature: "categorize", date: "2026-12-01T00:00:00Z", gmoneyVersion: "1", suite: "s", metrics: { accuracy, confidentWrong: wrong, invalid: 0, p50Ms: 1, p95Ms: 2, tokensIn: 1, tokensOut: 1, costPer100: null } }],
  });
  it("is Good from 75% right with 15% wrong or less, Okay from 55% right", () => {
    const rating = (a: number, w: number) => rateModel(L, "categorize", local, "tiny:3b", bench(a, w)).rating;
    expect(rating(0.75, 0.15)).toBe("good");
    expect(rating(0.75, 0.16)).toBe("okay");
    expect(rating(0.74, 0)).toBe("okay");
    expect(rating(0.55, 0.45)).toBe("okay");
    expect(rating(0.54, 0)).toBe("not_recommended");
  });

  it("goes by your own run before the made-up one, whichever is newer", async () => {
    fill(22);
    pick = (x) => mine.get(x.payee);
    await suite(local, { source: "history" });
    pick = () => undefined;
    await suite(local, { now: () => new Date("2027-01-01T00:00:00Z") });
    expect(rateModel(L, "categorize", local, "tiny", none)).toMatchObject({ rating: "good", source: "your_run" });
  });
});
