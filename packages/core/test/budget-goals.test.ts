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

/** A checking account, a started budget and one category. */
function setUp(balance = 100000) {
  const chk = account("Everyday Checking", "checking", balance);
  const food = cat("Test Food");
  run({ type: "startBudget", date: day });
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

  it("runs only while the budget does, and owes nothing after starting again", () => {
    const { chk, food } = setUp(0);
    setGoal(food, every(1000, 7), true);
    fill();
    run({ type: "stopBudget" });
    expect(fill()).toMatchObject({ filled: 0, actionId: null });
    goTo(addDays(day, 20));
    run({ type: "startBudget", date: day });
    expect(goalRow(food)).toMatchObject({ auto_owed: 0, auto_next_on: day, used_from: day });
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
  it("puts the envelope in use, and a change of amount keeps when it was set", () => {
    const { food } = setUp();
    setGoal(food, every(1000, 1, "month"));
    expect(goalRow(food)).toMatchObject({ used_from: day, goal_since: day });
    goTo(addDays(day, 3));
    setGoal(food, every(2000, 1, "month"));
    expect(goalRow(food).goal_since).toBe("2026-12-01");
    setGoal(food, byDate(5000, 2));
    expect(goalRow(food).goal_since).toBe(day);
    setGoal(food, null);
    expect(goalRow(food)).toMatchObject({ goal_kind: null, auto: 0, used_from: "2026-12-01" });
  });

  it("refuses a past month, a stale version and filling without a goal", () => {
    const { food } = setUp();
    expect(() => setGoal(food, { kind: "by_date", amount: 100, month: "2026-11-01", after: "hide" })).toThrow(/later/);
    expect(() => run({ type: "setGoal", categoryId: food, goal: every(1, 1), auto: false, date: day, version: 7 })).toThrow();
    expect(() => setGoal(food, null, true)).toThrow(/goal/);
  });

  it("keeps what first put the envelope in use from being undone under another's goal", () => {
    const { food } = setUp();
    // A category that is already kept about, so what follows changes it and doesn't add it.
    move(food, 100);
    run({ type: "stopBudget" });
    run({ type: "startBudget", date: day });
    const { actionId } = move(food, 1000);
    takeOut(food, 1000);
    setGoal(food, every(1000, 7));
    expect(() => undo(actionId)).toThrow(/goal/);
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
    expect(of(rent)).toMatchObject({ amount: 50000, reason: "bill" });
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
});
