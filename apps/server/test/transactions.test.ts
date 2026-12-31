import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, Secrets, importRetailOrders, openDb, transactionOrder } from "@gmoney/core";
import { createApi } from "../src/app.ts";

let L: Ledger;
let api: ReturnType<typeof createApi>["api"];
let acct: string;
const NOW = "2026-12-01T00:00:00.000Z";

const post = (path: string, body: unknown) => api.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  api = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-tx-")), "secret.key")) as any, { refreshWaiting: false }).api;
  acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
  const st = L.db.prepare("INSERT INTO transactions (id, account_id, date, amount, bank_description, pending, approved, created_at, updated_at) VALUES (?, ?, ?, -100, ?, 0, 0, ?, ?)");
  for (let i = 0; i < 30; i++) st.run(`t${String(i).padStart(2, "0")}`, acct, `2026-11-${String(i + 1).padStart(2, "0")}`, i % 2 ? "COFFEE" : "TEA", NOW, NOW);
});

describe("payees", () => {
  it("lists them with look-alikes and one by id, and takes the payees page's commands", async () => {
    for (const payee of ["Starbucks", "Starbuck"]) L.execute({ type: "addTransaction", accountId: acct, date: "2026-11-01", amount: -500, payee });
    const pairs = (await (await api.request("/payees/lookalikes")).json()) as any[];
    expect(pairs).toHaveLength(1);
    const { id, version } = pairs[0].from;
    const renamed = await post("/commands", { type: "renamePayee", id, version, name: pairs[0].into.name });
    expect(renamed.status).toBe(400);
    expect(await renamed.json()).toMatchObject({ code: "payee_exists" });
    expect((await post("/commands", { type: "setPayeesHidden", payees: [{ id, version }], hidden: true })).status).toBe(200);
    expect(await (await api.request(`/payees/${id}`)).json()).toMatchObject({ id, hidden: true, n: 1, lastUsed: "2026-11-01", descriptions: [] });
    expect((await api.request("/payees/nope")).status).toBe(404);
  });
});

describe("reconcile", () => {
  it("says how an account compares with its bank, and refuses one with no balance", async () => {
    expect((await api.request(`/accounts/${acct}/reconcile`)).status).toBe(400);
    L.importBatch({ source: "simplefin:x", accounts: [{ accountId: acct, transactions: [], balance: -3000, balanceDate: "2026-12-01" }] });
    const r = await api.request(`/accounts/${acct}/reconcile`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ balance: -3000, check: { agrees: false } });
  });
});

describe("statement check", () => {
  const ask = (query: string, account = acct) => api.request(`/accounts/${account}/statement-check?${query}`);

  it("answers for a typed date and balance, and refuses what isn't one", async () => {
    const r = await ask("date=2026-12-31&balance=1");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ date: "2026-12-31", balance: 1, status: "off" });
    for (const q of ["date=2026-12-31", "date=2026-12-31&balance=", "date=2026-12-31&balance=12.50", "date=2026-12-31&balance=1e3", "date=2026-02-30&balance=1", "balance=1"])
      expect((await ask(q)).status, q).toBe(400);
    expect((await ask("date=2026-12-31&balance=1", "nope")).status).toBe(404);
  });

  it("lets gmoney choose the uncleared rows unless notCounted is given, and takes at most 200", async () => {
    const send = (command: object) => api.request("/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command) });
    const made = await send({ type: "createAccount", name: "Kept", accountType: "savings", startingBalance: 1000, startingDate: "2026-12-01" });
    const kept = ((await made.json()) as { result: { id: string } }).result.id;
    const added = await send({ type: "addTransaction", accountId: kept, date: "2026-12-02", amount: -100, payee: "Kiosk" });
    const row = ((await added.json()) as { result: { id: string } }).result.id;
    const answer = async (query: string) => (await (await ask(`date=2026-12-31&balance=1000${query}`, kept)).json()) as { total: number; counted: { id: string }[]; notCounted: { id: string }[] };
    // Only without the typed row does it add up, so that is what gmoney picks.
    expect(await answer("")).toMatchObject({ total: 1000, counted: [], notCounted: [{ id: row }] });
    expect(await answer("&notCounted=")).toMatchObject({ total: 900, counted: [{ id: row }], notCounted: [] });
    expect(await answer(`&notCounted=${row}`)).toMatchObject({ total: 1000, counted: [], notCounted: [{ id: row }] });
    const many = Array.from({ length: 201 }, (_, i) => `id${i}`).join(",");
    expect((await ask(`date=2026-12-31&balance=1&notCounted=${many}`)).status).toBe(400);
  });
});

