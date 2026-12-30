import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, parseReportSettings, type Command, type ImportTx, type ReportSettings, type WhatChanged } from "../src/index.ts";
import { comparisonRanges, type Against, type DatePresetId, type DayRange } from "../src/report-dates.ts";

const TODAY = "2026-10-23";

let L: Ledger;
let chk: string;
let n = 0;

const run = (cmd: Command) => L.execute(cmd).result as any;
const account = (name: string, accountType: string) => run({ type: "createAccount", name, accountType }).id as string;
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const load = (accountId: string, ...rows: ImportTx[]) => L.importBatch({ source: `test:${accountId}`, accounts: [{ accountId, transactions: rows }] });
const tx = (date: string, amount: number, description: string): ImportTx => ({ externalId: `x${n++}`, date, amount, description, pending: false });
const row = (id: string) => L.listTransactions({}).find((t) => t.id === id)!;

/** One approved row in a category, under a payee: by hand, so the payee is exactly this. */
function spend(date: string, amount: number, payee: string | null, category = "Groceries", accountId = chk): string {
  const description = `ROW ${n}`;
  load(accountId, tx(date, amount, description));
  const t = L.listTransactions({}).find((r) => r.bank_description === description)!;
  // No command takes a payee off; a bank row can simply come without one.
  if (payee === null) L.db.prepare("UPDATE transactions SET payee_id = NULL WHERE id = ?").run(t.id);
  else run({ type: "setPayee", id: t.id, version: t.version, payee });
  run({ type: "categorize", id: t.id, version: row(t.id).version, categoryId: cat(category) });
  run({ type: "approve", id: t.id, version: row(t.id).version });
  return t.id;
}

const changed = (settings: ReportSettings = {}, today = TODAY): WhatChanged => L.whatChanged({ accounts: "all", ...settings }, { today });
/** The payee's line in the top category holding `category`. */
const payee = (r: WhatChanged, name: string, category = "Groceries") => r.categories.find((c) => c.id === topOf(category))!.payees.find((p) => p.name === name)!;
const topOf = (name: string) => {
  const all = L.listCategories();
  let node = all.find((c) => c.name === name)!;
  while (node.parent_id) node = all.find((c) => c.id === node.parent_id)!;
  return node.id;
};

/** Every level adds up: reasons to a payee's change, payees to their category, categories to the report. */
function addsUp(r: WhatChanged) {
  let now = 0;
  let before = 0;
  for (const c of r.categories) {
    for (const p of c.payees) {
      expect(Object.values(p.reasons).reduce((a, b) => a + b, 0), `${c.name} ${p.name}`).toBe(p.change);
      expect(p.now.charges + p.now.refunds - p.before.charges - p.before.refunds).toBe(p.change);
    }
    expect(c.payees.reduce((sum, p) => sum + p.change, 0)).toBe(c.change);
    expect(c.now - c.before).toBe(c.change);
    now += c.now;
    before += c.before;
  }
  expect(r.totals).toEqual({ now, before, change: now - before });
}

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = account("Checking", "checking");
});

