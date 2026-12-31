import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, similarBuilds, similarModel, importRetailOrders, descriptionKey, type Command, type ImportTx, type WayResult, recordAsked } from "../src/index.ts";

let L: Ledger;
let chk: string;
let card: string;
let n = 0;

const run = (cmd: Command, actor = "user") => L.execute(cmd, actor);
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const date = () => `2026-${String(1 + Math.floor(n / 28)).padStart(2, "0")}-${String(1 + (n % 28)).padStart(2, "0")}`;

/** One bank row; returns its transaction id. */
function bank(description: string, amount = -900, over: Partial<ImportTx> & { account?: string } = {}): string {
  const { account, ...rest } = over;
  const externalId = `x${++n}`;
  L.importBatch({ source: "test:bank", accounts: [{ accountId: account ?? card, transactions: [{ externalId, date: date(), amount, description, pending: false, ...rest }] }] });
  return q.get(L.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = ?", externalId)!.id as string;
}
const version = (id: string) => L.getTransaction(id)!.version;
const choose = (id: string, category: string) => run({ type: "categorize", id, version: version(id), categoryId: cat(category) });
const approve = (id: string) => run({ type: "approve", id, version: version(id) });
function approved(description: string, category: string, amount = -900): string {
  const id = bank(description, amount);
  choose(id, category);
  approve(id);
  return id;
}
/** 14 grocery and 16 coffee rows: the 30 the similar-rows guesser needs. */
function history(coffee = 16) {
  for (let i = 0; i < 14; i++) approved(`GREENGROCER MARKET ${100 + i}`, "Groceries", -6000 - i);
  for (let i = 0; i < coffee; i++) approved(`BEAN THERE COFFEE ${200 + i}`, "Coffee", -450 - i);
}

const guesses = (id: string) => L.compareGuesses(id)!;
const way = (id: string, w: WayResult["way"]) => guesses(id).find((g) => g.way === w);
const ways = (id: string) => guesses(id).map((g) => g.way);

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  n = 0;
  chk = (run({ type: "createAccount", name: "Checking", accountType: "checking" }).result as { id: string }).id;
  card = (run({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string }).id;
});

