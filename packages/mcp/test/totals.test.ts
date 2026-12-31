import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, type Command } from "@gmoney/core";
import { callTool, TOOLS, toolsFor, type ToolLogEntry } from "../src/index.ts";

let L: Ledger;
let acct: string;
let other: string;
const ctx = (extra: object = {}) => ({ ledger: L, households: { list: () => [{ id: "h", name: "H" }], current: () => "h" }, ...extra });
const ok = (name: string, args: object = {}, extra: object = {}) => {
  const r = callTool(name, args, ctx(extra));
  if (!r.ok) throw new Error(r.error);
  return r.value as any;
};
const add = (a: string, date: string, amount: number, payee: string) =>
  (L.execute({ type: "addTransaction", accountId: a, date, amount, payee } as Command).result as any).id as string;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Checking", startingBalance: 100000, startingDate: "2026-01-01" } as Command).result as any).id;
  other = (L.execute({ type: "createAccount", name: "Savings", startingBalance: 0, startingDate: "2026-01-01" } as Command).result as any).id;
});

describe("totals tools", () => {
  it("adds up exactly, by payee and month, leaving out starting balances", () => {
    add(acct, "2026-11-03", -1050, "Corner Cafe");
    add(acct, "2026-11-20", -250, "Corner Cafe");
    add(acct, "2026-12-02", -9999, "Landlord");
    add(acct, "2026-12-05", 300000, "Employer");
    const byPayee = ok("spending_summary", { groupBy: "payee" });
    expect(byPayee.totals).toMatchObject({ out: 11299, in: 300000, net: 288701, transactions: 4 });
    expect(byPayee.groups.find((g: any) => g.label === "Corner Cafe")).toMatchObject({ out: 1300, transactions: 2 });
    const byMonth = ok("spending_summary", { groupBy: "month", dateFrom: "2026-11-01" });
    expect(byMonth.groups.map((g: any) => [g.key, g.out, g.in])).toEqual([["2026-11", 1300, 0], ["2026-12", 9999, 300000]]);
    expect(ok("in_and_out", { dateFrom: "2026-12-01", dateTo: "2026-12-31" })).toMatchObject({ totals: { in: 300000, out: 9999, net: 290001, outText: "$99.99" } });
  });

  it("counts an unapproved row as uncategorized in both tools, and says how much waits", () => {
    const groceries = L.listCategories().find((c) => c.name === "Groceries")!.id;
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "a", date: "2026-12-03", amount: -700, description: "CORNER SHOP", pending: false }] }] });
    const row = L.listTransactions({}).find((t) => t.bank_description === "CORNER SHOP")!;
    L.execute({ type: "categorize", id: row.id, version: row.version, categoryId: groceries });
    const waiting = { count: 1, amount: 700, amountText: "$7.00" };
    for (const args of [{}, { categoryIds: [groceries] }]) expect(ok("spending_summary", args).notApproved).toEqual(waiting);
    expect(ok("spending_summary", { categoryIds: [groceries] }).totals.out).toBe(0);
    expect(ok("in_and_out", { dateFrom: "2026-12-01", dateTo: "2026-12-31" }).notApproved).toEqual(waiting);
    expect(ok("in_and_out", { dateFrom: "2026-12-01", dateTo: "2026-12-31", categoryId: groceries }).notApproved).toEqual(waiting);
  });

  it("counts splits by their own category", () => {
    const cats = L.listCategories();
    const groceries = cats.find((c) => c.name === "Groceries")!.id;
    const dining = cats.find((c) => c.name === "Restaurants")?.id ?? cats.find((c) => c.id !== groceries && c.role == null)!.id;
    const id = add(acct, "2026-12-03", -3000, "Big Store");
    L.execute({ type: "split", id, version: 1, splits: [{ categoryId: groceries, amount: -2000 }, { categoryId: dining, amount: -1000 }] } as any);
    const r = ok("spending_summary", { groupBy: "category" });
    expect(r.groups.find((g: any) => g.key === groceries)).toMatchObject({ out: 2000 });
    expect(r.groups.find((g: any) => g.key === dining)).toMatchObject({ out: 1000 });
    expect(ok("spending_summary", { categoryIds: [groceries] }).totals.out).toBe(2000);
  });

  it("counts a split transaction once, and shows refunds as in", () => {
    const cats = L.listCategories().filter((c) => c.role == null);
    const [c1, c2, c3] = cats;
    const id = add(acct, "2026-12-03", -3000, "Big Store");
    L.execute({ type: "split", id, version: 1, splits: [{ categoryId: c1.id, amount: -1000 }, { categoryId: c2.id, amount: -1000 }, { categoryId: c3.id, amount: -1000 }] } as any);
    const r = ok("spending_summary", { groupBy: "category" });
    expect(r.totals.transactions).toBe(1);
    expect(r.groups.every((g: any) => g.transactions === 1)).toBe(true);
    expect(ok("in_and_out", { dateFrom: "2026-12-01" }, { today: "2026-12-31" })).toMatchObject({ transactions: 1 });
  });

  it("lowers money out for a refund or a positive split in a spending category", () => {
    add(acct, "2026-12-03", 2500, "Returns Desk");
    const id = add(acct, "2026-12-04", -500, "Mixed");
    const cat = L.listCategories().find((c) => c.role == null)!.id;
    const other2 = L.listCategories().filter((c) => c.role == null)[1].id;
    L.execute({ type: "split", id, version: 1, splits: [{ categoryId: cat, amount: 1500 }, { categoryId: other2, amount: -2000 }] } as any);
    const r = ok("spending_summary", { groupBy: "category" });
    // The uncategorized 2,500 into checking is money in; the split's positive part lowers its category.
    expect(r.totals).toMatchObject({ in: 2500, out: 500, net: 2000 });
    expect(r.groups.find((g: any) => g.key === cat)).toMatchObject({ in: 0, out: -1500, outText: "-$15.00" });
  });

  it("leaves out transfers unless asked", () => {
    add(acct, "2026-12-03", -5000, "Coffee");
    add(acct, "2026-12-04", -7000, "Move");
    const a = add(acct, "2026-12-06", -4000, "To savings");
    const b = add(other, "2026-12-06", 4000, "From checking");
    L.execute({ type: "linkTransfer", id: a, otherId: b } as any);
    const out = ok("in_and_out", { dateFrom: "2026-12-01" }, { today: "2026-12-31" });
    const withT = ok("spending_summary", { dateFrom: "2026-12-01", includeTransfers: true });
    expect(withT.totals.transactions).toBeGreaterThan(out.transactions);
    expect(out.totals.out).toBe(12000);
  });
});