describe("comparing guesses", () => {
  it("returns every way's answer for a row, and 404 for an unknown id", async () => {
    const r = await api.request("/transactions/t01/guesses");
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).guesses.map((g: any) => g.way)).toEqual(["rule", "history", "similar", "model"]);
    const missing = await api.request("/transactions/nope/guesses");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not found" });
  });
});

describe("transaction detail", () => {
  it("returns the row, its records and its history, and 404 for an unknown id", async () => {
    const imported = L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "x1", date: "2026-11-20", amount: -777, description: "DETAIL SHOP", pending: false }] }] });
    expect(imported.created).toBe(1);
    const id = L.listTransactions({ accountId: acct }).find((t) => t.amount === -777)!.id;
    const r = await api.request(`/transactions/${id}/detail`);
    expect(r.status).toBe(200);
    const d = (await r.json()) as any;
    expect(d.transaction.id).toBe(id);
    expect(d.records).toHaveLength(1);
    expect(d.records[0]).toMatchObject({ description: "DETAIL SHOP", amount: -777, sourceLabel: "test:bank" });
    expect(d.history[0]).toMatchObject({ kind: "downloaded", description: "DETAIL SHOP" });
    expect(d.mergedInto).toBeNull();
    const missing = await api.request("/transactions/nope/detail");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not found" });
  });

  it("never includes the stored access URL, plain or encrypted, after a SimpleFIN sync", async () => {
    const accessUrl = "https://sf-user:sf-pass-9d2f@bridge.example/simplefin";
    const fetchMock = async (url: string) => {
      if (url.includes("/claim/")) return new Response(accessUrl);
      const posted = Math.floor(Date.parse("2026-12-10T12:00:00Z") / 1000);
      return Response.json({
        errors: [],
        accounts: [
          {
            org: { name: "Test Bank", domain: "bank.example" },
            id: "acc-1",
            name: "Everyday Checking ...9876",
            currency: "USD",
            balance: "100.00",
            "balance-date": posted,
            transactions: [{ id: "tx-1", posted, amount: "-12.34", description: "COFFEE HOUSE 42", extra: { category: "food" } }],
          },
        ],
      });
    };
    const secrets = Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-sf-")), "secret.key")) as any;
    const a = createApi(L, secrets, { refreshWaiting: false, fetch: fetchMock as any }).api;
    const res = await a.request("/sources/simplefin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ setupToken: Buffer.from("https://bridge.example/claim/abc").toString("base64"), name: "Test" }) });
    expect(res.status).toBe(200);
    const stored = L.listDataSources() as any[];
    expect(stored).toHaveLength(1);
    // Today shows each connection with its number of accounts, and the review breakdown.
    const st = (await (await a.request("/state")).json()) as any;
    expect(st.sources[0]).toMatchObject({ name: "Test", account_count: 1 });
    expect(st.sources[0].credentials).toBeUndefined();
    expect(st.reviewCounts).toMatchObject({ transfersToConfirm: 0, possibleDuplicates: 0 });
    const credentials = (L.getDataSource(stored[0].id) as any).credentials as string;
    expect(credentials).toBeTruthy();
    expect(credentials).not.toContain("sf-pass-9d2f");
    const row = L.listTransactions({}).find((t) => t.amount === -1234)!;
    const detail = await a.request(`/transactions/${row.id}/detail`);
    const text = await detail.text();
    expect(detail.status).toBe(200);
    expect(text).not.toContain("sf-pass-9d2f");
    expect(text).not.toContain("sf-user");
    expect(text).not.toContain(credentials);
    expect(text).toContain("SimpleFIN · Everyday Checking ...9876");
    expect(JSON.parse(text).records[0].raw).toMatchObject({ id: "tx-1" });
  });

  it("answers 409 with the current row when a memo is saved with a stale version", async () => {
    const t = L.getTransaction("t03") as any;
    expect((await post("/commands", { type: "setMemo", id: "t03", version: t.version, memo: "first" })).status).toBe(200);
    const stale = await post("/commands", { type: "setMemo", id: "t03", version: t.version, memo: "second" });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as any).current).toMatchObject({ id: "t03", memo: "first" });
  });
});

