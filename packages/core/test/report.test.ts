import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, activityKind, openDb, parseReportSettings, q, type Command, type ImportTx, type MoneyReport, type ReportSettings, type TransactionQuery } from "../src/index.ts";
import { subtreeIds } from "../src/categories.ts";
import { chooseInterval, intervalsIn, INTERVALS, periodBefore, presetRange } from "../src/report-dates.ts";

const TODAY = "2026-12-23";
const LAST3: ReportSettings = { dates: { from: "2026-10-01", to: "2026-12-31" }, accounts: "all" };

let L: Ledger;
let chk: string;
let card: string;
let broker: string;
let loan: string;

const run = (cmd: Command) => L.execute(cmd).result as any;
const account = (name: string, accountType: string) => run({ type: "createAccount", name, accountType }).id as string;
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const rta = () => L.listCategories().find((c) => c.role === "ready_to_assign")!.id;
const load = (accountId: string, ...rows: ImportTx[]) => L.importBatch({ source: `test:${accountId}`, accounts: [{ accountId, transactions: rows }] });
let n = 0;
const tx = (date: string, amount: number, description: string, pending = false): ImportTx => ({ externalId: `x${n++}`, date, amount, description, pending });
const row = (description: string) => L.listTransactions({}).find((t) => t.bank_description === description)!;
const approve = (description: string) => {
  const t = row(description);
  run({ type: "approve", id: t.id, version: t.version });
};
/** Chosen and approved, as a category has to be to count. */
const categorize = (description: string, category: string) => {
  const t = row(description);
  run({ type: "categorize", id: t.id, version: t.version, categoryId: category });
  approve(description);
};
const report = (settings: ReportSettings = LAST3, opts: { before?: boolean } = {}) => L.moneyReport(settings, { today: TODAY, ...opts });
const counted = (description: string, settings: ReportSettings = LAST3) =>
  L.listTransactions({ counted: "all", dateFrom: (settings.dates as { from: string }).from }).some((t) => t.bank_description === description);
const leftOut = () => L.listTransactions({ counted: "leftOut" }).map((t) => t.bank_description).sort();

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = account("Checking", "checking");
  card = account("Card", "credit");
  broker = account("Brokerage", "investment");
  loan = account("Car Loan", "loan");
});

/** Every row asked for by the spec's counting test. */
function seed() {
  load(
    chk,
    tx("2026-10-01", 300000, "PAYROLL"),
    tx("2026-10-03", -3000, "BIG STORE"),
    tx("2026-10-05", -8000, "DINER"),
    tx("2026-11-09", 2500, "DINER REFUND"),
    tx("2026-10-07", 400, "MYSTERY DEPOSIT"),
    tx("2026-10-08", -700, "MYSTERY CHARGE"),
    tx("2026-10-20", -5000, "CARD PAYMENT LINKED"),
    tx("2026-11-20", -6100, "ONLINE TRANSFER AWAITING"),
    tx("2026-11-21", -6200, "ONLINE TRANSFER CHOSEN"),
    tx("2026-12-02", -999, "PENDING PLACE", true),
    tx("2026-12-03", -111, "DELETED PLACE"),
    tx("2026-11-25", -45000, "AUTO LENDER"),
  );
  load(card, tx("2026-10-20", 5000, "CARD CREDIT LINKED"), tx("2026-10-22", 1200, "CARD CASH BACK"), tx("2026-10-23", -4400, "BOOKSHOP"));
  load(broker, tx("2026-10-10", 900, "DIVIDEND"), tx("2026-10-10", -900, "REINVESTMENT"), tx("2026-10-11", -5500, "PURCHASE OF FUND"), tx("2026-10-12", 5600, "SOLD FUND"), tx("2026-10-13", -250, "DIVIDEND PURCHASE"), tx("2026-10-14", -75, "ADVISORY FEE"), tx("2026-10-15", -4000, "TRANSFER TO BANK"));
  load(loan, tx("2026-11-26", 45000, "MONTHLY CREDIT"), tx("2026-11-27", -800, "LOAN INTEREST"));
  categorize("DINER", cat("Dining Out"));
  categorize("DINER REFUND", cat("Dining Out"));
  const big = row("BIG STORE");
  run({ type: "split", id: big.id, version: big.version, splits: [{ categoryId: cat("Groceries"), amount: -2000 }, { categoryId: cat("Dining Out"), amount: -1000 }] });
  approve("BIG STORE");
  approve("PAYROLL");
  const linked = row("CARD PAYMENT LINKED");
  if (!linked.transfer_peer_id) run({ type: "linkTransfer", id: linked.id, otherId: row("CARD CREDIT LINKED").id });
  categorize("ONLINE TRANSFER CHOSEN", cat("Groceries"));
  // Money into checking is guessed as Ready to Assign; this one is cleared, so it has no category.
  const mystery = row("MYSTERY DEPOSIT");
  run({ type: "categorize", id: mystery.id, version: mystery.version, categoryId: null });
  const gone = row("DELETED PLACE");
  L.db.prepare("UPDATE transactions SET deleted = 1 WHERE id = ?").run(gone.id);
  // A stored category on a tracking row means nothing, approved or not.
  L.db.prepare("UPDATE transactions SET category_id = ?, category_source = 'user', approved = 1 WHERE id = ?").run(cat("Groceries"), row("TRANSFER TO BANK").id);
}