describe("in_and_out", () => {
  const feature = { caller: { kind: "feature", feature: "ask" }, today: "2026-12-17" };
  const cats = () => L.listCategories().filter((c) => c.role == null);

  it("gives the report's numbers by category and period, and the tile only to gmoney", () => {
    const food = L.listCategories().find((c) => c.name === "Groceries");
    const id = add(acct, "2026-11-03", -2500, "Grocer");
    L.execute({ type: "split", id, version: 1, splits: [{ categoryId: food!.id, amount: -2000 }, { categoryId: null, amount: -500 }] } as any);
    add(acct, "2026-12-02", -700, "Cafe");
    const args = { dates: "last-3-months", categoryId: food!.id, by: "month" };

    const r = ok("in_and_out", args, feature);
    expect(r).toMatchObject({ from: "2026-10-01", to: "2026-12-31", totals: { out: 2000, outText: "$20.00" }, interval: "month", transactions: 1 });
    expect(r.periods.map((p: any) => p.out)).toEqual([0, 2000, 0]);
    expect(r.moneyOut.categories).toEqual([{ id: food!.id, category: expect.stringContaining(food!.name), total: 2000, totalText: "$20.00" }]);
    expect(r.forUser).toEqual({ report: "in-and-out", settings: { dates: "last-3-months", categoryId: food!.id, by: "month" }, days: { from: "2026-10-01", to: "2026-12-31" }, visual: "over-time" });
    // The same numbers the report itself gives for those settings.
    expect(L.moneyReport(r.forUser.settings, { today: "2026-12-17" }).totals.out).toBe(r.totals.out);

    const outside = ok("in_and_out", args, { today: "2026-12-17" });
    expect(outside).not.toHaveProperty("forUser");
    expect(outside.totals).toEqual(r.totals);
  });

  it("draws bars when not asked by period, and means this month when no dates are given", () => {
    add(acct, "2026-12-02", -700, "Cafe");
    const r = ok("in_and_out", {}, feature);
    expect(r).toMatchObject({ from: "2026-12-01", to: "2026-12-31", accounts: "on-budget", totals: { out: 700 } });
    expect(r).not.toHaveProperty("periods");
    expect(r.forUser).toEqual({ report: "in-and-out", settings: {}, days: { from: "2026-12-01", to: "2026-12-31" }, visual: "bars" });
  });

  it("lists only the category asked about and those under it, under its full name", () => {
    const child = cats().find((c) => c.parent_id)!;
    const parent = cats().find((c) => c.id === child.parent_id)!;
    add(acct, "2026-12-02", -700, "Cafe");
    const id = (L.pageTransactions({ search: "Cafe" } as any, {}).rows[0] as any).id;
    L.execute({ type: "categorize", id, version: 1, categoryId: child.id } as any);
    const r = ok("in_and_out", { categoryId: child.id }, feature);
    expect(r.moneyOut.categories).toEqual([{ id: child.id, category: `${parent.name} > ${child.name}`, total: 700, totalText: "$7.00" }]);
  });

  it("lists an income category under money in, with no tile", () => {
    const rta = L.listCategories().find((c) => c.role === "ready_to_assign")!;
    const salary = (L.execute({ type: "createCategory", name: "Salary", parentId: rta.id } as Command).result as any).id as string;
    add(acct, "2026-12-02", 500000, "Employer");
    const id = (L.pageTransactions({ search: "Employer" } as any, {}).rows[0] as any).id;
    L.execute({ type: "categorize", id, version: 1, categoryId: salary } as any);
    L.execute({ type: "approve", id, version: 2 } as any);
    expect(ok("list_categories").find((c: any) => c.id === salary)).toMatchObject({ isIncome: true, isReadyToAssign: false });
    const r = ok("in_and_out", { categoryId: salary }, feature);
    expect(r.totals).toMatchObject({ in: 500000, out: 0 });
    expect(JSON.stringify(r.moneyIn)).toContain("Salary");
    expect(r).not.toHaveProperty("forUser");
  });

  it("draws no tile for Ready to Assign, whose money is all in", () => {
    const income = L.listCategories().find((c) => c.role === "ready_to_assign")!;
    add(acct, "2026-12-02", 500000, "Employer");
    const id = (L.pageTransactions({ search: "Employer" } as any, {}).rows[0] as any).id;
    L.execute({ type: "categorize", id, version: 1, categoryId: income.id } as any);
    const r = ok("in_and_out", { categoryId: income.id }, feature);
    expect(r.totals).toMatchObject({ in: 500000, out: 0 });
    expect(r).not.toHaveProperty("forUser");
  });

  it("keeps what is under a group, on both sides, with no tile when the group holds Ready to Assign", () => {
    const income = L.listCategories().find((c) => c.role === "ready_to_assign")!;
    const group = (L.execute({ type: "createCategory", name: "Money" } as any).result as any).id as string;
    L.execute({ type: "moveCategory", id: income.id, version: income.version, parentId: group } as any);
    add(acct, "2026-12-02", 500000, "Employer");
    const id = (L.pageTransactions({ search: "Employer" } as any, {}).rows[0] as any).id;
    L.execute({ type: "categorize", id, version: 1, categoryId: income.id } as any);
    const r = ok("in_and_out", { categoryId: group }, feature);
    expect(r.totals.in).toBe(500000);
    expect(r.moneyIn.categories).toEqual([{ id: income.id, category: `Money > ${income.name}`, total: 500000, totalText: "$5,000.00" }]);
    expect(r).not.toHaveProperty("forUser");
  });

  it("says so rather than answer about other accounts or categories", () => {
    for (const args of [{ accountIds: [acct, "nope"] }, { categoryId: "nope" }, { dateTo: "2026-12-01" }, { dateFrom: "soon" }])
      expect(callTool("in_and_out", args, ctx()).ok, JSON.stringify(args)).toBe(false);
    expect(ok("in_and_out", { accountIds: [other] }).totals.out).toBe(0);
  });
});

