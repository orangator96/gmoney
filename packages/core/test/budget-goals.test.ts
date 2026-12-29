import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ledger, openDb, q, type Command, type Goal } from "../src/index.ts";
import { addMonths } from "../src/budget-goals.ts";
import { addDays, monthStart } from "../src/report-dates.ts";

let L: Ledger;
let clock: number;
let day: string;

const tick = () => vi.setSystemTime((clock += 1000));
const goTo = (date: string) => {
  day = date;
  vi.setSystemTime((clock = Date.parse(`${date}T12:00:00.000Z`)));
};
const run = (cmd: Command) => {
  tick();
  return L.execute(cmd);
};
const result = (cmd: Command) => run(cmd).result as any;
const undo = (actionId: string) => run({ type: "undoAction", actionId }).actionId;
const fill = () => {
  tick();
  return L.runBudgetFill(day);
};

const account = (name: string, accountType = "checking", startingBalance = 0) =>
  result({ type: "createAccount", name, accountType, ...(startingBalance ? { startingBalance, startingDate: addDays(day, -1) } : {}) } as Command).id as string;
const cat = (name: string, parentId: string | null = null) => result({ type: "createCategory", parentId, name }).id as string;
const add = (accountId: string, amount: number, categoryId: string | null = null, date = day, payee = "Corner Shop") =>
  result({ type: "addTransaction", accountId, date, amount, categoryId, payee }).id as string;
const view = () => L.budgetView({ today: day });
const td = () => view().toDistribute.amount;
const line = (categoryId: string) => view().lines.find((l) => l.categoryId === categoryId && l.kind === "envelope")!;
const left = (categoryId: string) => line(categoryId).available;
const version = (categoryId: string) => (q.get(L.db, "SELECT version FROM category_budgets WHERE category_id = ?", categoryId)?.version as number) ?? 0;
const setGoal = (categoryId: string, goal: Goal | null, auto = false) => run({ type: "setGoal", categoryId, goal, auto, date: day, version: version(categoryId) });
const move = (categoryId: string, amount: number) => run({ type: "moveMoney", from: null, to: { categoryId }, amount, date: day, lastMoveId: view().lastMoveId });
const takeOut = (categoryId: string, amount: number) => run({ type: "moveMoney", from: { categoryId }, to: null, amount, date: day, lastMoveId: view().lastMoveId });
const every = (amount: number, n: number, unit: "day" | "week" | "month" = "day"): Goal => ({ kind: "every", amount, n, unit });
const perPayday = (amount: number): Goal => ({ kind: "every", amount, n: null, unit: "payday" });
const byDate = (amount: number, monthsOn: number, after: "hide" | "again" = "hide"): Goal => ({ kind: "by_date", amount, month: monthStart(day, monthsOn), after });
const goalRow = (categoryId: string) => q.get(L.db, "SELECT * FROM category_budgets WHERE category_id = ?", categoryId)!;
const autoMoves = () => q.get(L.db, "SELECT COUNT(*) AS n FROM envelope_moves WHERE kind = 'auto'")!.n as number;

/** A checking account and one category. gmoney writes the start itself. */
function setUp(balance = 100000) {
  const chk = account("Everyday Checking", "checking", balance);
  const food = cat("Test Food");
  return { chk, food };
}

/** Pay from one employer every two weeks, the last one `ago` days back. */
function salary(chk: string, ago = 1, payee = "Acme Works", amount = 100000) {
  for (let i = 3; i >= 0; i--) add(chk, amount, null, addDays(day, -ago - i * 14), payee);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  goTo("2026-12-01");
  L = new Ledger(openDb(":memory:"));
});
afterEach(() => vi.useRealTimers());

