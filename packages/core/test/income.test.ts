/** Income categories: Ready to Assign and everything under it (design/categories.md). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ledger, openDb, q, summarize, type CategoryNode, type Command, type MoveEnd, type ReportSettings } from "../src/index.ts";

let L: Ledger;
let clock: number;
let chk: string;

const DAY = "2026-12-10";
const DATES: ReportSettings = { dates: { from: "2026-12-01", to: "2026-12-31" } };

const run = (cmd: Command) => {
  vi.setSystemTime((clock += 1000));
  return L.execute(cmd, "user");
};
const find = (name: string) => L.listCategories().find((c) => c.name === name) as CategoryNode;
const rta = () => L.listCategories().find((c) => c.role === "ready_to_assign") as CategoryNode;
const cat = (name: string, parentId: string | null = null) => (run({ type: "createCategory", parentId, name }).result as CategoryNode).id;
const add = (amount: number, categoryId: string | null) =>
  (run({ type: "addTransaction", accountId: chk, date: DAY, amount, payee: "Employer", categoryId }).result as { id: string }).id;
const moveTo = (name: string, parentId: string | null) => run({ type: "moveCategory", id: find(name).id, version: find(name).version, parentId, index: 0 });
const view = () => L.budgetView({ today: DAY });
const td = () => view().toDistribute.amount;
const line = (categoryId: string) => view().lines.find((l) => l.categoryId === categoryId);
const env = (categoryId: string): MoveEnd => ({ categoryId });
const give = (categoryId: string, amount: number) => run({ type: "moveMoney", from: null, to: env(categoryId), amount, date: DAY, lastMoveId: view().lastMoveId });
const goal = (categoryId: string) => run({ type: "setGoal", categoryId, version: (q.get(L.db, "SELECT version FROM category_budgets WHERE category_id = ?", categoryId)?.version as number) ?? 0, goal: { kind: "every", amount: 9000, n: 1, unit: "month" }, auto: false, date: DAY });
const report = (settings: ReportSettings = DATES) => L.moneyReport(settings, { today: DAY });
const inLines = () => report().in.categories.map((c) => [c.name, c.total, c.own?.total]);
const snapshot = () => ({ td: td(), lines: view().lines.map((l) => [l.name, l.available]), goals: q.all(L.db, "SELECT category_id, goal_kind FROM category_budgets ORDER BY category_id") });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((clock = Date.parse(`${DAY}T12:00:00.000Z`)));
  L = new Ledger(openDb(":memory:"));
  chk = (run({ type: "createAccount", name: "Checking", accountType: "checking" }).result as { id: string }).id;
});
afterEach(() => vi.useRealTimers());

describe("income categories", () => {
  it("counts what is under Ready to Assign as money in, pay taken back included", () => {
    const salary = cat("Salary", rta().id);
    expect(find("Salary")).toMatchObject({ income: true, role: null });
    expect(find("Income").income).toBe(false);
    add(200000, salary);
    add(-10000, salary);
    add(5000, rta().id);
    expect(report().totals).toMatchObject({ in: 195000, out: 0 });
    expect(summarize(L.db, { dateFrom: "2026-12-01", dateTo: "2026-12-31" }).totals).toMatchObject({ inflow: 195000, outflow: 0 });
    expect(inLines()).toEqual([["Ready to Assign", 195000, 5000], ["Salary", 190000, undefined]]);
    expect(report().in.categories[0]!.parentId).toBe(null);
    expect(report().out.categories).toEqual([]);
    const own = report({ ...DATES, categoryId: salary });
    expect(own.totals.in).toBe(190000);
    for (const categoryIds of [[salary], [rta().id]]) {
      const listed = L.listTransactions({ counted: "in", categoryIds });
      expect(listed.reduce((n, t) => n + t.amount, 0)).toBe(categoryIds[0] === salary ? 190000 : 195000);
    }
    expect(L.listTransactions({ counted: "out" })).toEqual([]);
  });

  it("goes to To distribute, and is never an envelope", () => {
    const salary = cat("Salary", rta().id);
    add(200000, salary);
    add(-10000, salary);
    expect(td()).toBe(190000);
    expect(view().lines.map((l) => l.name)).not.toContain("Salary");
    expect(() => give(salary, 100)).toThrow(/Unknown envelope/);
    expect(() => goal(salary)).toThrow(/not found/);
    expect(() => run({ type: "setEnvelopeLevel", categoryId: salary, version: 0, split: true })).toThrow(/not found/);
  });

  it.each([[4000, 0], [-3000, 0]])("an envelope moved into income gives back only money left in it (%i)", (left) => {
    const side = cat("Side work");
    const other = cat("Other envelope");
    add(100000, rta().id);
    give(side, 10000);
    give(other, 500);
    add(left - 10000, side);
    goal(side);
    const before = snapshot();
    const events = q.get(L.db, "SELECT COUNT(*) AS n FROM events WHERE entity IN ('transactions', 'splits', 'rules')")!.n;
    const { actionId } = moveTo("Side work", rta().id);
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM events WHERE entity IN ('transactions', 'splits', 'rules')")!.n).toBe(events);
    expect(td()).toBe(before.td + Math.max(0, left));
    expect(line(side)).toBeUndefined();
    expect(line(other)!.available).toBe(500);
    expect(q.all(L.db, "SELECT 1 FROM category_budgets WHERE category_id = ?", side)).toEqual([]);
    const after = snapshot();
    const undone = run({ type: "undoAction", actionId }).actionId;
    expect(snapshot()).toEqual(before);
    run({ type: "undoAction", actionId: undone });
    expect(snapshot()).toEqual(after);
  });

  it("leaves To distribute and other envelopes alone when a part of an envelope becomes income, or income stops being it", () => {
    const food = cat("Food envelope");
    const part = cat("Part", food);
    const other = cat("Other envelope");
    const salary = cat("Salary", rta().id);
    add(100000, salary);
    give(food, 10000);
    give(other, 500);
    add(-2000, part);
    const at = () => [td(), line(food)!.available, line(other)!.available];
    const before = at();
    moveTo("Part", rta().id);
    // What the part spent now counts as money in taken back, and neither envelopes nor To distribute change.
    expect(at()).toEqual([before[0], before[1], before[2]]);
    moveTo("Salary", null);
    expect(at()).toEqual([before[0], before[1], before[2]]);
    expect(line(salary)).toMatchObject({ inUse: false });
    moveTo("Salary", food);
    expect(at()).toEqual([before[0], before[1], before[2]]);
  });

  it("can be created, renamed, hidden, merged away and undone", () => {
    const salary = cat("Salary", rta().id);
    cat("Bonus", salary);
    expect(find("Bonus").income).toBe(true);
    const t = add(1000, salary);
    run({ type: "setCategoryHidden", id: salary, version: find("Salary").version, hidden: true });
    expect(report().totals.in).toBe(1000);
    expect(() => run({ type: "setCategoryHidden", id: find("Income").id, version: find("Income").version, hidden: true })).toThrow(/needed for starting/);
    const { actionId } = run({ type: "deleteCategory", id: salary, version: find("Salary").version, mergeInto: rta().id });
    expect(L.listTransactions({}).find((x) => x.id === t)!.category_id).toBe(rta().id);
    expect(report().totals.in).toBe(1000);
    run({ type: "undoAction", actionId });
    expect(find("Salary").income).toBe(true);
  });

  it("adds nothing under Ready to Assign from a template", () => {
    moveTo(rta().name, null);
    const everyday = find("Everyday");
    run({ type: "deleteCategory", id: everyday.id, version: everyday.version });
    run({ type: "renameCategory", id: rta().id, version: rta().version, name: "Everyday" });
    run({ type: "applyCategoryScheme", schemeId: "everyday-detail", mode: "add" });
    run({ type: "applyCategoryScheme", schemeId: "needs-wants-savings", mode: "add" });
    expect(L.listCategories().filter((c) => c.income).map((c) => c.id)).toEqual([rta().id]);
  });
});