const sumOf = (r: MoneyReport) => r.totals.in - r.totals.out;
const line = (r: MoneyReport, side: "in" | "out", name: string) => [...r[side].categories, ...r[side].tracking, ...(r[side].uncategorized ? [r[side].uncategorized!] : [])].find((l) => l.name === name)!;

describe("what counts", () => {
  it("follows the rule row by row, and in minus out is the sum of the counted rows", () => {
    seed();
    for (const d of ["PAYROLL", "BIG STORE", "DINER REFUND", "MYSTERY DEPOSIT", "ONLINE TRANSFER CHOSEN", "PENDING PLACE", "DIVIDEND", "DIVIDEND PURCHASE", "ADVISORY FEE", "CARD CASH BACK", "LOAN INTEREST"]) expect(counted(d), d).toBe(true);
    for (const d of ["CARD PAYMENT LINKED", "CARD CREDIT LINKED", "ONLINE TRANSFER AWAITING", "REINVESTMENT", "PURCHASE OF FUND", "SOLD FUND", "DELETED PLACE", "TRANSFER TO BANK"]) expect(counted(d), d).toBe(false);
    expect(leftOut()).toContain("ONLINE TRANSFER AWAITING");
    expect(leftOut()).toContain("TRANSFER TO BANK");
    const r = report();
    const rows = L.listTransactions({ counted: "all", dateFrom: r.from, dateTo: r.to });
    expect(sumOf(r)).toBe(rows.reduce((s, t) => s + t.amount, 0));
    expect(r.totals.net).toBe(sumOf(r));
    expect(r.counted).toBe(rows.length);
    expect(r.periods.reduce((s, p) => s + p.in - p.out, 0)).toBe(r.totals.net);
    for (const side of ["in", "out"] as const) {
      expect(r[side].amounts.reduce((a, b) => a + b, 0)).toBe(r[side].total);
      const top = [...r[side].categories.filter((c) => !c.parentId), ...r[side].tracking, ...(r[side].uncategorized ? [r[side].uncategorized!] : [])];
      expect(top.reduce((s, c) => s + c.total, 0)).toBe(r[side].total);
    }
  });

  it("puts each kind of row on its side", () => {
    seed();
    const r = report();
    // The refund lands on the day it arrived and lowers its category.
    expect(line(r, "out", "Dining Out").total).toBe(8000 + 1000 - 2500);
    expect(line(r, "out", "Dining Out").amounts).toEqual([9000, -2500, 0]);
    expect(line(r, "in", "Ready to Assign").total).toBe(300000);
    expect(line(r, "in", "Uncategorized").total).toBe(400);
    // Money into a card lowers uncategorized money out, and so does nothing else here.
    expect(line(r, "out", "Uncategorized").total).toBe(700 + 999 + 45000 + 4400 - 1200);
    expect(line(r, "in", "Brokerage").total).toBe(900);
    expect(line(r, "out", "Brokerage").total).toBe(250 + 75);
    // A loan works like a card: the unfound payment lowers its out instead of counting as income.
    expect(line(r, "out", "Car Loan").total).toBe(800 - 45000);
    expect(r.in.tracking.map((l) => l.name)).toEqual(["Brokerage"]);
  });

  it("counts a possible transfer once a person has said what it is, not on a guess", () => {
    load(chk, tx("2026-11-01", -5000, "ONLINE TRANSFER ONE"), tx("2026-11-02", -700, "ONLINE TRANSFER TWO"));
    load(card, tx("2026-11-03", 700, "PAYMENT THANK YOU"));
    const guess = L.db.prepare("UPDATE transactions SET category_id = ?, category_source = 'history' WHERE bank_description = ?");
    guess.run(cat("Groceries"), "ONLINE TRANSFER ONE");
    expect(report().totals.out).toBe(0);
    expect(report().leftOut.count).toBeGreaterThan(0);
    // A suggested pair counts both its rows in what was left out.
    expect(leftOut()).toEqual(["ONLINE TRANSFER ONE", "ONLINE TRANSFER TWO", "PAYMENT THANK YOU"]);
    expect(report().leftOut).toEqual({ count: 3, amount: 6400 });
    const t = row("ONLINE TRANSFER ONE");
    run({ type: "approve", id: t.id, version: t.version });
    expect(report().totals.out).toBe(5000);
  });

  it("puts a transfer older than history in neither figure", () => {
    load(card, tx("2026-10-01", 50000, "PAYMENT THANK YOU"));
    load(chk, tx("2026-11-01", -1200, "CORNER CAFE"));
    expect(row("PAYMENT THANK YOU").transfer_state).toBe("before_history");
    expect(report().totals).toEqual({ in: 0, out: 1200, net: -1200 });
    expect(report().leftOut).toEqual({ count: 0, amount: 0 });
    expect(leftOut()).toEqual([]);
    expect(counted("PAYMENT THANK YOU")).toBe(false);
  });

  it("works on an account's own setting: a tracking row outside an investment account counts its purchases", () => {
    load(loan, tx("2026-11-01", -900, "PURCHASE"));
    expect(report().out.total).toBe(900);
    const a = L.getAccount(broker)!;
    run({ type: "updateAccount", id: broker, version: a.version, onBudget: true });
    load(broker, tx("2026-11-02", -100, "BOUGHT FUND"));
    expect(report().out.total).toBe(1000);
  });

  it("keeps in minus out equal to the rows when a split no longer adds up", () => {
    seed();
    L.db.prepare("UPDATE splits SET amount = amount + 500 WHERE amount = -2000").run();
    const r = report();
    expect(sumOf(r)).toBe(L.listTransactions({ counted: "all" }).filter((t) => t.date >= "2026-10-01").reduce((s, t) => s + t.amount, 0));
    expect(L.listTransactions({ counted: "out", categoryIds: ["uncategorized"] }).map((t) => t.bank_description)).toContain("BIG STORE");
  });
});

