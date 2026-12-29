import { describe, expect, it } from "vitest";
import { Ledger, openDb, type Command } from "@gmoney/core";
import { callTool, type ToolContext } from "../src/index.ts";

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

function setUp() {
  const L = new Ledger(openDb(":memory:"));
  const run = (cmd: Command) => L.execute(cmd, "user").result as any;
  const account = (name: string, accountType: string, startingBalance?: number) =>
    run({ type: "createAccount", name, accountType, ...(startingBalance ? { startingBalance, startingDate: today } : {}) } as Command).id as string;
  const checking = account("Everyday Checking", "checking", 100000);
  const card = account("Summit Card 123456789", "credit");
  const food = run({ type: "createCategory", parentId: null, name: "Test Food" }).id as string;
  const add = (accountId: string, amount: number) => run({ type: "addTransaction", accountId, date: today, amount, payee: "Corner Shop", categoryId: food } as Command);
  const allocate = (allocated: number) =>
    run({ type: "setAllocated", to: { categoryId: food }, windowFrom: `${today.slice(0, 7)}-01`, allocated, date: today, lastMoveId: L.budgetView({ today }).lastMoveId } as Command);
  const budget = (args: Record<string, unknown> = {}) => {
    const ctx: ToolContext = { ledger: L, today, households: { list: () => [], current: () => "home" } };
    const r = callTool("get_budget", args, ctx);
    if (!r.ok) throw new Error(r.error);
    return r.value as any;
  };
  return { L, checking, card, food, add, allocate, budget };
}

