import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, q, type Command } from "@gmoney/core";
import { callTool, type ToolContext } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  const run = (c: object) => L.execute(c as Command).result as { id: string };
  const account = (name: string) => run({ type: "createAccount", name, startingBalance: 0, startingDate: "2026-01-01" }).id;
  const acct = account("Checking 123456789");
  const savings = account("Savings");
  const add = (accountId: string, date: string, amount: number, payee: string, approved = true) => {
    const id = run({ type: "addTransaction", accountId, date, amount, payee, cleared: "uncleared" }).id;
    if (!approved) run({ type: "unapprove", id, version: L.getTransaction(id)!.version });
    return id;
  };
  const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
  const ctx: ToolContext = { ledger: L, scope: "suggest", propose: proposer(L), actor: "user:u1/token:t1", caller: { kind: "mcp", client: "Test" }, households: { list: () => [], current: () => "home" } };
  const suggest = (items: object[]) => {
    const r = callTool("suggest_changes", { items }, ctx) as any;
    expect(r.ok, r.error).toBe(true);
    return r.value;
  };
  const one = (item: object) => suggest([{ reason: "Because", ...item }]).results[0].suggestions;
  const open = () => q.all(L.db, "SELECT * FROM proposals WHERE status = 'open' ORDER BY rowid");
  return { L, acct, savings, add, cat, suggest, one, open, run, ctx };
};

