import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "../src/migrate.ts";
import { MIGRATIONS } from "../src/migrations.ts";
import { ConflictError, Ledger, openDb, proposer, q, type CategoryChange, type Command, type MoveEnd } from "../src/index.ts";
import { openDbRaw } from "../src/db.ts";

let L: Ledger;
let clock: number;
let day: string;

const goTo = (date: string) => {
  day = date;
  vi.setSystemTime((clock = Date.parse(`${date}T12:00:00.000Z`)));
};
const later = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const nextDay = () => goTo(later(day, 1));
const run = (cmd: Command) => {
  vi.setSystemTime((clock += 1000));
  return L.execute(cmd, "user");
};
const account = (name: string, accountType = "checking", startingBalance = 0) =>
  (run({ type: "createAccount", name, accountType, ...(startingBalance ? { startingBalance, startingDate: day } : {}) } as Command).result as any).id as string;
const cat = (name: string, parentId: string | null = null) => (run({ type: "createCategory", parentId, name }).result as any).id as string;
const rta = () => q.get(L.db, "SELECT id FROM categories WHERE role = 'ready_to_assign'")!.id as string;
const add = (accountId: string, amount: number, categoryId: string | null = null, date = day) =>
  (run({ type: "addTransaction", accountId, date, amount, payee: "Corner Shop", categoryId }).result as any).id as string;
const env = (categoryId: string): MoveEnd => ({ categoryId });
const card = (accountId: string): MoveEnd => ({ accountId });
const view = () => L.budgetView({ today: day });
const last = () => view().lastMoveId;
const move = (from: MoveEnd, to: MoveEnd, amount: number) => run({ type: "moveMoney", from, to, amount, date: day, lastMoveId: last() });
const allocate = (to: MoveEnd, allocated: number) => run({ type: "setAllocated", to, windowFrom: `${day.slice(0, 7)}-01`, allocated, date: day, lastMoveId: last() });
const undo = (actionId: string) => run({ type: "undoAction", actionId }).actionId;
const td = () => view().toDistribute.amount;
const line = (categoryId: string) => view().lines.find((l) => l.categoryId === categoryId && l.kind === "envelope")!;
const cardLine = (accountId: string) => view().cards.find((c) => c.accountId === accountId)!;
const transfer = (from: string, to: string, amount: number, date = day) => {
  const out = add(from, -amount, null, date);
  const into = add(to, amount, null, date);
  run({ type: "linkTransfer", id: into, otherId: out });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  goTo("2026-12-01");
  L = new Ledger(openDb(":memory:"));
});
afterEach(() => vi.useRealTimers());

describe("a first amount after spending that month", () => {
  it.each(["card", "bank"])("gives the same result on the day of the %s purchase and the day after", (by) => {
    for (const [amount, available, out] of [[50000, 9000, 9000], [30000, -11000, 0]] as const) {
      for (const wait of [false, true]) {
        goTo("2026-12-01");
        L = new Ledger(openDb(":memory:"));
        const chk = account("Everyday Checking", "checking", 100000);
        const visa = account("Summit Card", "credit");
        const food = cat("Test Food");
        nextDay();
        add(by === "card" ? visa : chk, -41000, food);
        expect(line(food)).toMatchObject({ inUse: false, available: -41000 });
        const before = td();
        if (wait) nextDay();
        move(null, env(food), amount);
        expect([line(food).available, before - td()]).toEqual([available, out]);
        expect(view().cardDebt).toBe(0);
        expect(cardLine(visa).setAside).toBe(by === "card" ? 41000 : 0);
      }
    }
  });

  it("starts over with each month while nothing is put in", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const food = cat("Test Food");
    add(chk, -4000, food);
    goTo("2027-01-05");
    expect(line(food)).toMatchObject({ available: 0, spent: 0 });
    add(chk, -500, food);
    expect(line(food)).toMatchObject({ available: -500, spent: 500 });
    expect(view().negative).toEqual([]);
  });
});

