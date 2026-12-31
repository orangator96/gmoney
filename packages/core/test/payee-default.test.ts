import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { categorize, defaultOf } from "../src/categorize.ts";

let L: Ledger;
let chk: string;
let card: string;
let day = 1;

const run = (cmd: Command) => L.execute(cmd, "user");
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const rta = () => L.listCategories().find((c) => c.role === "ready_to_assign")!.id;
/** A hand-entered row on its own day, so the order is clear. */
const add = (accountId: string, payee: string, categoryId: string | null, amount = -1250) =>
  run({ type: "addTransaction", accountId, date: `2026-11-${String(day++).padStart(2, "0")}`, amount, payee, categoryId }).result as { id: string };
const guess = (description: string, amount = -900, accountId: string | null = card) =>
  categorize(L, { description, key: description.toUpperCase(), payeeId: null, amount, accountId });
const sync = (accountId: string, rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions: rows }] });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  day = 1;
  chk = (run({ type: "createAccount", name: "Checking", startingBalance: 0, startingDate: "2026-10-01" }).result as any).id;
  card = (run({ type: "createAccount", name: "Card", accountType: "credit", startingBalance: 0, startingDate: "2026-10-01" }).result as any).id;
});

describe("the 2-of-3 walk", () => {
  it("starts with the first category and moves only when 2 of the last 3 agree on another", () => {
    expect(defaultOf([])).toBeNull();
    expect(defaultOf(["a"])).toEqual({ categoryId: "a", confidence: 1 });
    expect(defaultOf(["a", "b"])!.categoryId).toBe("a");
    expect(defaultOf(["a", "b", "b"])!.categoryId).toBe("b");
    expect(defaultOf(["a", "b", "a", "b"])!.categoryId).toBe("b");
    expect(defaultOf(["a", "b", "c"])!.categoryId).toBe("a");
    expect(defaultOf(["a", "b", "c", "b"])!.categoryId).toBe("b");
    // Once moved it stays: one odd row later doesn't move it back.
    expect(defaultOf(["a", "b", "b", "a"])).toEqual({ categoryId: "b", confidence: 0.67 });
  });
});

describe("a payee's default category", () => {
  it("one odd purchase doesn't move it; the second time does", () => {
    const gro = cat("Groceries");
    const home = cat("Household");
    add(card, "Target", gro);
    add(card, "Target", gro);
    add(card, "Target", home);
    expect(guess("TARGET")).toMatchObject({ categoryId: gro, source: "history" });
    add(card, "Target", home);
    expect(guess("TARGET")).toMatchObject({ categoryId: home, source: "history", confidence: 0.67 });
  });

  it("leaves out splits, transfers, gmoney's own unreviewed guesses and inflows to checking", () => {
    const gro = cat("Groceries");
    const home = cat("Household");
    add(card, "Grocer", gro);
    // A split counts for nothing, whatever its parent row says.
    for (let i = 0; i < 2; i++) {
      const t = add(card, "Grocer", home);
      run({ type: "split", id: t.id, version: L.getTransaction(t.id)!.version, splits: [{ categoryId: home, amount: -1000 }, { categoryId: gro, amount: -250 }] });
    }
    expect(guess("GROCER").categoryId).toBe(gro);
    // A refund into checking is Ready to Assign, not something Grocer says about spending.
    add(chk, "Grocer", rta(), 5000);
    add(chk, "Grocer", rta(), 5000);
    expect(guess("GROCER").categoryId).toBe(gro);
    // Rows the bank brought in with a guess nobody looked at don't teach anything.
    sync(card, [
      { externalId: "c1", date: "2026-12-01", amount: -700, description: "GROCER", pending: false },
      { externalId: "c2", date: "2026-12-02", amount: -800, description: "GROCER", pending: false },
    ]);
    const waiting = L.listTransactions({ accountId: card }).filter((t: any) => !t.approved);
    expect(waiting.length).toBe(2);
    expect(waiting.every((t: any) => t.category_id === gro && t.category_source === "history")).toBe(true);
    expect(guess("GROCER").categoryId).toBe(gro);
  });
});