describe("the ranges", () => {
  const ranges = (dates: DatePresetId | DayRange, today: string, against: Against = "before") => comparisonRanges(dates, against, today);
  const span = (from: string, to: string) => ({ from, to });

  it("compares a month in progress with the same days of the one before", () => {
    expect(ranges("this-month", "2026-10-01")).toEqual({ now: span("2026-10-01", "2026-10-01"), earlier: [span("2026-09-01", "2026-09-01")] });
    expect(ranges("this-month", "2026-10-23")).toEqual({ now: span("2026-10-01", "2026-10-23"), earlier: [span("2026-09-01", "2026-09-23")] });
    expect(ranges("this-month", "2026-10-31")).toEqual({ now: span("2026-10-01", "2026-10-31"), earlier: [span("2026-09-01", "2026-09-30")] });
  });

  it("ends on the month's last day where the range does, and on it where the month is shorter", () => {
    expect(ranges("this-month", "2027-03-30").earlier).toEqual([span("2027-02-01", "2027-02-28")]);
    expect(ranges("this-month", "2027-02-28").earlier).toEqual([span("2027-01-01", "2027-01-31")]);
    expect(ranges("this-month", "2028-02-28").earlier).toEqual([span("2028-01-01", "2028-01-28")]);
    expect(ranges("this-month", "2028-02-29").earlier).toEqual([span("2028-01-01", "2028-01-31")]);
    expect(ranges("this-month", "2027-03-31").earlier).toEqual([span("2027-02-01", "2027-02-28")]);
    expect(ranges("last-month", "2027-03-31").earlier).toEqual([span("2027-01-01", "2027-01-31")]);
  });

  it("steps a year, a quarter and hand-picked months by their length", () => {
    for (const [today, to] of [["2026-01-15", "2025-01-15"], ["2026-06-15", "2025-06-15"], ["2026-12-31", "2025-12-31"]] as const) {
      expect(ranges("this-year", today).earlier).toEqual([span("2025-01-01", to)]);
      expect(ranges("year-to-date", today).earlier).toEqual([span("2025-01-01", to)]);
    }
    expect(ranges("last-3-months", "2026-12-31").earlier).toEqual([span("2026-07-01", "2026-09-30")]);
    expect(ranges(span("2026-04-01", "2026-06-30"), "2026-12-01").earlier).toEqual([span("2026-01-01", "2026-03-31")]);
    expect(ranges(span("2025-01-01", "2025-12-31"), "2026-12-01").earlier).toEqual([span("2024-01-01", "2024-12-31")]);
  });

  it("steps any other range back by its days, counted after cutting at today", () => {
    expect(ranges(span("2026-03-05", "2026-03-14"), "2026-12-01").earlier).toEqual([span("2026-02-23", "2026-03-04")]);
    expect(ranges(span("2026-10-20", "2026-11-30"), "2026-10-23")).toEqual({ now: span("2026-10-20", "2026-10-23"), earlier: [span("2026-10-16", "2026-10-19")] });
    expect(ranges(span("2026-11-01", "2026-11-30"), "2026-10-23")).toEqual({ now: null, earlier: [] });
  });

  it("counts each range of an average from the report's days, and reads All as Year to date", () => {
    expect(ranges("this-month", "2027-03-30", "average-3").earlier).toEqual([span("2027-02-01", "2027-02-28"), span("2027-01-01", "2027-01-30"), span("2026-12-01", "2026-12-30")]);
    expect(ranges("this-month", "2027-03-31", "average-3").earlier.map((r) => r.to)).toEqual(["2027-02-28", "2027-01-31", "2026-12-31"]);
    expect(ranges("this-month", "2026-12-23", "average-12").earlier).toHaveLength(12);
    expect(ranges("this-month", "2026-12-23", "average-12").earlier[11]).toEqual(span("2025-12-01", "2025-12-23"));
    expect(ranges("all-time", "2026-06-15")).toEqual(ranges("year-to-date", "2026-06-15"));
  });

  it("takes the same range a year back, or two days picked by hand", () => {
    expect(ranges("this-month", "2026-10-23", "last-year").earlier).toEqual([span("2025-10-01", "2025-10-23")]);
    expect(ranges(span("2028-02-29", "2028-03-09"), "2028-12-01", "last-year").earlier).toEqual([span("2027-02-28", "2027-03-09")]);
    expect(ranges("this-month", "2026-10-23", span("2026-01-01", "2026-01-31")).earlier).toEqual([span("2026-01-01", "2026-01-31")]);
  });

  it("reads `against` from an address", () => {
    expect(parseReportSettings({ against: "average-12" })).toEqual({ against: "average-12" });
    expect(parseReportSettings({ against: "2026-01-01..2026-01-31" })).toEqual({ against: { from: "2026-01-01", to: "2026-01-31" } });
    expect(() => parseReportSettings({ against: "forever" })).toThrow(/against/);
    expect(() => parseReportSettings({ against: "2026-02-01..2026-01-01" })).toThrow(/against/);
  });
});

