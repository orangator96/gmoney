import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureBudget } from "../src/budget-commands.ts";
import { cleanOutsideDatabase } from "../src/export.ts";
import { ConflictError, jsonExport, writeGmoneyFile, Ledger, openDb, q, type BudgetView, type Command, type ImportTx, type MoveEnd } from "../src/index.ts";

let L: Ledger;
let clock: number;
let day: string;

/** Every change happens a moment after the one before, as with a real clock. */
const tick = (ms = 1000) => vi.setSystemTime((clock += ms));
const goTo = (date: string) => {
  day = date;
  vi.setSystemTime((clock = Date.parse(`${date}T12:00:00.000Z`)));
};
const run = (cmd: Command, actionId?: string) => {
  tick();
  return L.execute(cmd, "user", actionId);
};
const result = (cmd: Command) => run(cmd).result as any;
const undo = (actionId: string) => run({ type: "undoAction", actionId }).actionId;

const account = (name: string, accountType = "checking", startingBalance = 0) =>
  result({ type: "createAccount", name, accountType, ...(startingBalance ? { startingBalance, startingDate: day } : {}) } as Command).id as string;
const cat = (name: string, parentId: string | null = null) => result({ type: "createCategory", parentId, name }).id as string;
const rta = () => q.get(L.db, "SELECT id FROM categories WHERE role = 'ready_to_assign'")!.id as string;
const add = (accountId: string, amount: number, categoryId: string | null = null, date = day, payee = "Corner Shop") =>
  result({ type: "addTransaction", accountId, date, amount, payee, categoryId }).id as string;
const env = (categoryId: string): MoveEnd => ({ categoryId });
const card = (accountId: string): MoveEnd => ({ accountId });

const view = (opts: { from?: string; to?: string } = {}) => L.budgetView({ today: day, ...opts });
const last = () => view().lastMoveId;
/** gmoney writes the start when a household is made; this writes it again, so rows added so far are from before it. */
/** A category given money today takes card purchases in full, so spending that should become debt is a day later. */
const nextDay = () => goTo(new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10));
const start = () => {
  q.run(L.db, "DELETE FROM budget");
  tick();
  ensureBudget(L);
};
const move = (from: MoveEnd, to: MoveEnd, amount: number) => run({ type: "moveMoney", from, to, amount, date: day, lastMoveId: last() });
const distribute = (amounts: [MoveEnd, number][]) => run({ type: "distribute", amounts: amounts.map(([to, amount]) => ({ to, amount })), date: day, lastMoveId: last() });
const level = (categoryId: string, split: boolean) => {
  const version = (q.get(L.db, "SELECT version FROM category_budgets WHERE category_id = ?", categoryId)?.version as number) ?? 0;
  return run({ type: "setEnvelopeLevel", categoryId, split, version });
};
const catCommand = (type: "moveCategory" | "deleteCategory" | "setCategoryHidden", id: string, extra: Record<string, unknown> = {}) =>
  run({ type, id, version: L.listCategories().find((c) => c.id === id)!.version, ...extra } as Command);
const transfer = (from: string, to: string, amount: number, date = day) => {
  const out = add(from, -amount, null, date);
  const into = add(to, amount, null, date);
  run({ type: "linkTransfer", id: into, otherId: out });
  return { out, into };
};

const td = (v: BudgetView = view()) => v.toDistribute.amount;
const line = (categoryId: string, v: BudgetView = view()) => v.lines.find((l) => l.categoryId === categoryId && l.kind === "envelope")!;
const left = (categoryId: string) => line(categoryId).available;
const cardLine = (accountId: string, v: BudgetView = view()) => v.cards.find((c) => c.accountId === accountId)!;
const balance = (accountId: string) => L.listAccounts({ closed: true }).find((a) => a.id === accountId)?.balance ?? 0;

/** Cash is To distribute plus what every envelope and card payment envelope has, with money on the way counted as cash. */
function expectEquation(cashAccounts: string[]) {
  const v = view();
  const onTheWay = v.toDistribute.onTheWay.filter((h) => cashAccounts.includes(h.accountId)).reduce((n, h) => n + h.amount, 0);
  const cash = cashAccounts.reduce((n, id) => n + balance(id), 0) - onTheWay;
  const envelopes = v.lines.filter((l) => l.kind === "envelope" && l.inUse).reduce((n, l) => n + Math.max(l.available ?? 0, 0), 0);
  expect(td(v) + envelopes + v.cards.reduce((n, c) => n + c.setAside, 0)).toBe(cash);
}

/** To distribute and each envelope's figures, for comparing before and after. */
const figures = () => {
  const v = view();
  return {
    toDistribute: td(v),
    envelopes: Object.fromEntries(v.lines.filter((l) => l.kind === "envelope" && l.inUse).map((l) => [l.categoryId, l.available])),
    cards: Object.fromEntries(v.cards.map((c) => [c.accountId, [c.available, c.setAside, c.debt]])),
  };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  goTo("2026-12-01");
  L = new Ledger(openDb(":memory:"));
});
afterEach(() => vi.useRealTimers());

describe("the example in the spec", () => {
  function setUp() {
    const chk = account("Everyday Checking");
    const visa = account("Summit Card", "credit");
    const [rent, groceries, utilities, fun, dining, insurance, interest] = ["Rent", "Groceries", "Utilities", "Fun", "Dining", "Insurance", "Interest"].map((n) => cat(`Test ${n}`));
    start();
    add(chk, 300000, rta());
    distribute([[env(rent!), 150000], [env(groceries!), 60000], [env(utilities!), 30000], [env(fun!), 30000], [env(dining!), 20000], [env(insurance!), 10000]]);
    nextDay();
    return { chk, visa, rent: rent!, groceries: groceries!, utilities: utilities!, fun: fun!, dining: dining!, interest: interest!, ids: [rent!, groceries!, utilities!, fun!, dining!, insurance!] };
  }

  const row = (s: ReturnType<typeof setUp>) => {
    const v = view();
    const envelopes = s.ids.reduce((n, id) => n + (line(id, v).available ?? 0), 0);
    return [balance(s.chk), td(v), envelopes, cardLine(s.visa, v)?.setAside ?? 0, cardLine(s.visa, v)?.balance ?? 0];
  };

  function upToTheFirstPayment(s: ReturnType<typeof setUp>) {
    expect(row(s)).toEqual([300000, 0, 300000, 0, 0]);
    add(s.chk, -150000, s.rent);
    expect(row(s)).toEqual([150000, 0, 150000, 0, 0]);
    add(s.visa, -60000, s.groceries);
    add(s.visa, -20000, s.utilities);
    expect(row(s)).toEqual([150000, 0, 70000, 80000, 80000]);
    add(s.visa, -30200, s.dining);
    expect(row(s)).toEqual([150000, 0, 50000, 100000, 110200]);
    expect(line(s.dining)).toMatchObject({ available: 0, onDebt: 10200, spent: 30200, debtCards: [s.visa] });
    expect(view()).toMatchObject({ cardDebt: 10200, negative: [] });
  }

  it("goes row by row", () => {
    const s = setUp();
    upToTheFirstPayment(s);
    transfer(s.chk, s.visa, 80000);
    expect(row(s)).toEqual([70000, 0, 50000, 20000, 30200]);
    expect(cardLine(s.visa)).toMatchObject({ available: 20000, debt: 10200 });
    add(s.chk, 300000, rta());
    expect(row(s)).toEqual([370000, 300000, 50000, 20000, 30200]);
    move(null, card(s.visa), 5200);
    expect(row(s)).toEqual([370000, 294800, 50000, 25200, 30200]);
    add(s.visa, -200, s.interest);
    expect(row(s)).toEqual([370000, 294600, 50000, 25400, 30400]);
    transfer(s.chk, s.visa, 25400);
    expect(row(s)).toEqual([344600, 294600, 50000, 0, 5000]);
    expect(view().cardDebt).toBe(5000);
    expectEquation([s.chk]);
  });

  it("paying all of it instead leaves To distribute below zero until the next money", () => {
    const s = setUp();
    upToTheFirstPayment(s);
    transfer(s.chk, s.visa, 110200);
    expect(row(s)).toEqual([39800, -10200, 50000, 0, 0]);
    expect(cardLine(s.visa)).toMatchObject({ available: -10200, balance: 0, debt: 0 });
    nextDay();
    add(s.chk, 300000, rta());
    expect(td()).toBe(289800);
    move(null, card(s.visa), 10200);
    expect([td(), cardLine(s.visa).available]).toEqual([289800, 0]);
  });

  it("covering the debt from another category moves the money to the card", () => {
    const s = setUp();
    upToTheFirstPayment(s);
    move(env(s.fun), card(s.visa), 10200);
    expect([td(), left(s.fun), cardLine(s.visa).available, view().cardDebt]).toEqual([0, 19800, 110200, 0]);
    expect(line(s.dining)).toMatchObject({ available: 0, onDebt: 10200 });
  });

  it("leaves the category negative when the same is paid from the bank", () => {
    const s = setUp();
    add(s.chk, -150000, s.rent);
    add(s.visa, -60000, s.groceries);
    add(s.visa, -20000, s.utilities);
    add(s.chk, -30200, s.dining);
    expect(row(s)).toEqual([119800, -10200, 39800, 80000, 80000]);
    expect(line(s.dining)).toMatchObject({ available: -10200, onDebt: 0 });
    expect(view().negative).toEqual([{ categoryId: s.dining, accountId: null, name: "Test Dining", amount: 10200 }]);
  });

  it("gives out more than there is, and says so with a To distribute below zero", () => {
    const chk = account("Everyday Checking");
    const dining = cat("Test Dining");
    const others = cat("Test Others");
    add(chk, -30000, dining);
    move(null, env(dining), 1);
    add(chk, 100000, rta());
    expect([line(dining).available, td()]).toEqual([-29999, 70000]);
    move(null, env(dining), 9999);
    expect([line(dining).available, td()]).toEqual([-20000, 70000]);
    move(null, env(others), 90000);
    expect([line(dining).available, td()]).toEqual([-20000, -20000]);
    add(chk, 100000, rta());
    expect(td()).toBe(80000);
  });
});