describe("transactions API", () => {
  it("returns a page with totals, rejects a bad cursor, and returns the window with through", async () => {
    const r = await api.request("/transactions?limit=10&show=all");
    const p = (await r.json()) as any;
    expect(p.rows).toHaveLength(10);
    expect(p).toMatchObject({ total: 30, approvable: 30 });
    expect(typeof p.next).toBe("string");
    expect((await api.request("/transactions?cursor=garbage")).status).toBe(400);
    const w = (await (await api.request(`/transactions?through=${p.next}`)).json()) as any;
    expect(w.rows).toHaveLength(10);
    expect(w.next).toBeNull();
    const s = (await (await api.request("/transactions?q=coffee")).json()) as any;
    expect(s.total).toBe(15);
  });
  it("resolves a selection and answers 409 when the count moved", async () => {
    const ok = await post("/transactions/resolve", { query: { search: "coffee" }, except: ["t01"], expected: 15 });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).rows).toHaveLength(14);
    const bad = await post("/transactions/resolve", { query: { search: "coffee" }, expected: 3 });
    expect(bad.status).toBe(409);
    expect(await bad.json()).toMatchObject({ code: "selection_changed", count: 15 });
  });
  it("runs a batch, reports a stale row in its slot and applies the rest", async () => {
    const rows = ((await (await post("/transactions/resolve", { query: {} })).json()) as any).rows as { id: string; version: number }[];
    const before = L.latestSeq();
    const commands = rows.slice(0, 3).map((r, i) => ({ type: "approve", id: r.id, version: i === 1 ? r.version + 5 : r.version }));
    const res = await post("/commands/batch", { commands });
    const out = (await res.json()) as any;
    expect(out.results.map((x: any) => x.ok)).toEqual([true, false, true]);
    expect(out.results[1]).toMatchObject({ status: 409, code: "conflict" });
    expect(L.latestSeq()).toBeGreaterThan(before);
    expect((await post("/commands/batch", { commands: [] })).status).toBe(400);
  });
  it("keeps an exception for a row outside the loaded window excluded, and guards on the query total", async () => {
    const first = (await (await api.request("/transactions?limit=5&show=all")).json()) as any;
    const loaded = new Set(first.rows.map((r: any) => r.id));
    const outside = "t00"; // oldest date, so beyond the first page
    expect(loaded.has(outside)).toBe(false);
    const ok = await post("/transactions/resolve", { query: { show: "all" }, except: [outside], expected: first.total });
    expect(ok.status).toBe(200);
    const rows = ((await ok.json()) as any).rows as { id: string }[];
    expect(rows).toHaveLength(29);
    expect(rows.some((r) => r.id === outside)).toBe(false);
    expect((await post("/transactions/resolve", { query: { show: "all" }, except: [outside], expected: first.total - 1 })).status).toBe(409);
  });
  it("validates the resolve query", async () => {
    expect((await post("/transactions/resolve", { query: { search: 5 } })).status).toBe(400);
    expect((await post("/transactions/resolve", { query: { show: "bogus" } })).status).toBe(400);
    L.db.prepare("UPDATE transactions SET deleted = 1 WHERE id = 't00'").run();
    const r = (await (await post("/transactions/resolve", { query: { includeDeleted: true } })).json()) as any;
    expect(r.rows.some((x: any) => x.id === "t00")).toBe(false);
  });
  it("writes one event per successful batch command and reports a refused command in its slot", async () => {
    const ids = ["t05", "t06", "t07"];
    const get = (id: string) => (L.getTransaction(id) as any).version as number;
    const before = L.latestSeq();
    const res = await post("/commands/batch", {
      commands: [
        { type: "approve", id: ids[0], version: get(ids[0]) },
        { type: "approve", id: "nope", version: 1 },
        { type: "approve", id: ids[2], version: get(ids[2]) },
      ],
    });
    const out = (await res.json()) as any;
    expect(out.results.map((x: any) => x.ok)).toEqual([true, false, true]);
    expect(out.results[1].status).toBe(400);
    expect(L.latestSeq() - before).toBe(2);
  });

  describe("column filters", () => {
    let acct2: string;
    let cats: string[];
    beforeEach(() => {
      acct2 = (L.execute({ type: "createAccount", name: "Savings" }).result as any).id;
      cats = (L.listCategories() as any[]).filter((c) => c.leaf).map((c) => c.id);
      L.db.prepare("UPDATE transactions SET category_id = ? WHERE id IN ('t01','t02','t03')").run(cats[0]);
      L.db.prepare("UPDATE transactions SET category_id = ? WHERE id IN ('t04')").run(cats[1]);
      L.db.prepare("UPDATE transactions SET account_id = ?, amount = -5000 WHERE id IN ('t01','t04')").run(acct2);
    });
    it("filters the list by repeated and ranged parameters, and refuses bad values", async () => {
      const p = (await (await api.request(`/transactions?category=${cats[0]}&category=${cats[1]}&account=${acct2}&from=2026-11-01&to=2026-11-30&dir=out&min=2000&max=10000`)).json()) as any;
      expect(p.rows.map((r: any) => r.id).sort()).toEqual(["t01", "t04"]);
      expect(p).toMatchObject({ total: 2, approvable: 2 });
      expect((await api.request("/transactions?dir=sideways")).status).toBe(400);
      expect((await api.request("/transactions?status=done")).status).toBe(400);
      const review = (await (await api.request("/transactions?status=review")).json()) as any;
      const all = (await (await api.request("/transactions?show=review")).json()) as any;
      expect(review.total).toBe(all.total);
      expect(((await (await api.request("/transactions?status=approved")).json()) as any).total).toBe(0);
      expect((await api.request("/transactions?from=2026-11-31")).status).toBe(400);
      expect((await api.request("/transactions?min=-5")).status).toBe(400);
    });
    it("resolves a filtered query and checks expected against the filtered count", async () => {
      const q = { category: undefined, query: { categoryIds: [cats[0]] } };
      const ok = (await (await post("/transactions/resolve", { query: q.query, expected: 3 })).json()) as any;
      expect(ok.rows.map((r: any) => r.id).sort()).toEqual(["t01", "t02", "t03"]);
      L.db.prepare("UPDATE transactions SET category_id = ? WHERE id = 't05'").run(cats[0]);
      const res = await post("/transactions/resolve", { query: q.query, expected: 3 });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "selection_changed", count: 4 });
      expect((await post("/transactions/resolve", { query: { amountDirection: "up" } })).status).toBe(400);
    });
    it("returns facet counts and refuses an unknown column", async () => {
      const f = (await (await api.request(`/transactions/facets?column=category&account=${acct2}`)).json()) as any;
      const n = (id: string) => f.options.find((o: any) => o.id === id)?.n;
      expect(n(cats[0])).toBe(1);
      expect(n(cats[1])).toBe(1);
      expect(n("uncategorized")).toBeUndefined();
      const a = (await (await api.request(`/transactions/facets?column=account&account=${acct2}`)).json()) as any;
      expect(a.options.reduce((s: number, o: any) => s + o.n, 0)).toBe(30);
      expect((await api.request("/transactions/facets?column=memo")).status).toBe(400);
    });
  });
});