describe("the reasons", () => {
  const one = (name: string) => {
    const r = changed();
    addsUp(r);
    const p = payee(r, name);
    return { reasons: p.reasons, tag: p.tag };
  };

  it("tells a new payee from one that wasn't there last time", () => {
    spend("2026-07-02", -100, "Old Shop");
    spend("2026-09-02", -100, "Someone");
    spend("2026-10-02", -500, "Old Shop");
    spend("2026-10-03", -700, "New Shop");
    expect(one("Old Shop")).toEqual({ reasons: { notLastTime: 500 }, tag: "notLastTime" });
    expect(one("New Shop")).toEqual({ reasons: { new: 700 }, tag: "new" });
    expect(one("Someone")).toEqual({ reasons: { notThisTime: -100 }, tag: "notThisTime" });
  });

  it("splits a change into how often and how much each time", () => {
    spend("2026-09-02", -1000, "Often");
    spend("2026-09-03", -1000, "Dearer");
    spend("2026-09-04", -5000, "Both");
    spend("2026-09-05", -5000, "Both");
    spend("2026-10-02", -1000, "Often");
    spend("2026-10-03", -1000, "Often");
    spend("2026-10-04", -1500, "Dearer");
    // Twice as often and cheaper each time.
    for (const day of ["05", "06", "07", "08"]) spend(`2026-10-${day}`, -4000, "Both");
    expect(one("Often")).toEqual({ reasons: { moreOften: 1000 }, tag: "moreOften" });
    expect(one("Dearer")).toEqual({ reasons: { costsMore: 500 }, tag: "costsMore" });
    expect(one("Both")).toEqual({ reasons: { moreOften: 10000, costsLess: -4000 }, tag: "moreOften" });
  });

  it("counts a refund on its own, and amounts that don't divide still add up", () => {
    spend("2026-09-02", -100, "Refunded");
    for (const day of ["02", "03", "04"]) spend(`2026-09-${day}`, -33, "Thirds");
    spend("2026-10-02", -100, "Refunded");
    spend("2026-10-03", 40, "Refunded");
    spend("2026-10-04", -101, "Thirds");
    expect(one("Refunded")).toEqual({ reasons: { refund: -40 }, tag: "refund" });
    expect(one("Thirds")).toEqual({ reasons: { lessOften: -66, costsMore: 68 }, tag: "costsMore" });
  });

  it("puts a split under each of its categories, and no payee under its own line", () => {
    const other = L.listCategories().find((c) => c.parent_id && c.role !== "ready_to_assign" && topOf(c.name) !== topOf("Groceries"))!;
    spend("2026-09-02", -100, null);
    const id = spend("2026-10-02", -900, "Big Store");
    run({ type: "split", id, version: row(id).version, splits: [{ categoryId: cat("Groceries"), amount: -600 }, { categoryId: other.id, amount: -300 }] });
    run({ type: "approve", id, version: row(id).version });
    const r = changed();
    addsUp(r);
    expect(payee(r, "Big Store")).toMatchObject({ change: 600, now: { times: 1 } });
    expect(payee(r, "Big Store", other.name)).toMatchObject({ change: 300, now: { times: 1 } });
    expect(payee(r, "No payee").reasons).toEqual({ notThisTime: -100 });
    const category = r.categories.find((c) => c.payees.some((p) => p.name === "No payee"))!;
    expect(category.biggest).toMatchObject({ payee: "Big Store", tag: "new", change: 600 });
  });

  it("has no often or costs against an average", () => {
    spend("2026-07-02", 500, "Only Refunds");
    spend("2026-07-03", -1000, "Both Sides");
    spend("2026-08-03", -1000, "Both Sides");
    spend("2026-09-03", 100, "Both Sides");
    spend("2026-07-01", -1, "Start");
    spend("2026-10-02", -900, "Both Sides");
    const r = changed({ against: "average-3" });
    addsUp(r);
    expect(r.earlier).toHaveLength(3);
    // 2000 over three ranges, and 100 of refunds.
    expect(payee(r, "Both Sides")).toMatchObject({ before: { times: 2, charges: 667, refunds: -33 }, reasons: { more: 233, refund: 33 }, tag: "more" });
    expect(payee(r, "Only Refunds")).toMatchObject({ reasons: { refund: 167 }, change: 167 });
  });

  it("rolls categories up to the top one, and keeps tracking accounts and uncategorized apart", () => {
    const broker = account("Brokerage", "investment");
    load(broker, tx("2026-10-02", -75, "ADVISORY FEE"));
    load(chk, tx("2026-10-03", -200, "WAITING"));
    spend("2026-10-04", -300, "Shop");
    const r = changed({ against: "last-year", dates: "this-month" });
    // Nothing a year ago, so nothing to compare with: only the figures for now.
    expect(r).toMatchObject({ earlier: [], categories: [], totals: { now: 575, before: null, change: null }, nothingBefore: "2026-10-02" });
    spend("2025-10-02", -100, "Shop");
    const again = changed({ against: "last-year" });
    addsUp(again);
    expect(again.categories.map((c) => [c.kind, c.name, c.change])).toContainEqual(["tracking", "Brokerage", 75]);
    expect(again.categories.map((c) => [c.kind, c.change])).toContainEqual(["uncategorized", 200]);
    expect(again.unapproved).toEqual({ count: 1, amount: 200 });
  });
});