describe("inflows", () => {
  it("money into an on-budget checking account goes to Ready to Assign; into a card it follows the payee", () => {
    const gro = cat("Groceries");
    add(card, "Trader Joes", gro);
    expect(guess("TRADER JOES", 1200, chk)).toMatchObject({ categoryId: rta(), source: "inflow" });
    expect(guess("TRADER JOES", 1200, card)).toMatchObject({ categoryId: gro, source: "history" });
    expect(guess("TRADER JOES", -1200, chk)).toMatchObject({ categoryId: gro, source: "history" });
    // A tracking-only account takes no category, so its inflows aren't income to assign.
    const brokerage = (run({ type: "createAccount", name: "Cash stash", accountType: "cash", onBudget: false }).result as any).id;
    expect(guess("TRADER JOES", 1200, brokerage).source).toBeNull();
  });

  it("a rule still wins over Ready to Assign", () => {
    run({ type: "createRule", pattern: "INTEREST", categoryId: cat("Groceries") });
    expect(guess("INTEREST PAID", 42, chk)).toMatchObject({ source: "rule" });
  });

  it("on import, a paycheck into checking is guessed Ready to Assign and says so in its history", () => {
    sync(chk, [{ externalId: "p1", date: "2026-12-05", amount: 250000, description: "ACME CORP PAYROLL", pending: false }]);
    const t = L.listTransactions({ accountId: chk }).find((x: any) => x.bank_description === "ACME CORP PAYROLL")!;
    expect(t).toMatchObject({ category_id: rta(), category_source: "inflow", approved: false });
    const h = L.transactionDetail(t.id)!.history;
    expect(h.find((e: any) => e.kind === "category_guessed")).toMatchObject({ how: "inflow" });
  });
});

describe("bringing the waiting rows up to date", () => {
  it("reads a payee's history again once a row with a picked category moves to it", () => {
    const acct = (run({ type: "createAccount", name: "Memo card", accountType: "credit" }).result as any).id;
    const row = (description: string, day: number): ImportTx => ({ externalId: `m${day}`, date: `2026-03-0${day}`, amount: -900, description, pending: false });
    sync(acct, [row("CORNER CAFE", 1), row("GROVE MARKET", 2), row("CORNER CAFE", 3)]);
    const rows = () => L.listTransactions({ accountId: acct }).filter((t) => !t.is_starting_balance).sort((a, b) => a.date.localeCompare(b.date));
    const [first, market] = rows();
    run({ type: "categorize", id: market!.id, version: market!.version, categoryId: cat("Household") });
    // The market's description is now learned as the cafe, so the refresh renames that row, and its picked category joins the cafe's past.
    q.run(L.db, "INSERT INTO payee_aliases (key, payee_id) VALUES ('GROVE MARKET', ?)", first!.payee_id);
    L.refreshWaiting();
    expect(rows().map((t) => t.category_id === cat("Household"))).toEqual([false, true, true]);
  });
});

describe("money coming in, with income categories", () => {
  const under = (name: string) => (run({ type: "createCategory", name, parentId: rta() }).result as { id: string }).id;
  const paid = (amount = 200000) => guess("ACME", amount, chk);

  it("follows the payee's past income: one paycheck for a new payee, two after a past in Ready to Assign", () => {
    const salary = under("Salary");
    expect(paid()).toMatchObject({ categoryId: rta(), source: "inflow" });
    add(chk, "Acme", salary, 200000);
    expect(paid()).toMatchObject({ categoryId: salary, source: "history" });
    add(chk, "Widgets", rta(), 5000);
    add(chk, "Widgets", salary, 5000);
    expect(guess("WIDGETS", 5000, chk)).toMatchObject({ categoryId: rta(), source: "inflow" });
    add(chk, "Widgets", salary, 5000);
    expect(guess("WIDGETS", 5000, chk)).toMatchObject({ categoryId: salary, source: "history" });
  });

  it("isn't moved by inflows filed as spending, and skips a hidden income category", () => {
    const salary = under("Salary");
    add(chk, "Acme", cat("Groceries"), 200000);
    expect(paid()).toMatchObject({ categoryId: rta(), source: "inflow" });
    add(chk, "Acme", salary, 200000);
    const node = L.listCategories().find((c) => c.id === salary)!;
    run({ type: "setCategoryHidden", id: salary, version: node.version, hidden: true });
    expect(paid()).toMatchObject({ categoryId: rta(), source: "inflow" });
  });
});