describe("overpaying a card", () => {
  it("overspends the payment envelope, and the next purchase fills it for the next bill", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const visa = account("Summit Card", "credit");
    const food = cat("Test Food");
    start();
    move(null, env(food), 40000);
    add(visa, -10000, food);
    goTo("2026-12-05");
    transfer(chk, visa, 15000);
    expect(cardLine(visa)).toMatchObject({ available: -5000, setAside: 0 });
    goTo("2026-12-06");
    add(visa, -2000, food);
    expect(cardLine(visa)).toMatchObject({ available: -3000, setAside: 0 });
    // The purchase used up part of the credit first.
    // One that arrives late but is dated before the payment corrects the shortfall, and To distribute gets it back.
    const before = td();
    add(visa, -5000, food, "2026-12-04");
    expect(cardLine(visa)).toMatchObject({ available: 2000, setAside: 2000 });
    // 3000 was still over; the rest of the late purchase came from the envelope anyway.
    expect(td()).toBe(before + 3000);
    expectEquation([chk]);
  });

  it("hands what is left between cards on a transfer, without touching To distribute", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const visa = account("Summit Card", "credit");
    const other = account("Harbor Card", "credit");
    const food = cat("Test Food");
    start();
    add(visa, -10000, food);
    const before = td();
    goTo("2026-12-02");
    transfer(other, visa, 12000);
    expect(td()).toBe(before);
    expect(cardLine(visa)).toMatchObject({ available: 0, setAside: 0 });
    expect(cardLine(other)).toMatchObject({ available: 10000, balance: 12000, debt: 2000 });
    expectEquation([chk]);
  });
});