describe("history that starts late", () => {
  it("says where it starts, and compares with what there is", () => {
    spend("2026-09-10", -100, "Shop");
    spend("2026-10-02", -300, "Shop");
    expect(changed()).toMatchObject({ nothingBefore: "2026-09-10", totals: { now: 300, before: 100, change: 200 } });
  });

  it("has nothing to compare with when history starts after the earlier range", () => {
    spend("2026-10-02", -300, "Shop");
    expect(changed()).toMatchObject({ earlier: [], categories: [], totals: { now: 300, before: null, change: null }, nothingBefore: "2026-10-02" });
    expect(changed({ against: "average-3" })).toMatchObject({ earlier: [], totals: { before: null } });
  });

  it("averages only the ranges the history covers from their start", () => {
    spend("2026-07-15", -900, "Shop");
    spend("2026-08-02", -100, "Shop");
    spend("2026-10-02", -300, "Shop");
    const r = changed({ against: "average-3" });
    expect(r).toMatchObject({ nothingBefore: "2026-07-15", totals: { before: 50, now: 300 } });
    expect(r.earlier.map((e) => e.from)).toEqual(["2026-09-01", "2026-08-01"]);
  });

  it("shows nothing for dates that all lie ahead", () => {
    spend("2026-10-02", -300, "Shop");
    expect(changed({ dates: { from: "2027-01-01", to: "2027-01-31" } })).toMatchObject({ now: null, totals: { now: 0, before: null } });
  });
});

describe("a year of rows", () => {
  it("adds up at every level against each choice, with the totals of the money report", () => {
    const names = ["Alpha", "Bravo", "Charlie", "Delta", null];
    const cats = ["Groceries", "Dining Out"];
    let seed = 7;
    const next = (mod: number) => (seed = (seed * 48271) % 2147483647) % mod;
    for (let i = 0; i < 220; i++) {
      const date = `${i < 90 ? 2025 : 2026}-${String(1 + next(i < 90 ? 12 : 10)).padStart(2, "0")}-${String(1 + next(23)).padStart(2, "0")}`;
      spend(date, next(8) === 0 ? next(3000) + 1 : -(next(9000) + 1), names[next(names.length)]!, cats[next(cats.length)]!);
    }
    for (const dates of ["this-month", "last-3-months", "year-to-date"] as const) {
      for (const against of ["before", "last-year", "average-3", "average-12", { from: "2025-03-01", to: "2025-03-31" }] as const) {
        const r = changed({ dates, against });
        addsUp(r);
        const report = (range: DayRange) => L.moneyReport({ accounts: "all", dates: range }, { today: TODAY }).totals.out;
        expect(r.totals.now).toBe(report(r.now!));
        if (typeof against !== "string" || !against.startsWith("average-")) expect(r.totals.before).toBe(report(r.earlier[0]!));
      }
    }
  });
});