describe("compareGuesses", () => {
  it("lists each pick in the order it's tried, and marks the one the row used", () => {
    history();
    run({ type: "createRule", pattern: "HILLTOP", categoryId: cat("Dining Out") });
    approved("HILLTOP COFFEE 1", "Groceries", -475);
    const id = bank("HILLTOP COFFEE 2", -475);
    expect(guesses(id)).toEqual([
      { way: "rule", used: true, categoryId: cat("Dining Out") },
      { way: "history", used: false, categoryId: cat("Groceries") },
      { way: "similar", used: false, categoryId: cat("Coffee"), confidence: expect.any(Number), similarCount: expect.any(Number) },
      { way: "model", used: false, categoryId: null, why: "not_asked" },
    ]);
  });

  it("uses the same order as categorize", () => {
    history();
    run({ type: "setImportCategories", key: "file:t", label: "A file", mode: "map", map: [{ sourceCategory: "Cafes", categoryId: cat("Dining Out") }] });
    const source = (id: string) => L.getTransaction(id)!.category_source;
    expect(source(bank("BEAN THERE COFFEE 200", -450))).toBe("history");
    const imported = bank("NEW COFFEE PLACE", -450, { account: card, category: { key: "file:t", text: "Cafes" } });
    expect(source(imported)).toBe("imported");
    expect(way(imported, "imported")).toEqual({ way: "imported", used: true, categoryId: cat("Dining Out") });
    expect(way(imported, "similar")!.used).toBe(false);
    const inflow = bank("COFFEE REFUND PAYROLL", 250000, { account: chk });
    expect(source(inflow)).toBe("inflow");
    expect(ways(inflow)).toEqual(["rule", "inflow", "history", "similar", "model"]);
    expect(source(bank("BEAN THERE ROASTERY COFFEE", -460))).toBe("similar");
    run({ type: "createRule", pattern: "BEAN THERE", categoryId: cat("Groceries") });
    expect(source(bank("BEAN THERE COFFEE 201", -450))).toBe("rule");
  });

  it("reads a deposit's income category from the payee's history and from a file", () => {
    const rta = L.listCategories().find((c) => c.role === "ready_to_assign")!;
    run({ type: "createCategory", name: "Salary", parentId: rta.id });
    const first = bank("ACME PAYROLL", 250000, { account: chk });
    choose(first, "Salary");
    approve(first);
    const paid = bank("ACME PAYROLL", 250000, { account: chk });
    expect(way(paid, "history")).toEqual({ way: "history", used: true, categoryId: cat("Salary") });
    expect(way(paid, "inflow")!.used).toBe(false);
    run({ type: "setImportCategories", key: "file:t", label: "A file", mode: "map", map: [{ sourceCategory: "Wages", categoryId: cat("Salary") }] });
    const filed = bank("BRIGHTSIDE DEPOSIT", 90000, { account: chk, category: { key: "file:t", text: "Wages" } });
    expect(way(filed, "imported")).toEqual({ way: "imported", used: true, categoryId: cat("Salary") });
  });

  it("never counts the row as evidence about itself", () => {
    const only = approved("LUNA TAQUERIA", "Dining Out");
    expect(way(only, "history")).toEqual({ way: "history", used: false, categoryId: null, why: "no_history" });
    history();
    const one = q.get(L.db, "SELECT id FROM transactions WHERE bank_description = 'BEAN THERE COFFEE 200'")!.id as string;
    // Sixteen coffee rows, fifteen once this one is left out.
    expect(way(one, "similar")).toMatchObject({ similarCount: 15 });
    expect(way(bank("BEAN THERE ROASTERY COFFEE", -460), "similar")).toMatchObject({ similarCount: 16 });
  });

  it("says why each way has no pick", () => {
    history(15);
    const under = bank("BEAN THERE ROASTERY COFFEE", -460);
    expect(way(under, "rule")!.why).toBe("no_match");
    expect(way(under, "similar")).toEqual({ way: "similar", used: false, categoryId: null, why: "too_few_rows", detail: { have: 29, need: 30 } });
    approved("BEAN THERE COFFEE 299", "Coffee", -450);
    expect(way(under, "similar")!.categoryId).toBe(cat("Coffee"));

    // Exactly 30, one of them this row: 29 without it.
    const self = q.get(L.db, "SELECT id FROM transactions WHERE bank_description = 'BEAN THERE COFFEE 299'")!.id as string;
    expect(way(self, "similar")!.detail).toEqual({ have: 29, need: 30 });

    approved("ZEBRA TAILOR 1", "Coffee", -460);
    approved("ZEBRA TAILOR 2", "Coffee", -461);
    const two = bank("ZEBRA 9", -460);
    expect(way(two, "similar")).toMatchObject({ why: "too_few_similar", detail: { have: 2, need: 3 } });

    approved("ZEBRA TAILOR 3", "Coffee", -462);
    expect(way(two, "similar")).toMatchObject({ categoryId: cat("Coffee"), similarCount: 3 });

    const vague = bank("MARKET COFFEE", -2000);
    expect(way(vague, "similar")).toMatchObject({ why: "not_sure", detail: { categoryId: expect.any(String), need: 0.8 } });
    expect(way(vague, "similar")!.detail!.confidence).toBeLessThan(0.8);
  });

  it("marks nothing as used after the user picks, and keeps marking a used way that now answers differently", () => {
    history();
    const id = bank("BEAN THERE COFFEE 200", -450);
    expect(way(id, "history")!.used).toBe(true);
    for (let i = 0; i < 3; i++) approved("BEAN THERE COFFEE 200", "Dining Out", -460 - i);
    q.run(L.db, "UPDATE transactions SET category_id = ? WHERE id = ?", cat("Coffee"), id);
    expect(way(id, "history")).toMatchObject({ used: true, categoryId: cat("Dining Out") });
    choose(id, "Groceries");
    expect(guesses(id).some((g) => g.used)).toBe(false);
  });

  it("shows an assistant's suggestion whatever became of it", () => {
    const id = bank("CORNER SHOP", -900);
    run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Test" }, items: [{ kind: "category", transactionId: id, categoryId: cat("Groceries") }] }, "user:u1/token:t1");
    expect(way(id, "model")).toEqual({ way: "model", used: true, categoryId: cat("Groceries") });
    choose(id, "Coffee");
    expect(way(id, "model")).toEqual({ way: "model", used: false, categoryId: cat("Groceries") });
    const accepted = bank("THIRD SHOP", -902);
    run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Test" }, items: [{ kind: "category", transactionId: accepted, categoryId: cat("Groceries") }] }, "user:u1/token:t1");
    approve(accepted);
    expect(L.listProposals({ status: "accepted" }).some((x) => x.transactionId === accepted)).toBe(true);
    expect(way(accepted, "model")).toEqual({ way: "model", used: true, categoryId: cat("Groceries") });
    const second = bank("OTHER SHOP", -901);
    run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Test" }, items: [{ kind: "category", transactionId: second, categoryId: cat("Groceries") }] }, "user:u1/token:t1");
    const p = L.listProposals().find((x) => x.transactionId === second)!;
    run({ type: "dismissProposals", ids: [p.id] });
    expect(way(second, "model")).toEqual({ way: "model", used: false, categoryId: cat("Groceries") });
  });

  it("gives a store order's suggestion its own line, only when there is one", () => {
    q.run(L.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('p', 'amazon', 'pen', ?, 'earlier', '2026-01-01')", cat("Groceries"));
    const id = bank("AMAZON MKTPL*AB12CD34", -1500, { date: "2026-03-04" });
    expect(ways(id)).not.toContain("order");
    importRetailOrders(L, {
      retailer: "amazon",
      refunds: [],
      orders: [{ orderRef: "112-1", date: "2026-03-02", total: 1500, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, raw: [{ "order id": "112-1" }], items: [{ name: "Pen", quantity: 1, amount: 1500, total: null }] }],
    });
    expect(way(id, "order")).toEqual({ way: "order", used: true, categoryId: cat("Groceries") });
    expect(way(id, "model")).toEqual({ way: "model", used: false, categoryId: null, why: "not_asked" });
  });

  it("marks only one of the two when an assistant and an order suggested the same category", () => {
    const id = bank("AMAZON MKTPL*AB12CD34", -1500, { date: "2026-03-04" });
    run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Test" }, items: [{ kind: "category", transactionId: id, categoryId: cat("Groceries") }] }, "user:u1/token:t1");
    q.run(L.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('p', 'amazon', 'pen', ?, 'earlier', '2026-01-01')", cat("Groceries"));
    importRetailOrders(L, {
      retailer: "amazon",
      refunds: [],
      orders: [{ orderRef: "112-1", date: "2026-03-02", total: 1500, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, raw: [{ "order id": "112-1" }], items: [{ name: "Pen", quantity: 1, amount: 1500, total: null }] }],
    });
    expect(way(id, "order")).toEqual({ way: "order", used: true, categoryId: cat("Groceries") });
    expect(way(id, "model")).toEqual({ way: "model", used: false, categoryId: cat("Groceries") });
  });

  it("says no guess for a row the job asked about and got none for", () => {
    const id = bank("CORNER SHOP", -900);
    recordAsked(L, [id], { feature: "categorize", providerId: "p", model: "m", callId: "c" });
    expect(way(id, "model")).toMatchObject({ categoryId: null, why: "no_guess" });
  });

  it("never picks a hidden category", () => {
    history();
    run({ type: "createRule", pattern: "BEAN THERE", categoryId: cat("Coffee") });
    const id = bank("BEAN THERE COFFEE 200", -450);
    const coffee = L.listCategories().find((c) => c.name === "Coffee")!;
    run({ type: "setCategoryHidden", id: coffee.id, version: coffee.version, hidden: true });
    expect(guesses(id).map((g) => g.categoryId)).not.toContain(coffee.id);
  });

  it("never shows a suggestion for a category hidden since", () => {
    const id = bank("CORNER SHOP", -900);
    run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Test" }, items: [{ kind: "category", transactionId: id, categoryId: cat("Coffee") }] }, "user:u1/token:t1");
    const coffee = L.listCategories().find((c) => c.name === "Coffee")!;
    run({ type: "setCategoryHidden", id: coffee.id, version: coffee.version, hidden: true });
    expect(way(id, "model")).toMatchObject({ categoryId: null, why: "not_asked" });
  });

  it("calls a rule that only renames the payee no match", () => {
    run({ type: "createRule", pattern: "HILLTOP", payee: "Hilltop" });
    expect(way(bank("HILLTOP 1"), "rule")).toEqual({ way: "rule", used: false, categoryId: null, why: "no_match" });
  });

  it("reads the alias's history before the row's own payee", () => {
    const known = approved("LUNA 1", "Dining Out");
    const id = bank("SQ LUNA CANTINA", -950);
    expect(way(id, "history")!.categoryId).toBeNull();
    q.run(L.db, "INSERT INTO payee_aliases (key, payee_id) VALUES (?, ?)", descriptionKey("SQ LUNA CANTINA"), L.getTransaction(known)!.payee_id!);
    expect(way(id, "history")!.categoryId).toBe(cat("Dining Out"));
  });

  it("is empty for rows with nothing to guess, and undefined for no row", () => {
    expect(L.compareGuesses("nope")).toBeUndefined();
    const invest = (run({ type: "createAccount", name: "Brokerage", accountType: "investment" }).result as { id: string }).id;
    expect(guesses(bank("DIVIDEND", 500, { account: invest }))).toEqual([]);
    const out = bank("TRANSFER TO CARD", -5000, { account: chk, date: "2026-04-01" });
    const into = bank("PAYMENT FROM CHECKING", 5000, { date: "2026-04-01" });
    q.run(L.db, "UPDATE transactions SET transfer_peer_id = ? WHERE id = ?", into, out);
    expect(guesses(out)).toEqual([]);
    const starting = (run({ type: "createAccount", name: "Savings", accountType: "savings", startingBalance: 100, startingDate: "2026-01-01" }).result as { id: string }).id;
    expect(guesses(q.get(L.db, "SELECT id FROM transactions WHERE account_id = ? AND is_starting_balance = 1", starting)!.id as string)).toEqual([]);
    const manual = (run({ type: "addTransaction", accountId: card, date: "2026-04-02", amount: -100, payee: "Stall" }).result as { id: string }).id;
    expect(guesses(manual)).toEqual([]);
    const gone = bank("CORNER SHOP", -200);
    q.run(L.db, "UPDATE transactions SET deleted = 1 WHERE id = ?", gone);
    expect(guesses(gone)).toEqual([]);
    const reads = bank("ONLINE TRANSFER TO SAVINGS", -300);
    expect(ways(reads)).toEqual(["rule", "history", "similar", "model"]);
  });

  it("writes nothing and leaves the cached model alone", () => {
    history();
    const id = q.get(L.db, "SELECT id FROM transactions WHERE bank_description = 'BEAN THERE COFFEE 200'")!.id as string;
    const cached = similarModel(L);
    const dump = () => JSON.stringify(q.all(L.db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((t) => [t.name, q.all(L.db, `SELECT * FROM "${t.name}"`)]));
    const before = dump();
    const builds = similarBuilds.count;
    guesses(id);
    expect(dump()).toBe(before);
    expect(similarModel(L)).toBe(cached);
    expect(similarBuilds.count).toBe(builds);
  });
});
