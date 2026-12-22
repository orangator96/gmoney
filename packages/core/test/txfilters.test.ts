import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, openDb, normalizeTransactionQuery, type TransactionQuery } from "../src/index.ts";

let L: Ledger;
let a1: string;
let a2: string;
let cats: string[];
const NOW = "2026-12-01T00:00:00.000Z";

function insert(id: string, o: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id, account_id: a1, date: "2026-12-01", amount: -1000, bank_description: "SOMETHING", pending: 0, approved: 0,
    created_at: NOW, updated_at: NOW, ...o,
  };
  const cols = Object.keys(row);
  L.db.prepare(`INSERT INTO transactions (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...(cols.map((c) => row[c]) as any[]));
}
const ids = (q: TransactionQuery) => L.listTransactions(q).map((r: any) => r.id).sort();

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  a1 = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
  a2 = (L.execute({ type: "createAccount", name: "Savings" }).result as any).id;
  cats = (L.listCategories() as any[]).filter((c) => c.leaf).map((c) => c.id);
  L.db.prepare("INSERT INTO payees (id, name, created_at) VALUES ('pa', 'Alpha', ?), ('pb', 'Beta', ?)").run(NOW, NOW);
  insert("d1", { date: "2026-11-30", payee_id: "pa", category_id: cats[0] });
  insert("d2", { date: "2026-12-01", payee_id: "pb", category_id: cats[1], amount: -2000 });
  insert("d3", { date: "2026-12-15", account_id: a2, amount: 5000 });
  insert("d4", { date: "2026-12-10", amount: 0 });
  insert("sp", { date: "2026-12-05", amount: -10000 });
  L.db.prepare("INSERT INTO splits (id, transaction_id, category_id, amount) VALUES ('s1','sp',?,-6000),('s2','sp',?,-4000)").run(cats[0], cats[2]);
  insert("sb", { date: "2026-01-01", amount: 100000, is_starting_balance: 1 });
  // a linked transfer: x1 in a1, x2 in a2
  insert("x1", { date: "2026-12-07", amount: -3000, transfer_peer_id: "x2", transfer_state: "linked" });
  insert("x2", { date: "2026-12-07", account_id: a2, amount: 3000, transfer_peer_id: "x1", transfer_state: "linked" });
});

describe("transaction filters", () => {
  it("applies dates inclusively and ANDs columns", () => {
    expect(ids({ dateFrom: "2026-12-01", dateTo: "2026-12-10" })).toEqual(["d2", "d4", "sp", "x1", "x2"]);
    expect(ids({ dateFrom: "2026-12-01", dateTo: "2026-12-10", accountIds: [a2] })).toEqual(["x2"]);
    expect(ids({ payeeIds: ["pa", "pb"] })).toEqual(["d1", "d2"]);
    expect(ids({ payeeIds: ["pa", "pb"], search: "SOMETHING", dateFrom: "2026-12-01" })).toEqual(["d2"]);
    expect(ids({ accountIds: [a1, a2], accountId: a2 })).toEqual(["d3", "x2"]);
    expect(ids({ payeeIds: ["pa"], show: "uncategorized" })).toEqual([]);
  });
  it("matches categories by own id or any split, once, and handles uncategorized and transfers", () => {
    expect(ids({ categoryIds: [cats[0]] })).toEqual(["d1", "sp"]);
    expect(ids({ categoryIds: [cats[0], cats[2]] })).toEqual(["d1", "sp"]);
    expect(L.pageTransactions({ categoryIds: [cats[0], cats[2]] }).total).toBe(2);
    expect(ids({ categoryIds: ["uncategorized"] })).toEqual(ids({ show: "uncategorized" }));
    expect(ids({ categoryIds: ["uncategorized"] })).not.toContain("sb");
    expect(ids({ categoryIds: [`transfer:${a2}`] })).toEqual(["x1"]);
    expect(ids({ categoryIds: [`transfer:${a1}`] })).toEqual(["x2"]);
    expect(ids({ categoryIds: [`transfer:${a2}`, cats[1]] })).toEqual(["d2", "x1"]);
    expect(ids({ categoryIds: [cats[0], "uncategorized", `transfer:${a1}`] })).not.toContain("sb");
  });
  it("a parent includes its whole subtree, split rows too, hidden ones included", () => {
    const all = L.listCategories() as any[];
    const parent = all.find((c) => !c.leaf && c.depth === 1 && c.name === "Everyday");
    const kids = all.filter((c) => c.parent_id === parent.id);
    const deep = (L.execute({ type: "createCategory", name: "Deep", parentId: kids[1].id }).result as any).id;
    insert("deep", { date: "2026-12-02", category_id: deep, amount: -300 });
    insert("top", { date: "2026-12-03", category_id: parent.id, amount: -400 });
    L.db.prepare("UPDATE transactions SET category_id = ? WHERE id = 'd1'").run(kids[0].id);
    L.db.prepare("UPDATE transactions SET category_id = NULL WHERE id = 'd2'").run();
    L.db.prepare("UPDATE splits SET category_id = ? WHERE id = 's1'").run(kids[2].id);
    L.db.prepare("UPDATE categories SET hidden = 1 WHERE id = ?").run(kids[1].id);
    expect(ids({ categoryIds: [parent.id] })).toEqual(["d1", "deep", "sp", "top"]);
    expect(ids({ categoryIds: [kids[1].id] })).toEqual(["deep"]);
    expect(L.pageTransactions({ categoryIds: [parent.id] }).total).toBe(4);
  });
  it("filters amounts as ranges", () => {
    expect(ids({ amountDirection: "out", amountMin: 2000, amountMax: 10000 })).toEqual(["d2", "sp", "x1"]);
    expect(ids({ amountDirection: "in" })).toEqual(["d3", "sb", "x2"]);
    expect(ids({ amountDirection: "out", amountMax: 2000 })).toEqual(["d1", "d2"]);
    expect(ids({ amountMin: 5000, amountMax: 5000 })).toEqual(["d3"]);
    expect(ids({})).toHaveLength(8);
    expect(ids({ amountDirection: "in", amountMax: 0 })).toEqual([]);
    expect(ids({ amountMin: 0 })).toHaveLength(8);
  });
  it("filters by status on any list, by the To review rule", () => {
    L.db.prepare("UPDATE transactions SET approved = 1 WHERE id IN ('d1', 'x1', 'x2', 'sb')").run();
    expect(ids({ status: "approved" })).toEqual(["d1", "sb", "x1", "x2"]);
    expect(ids({ status: "review" })).toEqual(ids({ show: "review" }));
    expect(ids({ show: "transfers", status: "review" })).toEqual([]);
    L.db.prepare("UPDATE transactions SET approved = 0 WHERE id = 'x2'").run();
    expect(ids({ show: "transfers", status: "review" })).toEqual(["x2"]);
    expect(ids({ show: "transfers", status: "approved" })).toEqual(["x1"]);
    // Approved but waiting on a decision still counts as to review.
    L.db.prepare("UPDATE transactions SET changed_by_bank = 1 WHERE id = 'd1'").run();
    expect(ids({ status: "approved" })).not.toContain("d1");
  });
  it("counts facets without the column's own filter", () => {
    const base: TransactionQuery = { categoryIds: [cats[1]], accountIds: [a1] };
    const cat = L.transactionFacets(base, "category");
    const n = (id: string) => cat.find((o) => o.id === id)?.n;
    expect(n(cats[0])).toBe(2); // d1 and the split row, once
    expect(n(cats[2])).toBe(1);
    expect(n(cats[1])).toBe(1);
    expect(n(`transfer:${a2}`)).toBe(1);
    expect(n("uncategorized")).toBe(L.pageTransactions({ accountIds: [a1], categoryIds: ["uncategorized"] }).total);
    const acc = L.transactionFacets(base, "account");
    expect(acc).toEqual([{ id: a1, n: 1 }]);
    const noAcc = L.transactionFacets({ accountIds: [a1], categoryIds: [cats[1]] }, "account");
    expect(noAcc.map((o) => o.id)).toEqual([a1]);
    // A categorized starting balance (on-budget accounts get Ready to Assign) matches no category filter,
    // so its category's count must agree with what Apply shows.
    L.db.prepare("UPDATE transactions SET category_id = ? WHERE id = 'sb'").run(cats[3]);
    expect(L.transactionFacets({}, "category").find((o) => o.id === cats[3])?.n ?? 0).toBe(L.pageTransactions({ categoryIds: [cats[3]] }).total);
    const pay = L.transactionFacets({}, "payee");
    expect(pay.map((o) => o.name)).toEqual(["Alpha", "Beta"]);
  });
});

describe("normalizeTransactionQuery", () => {
  const bad = (raw: Record<string, unknown>) => {
    try {
      normalizeTransactionQuery(raw);
    } catch (e) {
      return e instanceof CommandError && e.code === "bad_query";
    }
    return false;
  };
  it("takes the allow-list and drops the rest", () => {
    expect(normalizeTransactionQuery({ includeDeleted: true, junk: 1, show: "review", search: "", payeeIds: [], amountMin: "250", dateFrom: "2026-02-28" })).toEqual({
      show: "review", amountMin: 250, dateFrom: "2026-02-28",
    });
  });
  it("rejects bad input", () => {
    expect(bad({ show: "nope" })).toBe(true);
    expect(bad({ accountId: 5 })).toBe(true);
    expect(bad({ search: 5 })).toBe(true);
    expect(bad({ dateFrom: "2026-02-30" })).toBe(true);
    expect(bad({ dateFrom: "12/1/2026" })).toBe(true);
    expect(bad({ dateFrom: "2026-12-02", dateTo: "2026-12-01" })).toBe(true);
    expect(bad({ payeeIds: [1] })).toBe(true);
    expect(bad({ categoryIds: Array(501).fill("x") })).toBe(true);
    expect(bad({ amountDirection: "up" })).toBe(true);
    expect(bad({ status: "done" })).toBe(true);
    expect(bad({ amountMin: -1 })).toBe(true);
    expect(bad({ amountMin: 1.5 })).toBe(true);
    expect(bad({ amountMin: "1.5" })).toBe(true);
    expect(bad({ amountMin: 500, amountMax: 100 })).toBe(true);
  });
});