describe("the totals tools and the report agree", () => {
  it("by category and by month", () => {
    seed();
    const r = report();
    const query: TransactionQuery = { dateFrom: r.from, dateTo: r.to, accountIds: r.accountIds };
    const all = L.summary(query);
    expect([all.totals.inflow, all.totals.outflow]).toEqual([r.totals.in, r.totals.out]);
    const months = L.summary(query, { groupBy: "month" }).groups;
    expect(months.map((g) => [g.inflow, g.outflow])).toEqual(r.periods.map((p) => [p.in, p.out]));
    const byCat = L.summary(query, { groupBy: "category" }).groups;
    for (const c of r.out.categories) {
      const g = byCat.find((x) => x.key === c.id);
      expect(g?.outflow ?? 0, c.name).toBe(c.own?.total ?? c.total);
    }
    // Uncategorized holds tracking rows there, which the report lists by account.
    const none = byCat.find((g) => g.key === null)!;
    const lines = (side: "in" | "out") => (r[side].uncategorized?.total ?? 0) + r[side].tracking.reduce((s, l) => s + l.total, 0);
    expect([none.inflow, none.outflow]).toEqual([lines("in"), lines("out")]);
    // With transfers asked for, the ones left out come back by their sign.
    const withTransfers = L.summary(query, { includeTransfers: true });
    expect(withTransfers.totals.net).toBe(L.listTransactions(query).filter((t) => !t.is_starting_balance && !["REINVESTMENT", "PURCHASE OF FUND", "SOLD FUND"].includes(t.bank_description!)).reduce((s, t) => s + t.amount, 0));
  });
});

