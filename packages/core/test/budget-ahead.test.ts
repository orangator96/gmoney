import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ledger, openDb, type Command } from "../src/index.ts";

let L: Ledger;
let clock: number;
let day: string;

const goTo = (date: string) => {
  day = date;
  vi.setSystemTime((clock = Date.parse(`${date}T12:00:00.000Z`)));
};
const run = (cmd: Command) => {
  vi.setSystemTime((clock += 1000));
  return L.execute(cmd, "user").result as any;
};
const account = (name: string, accountType = "checking") => run({ type: "createAccount", name, accountType, startingBalance: accountType === "credit" ? 0 : 1_000_000, startingDate: day } as Command).id as string;
const cat = (name: string) => run({ type: "createCategory", parentId: null, name }).id as string;
const add = (accountId: string, amount: number, categoryId: string, date = day, payee = "Corner Shop") => run({ type: "addTransaction", accountId, date, amount, payee, categoryId });
const view = (window: { from?: string; to?: string } = {}) => L.budgetView({ today: day, ...window });
const line = (categoryId: string, window?: { from?: string; to?: string }) => view(window).lines.find((l) => l.categoryId === categoryId)!;
const allocate = (categoryId: string, allocated: number) =>
  run({ type: "setAllocated", to: { categoryId }, windowFrom: `${day.slice(0, 7)}-01`, allocated, date: day, lastMoveId: view().lastMoveId } as Command);
const goal = (categoryId: string, amount: number, n: number, unit: string) =>
  run({ type: "setGoal", categoryId, goal: { kind: "every", amount, n, unit }, auto: false, date: day, version: line(categoryId).version } as Command);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  goTo("2026-12-01");
  L = new Ledger(openDb(":memory:"));
});
afterEach(() => vi.useRealTimers());

/** $30 a month in three purchases, $20 of it by the 12th, for the months before December; then the 12th of December. */
function setUp(months = 6, put = 20000, times = 1) {
  const checking = account("Everyday Checking");
  const food = cat("Test Food");
  for (let m = 12 - months; m < 12; m++) for (const d of ["05", "10", "25"]) for (let i = 0; i < times; i++) add(checking, -1000, food, `2026-${String(m).padStart(2, "0")}-${d}`);
  goTo("2026-12-12");
  allocate(food, put);
  return { checking, food };
}

