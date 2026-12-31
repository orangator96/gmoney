import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, buildHistory, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { categorize, reguessWaiting } from "../src/categorize.ts";
import { importedHint } from "../src/import-hints.ts";

let L: Ledger;
let chk: string;
let day = 1;
const KEY = "csv:abc";
const run = (cmd: Command) => L.execute(cmd, "user");
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const setting = () => L.listImportCategories().find((s) => s.key === KEY)!;
const map = (...pairs: [string, string | null][]) => pairs.map(([sourceCategory, categoryId]) => ({ sourceCategory, categoryId }));
/** A file row (no id) carrying the source's category. */
const fileRow = (description: string, text: string | null, amount = -2500): ImportTx => ({
  externalId: null,
  date: new Date(Date.UTC(2026, 9, 10 + day++)).toISOString().slice(0, 10),
  amount,
  description,
  pending: false,
  ...(text ? { category: { key: KEY, text } } : {}),
});
const load = (rows: ImportTx[]) => L.importBatch({ source: `file:csv:${chk}`, accounts: [{ accountId: chk, transactions: rows }] });
const row = (description: string) => L.listTransactions({ accountId: chk }).find((t) => t.bank_description === description)!;
const guess = (description: string, imported: { key: string; text: string } | null, amount = -2500) =>
  categorize(L, { description, key: description.toUpperCase(), payeeId: null, amount, accountId: chk, imported });
/** A later change of the map, on the version stored. */
const mapMode2 = (pairs: [string, string | null][]) => run({ type: "setImportCategories", key: KEY, version: setting().version, label: "Empower", mode: "map", map: map(...pairs) });
const mapMode = (pairs: [string, string | null][] = [["Dining", cat("Dining Out")]]) => run({ type: "setImportCategories", key: KEY, label: "Empower", mode: "map", map: map(...pairs) });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  day = 1;
  chk = (run({ type: "createAccount", name: "Checking", startingBalance: 0, startingDate: "2026-10-01" }).result as any).id;
});

describe("the order of guesses", () => {
  const hint = { key: KEY, text: "Dining" };

  it("rule, then inflow, then payee history, then the source's category", () => {
    mapMode();
    expect(guess("LUNA TAQUERIA", hint)).toMatchObject({ categoryId: cat("Dining Out"), source: "imported", confidence: 0.5 });
    // payee history beats it
    run({ type: "addTransaction", accountId: chk, date: "2026-10-05", amount: -1000, payee: "Luna Taqueria", categoryId: cat("Groceries") });
    expect(guess("LUNA TAQUERIA", hint)).toMatchObject({ categoryId: cat("Groceries"), source: "history" });
    // an inflow to checking goes to Ready to Assign
    expect(guess("ACME PAYROLL", hint, 200000)).toMatchObject({ source: "inflow" });
    // a rule beats all of it
    run({ type: "createRule", pattern: "LUNA", categoryId: cat("Coffee") });
    expect(guess("LUNA TAQUERIA", hint)).toMatchObject({ categoryId: cat("Coffee"), source: "rule" });
  });

  it("beats the similar-rows guess", () => {
    mapMode([["Dining", cat("Household")]]);
    // Thirty approved grocery rows make the similar guesser say Groceries for a farm-stand row.
    for (let i = 0; i < 34; i++) {
      load([fileRow(`GREENGROCER MARKET ${100 + i}`, null, -6000 - i)]);
      const r = row(`GREENGROCER MARKET ${100 + i}`);
      run({ type: "categorize", id: r.id, version: r.version, categoryId: cat("Groceries") });
      run({ type: "approve", id: r.id, version: L.getTransaction(r.id)!.version });
    }
    expect(guess("GREENGROCER FARM STAND", null, -6000).source).toBe("similar");
    expect(guess("GREENGROCER FARM STAND", hint, -6000)).toMatchObject({ source: "imported", categoryId: cat("Household") });
  });

  it("ignore mode never guesses, and a hidden category gives no guess", () => {
    run({ type: "setImportCategories", key: KEY, label: "Empower", mode: "ignore", map: map(["Dining", cat("Dining Out")]) });
    expect(guess("LUNA TAQUERIA", { key: KEY, text: "Dining" }).source).toBeNull();
    const s = setting();
    run({ type: "setImportCategories", key: KEY, version: s.version, mode: "map" });
    expect(guess("LUNA TAQUERIA", { key: KEY, text: "Dining" }).source).toBe("imported");
    const c = L.listCategories().find((x) => x.id === cat("Dining Out"))!;
    run({ type: "setCategoryHidden", id: c.id, version: c.version, hidden: true });
    expect(guess("LUNA TAQUERIA", { key: KEY, text: "Dining" }).source).toBeNull();
  });
});