describe("the list behind a number", () => {
  /** What the listed rows' matching parts add up to, signed like the report. */
  function listedSum(query: TransactionQuery, side: "in" | "out", categoryIds: (string | null)[] | null) {
    let sum = 0;
    for (const t of L.listTransactions(query)) {
      const splits = q.all(L.db, "SELECT category_id, amount FROM splits WHERE transaction_id = ?", t.id) as { category_id: string | null; amount: number }[];
      for (const p of splits.length && !t.tracking ? splits : [{ category_id: t.tracking ? null : t.category_id, amount: t.amount }]) {
        if (categoryIds && !categoryIds.includes(p.category_id)) continue;
        const owed = t.account_id === card || t.account_id === loan;
        const isIn = p.category_id === rta() || (p.category_id === null && p.amount > 0 && !owed);
        if (isIn !== (side === "in")) continue;
        sum += side === "in" ? p.amount : -p.amount;
      }
    }
    return sum;
  }

  it("holds exactly the rows that make it", () => {
    seed();
    const food = run({ type: "createCategory", parentId: null, name: "Eating" }).id;
    const child = run({ type: "createCategory", parentId: food, name: "Lunch" }).id;
    load(chk, tx("2026-11-11", -1300, "CAFE"), tx("2026-11-12", -600, "CANTEEN"));
    categorize("CAFE", food);
    categorize("CANTEEN", child);
    const r = report();
    const base: TransactionQuery = { dateFrom: r.from, dateTo: r.to, accountIds: r.accountIds };
    for (const c of r.out.categories) {
      const ids = subtreeIds(L.db, c.id!);
      expect(listedSum({ ...base, counted: "out", categoryIds: [c.id!] }, "out", ids), c.name).toBe(c.total);
    }
    const parent = r.out.categories.find((c) => c.id === food)!;
    expect(parent).toMatchObject({ total: 1900, own: { total: 1300 } });
    expect(listedSum({ ...base, counted: "out", categoryIds: [food], exactCategory: true }, "out", [food])).toBe(1300);
    expect(listedSum({ ...base, counted: "out", categoryIds: ["uncategorized"] }, "out", [null])).toBe(r.out.uncategorized!.total);
    expect(listedSum({ ...base, counted: "in", categoryIds: ["uncategorized"] }, "in", [null])).toBe(r.in.uncategorized!.total);
    for (const side of ["in", "out"] as const)
      for (const t of r[side].tracking) expect(listedSum({ ...base, accountIds: [t.id!], counted: side }, side, null), t.name).toBe(t.total);
    for (const side of ["in", "out"] as const) expect(listedSum({ ...base, counted: side }, side, null)).toBe(r[side].total);
    expect(L.pageTransactions({ ...base, counted: "unapproved" }).total).toBe(r.unapproved.count);
    const out = L.listTransactions({ ...base, counted: "leftOut" });
    expect(out.length).toBe(r.leftOut.count);
    expect(out.reduce((s, t) => s + Math.abs(t.amount), 0)).toBe(r.leftOut.amount);
  });

  it("asks one part to be both on the side and in the category", () => {
    load(chk, tx("2026-11-11", -1000, "MIXED"));
    const t = row("MIXED");
    run({ type: "split", id: t.id, version: t.version, splits: [{ categoryId: rta(), amount: 500 }, { categoryId: cat("Groceries"), amount: -1500 }] });
    approve("MIXED");
    const n2 = (query: TransactionQuery) => L.listTransactions(query).length;
    expect(n2({ counted: "in", categoryIds: [cat("Groceries")] })).toBe(0);
    expect(n2({ counted: "out", categoryIds: [cat("Groceries")] })).toBe(1);
    expect(n2({ counted: "in" })).toBe(1);
    expect(L.transactionFacets({ counted: "out" }, "category").length).toBeGreaterThan(0);
  });

  it("reads kinds in SQL the way the app does", () => {
    for (const d of ["DIVIDEND", "REINVESTMENT", "PURCHASE", "SOLD FUND", "DIVIDEND PURCHASE", "fees", "something else", "", null])
      expect(q.get(L.db, "SELECT activity_kind(?) AS k", d)!.k, String(d)).toBe(activityKind(d));
  });
});