describe("caller checks", () => {
  it("never gives an in-app feature list_households, and logs outside calls", () => {
    expect(toolsFor({ kind: "feature", feature: "ask" }).map((t) => t.name)).not.toContain("list_households");
    expect(callTool("list_households", {}, ctx({ caller: { kind: "feature", feature: "ask" } })).ok).toBe(false);
    expect(callTool("list_households", {}, ctx()).ok).toBe(true);
    const seen: ToolLogEntry[] = [];
    ok("list_categories", {}, { caller: { kind: "mcp", client: "claude" }, log: (e: ToolLogEntry) => seen.push(e) });
    ok("list_categories", {}, { caller: { kind: "feature", feature: "ask" }, log: (e: ToolLogEntry) => seen.push(e) });
    expect(seen).toMatchObject([{ client: "claude", tool: "list_categories", dataClasses: ["categories", "dates"], ok: true }]);
  });

  it("every tool declares known data classes", () => {
    for (const t of TOOLS) expect(Array.isArray(t.dataClasses), t.name).toBe(true);
    // Its answer can carry payee names, memos and dates.
    expect(TOOLS.find((t) => t.name === "list_suggestions")!.dataClasses).toEqual(expect.arrayContaining(["payees", "memos", "dates"]));
  });
});

describe("what_changed", () => {
  const at = { today: "2026-12-17" };

  it("gives the change with its reasons, by payee", () => {
    add(acct, "2026-11-03", -1000, "Corner Cafe");
    add(acct, "2026-12-02", -1000, "Corner Cafe");
    add(acct, "2026-12-03", -1000, "Corner Cafe");
    const r = ok("what_changed", {}, at);
    expect(r).toMatchObject({ now: { from: "2026-12-01", to: "2026-12-17" }, against: "before", comparedWith: { ranges: 1, from: "2026-11-01", to: "2026-11-17" }, moneyOut: { now: 2000, before: 1000, change: 1000, changeText: "$10.00" } });
    expect(r.categories).toEqual([expect.objectContaining({ category: "Uncategorized", change: 1000, payees: [expect.objectContaining({ payee: "Corner Cafe", timesNow: 2, timesBefore: 1, reasons: [{ reason: "more often", amount: 1000, amountText: "$10.00" }] })] })]);
    expect(r.notApproved).toBeUndefined();
  });

  it("lists the largest changes and adds up the rest, so the sums hold", () => {
    add(acct, "2026-11-01", -100, "Start");
    for (let i = 1; i <= 8; i++) add(acct, "2026-12-02", -100 * i, `Payee ${i}`);
    const c = ok("what_changed", {}, at).categories[0];
    expect(c.payees.map((p: any) => p.payee)).toEqual(["Payee 8", "Payee 7", "Payee 6", "Payee 5", "Payee 4"]);
    expect(c.otherPayees).toMatchObject({ count: 4 });
    expect(c.payees.reduce((sum: number, p: any) => sum + p.change, c.otherPayees.change)).toBe(c.change);
  });

  it("says when there is nothing to compare with, and refuses what it can't answer", () => {
    add(acct, "2026-12-02", -700, "Cafe");
    expect(ok("what_changed", { against: "last-year" }, at)).toMatchObject({ comparedWith: null, moneyOut: { now: 700 }, categories: [] });
    for (const args of [{ against: "sometime" }, { againstFrom: "2026-01-01" }, { accountIds: ["nope"] }, { dateTo: "2026-12-01" }]) {
      expect(callTool("what_changed", args, ctx(at)).ok, JSON.stringify(args)).toBe(false);
    }
  });

  it("gives gmoney a tile of the two ranges, and an outside client numbers only", () => {
    add(acct, "2026-11-03", -1000, "Corner Cafe");
    add(acct, "2026-12-02", -2000, "Corner Cafe");
    const feature = { ...at, caller: { kind: "feature", feature: "ask" } };
    expect(ok("what_changed", {}, feature).forUser).toEqual({ report: "what-changed", settings: {}, days: { from: "2026-12-01", to: "2026-12-17" }, earlier: { from: "2026-11-01", to: "2026-11-17" }, asked: "2026-12-17", visual: "changes" });
    expect(ok("what_changed", { against: "average-3" }, feature).forUser).not.toHaveProperty("earlier");
    // With only one month of history the average is of one period, and still isn't given as days.
    add(acct, "2026-11-01", -100, "Corner Cafe");
    expect(ok("what_changed", { against: "average-3" }, feature).comparedWith.ranges).toBe(1);
    expect(ok("what_changed", { against: "average-3" }, feature).forUser).not.toHaveProperty("earlier");
    expect(ok("what_changed", {}, at)).not.toHaveProperty("forUser");
  });
});