describe("hand-entered rows", () => {
  it("setCleared gives 409 on a stale version and 400 on a reconciled row", async () => {
    const added = (L.execute({ type: "addTransaction", accountId: acct, date: "2026-12-02", amount: -500, payee: "Hand Cafe" }).result as any);
    const ok = await post("/commands", { type: "setCleared", id: added.id, version: added.version, cleared: "cleared" });
    expect(ok.status).toBe(200);
    const stale = await post("/commands", { type: "setCleared", id: added.id, version: added.version, cleared: "uncleared" });
    expect(stale.status).toBe(409);
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(added.id);
    const cur = L.getTransaction(added.id)!;
    const locked = await post("/commands", { type: "setCleared", id: added.id, version: cur.version, cleared: "uncleared" });
    expect(locked.status).toBe(400);
  });

  it("lists payees and filters by repeated id", async () => {
    const a = (L.execute({ type: "addTransaction", accountId: acct, date: "2026-12-02", amount: -500, payee: "Hand Cafe" }).result as any);
    const b = (L.execute({ type: "addTransaction", accountId: acct, date: "2026-12-03", amount: -600, payee: "Hand Cafe" }).result as any);
    const payees = (await (await api.request("/payees")).json()) as any[];
    expect(payees.find((p) => p.name === "Hand Cafe")).toMatchObject({ n: 2, defaultCategoryId: null });
    const page = (await (await api.request(`/transactions?id=${a.id}&id=${b.id}&limit=1`)).json()) as any;
    expect(page.total).toBe(2);
    const one = (await (await api.request(`/transactions?id=${a.id}&show=review`)).json()) as any;
    expect(one.total).toBe(0);
    expect((await api.request("/transactions?id=t01")).status).toBe(200);
  });
});