describe("the detail a chart draws", () => {
  const detail = (settings: ReportSettings = LAST3) => L.moneyReport(settings, { today: TODAY, detail: true });
  const sum = (lines: { total: number }[]) => lines.reduce((s, l) => s + l.total, 0);
  /** A split over two categories, a refund, a row without a payee, an uncategorized deposit from a known payee. */
  function withExtras() {
    seed();
    load(chk, tx("2026-11-11", -1300, "CAFE"), tx("2026-11-12", -600, ""));
    categorize("CAFE", cat("Dining Out"));
    L.db.prepare("UPDATE transactions SET payee_id = NULL WHERE id = ?").run(row("").id);
    const none = row("");
    categorize("", cat("Groceries"));
  }

  it("adds up to each side's total, to each category's and in every interval", () => {
    withExtras();
    const r = detail();
    expect(r.in.uncategorized!.total).not.toBe(0);
    for (const side of ["in", "out"] as const) {
      const s = r[side];
      const all = [...s.payees!, ...(s.uncategorized ? [s.uncategorized] : []), ...s.tracking];
      expect(sum(all)).toBe(s.total);
      r.periods.forEach((period, i) => expect(all.reduce((t, l) => t + l.periods![i]!, 0)).toBe(period[side]));
      for (const c of s.categories) {
        expect(c.periods!.reduce((a, b) => a + b, 0)).toBe(c.total);
        const under = subtreeIds(L.db, c.id!);
        expect(sum(s.categories.filter((x) => under.includes(x.id!)).flatMap((x) => x.payees!))).toBe(c.total);
      }
    }
    expect(r.out.payees!.map((p) => p.name)).toContain("No payee");
    expect(r.whole).toBeUndefined();
    expect(report().out.payees).toBeUndefined();
  });

  it("lists exactly each payee's rows, those without a payee too", () => {
    withExtras();
    const r = detail();
    for (const side of ["in", "out"] as const) {
      const top = r[side].categories.filter((c) => !c.parentId).map((c) => c.id!);
      for (const p of r[side].payees!) {
        const rows = L.listTransactions({ dateFrom: r.from, dateTo: r.to, accountIds: r.accountIds, payeeIds: [p.id ?? "none"], categoryIds: top, counted: side });
        const parts = rows.flatMap((t) => {
          const splits = q.all(L.db, "SELECT category_id, amount FROM splits WHERE transaction_id = ?", t.id) as { category_id: string; amount: number }[];
          return splits.length ? splits : [{ category_id: t.category_id!, amount: t.amount }];
        });
        const listed = parts.filter((x) => x.category_id && (x.category_id === rta()) === (side === "in")).reduce((s, x) => s + x.amount, 0);
        expect(side === "in" ? listed : -listed, p.name).toBe(p.total);
      }
    }
  });

  it("gives the whole report's totals beside a chosen category, whose payees are its total", () => {
    withExtras();
    const whole = detail();
    const r = detail({ ...LAST3, categoryId: cat("Dining Out") });
    expect(r.whole).toEqual({ in: whole.totals.in, out: whole.totals.out });
    expect(sum(r.out.payees!)).toBe(r.out.total);
    expect(r.counted).toBe(report({ ...LAST3, categoryId: cat("Dining Out") }).counted);
  });
});

describe("a report's category", () => {
  it("keeps only its parts and those below, and refuses an unknown one", () => {
    seed();
    const r = report({ ...LAST3, categoryId: cat("Dining Out") });
    expect(r.totals).toMatchObject({ in: 0, out: 6500 });
    expect(r.counted).toBe(3);
    expect(() => report({ categoryId: "nope" })).toThrow(/category/);
  });
});