describe("cards", () => {
  /** A card and an envelope with money in it, on a day when purchases past it become debt. */
  function setUp(put = 10000, owed = 0) {
    const chk = account("Everyday Checking", "checking", 100000);
    const visa = account("Summit Card", "credit", -owed);
    const food = cat("Test Food");
    const fun = cat("Test Fun");
    move(null, env(food), put);
    nextDay();
    return { chk, visa, food, fun };
  }
  const state = (s: { visa: string; food: string }) => [line(s.food).available, cardLine(s.visa).available, cardLine(s.visa).setAside, cardLine(s.visa).balance, view().cardDebt];

  it("a refund after the purchase was paid lowers what the card has, and then the next purchase", () => {
    const s = setUp();
    add(s.visa, -6000, s.food);
    transfer(s.chk, s.visa, 6000);
    nextDay();
    add(s.visa, 6000, s.food);
    // Already paid to the bank: the card is in credit and the category doesn't get it.
    expect(state(s)).toEqual([4000, 0, 0, -6000, 0]);
    expect(line(s.food)).toMatchObject({ toCard: 6000 });
    nextDay();
    add(s.visa, -1000, s.food);
    expect(state(s)).toEqual([3000, 0, 0, -5000, 0]);
    expect(td()).toBe(94000 - 3000);
  });

  it("a refund on a card with old debt and nothing set aside lowers the debt", () => {
    const s = setUp(10000, 8000);
    add(s.visa, 3000, s.food);
    expect(state(s)).toEqual([10000, 0, 0, 5000, 5000]);
  });

  it("takes a purchase after paying ahead out of the credit", () => {
    const s = setUp();
    move(null, env(s.fun), 1000);
    transfer(s.chk, s.visa, 2000);
    expect(state(s)).toEqual([10000, -2000, 0, -2000, 0]);
    nextDay();
    add(s.visa, -500, s.food);
    expect(state(s)).toEqual([9500, -1500, 0, -1500, 0]);
    nextDay();
    add(s.visa, -2500, s.food);
    expect(state(s)).toEqual([7000, 1000, 1000, 1000, 0]);
  });

  it("nets a purchase and its refund on one day", () => {
    const s = setUp(100);
    add(s.visa, -5000, s.food);
    add(s.visa, 5000, s.food);
    expect(state(s)).toEqual([100, 0, 0, 0, 0]);
    expect(line(s.food)).toMatchObject({ onDebt: 0, debtCards: [] });
  });

  it("lowers debt first with a refund, and gives the rest back to the category", () => {
    const s = setUp(4000);
    add(s.visa, -6000, s.food);
    expect(state(s)).toEqual([0, 4000, 4000, 6000, 2000]);
    nextDay();
    add(s.visa, 3000, s.food);
    expect(state(s)).toEqual([1000, 3000, 3000, 3000, 0]);
    expect(line(s.food)).toMatchObject({ onDebt: 0 });
  });

  it("forgets debt that was paid off, so a later refund comes back to the category", () => {
    const s = setUp(4000);
    add(s.visa, -6000, s.food);
    move(null, card(s.visa), 2000);
    nextDay();
    // Put in on the day after: the note stays, and the debt is covered.
    expect(line(s.food)).toMatchObject({ available: 0, onDebt: 2000 });
    transfer(s.chk, s.visa, 6000);
    nextDay();
    add(s.visa, -1000, s.fun);
    add(s.visa, 3000, s.food);
    expect(line(s.food).toCard).toBe(3000);
    expect(cardLine(s.visa).setAside).toBe(0);
  });

  it("never leaves money set aside for a card that owes less, with a refund and a payment on one day", () => {
    const s = setUp();
    add(s.visa, -6000, s.food);
    nextDay();
    add(s.visa, 6000, s.food);
    transfer(s.chk, s.visa, 6000);
    // The payment came out of what was set aside, so the refund is the card's.
    expect(state(s)).toEqual([4000, 0, 0, -6000, 0]);
  });

  it("gives money back that is put in the same day as the purchase, taking the debt and the note with it", () => {
    const s = setUp(1000);
    add(s.visa, -3000, s.food);
    expect(view().cardDebt).toBe(2000);
    move(null, env(s.food), 2000);
    expect(state(s)).toEqual([0, 3000, 3000, 3000, 0]);
    expect(line(s.food).onDebt).toBe(0);
  });

  it("takes money back off a card as debt, and a card can't get more than it can use", () => {
    const s = setUp(10000);
    add(s.visa, -6000, s.food);
    move(card(s.visa), null, 1000);
    expect(state(s)).toEqual([4000, 5000, 5000, 6000, 1000]);
    expect(() => move(null, card(s.visa), 1001)).toThrow(/more than the card owes/);
    allocate(card(s.visa), 6000);
    expect(view().cardDebt).toBe(0);
  });
});