describe("payee merges", () => {
  it("/commands runs mergePayees (409 on a stale version) and still refuses proposeSuggestions", async () => {
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "m1", date: "2026-11-20", amount: -500, description: "MAPLE", pending: false }, { externalId: "m2", date: "2026-11-21", amount: -600, description: "MAPLE BAKERY 4 SAN JOSE CA", pending: false }] }] });
    const payees = L.db.prepare("SELECT * FROM payees WHERE name LIKE 'Maple%'").all() as any[];
    const from = payees.find((p) => p.name === "Maple Bakery")!;
    const into = payees.find((p) => p.name === "Maple")!;
    const stale = await post("/commands", { type: "mergePayees", id: from.id, version: from.version + 1, intoId: into.id });
    expect(await stale.json()).toMatchObject({ code: "conflict"  });
    expect(stale.status).toBe(409);
    const ok = await post("/commands", { type: "mergePayees", id: from.id, version: from.version, intoId: into.id });
    expect(ok.status).toBe(200);
    expect(L.db.prepare("SELECT 1 FROM payees WHERE id = ?").get(from.id)).toBeUndefined();
    expect((await post("/commands", { type: "proposeSuggestions", origin: { kind: "mcp", name: "x" }, items: [] })).status).toBe(400);
  });
});

describe("assistant suggestions", () => {
  it("/commands and /commands/batch refuse proposeSuggestions with 400", async () => {
    const cmd = { type: "proposeSuggestions", origin: { kind: "mcp", name: "x" }, items: [] };
    expect((await post("/commands", cmd)).status).toBe(400);
    expect((await post("/commands/batch", { commands: [cmd] })).status).toBe(400);
  });
});