describe("accounts and dates", () => {
  it("follows presets and drops accounts that are gone", () => {
    const on = report({ accounts: "on-budget" });
    expect(on.accountIds.sort()).toEqual([chk, card].sort());
    expect(report({ accounts: "tracking" }).accountIds.sort()).toEqual([broker, loan].sort());
    expect(report({ accounts: [broker, "gone"] })).toMatchObject({ accounts: [broker], accountIds: [broker] });
    expect(report({ accounts: ["gone"] }).accounts).toBe("on-budget");
    const empty = new Ledger(openDb(":memory:"));
    expect(empty.moneyReport({ accounts: "tracking" }, { today: TODAY }).totals).toEqual({ in: 0, out: 0, net: 0 });
  });

  it("starts all time at the first counted row", () => {
    load(chk, tx("2024-03-05", -100, "OLD SHOP"), tx("2026-11-05", -100, "NEW SHOP"));
    const r = report({ dates: "all-time" });
    expect([r.from, r.to, r.interval]).toEqual(["2024-03-05", TODAY, "quarter"]);
    expect(r.columns.map((c) => c.from)).toEqual(r.periods.map((p) => p.from));
    expect(report({ dates: "all-time" }, { before: true }).before).toBeNull();
  });

  it("cuts the table's columns as the chart's intervals", () => {
    load(chk, tx("2026-12-02", -100, "A"), tx("2026-12-09", -200, "B"));
    const r = report({ dates: "this-month", by: "week" });
    expect(r.columns).toEqual(r.periods.map(({ from, to }) => ({ from, to })));
    expect(r.columns.length).toBeGreaterThan(1);
    expect(r.out.uncategorized!.amounts).toEqual(r.periods.map((p) => p.out));
  });

  it("adds money out up through the range, beside the period before", () => {
    load(chk, tx("2026-10-02", -100, "A"), tx("2026-11-02", -200, "B"), tx("2026-12-02", -300, "C"));
    const r = report({ dates: "this-month", by: "week" }, { before: true });
    expect(r.periods.at(-1)!.running).toBe(300);
    expect(r.before).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(r.before!.periods.at(-1)!.running).toBe(200);
  });

  it("works presets out around month and year ends", () => {
    expect(presetRange("last-month", "2026-01-31", null)).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(presetRange("last-3-months", "2028-02-29", null)).toEqual({ from: "2027-12-01", to: "2028-02-29" });
    expect(presetRange("this-month", "2028-02-29", null)).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(presetRange("last-12-months", "2026-12-31", null)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(presetRange("year-to-date", "2028-02-29", null)).toEqual({ from: "2028-01-01", to: "2028-02-29" });
    expect(presetRange("last-year", "2026-12-31", null)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(periodBefore("year-to-date", { from: "2026-01-01", to: "2026-03-05" })).toEqual({ from: "2025-01-01", to: "2025-03-05" });
    expect(periodBefore("year-to-date", { from: "2028-01-01", to: "2028-02-29" })).toEqual({ from: "2027-01-01", to: "2027-02-28" });
    expect(periodBefore("this-month", { from: "2026-03-01", to: "2026-03-31" })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodBefore({ from: "2026-03-10", to: "2026-03-19" }, { from: "2026-03-10", to: "2026-03-19" })).toEqual({ from: "2026-02-28", to: "2026-03-09" });
  });

  it("cuts any range into intervals with no day missed or counted twice", () => {
    for (const range of [{ from: "2026-01-14", to: "2027-03-09" }, { from: "2028-02-27", to: "2028-03-02" }, { from: "2026-12-31", to: "2026-12-31" }]) {
      for (const { id } of INTERVALS) {
        const cut = intervalsIn(range, id);
        expect([cut[0]!.from, cut.at(-1)!.to], id).toEqual([range.from, range.to]);
        for (let i = 1; i < cut.length; i++) expect(Date.parse(cut[i]!.from) - Date.parse(cut[i - 1]!.to), id).toBe(86_400_000);
      }
    }
    expect(intervalsIn({ from: "2026-01-14", to: "2026-03-09" }, "month").map((i) => i.from)).toEqual(["2026-01-14", "2026-02-01", "2026-03-01"]);
    expect(intervalsIn({ from: "2026-01-14", to: "2026-03-09" }, "week")[1]!.from).toBe("2026-01-21");
  });

  it("chooses an interval, and falls back to a longer one over the limit", () => {
    const pick = (from: string, to: string, by: Parameters<typeof chooseInterval>[1] = "auto", running = false) => chooseInterval({ from, to }, by, running).interval;
    expect(pick("2026-12-01", "2026-12-31")).toBe("week");
    expect(pick("2026-01-01", "2026-12-31")).toBe("month");
    expect(pick("2022-01-01", "2026-12-31")).toBe("quarter");
    expect(pick("2021-12-01", "2026-12-31")).toBe("year");
    expect(pick("2026-01-01", "2026-03-03", "day")).toBe("day"); // 62 days
    expect(pick("2026-01-01", "2026-03-04", "day")).toBe("week");
    expect(pick("2026-01-01", "2026-12-31", "day", true)).toBe("day");
    expect(pick("2025-01-01", "2026-12-31", "day", true)).toBe("week");
    const { intervals } = chooseInterval({ from: "2026-01-01", to: "2026-12-31" }, "auto");
    expect(intervals.find((i) => i.id === "day")).toMatchObject({ allowed: false, reason: expect.stringContaining("62") });
    expect(intervals.find((i) => i.id === "week")!.allowed).toBe(true);
  });

  it("refuses days far out of range, and never loops on them", () => {
    for (const dates of ["2026-01-01..9999-12-31", "1000-01-01..2026-01-01"]) expect(() => parseReportSettings({ dates }), dates).toThrow(/1900 to 2199/);
    const range = { from: "9998-01-01", to: "9999-12-31" };
    for (const { id } of INTERVALS) expect(intervalsIn(range, id, 1000).at(-1)!.to, id).toBe(intervalsIn(range, id, 1000).length < 1000 ? "9999-12-31" : expect.any(String));
  });

  it("reads settings the way an address holds them", () => {
    expect(parseReportSettings({ dates: "last-6-months", accounts: "on-budget", by: "week" })).toEqual({ dates: "last-6-months", accounts: "on-budget", by: "week" });
    expect(parseReportSettings({ dates: "2026-07-01..2026-09-15", accounts: "a,b", category: "c" })).toEqual({ dates: { from: "2026-07-01", to: "2026-09-15" }, accounts: ["a", "b"], categoryId: "c" });
    for (const raw of [{ dates: "soon" }, { dates: "2026-02-30..2026-03-01" }, { dates: "2026-03-02..2026-03-01" }, { by: "hour" }]) expect(() => parseReportSettings(raw), JSON.stringify(raw)).toThrow();
  });
});

describe("rows not yet approved", () => {
  const choose = (description: string, category: string) => {
    const t = row(description);
    run({ type: "categorize", id: t.id, version: t.version, categoryId: category });
  };
  const net = (r: MoneyReport) => r.totals.in - r.totals.out;
  /** An approved row, a chosen one, a split one, a refund to checking and one on the card, all but the first waiting. */
  function waiting() {
    load(chk, tx("2026-11-03", -1000, "SETTLED"), tx("2026-11-04", -2000, "CHOSEN"), tx("2026-11-05", -3000, "SPLIT"), tx("2026-11-06", 500, "REFUND"));
    load(card, tx("2026-11-07", 200, "CARD REFUND"));
    categorize("SETTLED", cat("Groceries"));
    choose("CHOSEN", cat("Groceries"));
    const s = row("SPLIT");
    run({ type: "split", id: s.id, version: s.version, splits: [{ categoryId: cat("Groceries"), amount: -1000 }, { categoryId: cat("Dining Out"), amount: -2000 }] });
    choose("REFUND", cat("Dining Out"));
    choose("CARD REFUND", cat("Dining Out"));
  }

  it("count as uncategorized until approved, on the side uncategorized money is", () => {
    waiting();
    const before = report();
    expect(line(before, "out", "Groceries").total).toBe(1000);
    expect(line(before, "out", "Uncategorized").total).toBe(2000 + 3000 - 200);
    expect(line(before, "in", "Uncategorized").total).toBe(500);
    expect(before.unapproved).toEqual({ count: 4, amount: 2000 + 3000 + 500 + 200 });
    for (const d of ["CHOSEN", "SPLIT", "REFUND", "CARD REFUND"]) approve(d);
    const after = report();
    expect(line(after, "out", "Groceries").total).toBe(1000 + 2000 + 1000);
    expect(line(after, "out", "Dining Out").total).toBe(2000 - 500 - 200);
    expect(after.unapproved).toEqual({ count: 0, amount: 0 });
    expect(net(after)).toBe(net(before));
  });

  it("are what waits for a category, by the saved one and only its parts", () => {
    waiting();
    const r = report({ ...LAST3, categoryId: cat("Dining Out") });
    expect(r.unapproved).toEqual({ count: 3, amount: 2000 + 500 + 200 });
    expect(r.counted).toBe(0);
    const base = { dateFrom: r.from, dateTo: r.to, accountIds: r.accountIds };
    expect(L.pageTransactions({ ...base, counted: "unapproved", categoryIds: [cat("Dining Out")] }).total).toBe(3);
    expect(L.listTransactions({ ...base, counted: "all", categoryIds: [cat("Dining Out")] })).toHaveLength(0);
    // All time starts early enough to hold what waits.
    expect(report({ dates: "all-time", categoryId: cat("Dining Out") }).from).toBe("2026-11-05");
  });

  it("add up the same in the totals, filtered to a category or to uncategorized, with transfers too", () => {
    waiting();
    // One side of a transfer whose other side isn't there, and a linked pair.
    load(chk, tx("2026-11-08", -900, "ONLINE TRANSFER AWAITING"), tx("2026-11-09", -400, "TO CARD"));
    load(card, tx("2026-11-09", 400, "FROM CHECKING"));
    const from = row("TO CARD");
    if (!from.transfer_peer_id) run({ type: "linkTransfer", id: from.id, otherId: row("FROM CHECKING").id });
    const r = report();
    const query = { dateFrom: r.from, dateTo: r.to };
    expect(L.summary(query).unapproved).toEqual(r.unapproved);
    expect(L.summary(query, { groupBy: "month" }).groups.map((g) => [g.inflow, g.outflow])).toEqual(r.periods.filter((p) => p.in || p.out).map((p) => [p.in, p.out]));
    expect(L.summary({ ...query, categoryIds: [cat("Groceries")] }).totals.outflow).toBe(1000);
    const none = L.summary({ ...query, categoryIds: ["uncategorized"] });
    const group = L.summary(query, { groupBy: "category" }).groups.find((g) => g.key === null)!;
    expect([none.totals.outflow, none.totals.inflow]).toEqual([group.outflow, group.inflow]);
    // Guessed rows are in that total, so they are in what it says is waiting.
    expect(none.unapproved).toEqual(r.unapproved);
    const all = L.summary({ ...query, categoryIds: ["uncategorized"] }, { includeTransfers: true });
    // The possible transfer comes in; the linked pair isn't uncategorized money.
    expect(all.totals.outflow).toBe(none.totals.outflow + 900);
    expect(all.totals.inflow).toBe(none.totals.inflow);
  });

  it("counts each category option as the list it leads to, for every kind of list", () => {
    waiting();
    const s = row("SETTLED");
    run({ type: "split", id: s.id, version: s.version, splits: [{ categoryId: rta(), amount: 500 }, { categoryId: cat("Groceries"), amount: -1500 }] });
    approve("SETTLED");
    for (const counted of ["all", "in", "out", "leftOut", "unapproved"] as const) {
      const facets = L.transactionFacets({ counted }, "category");
      for (const f of facets) expect(L.listTransactions({ counted, categoryIds: [f.id], exactCategory: true }).length, `${counted} ${f.id}`).toBe(f.n);
    }
  });

  it("keeps the list's own filter on the saved category", () => {
    waiting();
    expect(L.listTransactions({ categoryIds: [cat("Groceries")] })).toHaveLength(3);
    const facets = L.transactionFacets({ counted: "all" }, "category");
    expect(facets.find((f) => f.id === cat("Groceries"))!.n).toBe(1);
    expect(facets.find((f) => f.id === "uncategorized")!.n).toBe(4);
  });
});