describe("get_budget", () => {
  it("has one number and no envelopes until money is allocated", () => {
    const s = setUp();
    s.add(s.checking, -1000);
    const b = s.budget();
    expect(b).toMatchObject({ budgeting: false, available: { amount: 99000, amountText: "$990.00" } });
    expect(b).not.toHaveProperty("lines");
  });

  it("gives each envelope and card as the Budget screen has them", () => {
    const s = setUp();
    s.allocate(5000);
    s.add(s.checking, -8000);
    s.add(s.card, -2000);
    const view = s.L.budgetView({ today });
    const b = s.budget();
    expect(b.budgeting).toBe(true);
    expect(b.toDistribute.amount).toBe(view.toDistribute.amount);
    // Given money today, so today's card purchase is set aside in full rather than becoming debt.
    const line = b.lines.find((l: any) => l.categoryId === s.food);
    expect(line).toMatchObject({ category: "Test Food", budgeted: true, allocated: 5000, spent: 10000, available: -5000, availableText: "-$50.00" });
    expect(b.belowZero).toEqual([{ name: "Test Food", isCard: false, short: 5000, shortText: "$50.00" }]);
    expect(b.cards).toEqual([expect.objectContaining({ name: "Summit Card ••••", balanceOwed: 2000, available: 2000, debt: 0 })]);
    expect(JSON.stringify(b)).not.toContain("123456789");
  });

  it("says when the period is earlier, and refuses a bad date", () => {
    const s = setUp();
    s.allocate(5000);
    const past = s.budget({ dateFrom: "2020-01-01", dateTo: "2020-01-31" });
    expect(past.period).toEqual({ from: "2020-01-01", to: "2020-01-31" });
    expect(() => s.budget({ dateFrom: "yesterday" })).toThrow(/date/i);
    expect(() => s.budget({ dateFrom: "2026-02-01", dateTo: "2026-01-01" })).toThrow(/after it ends/);
  });

  it("names a goal's month, a group's own line and money on the way", () => {
    const s = setUp();
    s.allocate(5000);
    const run = (cmd: Command) => s.L.execute(cmd, "user").result as any;
    const version = (categoryId: string) => s.L.budgetView({ today }).lines.find((l) => l.categoryId === categoryId)?.version ?? 0;
    run({ type: "setGoal", categoryId: s.food, goal: { kind: "by_date", amount: 150000, month: "2099-06-01", after: "hide" }, auto: false, date: today, version: version(s.food) } as Command);
    expect(s.budget().lines.find((l: any) => l.categoryId === s.food).goal.text).toBe("$1,500.00 by the end of 2099-06");

    const home = run({ type: "createCategory", parentId: null, name: "Test Home" } as Command).id as string;
    run({ type: "createCategory", parentId: home, name: "Test Rent" } as Command);
    run({ type: "setEnvelopeLevel", categoryId: home, split: true, date: today, version: version(home) } as Command);
    run({ type: "addTransaction", accountId: s.checking, date: today, amount: -700, payee: "Corner Shop", categoryId: home } as Command);
    expect(s.budget().lines.filter((l: any) => l.categoryId === home).map((l: any) => [l.category, l.spent])).toEqual([
      ["Test Home", 700],
      ["Test Home, other", 700],
    ]);
  });

  it("says when a line counts from later than the period asked about", () => {
    const s = setUp();
    s.allocate(5000);
    const line = s.budget({ dateFrom: "2020-01-01" }).lines.find((l: any) => l.categoryId === s.food);
    expect(line.countsFrom > "2020-01-01").toBe(true);
    const run = (cmd: Command) => s.L.execute(cmd, "user").result as any;
    const version = (categoryId: string) => s.L.budgetView({ today }).lines.find((l) => l.categoryId === categoryId)?.version ?? 0;
    const home = run({ type: "createCategory", parentId: null, name: "Test Home" } as Command).id as string;
    const rent = run({ type: "createCategory", parentId: home, name: "Test Rent" } as Command).id as string;
    run({ type: "setEnvelopeLevel", categoryId: home, split: true, date: today, version: version(home) } as Command);
    run({ type: "setAllocated", to: { categoryId: rent }, windowFrom: `${today.slice(0, 7)}-01`, allocated: 100, date: today, lastMoveId: s.L.budgetView({ today }).lastMoveId } as Command);
    const lines = s.budget({ dateFrom: "2020-01-01" }).lines;
    expect(lines.find((l: any) => l.categoryId === home).countsFrom).toBe(lines.find((l: any) => l.categoryId === rent).countsFrom);
    expect(lines.find((l: any) => l.categoryId === rent).countsFrom).toBeDefined();
  });

  it("says which account a payment on the way left or arrived in", () => {
    const s = setUp();
    s.allocate(5000);
    s.L.importBatch({ source: "test:bank", accounts: [{ accountId: s.checking, transactions: [{ externalId: "p1", date: today, amount: -3000, description: "SUMMIT CARD AUTOPAY", pending: false }] }] });
    expect(s.budget().onTheWay).toEqual([{ account: "Everyday Checking", otherCard: null, date: today, amount: -3000, amountText: "-$30.00" }]);
  });

  it("passes on that an envelope is ahead of usual, with the screen's figures", () => {
    const s = setUp();
    const month = (back: number) => new Date(Date.UTC(now.getFullYear(), now.getMonth() - back, 1)).toISOString().slice(0, 8);
    const past = (date: string) => s.L.execute({ type: "addTransaction", accountId: s.checking, date, amount: -1000, payee: "Corner Shop", categoryId: s.food } as Command, "user");
    for (let back = 1; back <= 6; back++) for (let i = 0; i < 3; i++) past(`${month(back)}01`);
    s.allocate(50000);
    const line = () => s.budget().lines.find((l: any) => l.categoryId === s.food);
    expect(line()).not.toHaveProperty("aheadOfUsual");
    s.add(s.checking, -9000);
    const { ahead } = s.L.budgetView({ today }).lines.find((l) => l.categoryId === s.food)!;
    expect(line().aheadOfUsual).toMatchObject({ headingFor: ahead!.heading, usualMonth: ahead!.against });
    const version = s.L.budgetView({ today }).lines.find((l) => l.categoryId === s.food)!.version;
    s.L.execute({ type: "setGoal", categoryId: s.food, goal: { kind: "every", amount: 4000, n: 1, unit: "month" }, auto: false, date: today, version } as Command, "user");
    expect(line().aheadOfUsual).toMatchObject({ goal: 4000, goalText: "$40.00" });
  });
});