describe("any arrival order", () => {
  /** A small seeded generator, so a failure can be run again. */
  const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

  function play(seed: number, shuffle: boolean) {
    goTo("2026-12-01");
    let ids = 0;
    class Counted extends Ledger {
      override id(): ReturnType<Ledger["id"]> {
        return `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
      }
    }
    L = new Counted(openDb(":memory:"));
    const r = random(seed);
    const pick = <T>(list: T[]) => list[Math.floor(r() * list.length)]!;
    const chk = account("Everyday Checking", "checking", 500000);
    const cards = [account("Summit Card", "credit"), account("Harbor Card", "credit")];
    const cats = ["Food", "Fun", "Bills"].map((n) => cat(`Test ${n}`));
    start();
    for (const c of cats) move(null, env(c), 20000);
    const rows: (() => void)[] = [];
    for (let i = 0; i < 25; i++) {
      const date = `2026-12-${String(2 + Math.floor(r() * 20)).padStart(2, "0")}`;
      const amount = 100 * (1 + Math.floor(r() * 150));
      const kind = pick(["buy", "buy", "buy", "refund", "pay", "balance", "income"]);
      const on = pick(cards);
      const c = pick(cats);
      if (kind === "buy") rows.push(() => add(pick([on]), -amount, c, date));
      else if (kind === "refund") rows.push(() => add(on, amount, c, date));
      else if (kind === "income") rows.push(() => add(chk, amount, rta(), date));
      else if (kind === "pay") rows.push(() => transfer(chk, on, amount, date));
      else rows.push(() => transfer(cards.find((x) => x !== on)!, on, amount, date));
    }
    if (shuffle) {
      const s = random(seed + 1);
      rows.sort(() => s() - 0.5);
    }
    goTo("2026-12-23");
    for (const row of rows) {
      row();
      expectEquation([chk]);
    }
    const v = view();
    return { toDistribute: td(v), lines: v.lines.map((l) => [l.name, l.available, l.onDebt]), cards: v.cards.map((c) => [c.name, c.available, c.setAside, c.balance]) };
  }

  it.each([1, 7, 42, 99, 2026])("gives the same answer and keeps cash equal to the envelopes (seed %i)", (seed) => {
    expect(play(seed, true)).toEqual(play(seed, false));
  });

  it("never changes To distribute by a card purchase or a transfer between cards, and every purchase is set aside or debt", () => {
    const chk = account("Everyday Checking", "checking", 500000);
    const visa = account("Summit Card", "credit");
    const other = account("Harbor Card", "credit");
    const food = cat("Test Food");
    start();
    move(null, env(food), 10000);
    const r = random(5);
    for (let i = 0; i < 30; i++) {
      goTo(`2026-12-${String(2 + Math.floor(i / 2)).padStart(2, "0")}`);
      const amount = 100 * (1 + Math.floor(r() * 60));
      const before = td();
      const available = line(food).available!;
      const onDebt = line(food).onDebt;
      if (i % 3 === 2) transfer(visa, other, amount);
      else {
        add(visa, -amount, food);
        expect(line(food).available).toBe(available - amount + line(food).onDebt - onDebt);
      }
      // Only what a card in credit can't keep comes back.
      expect(td()).toBeGreaterThanOrEqual(before);
      expectEquation([chk]);
    }
  });
});

describe("money on the way", () => {
  const tx = (externalId: string, date: string, amount: number, description: string): ImportTx => ({ externalId, date, amount, description, pending: false });
  const sync = (accountId: string, rows: ImportTx[]) => {
    tick();
    L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions: rows }] });
  };

  /** Money typed in by hand, so a bank row doesn't move the starting balance. */
  const opening = (id: string, amount: number) => add(id, amount, rta(), "2026-11-28", "Opening");

  function setUp() {
    const chk = account("Everyday Checking");
    opening(chk, 100000);
    const visa = account("Summit Card", "credit");
    const food = cat("Test Food");
    start();
    move(null, env(food), 30000);
    nextDay();
    add(visa, -20000, food);
    return { chk, visa, food };
  }
  /** The person agrees with the pair gmoney suggests. */
  const link = () => run({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
  const bankSide = tx("k1", "2026-12-01", -20000, "SUMMIT CARD AUTOPAY");
  const cardSide = tx("c1", "2026-12-03", 20000, "PAYMENT THANK YOU");

  it.each(["bank", "card"])("doesn't move To distribute while the %s side waits for the other", (first) => {
    const { chk, visa } = setUp();
    const before = td();
    goTo("2026-12-03");
    if (first === "bank") sync(chk, [bankSide]);
    else sync(visa, [cardSide]);
    expect(td()).toBe(before);
    expect(view().toDistribute.onTheWay).toHaveLength(1);
    expectEquation([chk]);
    if (first === "bank") sync(visa, [cardSide]);
    else sync(chk, [bankSide]);
    // Both are here but only suggested: still on the way.
    expect(td()).toBe(before);
    link();
    expect(td()).toBe(before);
    expect(view().toDistribute.onTheWay).toEqual([]);
    expect(cardLine(visa)).toMatchObject({ available: 0, setAside: 0, balance: 0 });
    expectEquation([chk]);
  });

  it("counts the row for what it is after 14 days", () => {
    const { chk } = setUp();
    const before = td();
    goTo("2026-12-02");
    sync(chk, [bankSide]);
    goTo("2026-12-15");
    expect(td()).toBe(before);
    goTo("2026-12-16");
    expect(td()).toBe(before - 20000);
    expect(view().toDistribute.onTheWay).toEqual([]);
    expectEquation([chk]);
  });

  it("never holds a row the person says goes to an account gmoney doesn't have", () => {
    const { chk } = setUp();
    const before = td();
    sync(chk, [bankSide]);
    const t = L.listTransactions({ accountId: chk }).find((r) => r.bank_description === bankSide.description)!;
    run({ type: "setTransferWait", id: t.id, version: t.version, until: "account" });
    expect(td()).toBe(before - 20000);
  });

  it("takes nothing from the payment envelope for a payment that left the bank before the start", () => {
    const chk = account("Everyday Checking");
    opening(chk, 100000);
    const visa = account("Summit Card", "credit");
    add(visa, -20000, null, "2026-11-28", "Opening");
    sync(chk, [bankSide]);
    start();
    const before = td();
    goTo("2026-12-03");
    sync(visa, [cardSide]);
    link();
    expect(td()).toBe(before);
    expect(cardLine(visa)).toMatchObject({ available: 0, setAside: 0, balance: 0 });
  });

  it.each(["the card", "the bank account"])("doesn't put money back on the way when %s is deleted the day after a payment", (which) => {
    const { chk, visa, food } = setUp();
    goTo("2026-12-03");
    sync(chk, [bankSide]);
    sync(visa, [cardSide]);
    link();
    const before = td();
    goTo("2026-12-04");
    const gone = which === "the card" ? visa : chk;
    const a = L.getAccount(gone)!;
    const balanceGone = which === "the card" ? 0 : balance(chk);
    const { actionId } = run({ type: "deleteAccount", id: gone, version: a.version as number, confirm: a.name as string });
    const expected = before - balanceGone;
    for (const date of ["2026-12-04", "2026-12-30"]) {
      goTo(date);
      expect(td()).toBe(expected);
      expect(view().toDistribute.onTheWay).toEqual([]);
      expect(left(food)).toBe(10000);
    }
    goTo("2026-12-04");
    undo(actionId);
    expect(td()).toBe(before);
  });
});

describe("starting and stopping", () => {
  it("counts only what is dated and added after the start", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const visa = account("Summit Card", "credit", -5000);
    const food = cat("Test Food");
    add(chk, -1000, food);
    expect(td()).toBe(99000);
    start();
    move(null, env(food), 10000);
    expect(line(food)).toMatchObject({ available: 10000, spent: 0 });
    add(chk, -2000, food, "2026-11-20");
    expect(line(food).available).toBe(10000);
    expect(td()).toBe(87000);
    // A card with a balance starts with an empty payment envelope, also when added later.
    const late = account("Harbor Card", "credit", -7000);
    expect(td()).toBe(87000);
    expect(cardLine(visa)).toMatchObject({ available: 0, debt: 5000 });
    expect(cardLine(late)).toMatchObject({ available: 0, debt: 7000 });
  });

  it("is written when the household is opened, keeping the categories' names", () => {
    expect(view()).toMatchObject({ style: "envelopes", startDate: "2026-11-30", budgeting: false, cardDebt: 0 });
    expect(L.listCategories().find((c) => c.role === "ready_to_assign")!.name).toBe("Ready to Assign");
    expect(() => run({ type: "stopBudget" })).toThrow(/Nothing is allocated/);
  });

  it("empties the envelopes on stopping, and keeps what cards have and owe", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const visa = account("Summit Card", "credit", -5000);
    const food = cat("Test Food");
    const fun = cat("Test Fun");
    start();
    move(null, env(food), 10000);
    move(null, card(visa), 2000);
    nextDay();
    add(chk, -3000, fun);
    add(visa, -12000, food);
    const before = cardLine(visa);
    expect(before).toMatchObject({ available: 12000, debt: 5000 });
    const { actionId } = run({ type: "stopBudget" });
    expect(view()).toMatchObject({ budgeting: false, cardDebt: 5000, negative: [] });
    expect(cardLine(visa)).toMatchObject({ available: 12000, setAside: 12000, debt: 5000 });
    expect(td()).toBe(97000 - 12000);
    expect(line(food)).toMatchObject({ inUse: false });
    undo(actionId);
    expect(view().budgeting).toBe(true);
    expect(cardLine(visa)).toEqual(before);
  });

  it("keeps spending from before an envelope's month out of new money", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const food = cat("Test Food");
    start();
    add(chk, -4000, food);
    expect(line(food)).toMatchObject({ inUse: false, available: -4000, spent: 4000 });
    goTo("2027-01-10");
    add(chk, -1500, food);
    move(null, env(food), 10000);
    expect(line(food)).toMatchObject({ usedFrom: "2027-01-01", available: 8500 });
    add(chk, -2500, food, "2026-12-20");
    expect(left(food)).toBe(8500);
    expectEquation([chk]);
  });

  it("refuses more than an envelope has, a double click, and another day", () => {
    account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    const seen = last();
    move(null, env(food), 6000);
    expect(() => run({ type: "moveMoney", from: null, to: env(food), amount: 100, date: day, lastMoveId: seen })).toThrow(ConflictError);
    expect(() => move(env(food), null, 6001)).toThrow(/doesn't have/);
    expect(() => run({ type: "moveMoney", from: null, to: env(food), amount: 100, date: "2026-11-01", lastMoveId: last() })).toThrow(/today/);
    expect(() => move(null, env(rta()), 100)).toThrow(/Unknown envelope/);
    expect(() => move(env(food), env(food), 100)).toThrow(/different/);
    distribute([[env(food), 5000]]);
    expect(td()).toBe(-1000);
  });

  it("starts budgeting with the first money and undoes it as one action", () => {
    account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    const { actionId } = move(null, env(food), 2500);
    expect(view().budgeting).toBe(true);
    const redo = undo(actionId);
    expect(view().budgeting).toBe(false);
    expect(td()).toBe(10000);
    undo(redo);
    expect([view().budgeting, left(food)]).toEqual([true, 2500]);
  });
});

describe("undo and redo", () => {
  function setUp() {
    const chk = account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    const fun = cat("Test Fun");
    start();
    return { chk, food, fun };
  }

  it("refuses to take back what put an envelope in use while others' money is in it", () => {
    const { food } = setUp();
    const first = move(null, env(food), 1000).actionId;
    const second = move(null, env(food), 2000).actionId;
    expect(() => undo(first)).toThrow(/Undo that first/);
    expect(left(food)).toBe(3000);
    undo(second);
    undo(first);
    expect(line(food)).toMatchObject({ inUse: false, available: 0 });
    expect(td()).toBe(10000);
  });

  it("refuses a redo when the envelope no longer has the money", () => {
    const { food, fun } = setUp();
    move(null, env(food), 8000);
    const over = move(env(food), env(fun), 8000).actionId;
    const redo = undo(over);
    move(env(food), null, 5000);
    expect(() => undo(redo)).toThrow(/isn't there/);
    expect([left(food), td()]).toEqual([3000, 7000]);
  });
});

describe("typing what was put in", () => {
  const set = (to: MoveEnd, windowFrom: string, putIn: number) => run({ type: "setAllocated", to, windowFrom, allocated: putIn, date: day, lastMoveId: last() });

  it("moves the difference from and back to To distribute", () => {
    const chk = account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    start();
    set(env(food), "2026-12-01", 3000);
    set(env(food), "2026-12-01", 5000);
    expect(line(food)).toMatchObject({ putIn: 5000, available: 5000 });
    add(chk, -4000, food);
    expect(() => set(env(food), "2026-12-01", 3000)).toThrow(/doesn't have/);
    set(env(food), "2026-12-01", 4000);
    expect(line(food)).toMatchObject({ putIn: 4000, spent: 4000, available: 0 });
    expect(td()).toBe(6000);
  });

  it("adds up in every window, around a month's end, the start and a split", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const food = cat("Test Food");
    const out = cat("Test Dining", food);
    goTo("2026-12-20");
    start();
    set(env(food), "2026-12-01", 20000);
    add(chk, -25000, out);
    goTo("2027-01-02");
    distribute([[env(food), 9000]]);
    add(chk, -1000, out);
    level(food, true);
    goTo("2027-01-05");
    set(env(food), "2027-01-01", 30000);
    add(chk, -300, out);
    add(chk, -700, out, "2026-12-28");
    for (const to of ["2026-12-19", "2026-12-20", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-05"]) {
      for (const from of ["2026-11-01", "2026-12-01", "2026-12-20", "2027-01-01", "2027-01-03"]) {
        if (from > to) continue;
        for (const l of view({ from, to }).lines) {
          if (l.kind !== "envelope" || l.had === null) continue;
          expect([from, to, l.name, l.had + l.putIn! + l.changed - (l.spent - l.earlier) + l.onDebt - l.toCard]).toEqual([from, to, l.name, l.available]);
        }
      }
    }
    // Before the split an earlier window still shows what was spent in it.
    expect(line(out, view({ from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ inUse: false, spent: 25700 });
  });
});

describe("levels", () => {
  function tree() {
    const chk = account("Everyday Checking", "checking", 1000000);
    const home = cat("Test Home");
    const kitchen = cat("Test Kitchen", home);
    const pantry = cat("Test Pantry", kitchen);
    const spice = cat("Test Spice", pantry);
    const garden = cat("Test Garden", home);
    const other = cat("Test Other");
    return { chk, home, kitchen, pantry, spice, garden, other };
  }

  it("puts every row in exactly one envelope or other, four deep, and groups add up", () => {
    const t = tree();
    start();
    for (const [i, c] of [t.home, t.kitchen, t.pantry, t.spice, t.garden].entries()) add(t.chk, -100 * (i + 1), c);
    for (const id of [null, t.home, t.kitchen, t.pantry]) {
      if (id) level(id, true);
      const v = view();
      expect(v.lines.filter((l) => l.kind === "envelope").reduce((n, l) => n + l.spent, 0)).toBe(1500);
      for (const g of v.lines.filter((l) => l.kind === "group")) {
        const at = v.lines.indexOf(g);
        let spent = 0;
        for (const l of v.lines.slice(at + 1)) {
          if (l.depth <= g.depth) break;
          if (l.kind === "envelope") spent += l.spent;
        }
        expect(g.spent).toBe(spent);
      }
    }
    expect(view().lines.filter((l) => l.categoryId === t.pantry).map((l) => [l.kind, l.other, l.spent])).toEqual([["group", false, 700], ["envelope", true, 300]]);
    // Back to one at the top forgets the levels further down.
    level(t.home, false);
    expect(line(t.home).spent).toBe(1500);
    level(t.home, true);
    expect(line(t.kitchen).spent).toBe(900);
  });

  it("refuses a level under an envelope, one with nothing under it, and a stale one", () => {
    const t = tree();
    expect(() => level(t.kitchen, true)).toThrow(/above it/);
    expect(() => level(t.other, true)).toThrow(/no subcategories/);
    level(t.home, true);
    expect(() => run({ type: "setEnvelopeLevel", categoryId: t.home, split: false, version: 0 })).toThrow(ConflictError);
  });

  it("leaves a group's money on its other line, and the categories under it owe nothing for before", () => {
    const t = tree();
    start();
    move(null, env(t.home), 1000);
    add(t.chk, -1500, t.kitchen);
    const before = td();
    const { actionId } = level(t.home, true);
    expect(line(t.home)).toMatchObject({ available: -500, other: true });
    expect(line(t.kitchen)).toMatchObject({ inUse: false, available: 0, spent: 0 });
    expect(td()).toBe(before);
    nextDay();
    add(t.chk, -200, t.kitchen);
    expect(line(t.kitchen)).toMatchObject({ available: -200, spent: 200 });
    move(null, env(t.kitchen), 1000);
    expect(left(t.kitchen)).toBe(800);
    expect(() => undo(actionId)).toThrow(/changed since/);
  });

  /** Two groups and envelopes under them, some in use, with spending, one over. */
  function funded() {
    const t = tree();
    const spare = cat("Test Spare", t.other);
    start();
    level(t.home, true);
    level(t.kitchen, true);
    move(null, env(t.home), 1000);
    move(null, env(t.pantry), 2000);
    move(null, env(t.garden), 4000);
    move(null, env(t.other), 8000);
    add(t.chk, -100, t.spice);
    add(t.chk, -4500, t.garden);
    add(t.chk, -300, t.kitchen);
    return { ...t, spare };
  }

  const check = (change: () => string, expected: (b: ReturnType<typeof figures>) => ReturnType<typeof figures>) => {
    const before = figures();
    const actionId = change();
    expect(figures()).toEqual(expected(structuredClone(before)));
    undo(actionId);
    expect(figures()).toEqual(before);
  };

  it("adds them up on going back to one, and To distribute gets back what was over", () => {
    const t = funded();
    check(
      () => level(t.home, false).actionId,
      (b) => {
        const all = [t.home, t.kitchen, t.pantry, t.garden].reduce((n, id) => n + (b.envelopes[id] ?? 0), 0);
        // Pantry 1900, garden 500 over.
        expect(all).toBe(1000 + 1900 - 500);
        b.toDistribute += 500;
        for (const id of [t.kitchen, t.pantry, t.garden]) delete b.envelopes[id];
        b.envelopes[t.home] = all;
        return b;
      },
    );
  });

  it("keeps an envelope's money when it moves to the top level", () => {
    const t = funded();
    check(
      () => catCommand("moveCategory", t.garden, { parentId: null, index: 0 }).actionId,
      (b) => b,
    );
  });

  it("adds two envelopes together when one moves into the other, or is merged into it", () => {
    const t = funded();
    const together = (b: ReturnType<typeof figures>) => {
      b.envelopes[t.other] = b.envelopes[t.other]! + b.envelopes[t.garden]!;
      b.toDistribute -= Math.min(b.envelopes[t.garden]!, 0) - Math.min(b.envelopes[t.other]!, 0) - Math.min(b.envelopes[t.other]! - b.envelopes[t.garden]!, 0);
      delete b.envelopes[t.garden];
      return b;
    };
    check(() => catCommand("moveCategory", t.garden, { parentId: t.other, index: 0 }).actionId, together);
    check(() => catCommand("deleteCategory", t.garden, { mergeInto: t.other }).actionId, together);
  });

  it("brings no money along with a part that moves or is merged elsewhere", () => {
    const t = funded();
    check(() => catCommand("moveCategory", t.spice, { parentId: t.other, index: 0 }).actionId, (b) => b);
    check(() => catCommand("deleteCategory", t.spice, { mergeInto: t.garden }).actionId, (b) => b);
    check(() => catCommand("moveCategory", t.spice, { parentId: null, index: 0 }).actionId, (b) => b);
    expect(td()).toBeLessThan(1000000);
  });

  it("puts a deleted envelope's money in To distribute", () => {
    const t = funded();
    const extra = cat("Test Extra");
    move(null, env(extra), 700);
    check(
      () => catCommand("deleteCategory", extra).actionId,
      (b) => {
        b.toDistribute += 700;
        delete b.envelopes[extra];
        return b;
      },
    );
    expect(t.other).toBeTruthy();
  });

  it("puts a hidden envelope's money in To distribute, and lists it again for a late refund", () => {
    const t = funded();
    const before = td();
    catCommand("setCategoryHidden", t.other, { hidden: true });
    expect(td()).toBe(before + 8000);
    expect(view().lines.some((l) => l.categoryId === t.other)).toBe(false);
    add(t.chk, 250, t.other);
    expect(line(t.other)).toMatchObject({ available: 250, hidden: true });
    expectEquation([t.chk]);
  });

  it("evens out old moves of a part when it is merged into an envelope not in use", () => {
    const t = tree();
    start();
    move(null, env(t.other), 500);
    const extra = cat("Test Extra");
    const fresh = cat("Test Fresh");
    move(null, env(extra), 900);
    catCommand("moveCategory", extra, { parentId: fresh, index: 0 });
    expect(left(fresh)).toBe(900);
    expectEquation([t.chk]);
  });
});

describe("accounts", () => {
  function setUp() {
    const chk = account("Everyday Checking", "checking", 100000);
    const second = account("Riverstone Savings", "savings", 50000);
    const visa = account("Summit Card", "credit", -1000);
    const food = cat("Test Food");
    start();
    move(null, env(food), 30000);
    nextDay();
    add(visa, -5000, food);
    add(second, -1000, food);
    transfer(chk, visa, 2000);
    move(null, card(visa), 700);
    return { chk, second, visa, food };
  }
  const update = (id: string, patch: Record<string, unknown>) => run({ type: "updateAccount", id, version: L.getAccount(id)!.version as number, ...patch } as Command);
  const remove = (id: string) => run({ type: "deleteAccount", id, version: L.getAccount(id)!.version as number, confirm: L.getAccount(id)!.name as string });

  it.each(["visa", "second"] as const)("leaves the other envelopes what they had when %s goes to tracking and back", (which) => {
    const s = setUp();
    const before = figures();
    update(s[which], { onBudget: false });
    expect(left(s.food)).toBe(before.envelopes[s.food]);
    expectEquation(which === "visa" ? [s.chk, s.second] : [s.chk]);
    update(s[which], { onBudget: true });
    // A card comes back empty: what it had stays in To distribute, and all it owes shows as debt.
    const held = which === "visa" ? before.cards[s.visa]![1]! : 0;
    const owes = cardLine(s.visa).balance;
    expect(figures()).toEqual({ ...before, toDistribute: before.toDistribute + held, cards: { [s.visa]: which === "visa" ? [0, 0, owes] : before.cards[s.visa] } });
  });

  it("gives a tracking-only card switched on budget an empty payment envelope", () => {
    const chk = account("Everyday Checking", "checking", 50000);
    const other = result({ type: "createAccount", name: "Harbor Card", accountType: "credit", onBudget: false } as Command).id as string;
    start();
    add(other, -30000);
    update(other, { onBudget: true });
    expect(td()).toBe(50000);
    expect(cardLine(other)).toMatchObject({ available: 0, balance: 30000, debt: 30000 });
    expectEquation([chk]);
  });

  it("starts a card with an empty envelope when a row on it is dated ahead of the server", () => {
    const chk = account("Everyday Checking", "checking", 50000);
    const other = result({ type: "createAccount", name: "Harbor Card", accountType: "credit", onBudget: false } as Command).id as string;
    start();
    const ahead = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    add(other, -3000, null, ahead);
    update(other, { onBudget: true });
    expect(td()).toBe(50000);
    expect(cardLine(other)).toMatchObject({ available: 0, debt: 3000 });
    expectEquation([chk]);
  });

  it("starts a card with an empty envelope on the day it pays another card", () => {
    const chk = account("Everyday Checking", "checking", 50000);
    const onCard = account("Test Card", "credit", -3000);
    const other = result({ type: "createAccount", name: "Harbor Card", accountType: "credit", onBudget: false } as Command).id as string;
    start();
    move(null, card(onCard), 1000);
    transfer(other, onCard, 2000);
    const before = td();
    update(other, { onBudget: true });
    expect(td()).toBe(before);
    expect(cardLine(other)).toMatchObject({ available: 0, setAside: 0 });
    expectEquation([chk]);
  });

  it.each(["visa", "second"] as const)("leaves the other envelopes what they had when %s is deleted, and Undo restores it", (which) => {
    const s = setUp();
    const before = figures();
    const lost = which === "visa" ? 0 : balance(s.second);
    const freed = which === "visa" ? before.cards[s.visa]![1]! : 0;
    const { actionId } = remove(s[which]);
    expect(left(s.food)).toBe(before.envelopes[s.food]);
    expect(td()).toBe(before.toDistribute + freed - lost);
    expectEquation(which === "visa" ? [s.chk, s.second] : [s.chk]);
    undo(actionId);
    expect(figures()).toEqual(before);
  });

  it("closing changes nothing", () => {
    const s = setUp();
    const before = figures();
    update(s.visa, { closed: true });
    expect(figures()).toEqual(before);
  });
});

describe("rows", () => {
  it("counts splits part by part, leaves uncategorized and unexplained rest to To distribute, and follows a new category", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const food = cat("Test Food");
    const fun = cat("Test Fun");
    start();
    move(null, env(food), 10000);
    move(null, env(fun), 10000);
    const id = add(chk, -5000);
    expect(td()).toBe(75000);
    const version = L.getTransaction(id)!.version;
    run({ type: "split", id, version, splits: [{ categoryId: food, amount: -3000 }, { categoryId: fun, amount: -2000 }] });
    expect([td(), left(food), left(fun)]).toEqual([80000, 7000, 8000]);
    run({ type: "categorize", id, version: L.getTransaction(id)!.version, categoryId: fun });
    expect([td(), left(food), left(fun)]).toEqual([80000, 10000, 5000]);
    expectEquation([chk]);
  });

  it("answers for 20,000 rows quickly", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const cats = Array.from({ length: 40 }, (_, i) => cat(`Test ${i}`));
    start();
    move(null, env(cats[0]!), 100);
    tick();
    // Written straight in: how long an import takes is another test's business.
    const now = new Date(clock).toISOString();
    L.db.exec("BEGIN");
    for (let i = 0; i < 20000; i++) {
      q.run(L.db, "INSERT INTO transactions (id, account_id, date, amount, category_id, created_at, updated_at, approved) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", `r${i}`, chk, day, -100 - (i % 50), cats[i % 40]!, now, now, i % 5 ? 1 : 0);
    }
    L.db.exec("COMMIT");
    vi.useRealTimers();
    // About 160 ms on a cloud machine, and twice that on a slow CI runner. The best of five.
    const times = [0, 1, 2, 3, 4].map(() => {
      const began = performance.now();
      view();
      return performance.now() - began;
    });
    expect(Math.min(...times)).toBeLessThan(500);
  });
});

it("puts the budget in the JSON download", () => {
  account("Everyday Checking", "checking", 10000);
  const food = cat("Test Food");
  start();
  move(null, env(food), 2000);
  const out = JSON.parse([...jsonExport(L.db, { household: "Home", exportedAt: "2026-12-01T00:00:00.000Z" })].join(""));
  expect(out.budget).toMatchObject({ style: "envelopes", startDate: "2026-11-30", budgetingOn: "2026-12-01" });
  expect(out.categoryBudgets).toEqual([expect.objectContaining({ categoryId: food, usedFrom: "2026-12-01" })]);
  expect(out.envelopeMoves).toEqual([expect.objectContaining({ amount: 2000, toCategoryId: food, fromCategoryId: null })]);
});

describe("undoing the first allocation", () => {
  it.each(["food", "fun"] as const)("is refused while money moved into %s since still stands", (into) => {
    account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    const fun = cat("Test Fun");
    const first = move(null, env(food), 2500).actionId;
    const second = move(null, env(into === "food" ? food : fun), 2000).actionId;
    expect(() => undo(first)).toThrow(/Undo that first/);
    undo(second);
    undo(first);
    expect(view().budgeting).toBe(false);
  });

  it("is refused when the other money was undone and redone since", () => {
    account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    start();
    const a = move(null, env(food), 1000).actionId;
    const b = move(null, env(food), 2000).actionId;
    const redoB = undo(b);
    const redoA = undo(a);
    const again = undo(redoA);
    undo(redoB);
    expect(() => undo(again)).toThrow(/Undo that first/);
    expect(left(food)).toBe(3000);
  });
});

describe("redo keeps the command's limits", () => {
  it("doesn't let a redone move take a card further over", () => {
    const chk = account("Everyday Checking", "checking", 100000);
    const visa = account("Summit Card", "credit");
    const food = cat("Test Food");
    start();
    move(null, env(food), 50000);
    add(visa, -10000, food);
    goTo("2026-12-10");
    const redo = undo(move(card(visa), null, 10000).actionId);
    goTo("2026-12-12");
    transfer(chk, visa, 10000);
    goTo("2026-12-14");
    add(visa, -10000, food);
    goTo("2026-12-15");
    expect(() => undo(redo)).toThrow(/isn't there/);
    expect(cardLine(visa)).toMatchObject({ available: 10000 });
  });
});

it("counts a move made after a split as put in, also when the person's day is behind the server's", () => {
  account("Everyday Checking", "checking", 100000);
  const home = cat("Test Home");
  const kitchen = cat("Test Kitchen", home);
  goTo("2026-12-09");
  start();
  move(null, env(home), 1000);
  // Evening west of UTC: the server is already on the 10th.
  vi.setSystemTime((clock = Date.parse("2026-12-10T01:00:00.000Z")));
  level(home, true);
  const set = () => run({ type: "setAllocated", to: env(kitchen), windowFrom: "2026-12-01", allocated: 5000, date: day, lastMoveId: last() });
  set();
  expect(line(kitchen)).toMatchObject({ putIn: 5000, available: 5000 });
  set();
  expect(left(kitchen)).toBe(5000);
});

describe("an undone split", () => {
  it.each(["moving the part away", "splitting again"])("brings no money back on %s", (how) => {
    account("Everyday Checking", "checking", 10000);
    const home = cat("Test Home");
    const kitchen = cat("Test Kitchen", home);
    const z = cat("Test Z");
    start();
    const split = level(home, true).actionId;
    move(null, env(kitchen), 2000);
    undo(split);
    move(null, env(z), 10000);
    if (how === "splitting again") level(home, true);
    else catCommand("moveCategory", kitchen, { parentId: null, index: 0 });
    expect(td()).toBe(0);
    expect(line(kitchen)).toMatchObject({ inUse: false, available: 0 });
  });
});

describe("redoing an undone split", () => {
  function undone() {
    account("Everyday Checking", "checking", 10000);
    const home = cat("Test Home");
    const kitchen = cat("Test Kitchen", home);
    const z = cat("Test Z");
    start();
    const split = level(home, true).actionId;
    move(null, env(kitchen), 2000);
    return { kitchen, z, undone: undo(split) };
  }

  it("brings the parts' money back while it is still there", () => {
    const s = undone();
    expect(td()).toBe(10000);
    undo(s.undone);
    expect(left(s.kitchen)).toBe(2000);
    expect(td()).toBe(8000);
  });

  it("shows that money given out again as To distribute below zero", () => {
    const s = undone();
    move(null, env(s.z), 10000);
    undo(s.undone);
    expect([left(s.kitchen), td()]).toEqual([2000, -2000]);
  });
});

describe("a card that joins the budget", () => {
  const onBudget = (id: string, on: boolean) => run({ type: "updateAccount", id, version: L.getAccount(id)!.version as number, onBudget: on } as Command);
  const adjusts = () => q.get(L.db, "SELECT COUNT(*) AS n FROM envelope_moves WHERE kind = 'adjust'")!.n as number;
  const later = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
  const version = (id: string) => L.getTransaction(id)!.version;

  function setUp() {
    const chk = account("Everyday Checking", "checking", 50000);
    const visa = account("Test Card", "credit");
    const x = result({ type: "createAccount", name: "Harbor Card", accountType: "credit", onBudget: false } as Command).id as string;
    const food = cat("Test Food");
    const fun = cat("Test Fun");
    start();
    move(null, env(food), 10000);
    add(visa, -3000, food);
    const bought = add(x, -4000);
    transfer(visa, x, 500);
    return { chk, visa, x, food, fun, bought };
  }
  /** Everything the budget says about what was there before, the joining card aside. */
  const kept = (s: { x: string }) => {
    const f = figures();
    const cards = { ...f.cards };
    delete cards[s.x];
    return { ...f, cards };
  };
  const nothingOnIt = (x: string) => expect(cardLine(x)).toMatchObject({ available: 0, setAside: 0 });

  it("changes no envelope, no other card and not To distribute, and writes no adjust move", () => {
    const s = setUp();
    const before = kept(s);
    onBudget(s.x, true);
    expect(kept(s)).toEqual(before);
    expect(adjusts()).toBe(0);
    nothingOnIt(s.x);
    expectEquation([s.chk]);
  });

  describe.each(["pays it", "is paid by it"])("a card that %s", (direction) => {
    const link = (s: { visa: string; x: string }, date: string) =>
      direction === "pays it" ? transfer(s.visa, s.x, 2000, date) : transfer(s.x, s.visa, 2000, date);

    it.each(["the same day", "before a row dated ahead", "dated before the switch"])("hands over nothing it doesn't have, %s", (when) => {
      const s = setUp();
      if (when === "before a row dated ahead") add(s.x, -100, null, later(day, 4));
      const joinDay = day;
      if (when === "dated before the switch") goTo(later(day, 2));
      onBudget(s.x, true);
      const before = figures();
      link(s, when === "dated before the switch" ? joinDay : when === "before a row dated ahead" ? later(day, 2) : day);
      expect(td()).toBe(before.toDistribute);
      expect(figures().envelopes).toEqual(before.envelopes);
      expect(view().negative).toEqual([]);
      expectEquation([s.chk]);
    });
  });

  it("ignores what was on the card when an old purchase is changed or deleted", () => {
    const s = setUp();
    onBudget(s.x, true);
    const before = kept(s);
    const changes: (() => unknown)[] = [
      () => run({ type: "editManualTransaction", id: s.bought, version: version(s.bought), amount: -9000 }),
      () => run({ type: "categorize", id: s.bought, version: version(s.bought), categoryId: s.fun }),
      () => run({ type: "categorize", id: s.bought, version: version(s.bought), categoryId: s.food }),
      () => run({ type: "deleteManualTransaction", id: s.bought, version: version(s.bought) }),
    ];
    for (const change of changes) {
      change();
      expect(kept(s)).toEqual(before);
      nothingOnIt(s.x);
    }
    expectEquation([s.chk]);
  });

  it("ignores a purchase and a payment that arrive late, dated before it joined", () => {
    const s = setUp();
    const early = day;
    goTo(later(day, 3));
    onBudget(s.x, true);
    const before = kept(s);
    add(s.x, -700, s.food, early);
    add(s.x, 900, null, early);
    expect(kept(s)).toEqual(before);
    nothingOnIt(s.x);
    expectEquation([s.chk]);
  });

  it("starts empty each time it comes back, whatever was left in its envelope", () => {
    const s = setUp();
    onBudget(s.x, true);
    for (let i = 0; i < 2; i++) {
      move(null, card(s.x), 1000);
      add(s.x, -200, s.food);
      onBudget(s.x, false);
      const before = kept(s);
      onBudget(s.x, true);
      expect(kept(s)).toEqual(before);
      nothingOnIt(s.x);
      expectEquation([s.chk]);
    }
  });

  describe("a move made before the card came back", () => {
    function undone() {
      const s = setUp();
      onBudget(s.x, true);
      const { actionId } = distribute([[env(s.food), 5000], [card(s.x), 1000]]);
      const redo = undo(actionId);
      onBudget(s.x, false);
      onBudget(s.x, true);
      return { ...s, redo };
    }

    it("is redone while its money is still in To distribute", () => {
      const s = undone();
      const before = td();
      undo(s.redo);
      expect(td()).toBe(before - 5000);
      nothingOnIt(s.x);
    });

    it("is redone below zero once that money went elsewhere", () => {
      const s = undone();
      move(null, card(s.x), 3000);
      move(null, env(s.fun), td());
      undo(s.redo);
      expect(td()).toBe(-5000);
    });
  });

  it("is empty when a bank sync adds it", () => {
    account("Everyday Checking", "checking", 50000);
    start();
    const before = td();
    const source = L.createDataSource("simplefin", "Bridge", null);
    const id = L.ensureSourceAccount(source, { id: "c1", name: "Summit Card", type: "credit" });
    add(id, -2500, null, new Date(Date.parse(day) - 2 * 86_400_000).toISOString().slice(0, 10));
    expect(td()).toBe(before);
    nothingOnIt(id);
  });

  it("is empty when it joined while the budget was stopped and the stop is undone", () => {
    const s = setUp();
    const before = kept(s);
    const { actionId } = run({ type: "stopBudget" });
    onBudget(s.x, true);
    undo(actionId);
    expect(kept(s)).toEqual(before);
    nothingOnIt(s.x);
  });

  it("counts a purchase dated the person's day when the server is already on the next one", () => {
    account("Everyday Checking", "checking", 50000);
    const food = cat("Test Food");
    start();
    move(null, env(food), 10000);
    const evening = day;
    vi.setSystemTime((clock = Date.parse(`${later(day, 1)}T01:00:00.000Z`)));
    const id = account("Summit Card", "credit");
    add(id, -4000, food, evening);
    expect(left(food)).toBe(6000);
    expect(cardLine(id).available).toBe(4000);
  });

  it.each(["redoing a join", "undoing a card leaving"])("shows money given out again as To distribute below zero, after %s", (how) => {
    const s = setUp();
    let again: string;
    if (how === "redoing a join") {
      const { actionId } = onBudget(s.x, true);
      move(null, card(s.x), 1000);
      // Undoing the join gives its envelope's money back to To distribute.
      again = undo(actionId);
    } else {
      onBudget(s.x, true);
      move(null, card(s.x), 1000);
      again = onBudget(s.x, false).actionId;
    }
    move(null, env(s.fun), td());
    const envelopes = figures().envelopes;
    undo(again);
    expect(td()).toBe(-1000);
    expect(figures().envelopes).toEqual(envelopes);
  });

  describe("a purchase moved to a card that joined later", () => {
    const moveTo = (id: string, accountId: string) => run({ type: "moveTransactions", rows: [{ id, version: version(id) }], accountId });
    /** Food has `given`, and 30 was bought on the old card or from checking; then a new card is added. */
    function setUp(given = 10000, fromChecking = false) {
      const chk = account("Everyday Checking", "checking", 50000);
      const old = account("Test Card", "credit");
      const food = cat("Test Food");
      start();
      move(null, env(food), given);
      nextDay();
      const bought = add(fromChecking ? chk : old, -3000, food);
      goTo(later(day, 5));
      const next = account("Summit Card", "credit");
      return { chk, old, food, next, bought };
    }
    const now = (s: ReturnType<typeof setUp>) => ({ td: td(), food: left(s.food), old: cardLine(s.old).available, next: cardLine(s.next).available });

    it("stays spent from its envelope and set aside on the new card, and undo or moving back takes that back", () => {
      const s = setUp();
      const before = now(s);
      expect(before).toEqual({ td: 40000, food: 7000, old: 3000, next: 0 });
      const { actionId } = moveTo(s.bought, s.next);
      const moved = { td: 40000, food: 7000, old: 0, next: 3000 };
      expect(now(s)).toEqual(moved);
      expectEquation([s.chk]);
      undo(actionId);
      expect(now(s)).toEqual(before);
      // Moved, moved back, and moved again: what was charged once isn't charged twice.
      moveTo(s.bought, s.next);
      expect(now(s)).toEqual(moved);
      moveTo(s.bought, s.old);
      expect(now(s)).toEqual(before);
      moveTo(s.bought, s.next);
      expect(now(s)).toEqual(moved);
    });

    it.each([[1000, 4000], [5000, 4000], [1000, 500]])("counts once when a history is moved in two goes, %i allocated", (given, first) => {
      /** Two purchases, moved to the new card together or one at a time. */
      const figuresAfter = (separately: boolean) => {
        goTo("2026-12-01");
        L = new Ledger(openDb(":memory:"));
        const s = setUp(given);
        goTo(later(day, -4));
        const more = [add(s.old, -first, s.food), (nextDay(), add(s.old, -3500, s.food))];
        goTo(later(day, 5));
        const rows = [s.bought, ...more].map((id) => ({ id, version: version(id) }));
        for (const batch of separately ? rows.map((r) => [r]) : [rows]) run({ type: "moveTransactions", rows: batch, accountId: s.next });
        return now(s);
      };
      expect(figuresAfter(true)).toEqual(figuresAfter(false));
    });

    it("is paid from the new card's envelope", () => {
      const s = setUp();
      moveTo(s.bought, s.next);
      transfer(s.chk, s.next, 3000);
      expect(now(s)).toEqual({ td: 40000, food: 7000, old: 0, next: 0 });
    });

    it("keeps what was over as debt on the new card", () => {
      const s = setUp(2000);
      const before = td();
      moveTo(s.bought, s.next);
      expect(now(s)).toEqual({ td: before, food: 0, old: 0, next: 2000 });
      expect(cardLine(s.next).balance).toBe(3000);
    });

    it("takes a purchase from checking off the shortfall when it was really on the card", () => {
      const s = setUp(2000, true);
      expect([td(), left(s.food)]).toEqual([47000, -1000]);
      moveTo(s.bought, s.next);
      expect(now(s)).toEqual({ td: 48000, food: 0, old: 0, next: 2000 });
    });

    it("can't be undone once the old card left the budget, but can be moved back", () => {
      const s = setUp();
      const { actionId } = moveTo(s.bought, s.next);
      onBudget(s.old, false);
      onBudget(s.old, true);
      expect(() => undo(actionId)).toThrow(/Move them back/);
      expect([left(s.food), cardLine(s.next).available]).toEqual([7000, 3000]);
    });

    it("stays spent when the new card leaves and comes back", () => {
      const s = setUp();
      moveTo(s.bought, s.next);
      onBudget(s.next, false);
      onBudget(s.next, true);
      expect(now(s)).toEqual({ td: 43000, food: 7000, old: 0, next: 0 });
    });

    it("keeps a card from being switched back under it", () => {
      const s = setUp();
      const other = account("Spare Account", "checking");
      const version = () => L.getAccount(other)!.version as number;
      const { actionId } = run({ type: "updateAccount", id: other, version: version(), accountType: "credit" });
      moveTo(s.bought, other);
      expect(() => undo(actionId)).toThrow(/Move those first/);
      expect(left(s.food)).toBe(7000);
    });
  });

  it.each(["leaves", "is deleted", "leaves and comes back"])("leaves the card it had paid as it was when the paying card %s", (how) => {
    const chk = account("Everyday Checking", "checking", 50000);
    const owing = account("Test Card", "credit", -5000);
    const paying = account("Summit Card", "credit");
    start();
    transfer(paying, owing, 1000);
    const before = { td: td(), available: cardLine(owing).available };
    if (how === "is deleted") run({ type: "deleteAccount", id: paying, version: L.getAccount(paying)!.version as number, confirm: "Summit Card" });
    else {
      onBudget(paying, false);
      if (how === "leaves and comes back") onBudget(paying, true);
    }
    expect(view().negative).toEqual([]);
    expect({ td: td(), available: cardLine(owing).available }).toEqual(before);
    nextDay();
    move(null, card(owing), 500);
    expect(cardLine(owing)).toMatchObject({ available: 500 });
    expectEquation([chk]);
  });

  it("is undone and redone", () => {
    const s = setUp();
    const off = figures();
    const { actionId } = onBudget(s.x, true);
    const on = figures();
    const redo = undo(actionId);
    expect(figures()).toEqual(off);
    undo(redo);
    expect(figures()).toEqual(on);
  });
});

describe("undoing a level change with an overspent part", () => {
  function parts() {
    const chk = account("Everyday Checking", "checking", 9000);
    const home = cat("Test Home");
    const a = cat("Test A", home);
    const b = cat("Test B", home);
    return { chk, home, a, b };
  }

  it("is allowed straight after making them one envelope", () => {
    const s = parts();
    start();
    level(s.home, true);
    move(null, env(s.a), 5000);
    move(null, env(s.b), 4000);
    add(s.chk, -10000, s.a);
    const before = td();
    undo(level(s.home, false).actionId);
    expect(td()).toBe(before);
  });

  it("is redone straight after undoing the split", () => {
    const s = parts();
    start();
    move(null, env(s.home), 9000);
    const split = level(s.home, true).actionId;
    add(s.chk, -10000, s.a);
    const before = td();
    undo(undo(split));
    expect(td()).toBe(before);
  });
});

describe("more of what the spec lists", () => {
  function tree() {
    const chk = account("Everyday Checking", "checking", 100000);
    const home = cat("Test Home");
    const kitchen = cat("Test Kitchen", home);
    const other = cat("Test Other");
    start();
    return { chk, home, kitchen, other };
  }
  const imported = (accountId: string, date: string, amount: number, pending: boolean) => {
    tick();
    L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions: [{ externalId: "p1", date, amount, description: "HARDWARE STORE", pending }] }] });
    return L.listTransactions({ accountId }).find((t) => t.bank_description === "HARDWARE STORE")!;
  };

  it("adds nothing when the envelope moved or the one it moves into isn't in use", () => {
    const t = tree();
    move(null, env(t.other), 700);
    add(t.chk, -200, t.kitchen);
    catCommand("moveCategory", t.other, { parentId: t.home, index: 0 });
    expect(line(t.home)).toMatchObject({ available: 700 });
    expect(td()).toBe(100000 - 200 - 700);
    const third = cat("Test Third");
    const fourth = cat("Test Fourth");
    const before = td();
    catCommand("moveCategory", third, { parentId: fourth, index: 0 });
    expect(line(fourth).inUse).toBe(false);
    expect(td()).toBe(before);
  });

  it("takes a pending row that posts with another date and amount out of its envelope across a split", () => {
    const t = tree();
    move(null, env(t.home), 5000);
    const row = imported(t.chk, "2026-12-01", -1000, true);
    run({ type: "categorize", id: row.id, version: row.version, categoryId: t.kitchen });
    run({ type: "approve", id: row.id, version: L.getTransaction(row.id)!.version });
    level(t.home, true);
    goTo("2026-12-03");
    imported(t.chk, "2026-11-30", -1200, false);
    expectEquation([t.chk]);
    expect(td()).toBe(96000);
  });

  it("keeps what was put in on the day of a split with what each envelope started with", () => {
    const t = tree();
    add(t.chk, -600, t.kitchen, "2026-11-10");
    move(null, env(t.home), 5000);
    level(t.home, true);
    expect(line(t.home)).toMatchObject({ putIn: 5000, changed: 0, available: 5000, other: true });
  });

  it("takes nothing from an envelope while a split that no longer adds up waits", () => {
    const t = tree();
    move(null, env(t.home), 5000);
    const row = imported(t.chk, "2026-12-01", -1000, true);
    run({ type: "split", id: row.id, version: row.version, splits: [{ categoryId: t.kitchen, amount: -600 }, { categoryId: t.home, amount: -400 }] });
    run({ type: "approve", id: row.id, version: L.getTransaction(row.id)!.version });
    const posted = imported(t.chk, "2026-12-01", -1500, false);
    expect(posted.amount).toBe(-1500);
    expectEquation([t.chk]);
    // The bank's change took the approval back, so the whole row is uncategorized until it is fixed.
    expect(left(t.home)).toBe(5000);
    expect(td()).toBe(95000);
    const now = L.getTransaction(row.id)!;
    run({ type: "split", id: row.id, version: now.version, splits: [{ categoryId: t.kitchen, amount: -900 }, { categoryId: t.home, amount: -600 }] });
    run({ type: "approve", id: row.id, version: L.getTransaction(row.id)!.version });
    expectEquation([t.chk]);
    expect(left(t.home)).toBe(3500);
  });

  it("leaves a row out of its envelope until it is approved, from a bank account and on a card", () => {
    const t = tree();
    const visa = account("Visa", "credit");
    move(null, env(t.home), 5000);
    const bank = imported(t.chk, "2026-12-01", -1000, false);
    run({ type: "categorize", id: bank.id, version: bank.version, categoryId: t.kitchen });
    tick();
    L.importBatch({ source: "test:visa", accounts: [{ accountId: visa, transactions: [{ externalId: "v1", date: "2026-12-01", amount: -700, description: "DINER", pending: false }] }] });
    const onCard = L.listTransactions({ accountId: visa }).find((x) => x.bank_description === "DINER")!;
    run({ type: "categorize", id: onCard.id, version: onCard.version, categoryId: t.kitchen });
    expect(left(t.home)).toBe(5000);
    expect(td()).toBe(balance(t.chk) - 5000 - 700);
    expect(cardLine(visa).available).toBe(700);
    expect(view().unapproved).toMatchObject({ count: 2, amount: 1700 });
    const approve = (id: string) => run({ type: "approve", id, version: L.getTransaction(id)!.version }).actionId;
    approve(onCard.id);
    const last = approve(bank.id);
    expect(left(t.home)).toBe(3300);
    expect(td()).toBe(balance(t.chk) - 3300 - 700);
    expect(view().unapproved).toMatchObject({ count: 0, amount: 0 });
    expectEquation([t.chk]);
    undo(last);
    expect(left(t.home)).toBe(4300);
    expect(td()).toBe(balance(t.chk) - 4300 - 700);
  });

  /** A bank row filed in a category and still waiting for approval. */
  const waitingRow = (chk: string, category: string) => {
    const row = imported(chk, "2026-12-01", -1000, false);
    run({ type: "categorize", id: row.id, version: row.version, categoryId: category });
    return row.id;
  };
  const approveRow = (id: string) => run({ type: "approve", id, version: L.getTransaction(id)!.version });

  it("charges a row dated before a new group once, to To distribute, when approved after it", () => {
    const t = tree();
    move(null, env(t.home), 5000);
    const id = waitingRow(t.chk, t.kitchen);
    goTo("2026-12-03");
    level(t.home, true);
    const before = td();
    approveRow(id);
    expect(td()).toBe(before);
    expect(line(t.home).available).toBe(5000);
    expectEquation([t.chk]);
  });

  it.each(["merge", "hide", "move", "stop"] as const)("misplaces nothing on %s with a row waiting", (change) => {
    const t = tree();
    move(null, env(t.home), 5000);
    move(null, env(t.other), 700);
    const id = waitingRow(t.chk, t.other);
    if (change === "merge") catCommand("deleteCategory", t.other, { mergeInto: t.home });
    else if (change === "hide") catCommand("setCategoryHidden", t.other, { hidden: true });
    else if (change === "move") catCommand("moveCategory", t.other, { parentId: t.home, index: 0 });
    else run({ type: "stopBudget" });
    if (change !== "stop") expectEquation([t.chk]);
    // Approving afterwards takes the row from To distribute or from one envelope, never both.
    const available = () => view().lines.filter((l) => l.kind === "envelope" && l.inUse).reduce((n, l) => n + Math.max(l.available ?? 0, 0), 0);
    const sum = td() + available();
    approveRow(id);
    expect(td() + available()).toBe(sum);
    if (change !== "stop") expectEquation([t.chk]);
  });

  it("ends the same whether rows were approved at once or later, in either order", () => {
    const figuresOf = (order: "at once" | "forward" | "backward") => {
      L = new Ledger(openDb(":memory:"));
      goTo("2026-12-01");
      const t = tree();
      move(null, env(t.home), 5000);
      move(null, env(t.other), 700);
      const rows = [waitingRow(t.chk, t.kitchen)];
      const second = L.importBatch({ source: "test:bank", accounts: [{ accountId: t.chk, transactions: [{ externalId: "p2", date: "2026-12-01", amount: -900, description: "SECOND SHOP", pending: false }] }] });
      void second;
      const other = L.listTransactions({ accountId: t.chk }).find((x) => x.bank_description === "SECOND SHOP")!;
      run({ type: "categorize", id: other.id, version: other.version, categoryId: t.other });
      rows.push(other.id);
      if (order === "at once") rows.forEach(approveRow);
      goTo("2026-12-05");
      if (order === "forward") rows.forEach(approveRow);
      if (order === "backward") [...rows].reverse().forEach(approveRow);
      return [td(), ...view().lines.filter((l) => l.kind === "envelope").map((l) => `${l.name} ${l.available}`)];
    };
    const at = figuresOf("at once");
    expect(figuresOf("forward")).toEqual(at);
    expect(figuresOf("backward")).toEqual(at);
  });

  it("lets only the first of two people distributing at once through", () => {
    const t = tree();
    const seen = last();
    distribute([[env(t.home), 100]]);
    expect(() => run({ type: "distribute", amounts: [{ to: env(t.home), amount: 100 }], date: day, lastMoveId: seen })).toThrow(ConflictError);
  });

  it("starts again on the day it stopped with nothing in the envelopes", () => {
    const t = tree();
    move(null, env(t.home), 5000);
    run({ type: "stopBudget" });
    expect(td()).toBe(100000);
    move(null, env(t.home), 300);
    expect(left(t.home)).toBe(300);
    expectEquation([t.chk]);
  });
});

it("keeps the budget in a gmoney file that can be opened again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gmoney-budget-"));
  try {
    L = Ledger.open(join(dir, "ledger.db"));
    account("Everyday Checking", "checking", 10000);
    const food = cat("Test Food");
    start();
    move(null, env(food), 2000);
    const before = view();
    const copy = join(dir, "copy.gmoney");
    await writeGmoneyFile(join(dir, "ledger.db"), copy);
    cleanOutsideDatabase(copy);
    L = Ledger.open(copy);
    expect(view()).toEqual(before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("what the screen is told about habits and overages", () => {
  const line = (id: string) => view().lines.find((l) => l.categoryId === id && l.kind === "envelope")!;

  it("gives a usual month, how long the rest lasts, and nothing for one seldom bought from", () => {
    goTo("2026-03-10");
    const bank = account("Checking", "checking", 500_000);
    const [food, rent] = [cat("Groceries"), cat("Rent")];
    for (const month of ["09", "10", "11", "12"]) for (const d of ["02", "09", "16"]) add(bank, -10_000, food, `2025-${month}-${d}`);
    for (const month of ["01", "02"]) for (const d of ["02", "09", "16"]) add(bank, -10_000, food, `2026-${month}-${d}`);
    add(bank, -90_000, rent, "2026-02-01");
    start();
    distribute([[env(food), 60_000], [env(rent), 90_000]]);
    expect(line(food)).toMatchObject({ usual: 30_000, everyday: true, days: 60 });
    expect(line(rent)).toMatchObject({ everyday: false, days: null });
  });

  it("names an envelope that went over on a card this month, with the card", () => {
    goTo("2026-03-10");
    account("Checking", "checking", 500_000);
    const visa = account("Visa", "credit");
    const dining = cat("Dining out");
    start();
    distribute([[env(dining), 5_000]]);
    nextDay();
    expect(view().wentOver).toEqual([]);
    add(visa, -8_000, dining);
    expect(view().wentOver).toEqual([{ categoryId: dining, name: "Dining out", amount: 3_000, date: day, cards: [{ accountId: visa, amount: 3_000, days: [{ date: day, amount: 3_000 }] }] }]);
    goTo("2026-04-02");
    expect(view().wentOver).toEqual([]);
  });

  it("splits an overage by card, and takes refunds off it", () => {
    goTo("2026-03-10");
    account("Checking", "checking", 500_000);
    const [visa, store] = [account("Visa", "credit"), account("Store", "credit")];
    const dining = cat("Dining out");
    start();
    distribute([[env(dining), 1_000]]);
    nextDay();
    add(visa, -4_000, dining);
    add(store, -2_000, dining);
    const over = () => view().wentOver[0];
    expect(over()!.amount).toBe(5_000);
    expect(Object.fromEntries(over()!.cards.map((c) => [c.accountId, c.amount]))).toEqual(visa < store ? { [visa]: 3_000, [store]: 2_000 } : { [visa]: 4_000, [store]: 1_000 });
    nextDay();
    add(visa, 4_000, dining);
    add(store, 2_000, dining);
    expect(view().wentOver).toEqual([]);
  });

  it("counts a new overage in full after a refund of last month's debt", () => {
    goTo("2026-02-10");
    account("Checking", "checking", 500_000);
    const visa = account("Visa", "credit");
    const dining = cat("Dining out");
    start();
    distribute([[env(dining), 1_000]]);
    nextDay();
    add(visa, -6_000, dining);
    goTo("2026-03-03");
    add(visa, 5_000, dining);
    goTo("2026-03-10");
    add(visa, -3_000, dining);
    expect(view().wentOver[0]!.cards).toEqual([{ accountId: visa, amount: 3_000, days: [{ date: day, amount: 3_000 }] }]);
  });

  it("gives a day once, when a move of categories cuts it in two", () => {
    goTo("2026-03-10");
    account("Checking", "checking", 500_000);
    const visa = account("Visa", "credit");
    const [dining, pastimes, hobbies] = [cat("Dining out"), cat("Pastimes"), cat("Hobbies")];
    const games = cat("Board games", pastimes);
    start();
    distribute([[env(dining), 1_000], [env(pastimes), 2_000], [env(hobbies), 2_000]]);
    nextDay();
    add(visa, -500, games);
    add(visa, -6_000, dining);
    catCommand("moveCategory", games, { parentId: hobbies, index: 0 });
    add(visa, -3_000, dining);
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM envelope_moves WHERE kind = 'adjust'")!.n).toBeGreaterThan(0);
    const over = view().wentOver.find((w) => w.categoryId === dining)!;
    expect(over.cards[0]!.days).toEqual([{ date: day, amount: 8_000 }]);
  });

  it("keeps each day's overage apart, and takes a refund off the latest", () => {
    goTo("2026-03-10");
    account("Checking", "checking", 500_000);
    const visa = account("Visa", "credit");
    const dining = cat("Dining out");
    start();
    distribute([[env(dining), 1_000]]);
    nextDay();
    const first = day;
    add(visa, -6_000, dining);
    nextDay();
    add(visa, -3_000, dining);
    const second = day;
    const days = () => view().wentOver[0]!.cards[0]!.days;
    expect(days()).toEqual([{ date: first, amount: 5_000 }, { date: second, amount: 3_000 }]);
    nextDay();
    add(visa, 4_000, dining);
    expect(days()).toEqual([{ date: first, amount: 4_000 }]);
  });
});

describe("a card's details", () => {
  const detail = (accountId: string) => L.cardDetail(accountId, { today: day, from: "2026-12-01" });
  const list = (accountId: string) => detail(accountId).activity.map((a) => [a.kind, a.amount, a.of, a.payee]).reverse();
  /** What the lines add up to is what is set aside, less what the card is over. */
  const expectSum = (accountId: string) => {
    const d = detail(accountId);
    expect(d.activity.reduce((n, a) => n + a.amount, 0)).toBe(d.card.setAside + Math.min(d.card.available, 0));
  };
  /** A card, an envelope with $40 for the next day, and cash. */
  function setUp(given = 4000) {
    const chk = account("Everyday Checking", "checking", 500000);
    const visa = account("Summit Card", "credit");
    const food = cat("Test Food");
    start();
    distribute([[env(food), given]]);
    nextDay();
    return { chk, visa, food };
  }

  it("lists what went into and out of its envelope", () => {
    const { chk, visa, food } = setUp(100000);
    const dining = cat("Test Dining");
    distribute([[env(dining), 20000]]);
    nextDay();
    add(visa, -80000, food, day, "Green Basket");
    nextDay();
    add(visa, -30200, dining, day, "Noodle House");
    nextDay();
    transfer(chk, visa, 80000);
    expect(list(visa)).toEqual([
      ["purchase", 80000, null, "Green Basket"],
      ["purchase", 20000, 30200, "Noodle House"],
      ["payment", -80000, null, expect.anything()],
    ]);
    expectSum(visa);
  });

  it("shows the purchase added first as the covered one", () => {
    const { visa, food } = setUp();
    add(visa, -4000, food, day, "First");
    add(visa, -4000, food, day, "Second");
    expect(list(visa)).toEqual([
      ["purchase", 4000, null, "First"],
      ["purchase", 0, 4000, "Second"],
    ]);
    expectSum(visa);
  });

  it("shows what a refund came to when the envelope gets less, or nothing", () => {
    const { visa, food } = setUp();
    add(visa, -7000, food, day, "Shop");
    nextDay();
    add(visa, 2000, food, day, "Return");
    expect(list(visa).at(-1)).toEqual(["refund", 0, 2000, "Return"]);
    expectSum(visa);
  });

  it("calls a purchase with a refund part a purchase", () => {
    const { visa, food } = setUp();
    const other = cat("Test Coupons");
    const id = add(visa, -7000, null, day, "Shop");
    const version = q.get(L.db, "SELECT version FROM transactions WHERE id = ?", id)!.version as number;
    run({ type: "split", id, version, splits: [{ categoryId: food, amount: -7500 }, { categoryId: other, amount: 500 }] });
    // $40 of the $75 was covered, and the coupon took $5 of that back out.
    expect(list(visa)).toEqual([["purchase", 3500, 7000, "Shop"]]);
    expectSum(visa);
  });

  it("shows uncategorized spending and money put in", () => {
    const { visa, food } = setUp();
    add(visa, -5000, food, day, "Shop");
    add(visa, -700, null, day, "Unfiled");
    move(null, card(visa), 500);
    expect(list(visa).map((r) => [r[0], r[1]])).toEqual(expect.arrayContaining([["purchase", 700], ["put", 500]]));
    expectSum(visa);
  });

  it("shows only what a payment took while nobody had budgeted", () => {
    const chk = account("Everyday Checking", "checking", 500000);
    const visa = account("Summit Card", "credit", 50000);
    start();
    add(visa, -1000, null, day, "Shop");
    transfer(chk, visa, 30000);
    expect(list(visa).at(-1)).toMatchObject(["payment", -1000, 30000, expect.anything()]);
    expectSum(visa);
  });

  it("has a line for each balance transfer, and adds up after paying too much", () => {
    const chk = account("Everyday Checking", "checking", 500000);
    const [one, two, three] = ["Summit Card", "Store Card", "Third Card"].map((n) => account(n, "credit")) as [string, string, string];
    start();
    distribute([[env(cat("Test Food")), 100]]);
    nextDay();
    add(one, -10000, null, day, "Shop");
    add(two, -10000, null, day, "Shop");
    add(three, -10000, null, day, "Shop");
    nextDay();
    // The first card is paid by the other two on one day.
    transfer(two, one, 4000);
    transfer(three, one, 3000);
    expect(detail(one).activity.filter((a) => a.kind === "to-card").map((a) => [a.other, a.amount]).sort()).toEqual([["Store Card", -4000], ["Third Card", -3000]]);
    expect(detail(two).activity[0]).toMatchObject({ kind: "from-card", amount: 4000, other: "Summit Card" });
    nextDay();
    transfer(chk, one, 9000);
    expect(cardLine(one).available).toBeLessThan(0);
    for (const c of [one, two, three]) expectSum(c);
  });
});