describe("guesses after a category is picked", () => {
  it("refreshes the payee's other waiting rows a moment after the last pick, never inside the batch", async () => {
    const api2 = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-tx-")), "secret.key")) as any, { refreshWaiting: false, reguessDelayMs: 20 }).api;
    const payee = L.ensurePayee("Tea House");
    for (const id of ["t00", "t02", "t04"]) L.db.prepare("UPDATE transactions SET payee_id = ? WHERE id = ?").run(payee, id);
    const food = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const rows = L.listTransactions({ accountId: acct });
    const v = (id: string) => rows.find((t) => t.id === id)!.version;
    // Two rows of the payee in one batch: the second's version must still hold when its turn comes.
    const r = await api2.request("/commands/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commands: ["t00", "t02"].map((id) => ({ type: "categorize", id, version: v(id), categoryId: food })) }),
    });
    expect(((await r.json()) as any).results.every((x: any) => x.ok)).toBe(true);
    expect(L.getTransaction("t04")!.category_id).toBeNull();
    await new Promise((done) => setTimeout(done, 80));
    expect(L.getTransaction("t04")).toMatchObject({ category_id: food, category_source: "history", approved: false });
  });

  it("also after a store charge is filed item by item", async () => {
    const api2 = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-tx-")), "secret.key")) as any, { refreshWaiting: false, reguessDelayMs: 20 }).api;
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "c1", date: "2026-11-20", amount: -500, description: "COSTCO WHSE", pending: false }] }] });
    const item = (name: string, total: number) => ({ name, quantity: 1, amount: total, total });
    importRetailOrders(L, { retailer: "costco", refunds: [], orders: [{ orderRef: "W1", date: "2026-11-19", total: 500, cardTotal: 500, tax: 0, shipping: null, giftCard: 0, refunded: 0, digital: false, cancelled: false, items: [item("Oil", 200), item("Pan", 300)], raw: [] }] });
    const row = L.listTransactions({ accountId: acct }).find((t) => t.amount === -500)!;
    const payee = L.ensurePayee("Tea House");
    for (const id of [row.id, "t04"]) L.db.prepare("UPDATE transactions SET payee_id = ? WHERE id = ?").run(payee, id);
    const food = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const order = transactionOrder(L.db, row.id)!;
    const items = order.byItem!.map((i) => ({ itemId: i.itemId, categoryId: food }));
    const cmd = { type: "splitByItem", id: row.id, version: L.getTransaction(row.id)!.version, chargeId: order.chargeId, chargeVersion: order.version, items };
    const r = await api2.request("/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cmd) });
    expect(r.status).toBe(200);
    await new Promise((done) => setTimeout(done, 80));
    expect(L.getTransaction("t04")).toMatchObject({ category_id: food, category_source: "history", approved: false });
  });

  it("also after Glen's bulk changes are applied", async () => {
    const api2 = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-tx-")), "secret.key")) as any, { refreshWaiting: false, reguessDelayMs: 20 }).api;
    const payee = L.ensurePayee("Tea House");
    for (const id of ["t00", "t02", "t04"]) L.db.prepare("UPDATE transactions SET payee_id = ? WHERE id = ?").run(payee, id);
    const food = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const changes = ["t00", "t02"].map((id) => ({ id, categoryId: { from: L.getTransaction(id)!.category_id ?? null, to: food } }));
    const r = await api2.request("/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "applyChanges", changes }) });
    expect(((await r.json()) as any).result).toMatchObject({ applied: 2, categorizedPayees: [payee] });
    await new Promise((done) => setTimeout(done, 80));
    expect(L.getTransaction("t04")).toMatchObject({ category_id: food, category_source: "history", approved: false });
  });
});

describe("guesses after a row is approved", () => {
  const setup = () => {
    const api2 = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-tx-")), "secret.key")) as any, { refreshWaiting: false, reguessDelayMs: 20 }).api;
    const payee = L.ensurePayee("Tea House");
    for (const id of ["t00", "t02"]) L.db.prepare("UPDATE transactions SET payee_id = ? WHERE id = ?").run(payee, id);
    const food = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const send = async (body: unknown) => {
      const r = await api2.request("/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(r.status).toBe(200);
      await new Promise((done) => setTimeout(done, 80));
      expect(L.getTransaction("t02")).toMatchObject({ category_id: food, category_source: "history", approved: false });
    };
    return { food, send };
  };
  const guessed = (food: string) => L.db.prepare("UPDATE transactions SET category_id = ?, category_source = 'imported' WHERE id = 't00'").run(food);

  it("refreshes the payee's other waiting rows when a guess is approved as it stands", async () => {
    const { food, send } = setup();
    guessed(food);
    await send({ type: "approve", id: "t00", version: L.getTransaction("t00")!.version });
  });

  it("also when Glen's bulk changes only approve", async () => {
    const { food, send } = setup();
    guessed(food);
    await send({ type: "applyChanges", changes: [{ id: "t00", approve: true }] });
  });

  it("also when a category suggestion is accepted", async () => {
    const { food, send } = setup();
    const [made] = L.execute({ type: "proposeSuggestions", origin: { kind: "mcp", name: "x" }, items: [{ kind: "category", transactionId: "t00", categoryId: food }] }, "user").result as any[];
    await send({ type: "acceptProposal", id: made.id, version: (L.db.prepare("SELECT version FROM proposals WHERE id = ?").get(made.id) as any).version });
  });
});