describe("suggest_changes stores each item by what the row is", () => {
  it("an approved row's category, payee and memo are one change", () => {
    const { acct, add, cat, one, open } = setup();
    const id = add(acct, "2026-03-01", -1000, "Cafe");
    expect(one({ transactionId: id, categoryId: cat("Coffee"), payee: "Corner Cafe", memo: "Latte" })).toEqual([{ what: "change", status: "created", id: expect.any(String) }]);
    expect(open().map((p) => p.kind)).toEqual(["change"]);
  });

  it("a waiting row's category goes on it as the guess, and its payee and memo are a change", () => {
    const { L, acct, add, cat, one } = setup();
    const id = add(acct, "2026-03-01", -1000, "Cafe", false);
    const made = one({ transactionId: id, categoryId: cat("Coffee"), payee: "Corner Cafe" });
    expect(made.map((s: any) => [s.what, s.status])).toEqual([["category", "created"], ["change", "created"]]);
    expect(L.getTransaction(id)).toMatchObject({ category_id: cat("Coffee"), category_source: "model", approved: false });
    expect(one({ transactionId: id, categoryId: cat("Coffee") })[0]).toMatchObject({ what: "category", status: "already_suggested" });
  });

  it("a split is kind split on a waiting row and a change on an approved one", () => {
    const { acct, add, cat, one, open } = setup();
    const parts = [{ categoryId: cat("Coffee"), amount: -400 }, { categoryId: cat("Groceries"), amount: -600 }];
    expect(one({ transactionId: add(acct, "2026-03-01", -1000, "A", false), split: parts })[0]).toMatchObject({ what: "split", status: "created" });
    expect(one({ transactionId: add(acct, "2026-03-02", -1000, "B"), split: parts })[0]).toMatchObject({ what: "change", status: "created" });
    expect(open().map((p) => p.kind)).toEqual(["split", "change"]);
  });

  it("replaces gmoney's own guess, and says why a rule's category stays", () => {
    const { L, acct, cat, one, run } = setup();
    run({ type: "createRule", pattern: "HARDWARE", matchType: "contains", categoryId: cat("Groceries"), payee: null });
    const load = (externalId: string, date: string, description: string) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId, date, amount: -2000, description, pending: false }] }] });
    const row = (d: string) => L.listTransactions({ accountId: acct }).find((t) => t.date === d)!;
    load("a", "2026-12-01", "CORNER CAFE");
    run({ type: "categorize", id: row("2026-12-01").id, version: row("2026-12-01").version, categoryId: cat("Dining Out") });
    run({ type: "approve", id: row("2026-12-01").id, version: row("2026-12-01").version });
    load("b", "2026-12-02", "CORNER CAFE");
    load("c", "2026-12-03", "HARDWARE BARN");
    expect(row("2026-12-02").category_source).toBe("history");
    expect(one({ transactionId: row("2026-12-02").id, categoryId: cat("Coffee") })[0]).toMatchObject({ what: "category", status: "created" });
    expect(one({ transactionId: row("2026-12-03").id, categoryId: cat("Coffee") })[0]).toMatchObject({ status: "skipped", code: "set_by_rule" });
  });

  it("cleared, delete, duplicate, link, unlink and add become fixes, with each account now and after", () => {
    const { L, acct, savings, add, suggest, open, run } = setup();
    const a = add(acct, "2026-03-01", -1000, "Cafe");
    const b = add(acct, "2026-03-10", -700, "Gone");
    const keep = add(acct, "2026-03-20", -300, "Twice");
    const copy = add(acct, "2026-03-21", -300, "Twice again");
    const out = add(acct, "2026-04-01", -5000, "To savings");
    const into = add(savings, "2026-04-01", 5000, "From checking");
    const o2 = add(acct, "2026-05-01", -900, "Out");
    const i2 = add(savings, "2026-05-01", 900, "In");
    run({ type: "linkTransfer", id: o2, version: L.getTransaction(o2)!.version, otherId: i2, otherVersion: L.getTransaction(i2)!.version });
    const r = suggest(
      [
        { transactionId: a, cleared: "cleared" },
        { transactionId: b, delete: true },
        { transactionId: copy, duplicateOf: keep },
        { transactionId: out, transferWith: into },
        { transactionId: o2, unlinkTransfer: true },
        { add: { accountId: acct, date: "2026-06-01", amount: -250, payee: "Missing", memo: "From the statement" } },
      ].map((i) => ({ ...i, reason: "Because" })),
    );
    expect(r.results.map((x: any) => x.suggestions.map((s: any) => [s.what, s.status]))).toEqual([
      [["cleared", "created"]], [["delete", "created"]], [["duplicate", "created"]], [["link", "created"]], [["unlink", "created"]], [["add", "created"]],
    ]);
    expect(open().map((p) => p.kind)).toEqual(["cleared", "delete", "duplicate", "link", "unlink", "add"]);
    expect(r.note).toMatch(/Nothing/);
    expect(r.accounts).toEqual([expect.objectContaining({ accountId: acct, name: "Checking ••••", now: expect.objectContaining({ total: -8200 }), withOpenSuggestions: expect.objectContaining({ total: -7450 }) })]);
    // Nothing on the rows changed.
    expect(L.getTransaction(a)!.cleared).toBe("uncleared");
    const listed = (callTool("list_suggestions", {}, { ledger: L, households: { list: () => [], current: () => "home" } }) as any).value as any[];
    const of = (kind: string) => listed.find((p) => p.kind === kind);
    expect(of("cleared")).toMatchObject({ transactionId: a, cleared: "cleared" });
    expect(of("link")).toMatchObject({ transactionId: out, otherTransactionId: into });
    expect(of("unlink")).toMatchObject({ transactionId: o2, otherTransactionId: i2 });
    expect(of("delete")).toMatchObject({ transactionId: b });
    expect(of("add")).toMatchObject({ payee: "Missing" });
  });

  it("lists a memo change and marking a row uncleared", () => {
    const { L, acct, add, one, run, ctx } = setup();
    const a = add(acct, "2026-03-01", -1000, "Cafe");
    run({ type: "setCleared", id: a, version: L.getTransaction(a)!.version, cleared: "cleared" });
    one({ transactionId: a, cleared: "uncleared", memo: "Card 123456789" });
    const listed = (callTool("list_suggestions", {}, ctx) as any).value as any[];
    expect(listed.find((p) => p.kind === "cleared").cleared).toBe("uncleared");
    expect(listed.find((p) => p.kind === "change").memo).toEqual({ from: null, to: "Card ••••" });
  });

  it("says when a memo was cut", () => {
    const { acct, add, cat, one, suggest } = setup();
    const long = "x".repeat(250);
    const note = "The memo was cut to 200 characters.";
    expect(one({ transactionId: add(acct, "2026-03-01", -1000, "A"), memo: long })[0]).toMatchObject({ status: "created", note });
    const split = [{ categoryId: cat("Coffee"), amount: -400, memo: long }, { categoryId: cat("Groceries"), amount: -600 }];
    expect(one({ transactionId: add(acct, "2026-03-02", -1000, "B", false), split })[0]).toMatchObject({ status: "created", note });
    expect(suggest([{ add: { accountId: acct, date: "2026-06-01", amount: -1, payee: "x", memo: long }, reason: "r" }]).results[0].suggestions[0]).toMatchObject({ note });
    expect(one({ transactionId: add(acct, "2026-03-03", -1000, "C"), memo: "x".repeat(200) })[0].note).toBeUndefined();
  });

  it("skips an item whose fields don't go together, and the rest go through", () => {
    const { L, acct, add, cat, suggest, open } = setup();
    const id = add(acct, "2026-03-01", -1000, "Cafe");
    const c = cat("Coffee");
    const bad = [
      {},
      { transactionId: id },
      { transactionId: id, categoryId: c, split: [{ categoryId: c, amount: -500 }, { categoryId: c, amount: -500 }] },
      { transactionId: id, categoryId: c, transferWith: "x" },
      { transactionId: id, transferWith: "x", unlinkTransfer: true },
      { transactionId: id, delete: true, payee: "x" },
      { transactionId: id, duplicateOf: "x", delete: true },
      { transactionId: id, add: { accountId: acct, date: "2026-06-01", amount: -1, payee: "x" } },
    ].map((i) => ({ ...i, reason: "Because" }));
    const r = suggest([...bad, { transactionId: id, payee: "Corner Cafe", reason: "Because" }, { transactionId: id, memo: "again", reason: "Because" }]);
    for (const x of r.results.slice(0, bad.length)) expect(x.suggestions).toEqual([{ status: "skipped", code: "invalid", message: expect.any(String) }]);
    expect(r.results.at(-2).suggestions[0].status).toBe("created");
    // A second one for the same row would quietly take the first one's place.
    expect(r.results.at(-1).suggestions[0]).toMatchObject({ what: "change", status: "skipped" });
    expect(open()).toHaveLength(1);
    expect(L.getTransaction(id)!.memo).toBeNull();
  });

  it("takes 500 items, more than one suggestion each", () => {
    const { acct, add, cat, suggest, open, ctx } = setup();
    const items = Array.from({ length: 500 }, (_, i) => ({ transactionId: add(acct, "2026-03-01", -(1000 + i), `Payee ${i}`, false), categoryId: cat("Coffee"), payee: `Better ${i}`, reason: "r" }));
    const r = suggest(items);
    expect(r.results).toHaveLength(500);
    expect(r.results.every((x: any) => x.suggestions.every((s: any) => s.status === "created"))).toBe(true);
    expect(open()).toHaveLength(1000);
    expect(callTool("suggest_changes", { items: [...items, items[0]] }, ctx)).toMatchObject({ ok: false });
  });
});

describe("suggest_changes takes a category that is only suggested", () => {
  it("by its ref, as one change on a waiting row and on an approved one", () => {
    const { L, acct, add, one, open, ctx } = setup();
    const waiting = add(acct, "2026-03-01", -1000, "Pet Shop", false);
    const approved = add(acct, "2026-03-02", -2000, "Vet");
    expect(one({ transactionId: approved, categoryId: "new:pets" })[0]).toMatchObject({ what: "change", status: "skipped", code: "bad_category" });
    expect((callTool("suggest_category_changes", { changes: [{ action: "create", ref: "new:pets", name: "Pets", parent: null }] }, ctx) as any).ok).toBe(true);
    for (const id of [waiting, approved]) expect(one({ transactionId: id, categoryId: "new:pets" })).toEqual([{ what: "change", status: "created", id: expect.any(String) }]);
    expect(open().map((p) => p.kind)).toEqual(["categories", "change", "change"]);
    expect(L.getTransaction(waiting)).toMatchObject({ category_id: null, approved: false });
    const listed = callTool("list_suggestions", {}, ctx) as any;
    expect(JSON.stringify(listed.value)).toContain('"category":"Pets"');
  });
});