describe("ahead of usual", () => {
  it("says so when more was spent by this day than in any past month and it heads over a usual month", () => {
    const s = setUp();
    add(s.checking, -2500, s.food);
    expect(line(s.food).ahead).toEqual({ heading: 3500, against: 3000, goal: false });
  });

  it("is quiet at what a past month had by this day, and within 5% of usual", () => {
    const s = setUp();
    add(s.checking, -2000, s.food);
    expect(line(s.food).ahead).toBeNull();
    add(s.checking, -150, s.food); // Heading for $31.50, 5% over and no more.
    expect(line(s.food).ahead).toBeNull();
    add(s.checking, -1, s.food);
    expect(line(s.food).ahead).toMatchObject({ heading: 3151 });
  });

  it("needs three full months after the one the history starts in", () => {
    const short = setUp(3, 20000, 2);
    add(short.checking, -5000, short.food);
    expect(line(short.food).ahead).toBeNull();
    goTo("2026-12-01");
    L = new Ledger(openDb(":memory:"));
    // The row's "usual", over all 6 months, would be less than this one.
    const s = setUp(4, 20000, 2);
    add(s.checking, -5000, s.food);
    expect(line(s.food).ahead).toEqual({ heading: 7000, against: 6000, goal: false });
  });

  it("compares with a goal of an amount every so often as a month's worth", () => {
    const s = setUp();
    add(s.checking, -2500, s.food);
    goal(s.food, 4000, 1, "month");
    expect(line(s.food).ahead).toBeNull();
    goal(s.food, 700, 1, "week");
    expect(line(s.food).ahead).toEqual({ heading: 3500, against: 3040, goal: true });
    // A paycheck says nothing about a month, so the usual one stands in.
    goal(s.food, 100000, 1, "payday");
    expect(line(s.food).ahead).toEqual({ heading: 3500, against: 3000, goal: false });
  });

  it("gives way to a negative envelope and to a card overage", () => {
    const s = setUp(6, 1000);
    add(s.checking, -2500, s.food);
    expect(line(s.food)).toMatchObject({ ahead: null, available: -1500 });
    goTo("2026-12-13");
    const card = account("Summit Card", "credit");
    goTo("2026-12-14");
    allocate(s.food, 1000);
    add(card, -2000, s.food);
    expect(line(s.food).onDebt).toBeGreaterThan(0);
    expect(line(s.food).ahead).toBeNull();
  });

  it("is only about now, and only for what is bought often", () => {
    const s = setUp();
    add(s.checking, -2500, s.food);
    expect(line(s.food, { from: "2026-11-01", to: "2026-11-30" }).ahead).toBeNull();
    const rent = cat("Test Rent");
    for (const m of ["06", "07", "08", "09", "10", "11"]) add(s.checking, -100000, rent, `2026-${m}-25`);
    allocate(rent, 200000);
    add(s.checking, -150000, rent);
    expect(line(rent).ahead).toBeNull();
  });

  it("compares whole months on a month's last day", () => {
    const s = setUp();
    goTo("2027-02-28");
    for (const d of ["2026-12-05", "2026-12-10", "2026-12-25", "2027-01-05", "2027-01-10", "2027-01-31"]) add(s.checking, -1000, s.food, d);
    allocate(s.food, 100000);
    add(s.checking, -3000, s.food);
    // January's purchase on the 31st is part of what January had spent.
    expect(line(s.food).ahead).toBeNull();
    add(s.checking, -500, s.food);
    expect(line(s.food).ahead).toMatchObject({ heading: 3500 });
  });

  describe("bills in an everyday envelope", () => {
    const PAST = ["06", "07", "08", "09", "10", "11"];
    /** Three $10 purchases at a shop in each past month, the bills given, and the day of December to look from. */
    function billed(today: string, bills: [string, number][]) {
      const s = setUp(6, 100000);
      for (const m of PAST) for (const [d, amount] of bills) add(s.checking, -amount, s.food, `2026-${m}-${d}`, "Water Co");
      goTo(today);
      const pay = (amount: number) => add(s.checking, -amount, s.food, day, "Water Co");
      return { ...s, pay };
    }

    it("doesn't expect a bill again that came early", () => {
      const s = billed("2026-12-01", [["03", 10000]]);
      s.pay(10000);
      // Past months had nothing by the 1st, so only the bill's own money makes it stand out.
      expect(line(s.food).ahead).toBeNull();
    });

    it("still expects the second of two bills when the first is early, and neither when both are", () => {
      const s = billed("2026-12-01", [["03", 10000], ["20", 10000]]);
      s.pay(10000);
      add(s.checking, -4000, s.food);
      // $140 spent, then the second bill and the shop's $30: the $10 bought on the 5th, 10th and 25th.
      expect(line(s.food).ahead).toMatchObject({ heading: 27000, against: 23000 });
      s.pay(10000);
      expect(line(s.food).ahead).toMatchObject({ heading: 27000, against: 23000 });
    });

    it("leaves a bill out at its old price", () => {
      const s = billed("2026-12-01", [["03", 10000]]);
      s.pay(13000);
      // $130 and the shop's usual $30 against $130 usually: over by the price step, without a second bill on top.
      expect(line(s.food).ahead).toMatchObject({ heading: 16000, against: 13000 });
    });

    it("leaves a shop bought from often as it is", () => {
      const s = setUp();
      add(s.checking, -2500, s.food);
      expect(line(s.food).ahead).toMatchObject({ heading: 3500 });
    });
  });
});