describe("filling automatically", () => {
  it("fills every so many days, once a day however often it runs, and once after days off", () => {
    const { food } = setUp();
    setGoal(food, every(1000, 7), true);
    expect(fill().filled).toBe(1);
    expect(fill().filled).toBe(0);
    expect(left(food)).toBe(1000);
    expect(view().toDistribute.filled).toEqual({ date: day, amount: 1000, count: 1, name: "Test Food" });
    goTo(addDays(day, 6));
    expect(fill().filled).toBe(0);
    goTo(addDays(day, 30));
    expect(fill().filled).toBe(1);
    expect(left(food)).toBe(2000);
    // The rhythm stays on the day it was switched on.
    expect(goalRow(food).auto_next_on).toBe("2027-01-12");
  });

  it("gives what there is, keeps the rest of the latest fill and pays it when money comes", () => {
    const { chk, food } = setUp(600);
    setGoal(food, every(1000, 7), true);
    fill();
    expect(left(food)).toBe(600);
    expect(td()).toBe(0);
    expect(goalRow(food).auto_owed).toBe(400);
    goTo(addDays(day, 1));
    expect(fill().filled).toBe(0);
    add(chk, 5000);
    fill();
    expect(left(food)).toBe(1000);
    expect(goalRow(food).auto_owed).toBe(0);
  });

  it("never piles missing fills up", () => {
    const { chk, food } = setUp(0);
    setGoal(food, every(1000, 7), true);
    expect(fill()).toMatchObject({ filled: 0, actionId: null });
    for (let i = 0; i < 3; i++) {
      goTo(addDays(day, 7));
      fill();
    }
    add(chk, 100000);
    fill();
    expect(left(food)).toBe(1000);
  });

  it("goes down the list and never takes more than To distribute has", () => {
    const { food } = setUp(1500);
    const fun = cat("Test Fun");
    setGoal(food, every(1000, 7), true);
    setGoal(fun, every(1000, 7), true);
    fill();
    expect([left(food), left(fun), td()]).toEqual([1000, 500, 0]);
  });

  it("takes the money back on undo, doesn't fill that day again and owes nothing", () => {
    const { food } = setUp(600);
    setGoal(food, every(1000, 7), true);
    const { actionId } = fill();
    undo(actionId!);
    expect([left(food), td()]).toEqual([0, 600]);
    expect(fill()).toMatchObject({ filled: 0, actionId: null });
  });

  it("refuses a redo once the money went elsewhere", () => {
    const { food } = setUp(1000);
    const fun = cat("Test Fun");
    // Something was allocated before, so the fill isn't what first started budgeting.
    move(cat("Test Other"), 0 + 1);
    takeOut(q.get(L.db, "SELECT category_id FROM category_budgets")!.category_id as string, 1);
    setGoal(food, every(1000, 7), true);
    const redo = undo(fill().actionId!);
    move(fun, 1000);
    expect(() => undo(redo)).toThrow(/isn't there/);
  });

  it("fills once for a paycheck that posts a day later or arrives again", () => {
    const { chk, food } = setUp();
    salary(chk, 14);
    setGoal(food, perPayday(1000), true);
    expect(fill().filled).toBe(0);
    add(chk, 100000, null, day, "Acme Works");
    expect(fill().filled).toBe(1);
    goTo(addDays(day, 1));
    add(chk, 100000, null, day, "Acme Works");
    fill();
    expect(left(food)).toBe(1000);
  });

  it("goes on after a new employer takes over", () => {
    const { chk, food } = setUp();
    salary(chk, 14);
    setGoal(food, perPayday(1000), true);
    goTo(addDays(day, 70));
    salary(chk, 0, "Northwind Co");
    fill();
    expect(left(food)).toBe(1000);
  });

  it("stops with the budget, and owes nothing when switched on again", () => {
    const { chk, food } = setUp(1000);
    setGoal(food, every(1000, 7), true);
    fill();
    run({ type: "stopBudget" });
    expect(fill()).toMatchObject({ filled: 0, actionId: null });
    goTo(addDays(day, 20));
    expect(goalRow(food)).toMatchObject({ goal_kind: "every", auto: 0 });
    setGoal(food, every(1000, 7), true);
    expect(goalRow(food)).toMatchObject({ auto: 1, auto_owed: 0, auto_next_on: day, used_from: null });
    add(chk, 100000);
    fill();
    expect(left(food)).toBe(1000);
  });

  it("leaves a hidden envelope alone", () => {
    const { food } = setUp();
    setGoal(food, every(1000, 7), true);
    const version = L.listCategories().find((c) => c.id === food)!.version;
    run({ type: "setCategoryHidden", id: food, version, hidden: true });
    expect(goalRow(food).auto).toBe(0);
    expect(fill().filled).toBe(0);
  });
});

describe("a goal with a date", () => {
  it("puts in what's missing over the months left when no payday is known, on the first", () => {
    const { food } = setUp();
    setGoal(food, byDate(30000, 2), true);
    goTo("2027-01-01");
    fill();
    expect(left(food)).toBe(15000);
    goTo("2027-02-01");
    fill();
    expect(left(food)).toBe(30000);
    goTo("2027-02-20");
    expect(fill().filled).toBe(0);
  });

  it("is hidden once spent, and what is left goes back", () => {
    const { chk, food } = setUp();
    setGoal(food, byDate(30000, 3));
    move(food, 30000);
    add(chk, -28000, food);
    const before = td();
    const done = fill();
    expect(done.spent).toEqual([food]);
    expect(L.listCategories().find((c) => c.id === food)!.visible).toBe(false);
    expect(td()).toBe(before + 2000);
    undo(done.actionId!);
    expect(left(food)).toBe(2000);
    // Handled once, also after the undo.
    expect(fill().spent).toEqual([]);
  });

  it("moves on a year when it saves again, once, and next year's bill counts again", () => {
    const { chk, food } = setUp();
    const goal = byDate(30000, 1, "again");
    setGoal(food, goal);
    add(chk, -30000, food);
    expect(fill().spent).toEqual([food]);
    goTo(addDays(day, 1));
    expect(fill().spent).toEqual([]);
    goTo(addDays(day, 1));
    expect(fill().spent).toEqual([]);
    const next = addMonths((goal as { month: string }).month, 12);
    expect(goalRow(food).goal_month).toBe(next);
    goTo(addDays(next, 40));
    add(chk, -30000, food);
    expect(fill().spent).toEqual([food]);
  });

  it("counts a small early purchase that empties it in its month, not money moved out", () => {
    const { chk, food } = setUp();
    setGoal(food, byDate(30000, 0));
    move(food, 1000);
    takeOut(food, 1000);
    expect(fill().spent).toEqual([]);
    add(chk, -500, food);
    expect(fill().spent).toEqual([food]);
  });

  it("is removed from \"other\" once spent, and leaves what is under it alone", () => {
    const { chk, food } = setUp();
    const out = cat("Test Out", food);
    run({ type: "setEnvelopeLevel", categoryId: food, split: true, version: version(food) });
    setGoal(food, byDate(10000, 2));
    move(food, 10000);
    move(out, 500);
    add(chk, -9500, food);
    expect(fill().spent).toEqual([food]);
    expect(goalRow(food).goal_kind).toBeNull();
    expect([left(food), left(out)]).toEqual([0, 500]);
  });
});

describe("setting a goal", () => {
  it("doesn't put the envelope in use, and a change of amount keeps when it was set", () => {
    const { food } = setUp();
    setGoal(food, every(1000, 1, "month"));
    expect(goalRow(food)).toMatchObject({ used_from: null, goal_since: day });
    expect(line(food).inUse).toBe(false);
    goTo(addDays(day, 3));
    setGoal(food, every(2000, 1, "month"));
    expect(goalRow(food).goal_since).toBe("2026-12-01");
    setGoal(food, byDate(5000, 2));
    expect(goalRow(food).goal_since).toBe(day);
    setGoal(food, null);
    expect(goalRow(food)).toMatchObject({ goal_kind: null, auto: 0 });
  });

  it("refuses a past month, a stale version and filling without a goal", () => {
    const { food } = setUp();
    expect(() => setGoal(food, { kind: "by_date", amount: 100, month: "2026-11-01", after: "hide" })).toThrow(/later/);
    expect(() => run({ type: "setGoal", categoryId: food, goal: every(1, 1), auto: false, date: day, version: 7 })).toThrow();
    expect(() => setGoal(food, null, true)).toThrow(/goal/);
  });
});

describe("the suggested split", () => {
  const suggest = (until?: string) => L.suggestSplit({ today: day, until });
  const of = (categoryId: string) => suggest().items.find((i) => i.categoryId === categoryId);

  it("suggests nothing without history or money, and looks 30 days ahead without a payday", () => {
    setUp(0);
    expect(suggest()).toMatchObject({ until: "2026-12-31", nextPayday: null, items: [], cards: [], left: 0 });
  });

  it("puts bills due first, then everyday spending, then goals, until the money runs out", () => {
    const { chk, food } = setUp(0);
    const rent = cat("Test Rent");
    const gift = cat("Test Gift");
    const trip = cat("Test Trip");
    salary(chk, 4);
    for (let m = 1; m <= 6; m++) {
      add(chk, -50000, rent, addMonths("2026-12-05", -m), "Landlord");
      for (let i = 0; i < 4; i++) add(chk, -3040, food, addMonths(`2026-12-0${i + 2}`, -m), "Grocer");
    }
    setGoal(gift, every(2000, 1, "month"));
    setGoal(trip, byDate(60000, 2));
    add(chk, 70000 - td(), null, day, "Refund");
    const s = suggest();
    expect(s.until).toBe("2026-12-11");
    expect(s.nextPayday).toBe("2026-12-11");
    expect(s.items.map((i) => [i.categoryId, i.reason])).toEqual([[food, "everyday"], [rent, "bill"], [gift, "goal"], [trip, "goal_date"]].filter(([id]) => s.items.some((i) => i.categoryId === id)));
    expect(of(rent)).toMatchObject({ amount: 50000, reason: "bill", due: "2026-12-06" });
    expect(s.items.every((i) => i.amount % 500 === 0 || s.left === 0)).toBe(true);
    expect(s.items.reduce((n, i) => n + i.amount, 0) + s.left).toBe(s.toDistribute);
  });

  it("leaves out goals that fill themselves, and lists card debt with no amount", () => {
    const { food } = setUp();
    const visa = account("Test Card", "credit", -4000);
    setGoal(food, every(1000, 7), true);
    expect(suggest()).toMatchObject({ items: [], cards: [{ accountId: visa, name: "Test Card", notCovered: 4000 }] });
  });

  it("splits a goal over the paydays left, someone paid once a year included", () => {
    const { chk, food } = setUp();
    for (const year of [2023, 2024, 2025, 2026]) add(chk, 100000, null, `${year}-11-15`, "Yearly Co");
    setGoal(food, byDate(30000, 2));
    // A year between paychecks is no rhythm gmoney reads, so months stand in.
    expect(suggest().nextPayday).toBeNull();
    expect(of(food)).toMatchObject({ amount: 10000, reason: "goal_date" });
  });

  it("puts the negative ones first, with all they are missing, out of nothing", () => {
    const { chk, food } = setUp();
    const visa = account("Test Card", "credit");
    setGoal(food, every(2000, 1, "month"));
    move(food, 1000);
    goTo(addDays(day, 1));
    add(chk, -4000, food);
    add(visa, 500);
    add(chk, -700, null);
    const s = suggest();
    expect(s.items[0]).toMatchObject({ categoryId: food, amount: 5000, missing: 3000, reason: "negative" });
    expect(s.items.reduce((n, i) => n + i.amount - i.missing, 0) + s.left).toBe(s.toDistribute);
  });
});

describe("what a line says about its goal", () => {
  it("shows what to put in, when it fills next and nothing on a line without one", () => {
    const { food } = setUp();
    const fun = cat("Test Fun");
    setGoal(food, byDate(30000, 2), true);
    expect(line(food).goal).toMatchObject({ auto: true, each: 10000, per: "month", next: day, short: 0, overdue: false });
    expect(line(fun).goal).toBeNull();
    expect(L.envelopeDetail(food, { today: day }).line.goal).toMatchObject({ each: 10000 });
    goTo("2027-03-01");
    expect(line(food).goal).toMatchObject({ each: 0, overdue: true });
  });

  it("says what the last fill was short by, until it is undone or a later one finds the money", () => {
    const { chk, food } = setUp(4000);
    setGoal(food, byDate(30000, 2), true);
    const { actionId } = fill();
    expect(line(food).goal).toMatchObject({ short: 6000, next: "2027-01-01" });
    add(chk, 100000);
    // A goal by a date isn't paid the missing part later: its next amounts rise.
    expect(fill().filled).toBe(0);
    undo(actionId!);
    expect(line(food).goal!.short).toBe(0);
    setGoal(food, byDate(30000, 2), false);
    expect(line(food).goal).toMatchObject({ auto: false, next: null });
  });

  it("uses the next payday once there is one", () => {
    const { chk, food } = setUp();
    salary(chk, 4);
    setGoal(food, byDate(30000, 1), true);
    expect(line(food).goal).toMatchObject({ per: "paycheck", next: "2026-12-11" });
  });

  it("doesn't fill again for a payday it saw while the goal was reached", () => {
    const { chk, food } = setUp();
    salary(chk, 14);
    setGoal(food, byDate(3000, 3), true);
    move(food, 3000);
    add(chk, 100000, null, day, "Acme Works");
    expect(fill().filled).toBe(0);
    takeOut(food, 3000);
    expect(fill().filled).toBe(0);
  });

  it("refuses to undo the fill that put an envelope in use while a later one stands", () => {
    const { food } = setUp();
    setGoal(food, every(1000, 7), true);
    const first = fill().actionId!;
    goTo(addDays(day, 7));
    const second = fill().actionId!;
    expect(() => undo(first)).toThrow(/since/);
    undo(second);
    undo(first);
    expect(left(food)).toBe(0);
  });
});

describe("filling never gives out more than there is, or twice", () => {
  it("counts a refund that comes with putting a category in use", () => {
    const { chk, food } = setUp(10000);
    add(chk, 50000, food);
    setGoal(food, every(100000, 7), true);
    fill();
    expect([left(food), td()]).toEqual([60000, 0]);
  });

  it("leaves no trace when a refund alone takes more than there is", () => {
    const { chk, food } = setUp(10000);
    const other = cat("Test Other");
    add(chk, 17000, food);
    move(other, 12000);
    setGoal(food, every(1000, 7), true);
    expect(fill()).toMatchObject({ filled: 0, actionId: null });
    expect(goalRow(food).used_from).toBeNull();
    expect(td()).toBe(15000);
  });

  it("covers a negative envelope once, however often it runs, and redoes it", () => {
    const { chk, food } = setUp(100000);
    const fun = cat("Test Fun");
    move(food, 100);
    add(chk, -40100, food);
    add(chk, -49900);
    expect(td()).toBe(10000);
    setGoal(food, every(10000, 7), true);
    setGoal(fun, every(10000, 7), true);
    const { actionId } = fill();
    for (let i = 0; i < 3; i++) expect(fill().filled).toBe(0);
    expect([left(food), left(fun), td()]).toEqual([-30000, 10000, 0]);
    undo(undo(actionId!));
    expect([left(food), left(fun), td()]).toEqual([-30000, 10000, 0]);
  });

  it("fills over what an unused category already spent in one run", () => {
    const { chk, food } = setUp(41000);
    add(chk, -40000, food);
    setGoal(food, every(10000, 7), true);
    expect(fill().filled).toBe(1);
    for (let i = 0; i < 3; i++) expect(fill().filled).toBe(0);
    expect([left(food), td()]).toEqual([-30000, 1000]);
  });

  it("doesn't fill a day again after filling is switched off and on or its rhythm changes", () => {
    const { food } = setUp();
    setGoal(food, every(1000, 7), true);
    fill();
    setGoal(food, every(1000, 7), false);
    setGoal(food, every(1000, 7), true);
    fill();
    setGoal(food, every(1000, 14), true);
    fill();
    expect([left(food), autoMoves()]).toEqual([1000, 1]);
    expect(goalRow(food).auto_next_on).toBe(addDays(day, 14));
  });

  it("fills once for a paycheck that arrived twice before the run", () => {
    const { chk, food } = setUp();
    salary(chk, 14);
    setGoal(food, perPayday(1000), true);
    goTo(addDays(day, 1));
    add(chk, 100000, null, addDays(day, -1), "Acme Works");
    add(chk, 100000, null, day, "Acme Works");
    expect(fill().filled).toBe(1);
    expect(fill().filled).toBe(0);
  });

  it("has nothing to undo when a spent goal's category was already hidden", () => {
    const { chk, food } = setUp();
    setGoal(food, byDate(1000, 1));
    add(chk, -1000, food);
    const version = L.listCategories().find((c) => c.id === food)!.version;
    run({ type: "setCategoryHidden", id: food, version, hidden: true });
    expect(fill()).toMatchObject({ actionId: null, spent: [food] });
  });

  it("spends a goal in a later month once money moved out leaves a purchase to empty it", () => {
    const { chk, food } = setUp();
    setGoal(food, byDate(30000, 0));
    move(food, 20000);
    goTo(addDays(day, 40));
    takeOut(food, 19000);
    expect(fill().spent).toEqual([]);
    add(chk, -1000, food);
    expect(fill().spent).toEqual([food]);
  });
});

describe("the suggested split, on categories not in use", () => {
  const suggest = () => L.suggestSplit({ today: day });

  it("adds what was already spent this month, which takes nothing, and counts a bill once with its goal", () => {
    const { chk } = setUp(1000000);
    const rent = cat("Test Rent");
    goTo("2026-12-28");
    for (let m = 1; m <= 6; m++) add(chk, -50000, rent, addMonths("2026-12-05", -m), "Landlord");
    add(chk, -50000, rent, "2026-12-05", "Landlord");
    const item = suggest().items.find((i) => i.categoryId === rent)!;
    expect(item).toMatchObject({ amount: 100000, missing: 50000, reason: "bill" });
    move(rent, item.amount);
    expect(left(rent)).toBe(50000);
    takeOut(rent, 50000);
    setGoal(rent, every(50000, 1, "month"));
    expect(suggest().items.find((i) => i.categoryId === rent)).toMatchObject({ amount: 50000 });
  });
});

describe("money that came in since the last Distribute", () => {
  const came = () => view().toDistribute.came;
  const distribute = (categoryId: string, amount: number) => run({ type: "distribute", amounts: [{ to: { categoryId }, amount }], date: day, lastMoveId: view().lastMoveId });

  it("adds up what To distribute got and names the newest, leaving out envelopes in use and transfers between bank accounts", () => {
    const { chk, food } = setUp();
    add(chk, 300000, null, addDays(day, -5), "Acme Works");
    add(chk, 2000, null, addDays(day, -2), "Side Gig");
    const salaryCategory = cat("Test Salary");
    add(chk, 5000, salaryCategory, addDays(day, -3), "Acme Works");
    move(food, 100);
    add(chk, 500, food, day, "Refund Desk");
    const savings = account("Test Savings", "savings", 50000);
    const id = add(savings, -700, null, day, "Transfer");
    add(chk, 700, null, day, "Transfer");
    run({ type: "markTransfer", id, version: q.get(L.db, "SELECT version FROM transactions WHERE id = ?", id)!.version as number, accountId: chk });
    expect(came()).toEqual({ date: addDays(day, -2), payee: "Side Gig", amount: 307000, count: 3 });
  });

  it("starts over after a Distribute, and an undone one doesn't count", () => {
    const { chk, food } = setUp();
    add(chk, 300000, null, day, "Acme Works");
    const action = distribute(food, 1000).actionId;
    expect(came()).toBeNull();
    undo(action);
    expect(came()?.amount).toBe(300000);
  });

  it("leaves out money older than 35 days, however late it arrives, as old history imported later does", () => {
    const { chk, food } = setUp();
    move(food, 100);
    goTo(addDays(day, 60));
    distribute(food, 100);
    add(chk, 900000, null, addDays(day, -40), "Acme Works");
    expect(came()).toBeNull();
    add(chk, 1000, null, addDays(day, -34), "Acme Works");
    expect(came()?.amount).toBe(1000);
  });

  it("says what came in even when more than To distribute has", () => {
    const { chk, food } = setUp(0);
    add(chk, 100000, null, day, "Acme Works");
    move(food, 150000);
    expect(came()?.amount).toBe(100000);
    expect(td() - came()!.amount).toBe(-150000);
  });

  it("counts a transfer from a tracking-only account, and none from a card", () => {
    const { chk } = setUp();
    const link = (from: string, amount: number) => {
      const out = add(from, -amount, null, day, "Transfer");
      add(chk, amount, null, day, "Transfer");
      run({ type: "markTransfer", id: out, version: q.get(L.db, "SELECT version FROM transactions WHERE id = ?", out)!.version as number, accountId: chk });
    };
    link(account("Test Card", "credit"), 20000);
    expect(came()).toBeNull();
    link(account("Test Brokerage", "investment", 90000), 30000);
    expect(came()?.amount).toBe(30000);
  });

  it("counts a row not approved yet, not a starting balance, and takes the one added last on a day", () => {
    const { chk, food } = setUp();
    account("Test Second", "checking", 40000);
    expect(came()).toBeNull();
    const id = add(chk, 1000, food, day, "First");
    L.db.exec(`UPDATE transactions SET approved = 0 WHERE id = '${id}'`);
    move(food, 100);
    add(chk, 2000, null, day, "Second");
    expect(came()).toEqual({ date: day, payee: "Second", amount: 3000, count: 2 });
  });
});
