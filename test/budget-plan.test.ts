/** What the Distribute step shows as taken from To distribute is what saving it takes. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Ledger, openDb, type Command } from "../packages/core/src/index.ts";
import { planAmounts, planKey, planTotal, takes, withSuggested } from "../apps/web/src/budget/plan.ts";

let L: Ledger;
let clock: number;
const run = (cmd: Command) => {
  vi.setSystemTime((clock += 1000));
  return L.execute(cmd).result as any;
};
const goTo = (day: string) => vi.setSystemTime((clock = Date.parse(`${day}T12:00:00.000Z`)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  goTo("2026-08-01");
  L = new Ledger(openDb(":memory:"));
});
afterEach(() => vi.useRealTimers());

it("agrees with the server: a group's bill without a line, a negative one, one not in use with a refund, a card over", () => {
  const account = (name: string, accountType: string, startingBalance?: number) => run({ type: "createAccount", name, accountType, ...(startingBalance ? { startingBalance, startingDate: "2026-07-31" } : {}) }).id as string;
  const cat = (name: string, parentId: string | null = null) => run({ type: "createCategory", parentId, name }).id as string;
  const add = (accountId: string, amount: number, categoryId: string | null, date: string, payee: string) => run({ type: "addTransaction", accountId, date, amount, categoryId, payee });
  const chk = account("Everyday Checking", "checking", 1000000);
  const visa = account("Test Card", "credit");
  const home = cat("Test Home");
  cat("Test Repairs", home);
  run({ type: "setEnvelopeLevel", categoryId: home, split: true, version: 0 });
  const food = cat("Test Food");
  const gifts = cat("Test Gifts");
  const fun = cat("Test Fun");
  for (const month of ["09", "10", "11"]) add(chk, -50000, home, `2026-${month}-05`, "Landlord");
  goTo("2026-11-30");
  run({ type: "moveMoney", from: null, to: { categoryId: food }, amount: 1000, date: "2026-11-30", lastMoveId: null });
  goTo("2026-12-01");
  const view = () => L.budgetView({ today: "2026-12-01" });
  add(chk, -4000, food, "2026-12-01", "Grocer");
  add(chk, 2500, gifts, "2026-12-01", "Shop");
  add(visa, -900, fun, "2026-12-01", "Cinema");
  const paid = add(chk, -1500, null, "2026-12-01", "Card payment").id as string;
  run({ type: "markTransfer", id: paid, version: 1, accountId: visa });
  expect(view().negative.map((n) => n.accountId)).toContain(visa);

  const before = view();
  const items = L.suggestSplit({ today: "2026-12-01" }).items;
  expect(items.some((i) => i.categoryId === home)).toBe(true);
  expect(before.lines.some((l) => l.categoryId === home && l.kind === "envelope")).toBe(false);
  const shown = withSuggested(before, items);
  const add_ = Object.fromEntries(items.map((i) => [planKey(i), i.amount]));
  Object.assign(add_, { [`c:${gifts}`]: 700, [`c:${fun}`]: 1500, [`a:${visa}`]: 600 });
  const amounts = planAmounts(shown, add_).map(({ to, amount }) => ({ to, amount }));
  expect(amounts.map((a) => planKey({ categoryId: null, ...a.to })).sort()).toEqual(Object.keys(add_).sort());
  run({ type: "distribute", amounts, date: "2026-12-01", lastMoveId: before.lastMoveId });
  expect(planTotal(shown, add_)).toBe(before.toDistribute.amount - view().toDistribute.amount);
  expect(takes(-3000, true, 1000)).toBe(0);
});

it("agrees on an \"other\" line refunded earlier in the month, seen by week", () => {
  const chk = run({ type: "createAccount", name: "Everyday Checking", accountType: "checking", startingBalance: 1000000, startingDate: "2026-07-31" }).id as string;
  const home = run({ type: "createCategory", parentId: null, name: "Test Home" }).id as string;
  run({ type: "createCategory", parentId: home, name: "Test Repairs" });
  run({ type: "setEnvelopeLevel", categoryId: home, split: true, version: 0 });
  const add = (amount: number, date: string, payee: string) => run({ type: "addTransaction", accountId: chk, date, amount, categoryId: home, payee });
  for (const month of ["09", "10", "11"]) add(-50000, `2026-${month}-20`, "Landlord");
  goTo("2026-12-16");
  add(3000, "2026-12-02", "Refund");
  const view = () => L.budgetView({ today: "2026-12-16", from: "2026-12-14", to: "2026-12-20" });
  const before = view();
  const items = L.suggestSplit({ today: "2026-12-16" }).items;
  expect(items.map((i) => i.categoryId)).toContain(home);
  const shown = withSuggested(before, items);
  const amounts = Object.fromEntries(items.map((i) => [planKey(i), i.amount]));
  run({ type: "distribute", amounts: planAmounts(shown, amounts).map(({ to, amount }) => ({ to, amount })), date: "2026-12-16", lastMoveId: before.lastMoveId });
  expect(planTotal(shown, amounts)).toBe(before.toDistribute.amount - view().toDistribute.amount);
});