describe("typing what was allocated", () => {
  it("moves the difference, also below zero in To distribute, and takes no more back than there is", () => {
    const chk = account("Everyday Checking", "checking", 1000);
    const food = cat("Test Food");
    allocate(env(food), 1500);
    expect([line(food).allocated, line(food).available, td()]).toEqual([1500, 1500, -500]);
    add(chk, -900, food);
    expect(() => allocate(env(food), 800)).toThrow(/doesn't have/);
    allocate(env(food), 900);
    expect([line(food).allocated, line(food).available, td()]).toEqual([900, 0, 100]);
    expect(() => run({ type: "setAllocated", to: env(food), windowFrom: "2026-12-01", allocated: 1, date: day, lastMoveId: null })).toThrow(ConflictError);
  });

  it("covers a negative category from To distribute without moving it", () => {
    const chk = account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    move(null, env(food), 1000);
    add(chk, -3000, food);
    const before = td();
    move(null, env(food), 2000);
    expect([line(food).available, td()]).toEqual([0, before]);
  });
});

describe("rows above the envelopes", () => {
  function setUp() {
    const chk = account("Everyday Checking", "checking", 100000);
    const home = cat("Test Home");
    const kitchen = cat("Test Kitchen", home);
    const other = cat("Test Other");
    run({ type: "setEnvelopeLevel", categoryId: home, split: true, version: 0 });
    const a = add(chk, -1000, home);
    const b = add(chk, -2000, home);
    const c = add(chk, -700, kitchen);
    run({ type: "split", id: c, version: L.getTransaction(c)!.version, splits: [{ categoryId: home, amount: -300 }, { categoryId: kitchen, amount: -400 }] });
    return { chk, home, kitchen, other, a, b, c };
  }
  const rows = (...ids: string[]) => ids.map((id) => ({ id, version: L.getTransaction(id)!.version }));
  const settle = (s: { home: string }, extra: Record<string, unknown>) => run({ type: "settleRows", fromCategoryId: s.home, date: day, lastMoveId: last(), ...extra } as Command);

  it("lists them on the other line until it is given money", () => {
    const s = setUp();
    expect([...line(s.home).aboveEnvelopes].sort()).toEqual([s.a, s.b, s.c].sort());
    expect(line(s.home)).toMatchObject({ other: true, inUse: false, available: -3300 });
    move(null, env(s.home), 3300);
    expect(line(s.home)).toMatchObject({ inUse: true, available: 0, aboveEnvelopes: [] });
  });

  it("lists them in the line's details with their versions, a split as what is on the group", () => {
    const s = setUp();
    const detail = L.envelopeDetail(s.home, { today: day });
    expect(Object.fromEntries(detail.above.map((r) => [r.transactionId, [r.amount, r.version]]))).toEqual({
      [s.a]: [-1000, L.getTransaction(s.a)!.version],
      [s.b]: [-2000, L.getTransaction(s.b)!.version],
      [s.c]: [-300, L.getTransaction(s.c)!.version],
    });
    move(null, env(s.home), 3300);
    expect(L.envelopeDetail(s.home, { today: day }).above).toEqual([]);
  });

  it("lists every flagged row in a period that starts after some of them", () => {
    const s = setUp();
    const later = new Date(Date.parse(`${day}T12:00:00Z`) + 9 * 86_400_000).toISOString().slice(0, 10);
    expect(later.slice(0, 7)).toBe(day.slice(0, 7));
    const d = add(s.chk, -500, s.home, later);
    const detail = L.envelopeDetail(s.home, { today: later, from: later, to: later });
    expect(detail.above.map((r) => r.transactionId).sort()).toEqual([s.a, s.b, s.c, d].sort());
    expect([...detail.line.aboveEnvelopes].sort()).toEqual([s.a, s.b, s.c, d].sort());
  });

  it("reassigns only the checked rows, a split part among them", () => {
    const s = setUp();
    settle(s, { rows: rows(s.b, s.c), categoryId: s.kitchen });
    expect(line(s.home).aboveEnvelopes).toEqual([s.a]);
    expect(line(s.kitchen).spent).toBe(2700);
  });

  it("makes a category, moves the rows and allocates, as one action", () => {
    const s = setUp();
    const before = td();
    const { actionId, result } = settle(s, { rows: rows(s.a, s.b), newCategory: { parentId: s.home, name: "Test Repairs" }, amount: 3000 });
    const made = (result as { categoryId: string }).categoryId;
    expect(line(made)).toMatchObject({ inUse: true, available: 0, spent: 3000 });
    expect(td()).toBe(before);
    undo(actionId);
    expect(L.listCategories().some((c) => c.id === made)).toBe(false);
    expect(line(s.home).available).toBe(-3300);
    expect(td()).toBe(before);
    expect(view().budgeting).toBe(false);
  });

  it("changes nothing for a row that has changed since, or that isn't on the group", () => {
    const s = setUp();
    const stale = rows(s.a);
    run({ type: "setMemo", id: s.a, version: stale[0]!.version, memo: "seen" });
    expect(() => settle(s, { rows: stale, categoryId: s.other })).toThrow(ConflictError);
    settle(s, { rows: rows(s.a), categoryId: s.other });
    expect(() => settle(s, { rows: rows(s.a), categoryId: s.kitchen })).toThrow(ConflictError);
  });
});

describe("random days of spending, refunds, payments and moves", () => {
  const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

  it.each([3, 11, 57, 123, 2024, 9001])("keeps the rules that don't depend on how it is worked out (seed %i)", (seed) => {
    const r = random(seed);
    const pick = <T>(list: T[]) => list[Math.floor(r() * list.length)]!;
    const chk = account("Everyday Checking", "checking", 500000);
    const cards = [account("Summit Card", "credit", -5000), account("Harbor Card", "credit")];
    const [used, unused, bills] = ["Food", "Fun", "Bills"].map((n) => cat(`Test ${n}`)) as [string, string, string];
    move(null, env(used), 20000);
    move(null, env(bills), 5000);
    const log: string[] = [];
    for (let i = 0; i < 60; i++) {
      if (r() < 0.5) nextDay();
      const amount = 100 * (1 + Math.floor(r() * 80));
      const on = pick(cards);
      const c = pick([used, unused, bills]);
      const kind = pick(["buy", "buy", "buy", "bank", "refund", "pay", "balance", "income", "put", "out", "cover"]);
      const before = td();
      log.push(`${day} ${kind} ${amount}`);
      try {
        if (kind === "buy") add(on, -amount, c);
        else if (kind === "bank") add(chk, -amount, c);
        else if (kind === "refund") add(on, amount, c);
        else if (kind === "pay") transfer(chk, on, amount);
        else if (kind === "balance") transfer(cards.find((x) => x !== on)!, on, amount);
        else if (kind === "income") add(chk, amount, rta());
        else if (kind === "put") move(null, pick([env(c), card(on)]), amount);
        else if (kind === "out") move(pick([env(c), card(on)]), null, amount);
        else {
          const red = view().negative.find((n) => n.categoryId);
          if (!red) continue;
          move(null, env(red.categoryId!), red.amount);
          expect(td(), log.join("\n")).toBe(before);
        }
      } catch (e) {
        if (!/doesn't have|more than the card owes/.test((e as Error).message)) throw e;
        continue;
      }
      const v = view();
      // Never set aside more than a card owes.
      for (const x of v.cards) expect(x.setAside, log.join("\n")).toBeLessThanOrEqual(Math.max(x.balance, 0));
      // To distribute is cash less what is there, counting a negative one as nothing, worked out from the lines.
      const cash = L.listAccounts().find((a) => a.id === chk)!.balance;
      const inEnvelopes = v.lines.filter((l) => l.kind === "envelope" && l.inUse).reduce((n, l) => n + Math.max(l.available!, 0), 0);
      expect(v.toDistribute.amount, log.join("\n")).toBe(cash - inEnvelopes - v.cards.reduce((n, x) => n + x.setAside, 0));
      // A card purchase after the day a category was given money never takes from To distribute.
      if (kind === "buy" && c !== unused && line(c).usedFrom !== null && q.get(L.db, "SELECT used_on FROM category_budgets WHERE category_id = ?", c)!.used_on! < day) {
        expect(v.toDistribute.amount, log.join("\n")).toBeGreaterThanOrEqual(before);
      }
      // Each line adds up.
      for (const l of v.lines) {
        if (l.kind !== "envelope" || l.had === null) continue;
        expect(l.had + l.putIn! + l.changed - (l.spent - l.earlier) + l.onDebt - l.toCard, `${l.name}\n${log.join("\n")}`).toBe(l.available);
      }
    }
  });
});

describe("migration 29", () => {
  it("brings a budget of the first version up: cover moves go, and what was allocated is kept", () => {
    const db = openDbRaw(":memory:");
    migrate(db, MIGRATIONS.filter((m) => m.version <= 28), { env: {}, channel: "release" });
    db.exec(`
INSERT INTO categories (id, name, created_at, updated_at) VALUES ('a', 'Test A', '', '');
INSERT INTO budget (id, style, start_date, started_at, created_at, updated_at) VALUES ('budget', 'envelopes', '2026-12-01', '2026-12-01T00:00:00.000Z', '', '');
INSERT INTO category_budgets (category_id, used_from, created_at, updated_at) VALUES ('a', '2026-12-01', '', '');
INSERT INTO envelope_moves (id, date, amount, to_category_id, kind, created_at) VALUES ('m', '2026-12-03', 100, 'a', 'move', '2026-12-03T00:00:00.000Z'), ('n', '2026-12-04', 50, 'a', 'cover', '2026-12-04T00:00:00.000Z');`);
    migrate(db, MIGRATIONS, { env: {}, channel: "release" });
    expect(db.prepare("SELECT id FROM envelope_moves").all()).toEqual([{ id: "m" }]);
    expect(db.prepare("SELECT style, budgeting_on FROM budget").all()).toEqual([{ style: "envelopes", budgeting_on: "2026-12-03" }]);
    expect(db.prepare("SELECT used_from, used_on FROM category_budgets").all()).toEqual([{ used_from: "2026-12-01", used_on: "2026-12-03" }]);
    db.close();
  });
});

describe("a card that paid another leaves the budget", () => {
  // The correcting move takes effect at the moment it is recorded, so a later transfer that day sees it.
  it("is corrected before a third card pays the one that paid, the same day", () => {
    account("Everyday Checking", "checking", 100000);
    const a = account("Test Card", "credit");
    const x = account("Summit Card", "credit", -5000);
    const h = account("Harbor Card", "credit", -5000);
    nextDay();
    transfer(a, x, 1000);
    run({ type: "updateAccount", id: x, version: L.getAccount(x)!.version as number, onBudget: false });
    const before = td();
    expect(cardLine(a).available).toBe(0);
    transfer(h, a, 1000);
    expect([cardLine(h).available, cardLine(a).available, td()]).toEqual([0, 0, before]);
  });
});

describe("a transfer between cards whose sides post days apart", () => {
  it.each(["paid side first", "paying side first"])("moves no money to To distribute, %s", (order) => {
    account("Everyday Checking", "checking", 100000);
    const x = account("Test Card", "credit");
    const y = account("Summit Card", "credit");
    const food = cat("Test Food");
    move(null, env(food), 20000);
    nextDay();
    add(x, -10000, food);
    const before = td();
    const [xDay, yDay] = order === "paid side first" ? [later(day, 1), later(day, 3)] : [later(day, 3), later(day, 1)];
    goTo(later(day, 4));
    const into = add(x, 10000, null, xDay);
    const out = add(y, -10000, null, yDay);
    run({ type: "linkTransfer", id: into, otherId: out });
    expect([td(), cardLine(x).setAside, cardLine(y).setAside, view().cardDebt]).toEqual([before, 0, 10000, 0]);
  });
});

describe("a category not in use, after card refunds", () => {
  function setUp() {
    const chk = account("Everyday Checking", "checking", 100000);
    const visa = account("Summit Card", "credit");
    const clothes = cat("Test Clothes");
    nextDay();
    return { chk, visa, clothes };
  }
  const coverIt = (clothes: string) => {
    move(null, env(clothes), -line(clothes).available!);
    expect(line(clothes).available).toBe(0);
    expect(view().negative).toEqual([]);
  };

  it("doesn't count as room what was refunded to a card already paid", () => {
    const s = setUp();
    add(s.visa, -10000, s.clothes);
    nextDay();
    transfer(s.chk, s.visa, 10000);
    nextDay();
    add(s.visa, 4000, s.clothes);
    expect(line(s.clothes)).toMatchObject({ inUse: false, available: -10000, toCard: 4000, spent: 6000 });
    coverIt(s.clothes);
  });

  it("is right for a refund before a purchase, on a card with nothing set aside", () => {
    const s = setUp();
    add(s.visa, 2000, s.clothes);
    nextDay();
    add(s.visa, -3000, s.clothes);
    expect(line(s.clothes).available).toBe(-3000);
    coverIt(s.clothes);
  });
});

it("leaves no card red for an uncategorized refund after it was paid", () => {
  const chk = account("Everyday Checking", "checking", 100000);
  const visa = account("Summit Card", "credit");
  const food = cat("Test Food");
  move(null, env(food), 10000);
  nextDay();
  add(visa, -5000, food);
  transfer(chk, visa, 5000);
  nextDay();
  add(visa, 5000);
  expect(cardLine(visa).available).toBe(0);
  expect(view().negative).toEqual([]);
});

it("leaves no card red after stopping, also one an earlier change had put right", () => {
  const chk = account("Everyday Checking", "checking", 100000);
  const visa = account("Summit Card", "credit");
  const food = cat("Test Food");
  const fun = cat("Test Fun");
  move(null, env(food), 10000);
  nextDay();
  add(visa, -5000, food);
  transfer(chk, visa, 5500);
  expect(cardLine(visa).available).toBe(-500);
  run({ type: "deleteCategory", id: food, version: L.listCategories().find((c) => c.id === food)!.version, mergeInto: fun });
  run({ type: "stopBudget" });
  expect(cardLine(visa).available).toBe(0);
  expect(view().negative).toEqual([]);
});

it("leaves no card red on stopping, when a change since had written what the card is over", () => {
  const chk = account("Everyday Checking", "checking", 100000);
  const visa = account("Summit Card", "credit");
  const food = cat("Test Food");
  const fun = cat("Test Fun");
  move(null, env(food), 1000);
  move(null, env(fun), 20000);
  nextDay();
  add(visa, -9000, food);
  nextDay();
  transfer(chk, visa, 8000);
  run({ type: "deleteCategory", id: fun, version: L.listCategories().find((c) => c.id === fun)!.version, mergeInto: food });
  expect(cardLine(visa).available).toBeLessThan(0);
  run({ type: "stopBudget" });
  expect(view().negative).toEqual([]);
});

it("counts the person's last evening of a month after a merge the server dated in the next one", () => {
  const chk = account("Everyday Checking", "checking", 100000);
  const food = cat("Test Food");
  const fun = cat("Test Fun");
  move(null, env(food), 1000);
  move(null, env(fun), 20000);
  goTo("2027-01-01");
  run({ type: "deleteCategory", id: fun, version: L.listCategories().find((c) => c.id === fun)!.version, mergeInto: food });
  day = "2026-12-31";
  add(chk, -3000, food);
  expect(line(food).available).toBe(18000);
});

describe("random days with categories becoming income and back", () => {
  const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const shown = () => ({
    td: td(),
    lines: view().lines.filter((l) => l.kind === "envelope").map((l) => ({ id: l.categoryId, available: l.available ?? 0, inUse: l.inUse })),
    cards: view().cards.map((c) => [c.available, c.setAside]),
  });
  /** Cards and the envelopes that stay don't change; what is left in one that becomes income goes back. */
  const expectOnlyTheMoveChanged = (before: ReturnType<typeof shown>, after: ReturnType<typeof shown>, wasIncome: boolean) => {
    expect(after.cards).toEqual(before.cards);
    const kept = new Map(after.lines.map((l) => [l.id, l]));
    const were = new Set(before.lines.map((l) => l.id));
    let released = 0;
    for (const l of before.lines) {
      // One not in use only shows what was spent in it, which a part that moved takes along.
      if (!l.inUse) continue;
      if (kept.has(l.id)) expect(kept.get(l.id)!.available).toBe(l.available);
      else released += Math.max(l.available, 0);
    }
    if (!wasIncome) expect(after.td).toBe(before.td + released);
    else {
      expect(after.td).toBe(before.td);
      for (const l of after.lines) if (!were.has(l.id)) expect(l.inUse).toBe(false);
    }
  };

  it.each([3, 11, 57, 123, 2024, 9001])("keeps To distribute adding up, and undo puts a move back (seed %i)", (seed) => {
    const r = random(seed);
    const pick = <T>(list: T[]) => list[Math.floor(r() * list.length)]!;
    const chk = account("Everyday Checking", "checking", 500000);
    const visa = account("Summit Card", "credit", -5000);
    const food = cat("Test Food");
    const part = cat("Test Part", food);
    const side = cat("Test Side");
    move(null, env(food), 20000);
    move(null, env(side), 5000);
    const log: string[] = [];
    for (let i = 0; i < 80; i++) {
      if (r() < 0.5) nextDay();
      const amount = 100 * (1 + Math.floor(r() * 80));
      const c = pick([food, part, side]);
      const kind = pick(["buy", "bank", "refund", "put", "become", "become"]);
      log.push(`${day} ${kind} ${amount} ${L.listCategories().find((x) => x.id === c)!.path.join(" › ")}`);
      try {
        if (kind === "buy") add(visa, -amount, c);
        else if (kind === "bank") add(chk, -amount, c);
        else if (kind === "refund") add(pick([chk, visa]), amount, c);
        else if (kind === "put") move(null, env(c), amount);
        else {
          const node = L.listCategories().find((x) => x.id === c)!;
          const home = c === part ? food : null;
          const to = node.income ? home : rta();
          // A part under an income category is income wherever it goes back to.
          if (to === node.parent_id) continue;
          const before = shown();
          const { actionId } = run({ type: "moveCategory", id: c, version: node.version, parentId: to, index: 0 });
          const after = shown();
          expectOnlyTheMoveChanged(before, after, node.income);
          const undone = undo(actionId);
          expect(shown(), log.join("\n")).toEqual(before);
          undo(undone);
          expect(shown(), log.join("\n")).toEqual(after);
        }
      } catch (e) {
        if (!/doesn't have|Unknown envelope|more than the card owes/.test((e as Error).message)) throw e;
        continue;
      }
      const v = view();
      const cash = L.listAccounts().find((a) => a.id === chk)!.balance;
      const inEnvelopes = v.lines.filter((l) => l.kind === "envelope" && l.inUse).reduce((n, l) => n + Math.max(l.available!, 0), 0);
      expect(v.toDistribute.amount, log.join("\n")).toBe(cash - inEnvelopes - v.cards.reduce((n, x) => n + x.setAside, 0));
    }
  });
});

describe("category changes an assistant suggested", () => {
  const build = () => {
    goTo("2026-12-01");
    L = new Ledger(openDb(":memory:"));
    const chk = account("Everyday Checking", "checking", 500000);
    const visa = account("Summit Card", "credit");
    const bills = cat("Test Bills");
    const home = cat("Test Home");
    const ids: Record<string, string> = {
      bills,
      home,
      water: cat("Test Water", bills),
      power: cat("Test Power", bills),
      garden: cat("Test Garden", home),
      food: cat("Test Food"),
      fun: cat("Test Fun"),
      travel: cat("Test Travel"),
    };
    for (const id of [bills, home]) run({ type: "setEnvelopeLevel", categoryId: id, split: true, version: 0 } as Command);
    for (const [i, name] of ["water", "power", "garden", "food", "fun"].entries()) move(null, env(ids[name]!), 10000 * (i + 1));
    for (const name of ["power", "fun"]) {
      const version = q.get(L.db, "SELECT version FROM category_budgets WHERE category_id = ?", ids[name]!)!.version as number;
      run({ type: "setGoal", categoryId: ids[name]!, version, date: day, auto: false, goal: { kind: "every", amount: 1000, n: 7, unit: "day" } } as Command);
    }
    nextDay();
    add(visa, -4000, ids.food);
    add(visa, -2000, ids.fun);
    add(visa, -90000, ids.water);
    add(chk, -7000, ids.power);
    add(chk, -1500, ids.travel);
    return { chk, visa, ids };
  };
  type Built = ReturnType<typeof build>;

  const money = () => {
    const v = view();
    const paths = new Map(L.listCategories().map((c) => [c.id, c.path.join("/")]));
    const settings = q
      .all(L.db, "SELECT category_id, split, used_from, used_on, goal_kind, goal_amount, auto FROM category_budgets")
      .map((r) => JSON.stringify([paths.get(r.category_id as string), r.split, r.used_from, r.used_on, r.goal_kind, r.goal_amount, r.auto]))
      .sort();
    return {
      td: v.toDistribute.amount,
      debt: v.cardDebt,
      cards: v.cards.map((c) => [c.setAside, c.debt]),
      lines: v.lines.filter((l) => l.inUse).map((l) => [paths.get(l.categoryId!), l.available]).sort(),
      settings,
    };
  };
  const version = (id: string) => L.listCategories().find((c) => c.id === id)!.version;

  /** One change, by hand: the command an assistant's step stands for. */
  const byHand = (ids: Built["ids"], c: CategoryChange) => {
    const id = (c as { category: string }).category;
    if (c.action === "move") run({ type: "moveCategory", id, version: version(id), parentId: c.parent, index: Number.MAX_SAFE_INTEGER });
    else if (c.action === "merge") run({ type: "deleteCategory", id, version: version(id), mergeInto: c.into });
    else if (c.action === "hide" || c.action === "show") run({ type: "setCategoryHidden", id, version: version(id), hidden: c.action === "hide" });
  };

  /** A later purchase and refund on the card, which the two ways must treat alike too. */
  const later_ = (b: Built, categoryId: string) => {
    nextDay();
    const still = L.listCategories().some((c) => c.id === categoryId) ? categoryId : null;
    add(b.visa, -2500, still);
    add(b.visa, 1000, still);
    nextDay();
  };

  const compare = (changes: (ids: Built["ids"]) => CategoryChange[], leaveOut: number[] = [], moving = true) => {
    const a = build();
    changes(a.ids).forEach((c, i) => !leaveOut.includes(i + 1) && byHand(a.ids, c));
    const hand = money();
    later_(a, a.ids.food!);
    const handLater = money();

    const b = build();
    const before = money();
    const set = changes(b.ids);
    expect(proposer(L)({ kind: "mcp", name: "Assistant" }, [{ kind: "categories", changes: set }])[0]).toMatchObject({ status: "created" });
    const v = L.categoryChanges(leaveOut)!;
    expect(money()).toEqual(before);
    // Every move in one moment, as a fast machine would write them.
    if (!moving) L.now = () => `${day}T13:00:00.000Z`;
    const done = run({ type: "applyCategoryChanges", id: v.id, version: v.version, basis: v.basis, leaveOut });
    expect(money()).toEqual(hand);
    expect(v.toDistribute!.after).toBe(hand.td);
    // Undo puts every envelope and card back, and redo takes them there again.
    const undone = undo(done.actionId);
    expect(money()).toEqual(before);
    undo(undone);
    expect(money()).toEqual(hand);
    later_(b, b.ids.food!);
    expect(money()).toEqual(handLater);
  };

  const cases: [string, (ids: Built["ids"]) => CategoryChange[]][] = [
    ["a chain of merges", (i) => [{ action: "merge", category: i.water!, into: i.power! }, { action: "merge", category: i.power!, into: i.food! }]],
    ["a hide after a merge", (i) => [{ action: "merge", category: i.food!, into: i.fun! }, { action: "hide", category: i.fun! }]],
    ["a move in and out again", (i) => [{ action: "move", category: i.food!, parent: i.fun! }, { action: "move", category: i.food!, parent: null }]],
    ["moves into a group and between groups", (i) => [{ action: "move", category: i.water!, parent: i.home! }, { action: "move", category: i.fun!, parent: i.home! }, { action: "move", category: i.garden!, parent: null }]],
    ["a hidden group shown again", (i) => [{ action: "hide", category: i.bills! }, { action: "show", category: i.bills! }, { action: "merge", category: i.travel!, into: i.food! }]],
  ];

  it.each(cases)("leaves every envelope and card as one by one would: %s", (_, changes) => compare(changes));
  it.each(cases)("the same when every move is written in one moment: %s", (_, changes) => compare(changes, [], false));
  it("the same with a change left out", () => compare((i) => [{ action: "merge", category: i.food!, into: i.fun! }, { action: "move", category: i.water!, parent: i.home! }, { action: "hide", category: i.power! }], [2]));

  it("the same for money moved into income and out again", () => compare((i) => [{ action: "move", category: i.food!, parent: rta() }, { action: "move", category: i.food!, parent: null }]));
  it("the same when a split group's last category leaves and another enters", () => compare((i) => [{ action: "move", category: i.garden!, parent: null }, { action: "move", category: i.fun!, parent: i.home! }]));
  it("refuses a merge into a category hidden earlier in the set", () => {
    const b = build();
    const changes: CategoryChange[] = [{ action: "hide", category: b.ids.fun! }, { action: "merge", category: b.ids.food!, into: b.ids.fun! }];
    expect(L.categorySetRefusal({ changes })).toMatchObject({ problems: [{ change: 2, message: "Test Fun is hidden" }] });
  });

  it("the same for random sets", () => {
    for (let seed = 1; seed <= 25; seed++) {
      let n = seed * 7919;
      const pick = <T,>(list: T[]) => list[(n = (n * 48271) % 2147483647) % list.length]!;
      const names = ["bills", "home", "water", "power", "garden", "food", "fun", "travel"];
      // Keep only the changes that still work after the ones before them.
      const chosen: [string, string, string | null][] = [];
      const b = build();
      for (let tries = 0; chosen.length < 5 + (seed % 4) && tries < 80; tries++) {
        const [action, x, y] = [pick(["move", "move", "merge", "hide", "show"]), pick(names), pick([...names, null])];
        const trial = [...chosen, [action, x, y] as [string, string, string | null]];
        if (!L.categorySetRefusal({ changes: trial.map((t) => toChange(b.ids, t)) })) chosen.push([action, x, y]);
      }
      compare((ids) => chosen.map((t) => toChange(ids, t)), chosen.length > 2 && seed % 3 === 0 ? [chosen.length] : [], seed % 2 === 0);
    }
  }, 30_000); // 25 budgets built and compared: about 4 seconds, and more on a busy runner
  const toChange = (ids: Built["ids"], [action, x, y]: [string, string, string | null]) =>
    (action === "move" ? { action, category: ids[x]!, parent: y && ids[y]! } : action === "merge" ? { action, category: ids[x]!, into: ids[y ?? "food"]! } : { action, category: ids[x]! }) as CategoryChange;
});