describe("the command", () => {
  it("creates with a name and mode, and a stale version conflicts", () => {
    expect(() => run({ type: "setImportCategories", key: KEY, mode: "map" })).toThrow(/needs a name and a mode/);
    expect(() => run({ type: "setImportCategories", key: KEY, label: "  ", mode: "map" })).toThrow(/1 to 60/);
    expect(() => run({ type: "setImportCategories", key: KEY, label: "Empower", mode: "map", map: map(["Dining", "nope"]) })).toThrow(/Unknown category/);
    const out = mapMode().result as any;
    expect(out).toMatchObject({ key: KEY, version: 1, reguessed: 0 });
    expect(() => run({ type: "setImportCategories", key: KEY, mode: "ignore" })).toThrow(/version/);
    const next = run({ type: "setImportCategories", key: KEY, version: 1, map: map(["Dining", cat("Coffee")]) }).result as any;
    expect(next.version).toBe(2);
    // a second tab still holding version 1
    expect(() => run({ type: "setImportCategories", key: KEY, version: 1, mode: "ignore" })).toThrow(ConflictError);
  });

  it("a map change redoes only unapproved, guess-only rows of that key, and never approves", () => {
    mapMode();
    load([fileRow("LUNA TAQUERIA", "Dining"), fileRow("TASTY BURGER", "Dining"), fileRow("PIZZA PLACE", "Dining"), fileRow("PICKED BY YOU", "Dining"), fileRow("OTHER SOURCE", null)]);
    expect(row("LUNA TAQUERIA")).toMatchObject({ category_source: "imported", category_id: cat("Dining Out"), approved: false });
    const approved = row("TASTY BURGER");
    run({ type: "approve", id: approved.id, version: approved.version });
    const picked = row("PICKED BY YOU");
    run({ type: "categorize", id: picked.id, version: picked.version, categoryId: cat("Groceries") });
    const split = row("PIZZA PLACE");
    run({ type: "split", id: split.id, version: split.version, splits: [{ categoryId: cat("Coffee"), amount: -1000 }, { categoryId: cat("Groceries"), amount: -1500 }] });

    const out = run({ type: "setImportCategories", key: KEY, version: setting().version, map: map(["Dining", cat("Coffee")]) }).result as any;
    expect(out.reguessed).toBe(1);
    expect(row("LUNA TAQUERIA")).toMatchObject({ category_id: cat("Coffee"), category_source: "imported", approved: false });
    expect(row("TASTY BURGER")).toMatchObject({ category_id: cat("Dining Out"), approved: true });
    expect(row("PICKED BY YOU")).toMatchObject({ category_id: cat("Groceries"), category_source: "user" });
    expect(row("OTHER SOURCE").category_source).toBeNull();

    // Switching to ignore drops the imported guess; the user's and the approved row stay.
    run({ type: "setImportCategories", key: KEY, version: setting().version, mode: "ignore" });
    expect(row("LUNA TAQUERIA")).toMatchObject({ category_id: null, category_source: null, approved: false });
    expect(row("TASTY BURGER").category_id).toBe(cat("Dining Out"));
    expect(row("PICKED BY YOU").category_source).toBe("user");
  });

  it("only rows whose category now leads somewhere else are re-guessed", () => {
    load([fileRow("LUNA TAQUERIA", "Dining"), fileRow("CORNER GROCER", "Food"), fileRow("FUEL STOP", "Gas")]);
    // A first "ignore" changes no guess, so it touches no row (a large file used to be re-guessed in full).
    const first = run({ type: "setImportCategories", key: KEY, label: "Empower", mode: "ignore", map: map(["Dining", cat("Dining Out")]) }).result as any;
    expect(first.reguessed).toBe(0);
    // Switching to map changes only the mapped category's rows.
    const on = run({ type: "setImportCategories", key: KEY, version: setting().version, mode: "map" }).result as any;
    expect(on.reguessed).toBe(1);
    expect(row("LUNA TAQUERIA")).toMatchObject({ category_id: cat("Dining Out"), category_source: "imported" });
    // Pairing another category touches only its rows, and a save that changes nothing touches none.
    const more = run({ type: "setImportCategories", key: KEY, version: setting().version, map: map(["Food", cat("Groceries")]) }).result as any;
    expect(more.reguessed).toBe(1);
    expect(row("CORNER GROCER")).toMatchObject({ category_id: cat("Groceries"), category_source: "imported" });
    const same = run({ type: "setImportCategories", key: KEY, version: setting().version, map: map(["Food", cat("Groceries")]) }).result as any;
    expect(same.reguessed).toBe(0);
    expect(row("FUEL STOP").category_source).toBeNull();
  });

  it("undoing it puts back the old map and the old guesses", () => {
    mapMode();
    load([fileRow("LUNA TAQUERIA", "Dining")]);
    const before = setting();
    const out = run({ type: "setImportCategories", key: KEY, version: before.version, map: map(["Dining", cat("Coffee")]) });
    expect(row("LUNA TAQUERIA").category_id).toBe(cat("Coffee"));
    run({ type: "undoAction", actionId: out.actionId });
    expect(row("LUNA TAQUERIA")).toMatchObject({ category_id: cat("Dining Out"), category_source: "imported" });
    expect(setting()).toMatchObject({ version: before.version, categories: [{ text: "Dining", categoryId: cat("Dining Out") }] });
  });
});

describe("keeping an imported guess", () => {
  it("reguessWaiting keeps it rather than swapping in a similar-rows guess", () => {
    mapMode([["Dining", cat("Household")]]);
    for (let i = 0; i < 34; i++) {
      load([fileRow(`GREENGROCER MARKET ${100 + i}`, null, -6000 - i)]);
      const r = row(`GREENGROCER MARKET ${100 + i}`);
      run({ type: "categorize", id: r.id, version: r.version, categoryId: cat("Groceries") });
      run({ type: "approve", id: r.id, version: L.getTransaction(r.id)!.version });
    }
    load([fileRow("GREENGROCER FARM STAND", "Dining", -6000)]);
    expect(row("GREENGROCER FARM STAND")).toMatchObject({ category_source: "imported", category_id: cat("Household") });
    L.execute({ type: "createRule", pattern: "NOTHING MATCHES THIS", categoryId: cat("Coffee") });
    expect(reguessWaiting(L)).toBe(0);
    expect(row("GREENGROCER FARM STAND")).toMatchObject({ category_source: "imported", category_id: cat("Household") });
  });

  it("a row already in the ledger learns its source's category when a file record attaches", () => {
    mapMode();
    // A bank-synced row, then the file's version of it.
    L.importBatch({ source: "simplefin:test", accounts: [{ accountId: chk, transactions: [{ externalId: "s1", date: "2026-11-05", amount: -2500, description: "LUNA TAQUERIA", pending: false }] }] });
    expect(row("LUNA TAQUERIA").category_source).toBeNull();
    load([{ ...fileRow("LUNA TAQUERIA", "Dining"), date: "2026-11-05" }]);
    expect(row("LUNA TAQUERIA")).toMatchObject({ category_source: "imported", category_id: cat("Dining Out"), approved: false });
    expect(importedHint(L.db, row("LUNA TAQUERIA").id)).toEqual({ key: KEY, text: "Dining" });
  });

  it("Empower recategorizing a row between exports re-guesses it", () => {
    mapMode([["Dining", cat("Dining Out")], ["Fun", cat("Coffee")]]);
    load([fileRow("LUNA TAQUERIA", "Dining")]);
    const d = row("LUNA TAQUERIA").date;
    day -= 1;
    load([{ ...fileRow("LUNA TAQUERIA", "Fun"), date: d }]);
    expect(row("LUNA TAQUERIA")).toMatchObject({ category_id: cat("Coffee"), category_source: "imported" });
    expect(L.listTransactions({ accountId: chk }).filter((t) => t.bank_description === "LUNA TAQUERIA")).toHaveLength(1);
  });
});

describe("history, the list and categories", () => {
  it("the details say where the guess came from", () => {
    mapMode();
    load([fileRow("LUNA TAQUERIA", "Dining")]);
    const t = row("LUNA TAQUERIA");
    expect(t.category_hint).toEqual({ label: "Empower", text: "Dining" });
    const guessed = buildHistory(L, t.id).entries.find((e) => e.kind === "category_guessed") as any;
    expect(guessed).toMatchObject({ how: "imported", category: "Everyday › Dining Out", importedFrom: { label: "Empower", text: "Dining" } });
  });

  it("deleting a mapped category with a merge moves the map row", () => {
    mapMode();
    const c = L.listCategories().find((x) => x.id === cat("Dining Out"))!;
    run({ type: "deleteCategory", id: c.id, version: c.version, mergeInto: cat("Coffee") });
    expect(q.get(L.db, "SELECT category_id FROM import_category_maps WHERE key = ?", KEY)!.category_id).toBe(cat("Coffee"));
    // And a delete with nothing to merge into leaves the row with no guess.
    const k = L.listCategories().find((x) => x.id === cat("Coffee"))!;
    run({ type: "deleteCategory", id: k.id, version: k.version, mergeInto: null });
    expect(q.get(L.db, "SELECT category_id FROM import_category_maps WHERE key = ?", KEY)!.category_id).toBeNull();
  });
});

describe("a source category mapped to an income category", () => {
  it("is the guess for a deposit, reaches waiting ones, and gives way to the payee's past income", () => {
    const rta = () => L.listCategories().find((c) => c.role === "ready_to_assign")!.id;
    const under = (name: string) => (run({ type: "createCategory", name, parentId: rta() }).result as { id: string }).id;
    const salary = under("Salary");
    const bonus = under("Bonus");
    load([fileRow("ACME PAYROLL", "Paycheck", 200000)]);
    expect(row("ACME PAYROLL")).toMatchObject({ category_id: rta(), category_source: "inflow" });
    mapMode([["Paycheck", salary]]);
    expect(row("ACME PAYROLL")).toMatchObject({ category_id: salary, category_source: "imported", approved: false });
    // Mapped to spending, a deposit stays in Ready to Assign.
    mapMode2([["Paycheck", cat("Groceries")]]);
    expect(row("ACME PAYROLL")).toMatchObject({ category_id: rta(), category_source: "inflow" });
    run({ type: "addTransaction", accountId: chk, date: "2026-10-05", amount: 1000, payee: "Luna Taqueria", categoryId: bonus });
    expect(guess("LUNA TAQUERIA", { key: KEY, text: "Paycheck" }, 1000)).toMatchObject({ categoryId: bonus, source: "history" });
  });
});
