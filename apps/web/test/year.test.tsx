// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type MoneyReport, type ReportLine, type ReportSettings } from "../src/api.ts";
import { YearInReview } from "../src/reports/YearInReview.tsx";
import { yearCards, yearDays, yearsToTell, type Card } from "../src/reports/yearCards.ts";
import { formatRoute, parseRoute } from "../src/route.ts";

const MONTHS = 12;
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
/** Twelve amounts, naming only the months that have one. */
const at = (amounts: Record<number, number>) => Array.from({ length: MONTHS }, (_, m) => amounts[m + 1] ?? 0);
const every = (cents: number) => Array(MONTHS).fill(cents) as number[];

const line = (id: string, months: number[], parentId: string | null = null): ReportLine => ({ id, name: id, parentId, amounts: [], total: sum(months), periods: months });

/** A made-up year by month, as the report gives it with `detail`. */
function report(p: { in?: number[]; categories?: ReportLine[]; uncategorized?: number[]; year?: number }): MoneyReport {
  const year = p.year ?? 2025;
  const categories = p.categories ?? [];
  const ins = p.in ?? every(0);
  const uncategorized = p.uncategorized;
  const outs = ins.map((_, m) => sum(categories.filter((c) => c.parentId === null).map((c) => c.periods![m]!)) + (uncategorized?.[m] ?? 0));
  const periods = ins.map((v, m) => {
    const month = String(m + 1).padStart(2, "0");
    return { from: `${year}-${month}-01`, to: `${year}-${month}-${new Date(Date.UTC(year, m + 1, 0)).getUTCDate()}`, in: v, out: outs[m]!, running: 0 };
  });
  return {
    from: `${year}-01-01`,
    to: `${year}-12-31`,
    accounts: "on-budget",
    accountIds: ["chk"],
    categoryId: null,
    by: "month",
    interval: "month",
    intervals: [],
    totals: { in: sum(ins), out: sum(outs), net: sum(ins) - sum(outs) },
    periods,
    columns: [],
    in: { total: sum(ins), amounts: [], uncategorized: null, categories: [], tracking: [] },
    out: { total: sum(outs), amounts: [], uncategorized: uncategorized ? { id: null, name: "Uncategorized", parentId: null, amounts: [], total: sum(uncategorized), periods: uncategorized } : null, categories, tracking: [] },
    counted: 1,
    unapproved: { count: 0, amount: 0 },
    leftOut: { count: 0, amount: 0 },
  };
}

const later = "2027-03-05";
const card = (cards: Card[], id: Card["id"]) => cards.find((c) => c.id === id);
const said = (c: Card) => c.line.map((s) => (typeof s === "string" ? s : s.text)).join("");

// Home is the largest and steady, travel comes mostly in July, food is every month.
const home = line("Home", every(200_000));
const travel = line("Travel", at({ 3: 20_000, 7: 90_000 }));
const food = line("Food", every(60_000));
const usual = report({ in: every(500_000), categories: [home, travel, food] });

describe("which years can be told", () => {
  const months = (year: number, n: number) => Array.from({ length: n }, (_, m) => ({ from: `${year}-${String(m + 1).padStart(2, "0")}-01`, to: "", in: 0, out: 100, running: 0 }));

  it("takes six months with something counted, the latest year first", () => {
    const quiet = { from: "2024-07-01", to: "", in: 0, out: 0, running: 0 };
    expect(yearsToTell({ periods: [...months(2023, 6), ...months(2024, 5), quiet, ...months(2025, 12)] })).toEqual([2025, 2023]);
    expect(yearsToTell({ periods: months(2025, 5) })).toEqual([]);
  });

  it("runs the current year up to today", () => {
    expect(yearDays(2026, "2026-08-10")).toEqual({ from: "2026-01-01", to: "2026-08-10" });
    expect(yearDays(2025, "2026-08-10")).toEqual({ from: "2025-01-01", to: "2025-12-31" });
  });
});

describe("the cards", () => {
  it("tells them in order, with the report's numbers", () => {
    const cards = yearCards(usual, later);
    expect(cards.map((c) => c.id)).toEqual(["opening", "kept", "month", "spike", "category"]);
    expect(cards[0]!.title).toBe("Your 2025, in five pictures");
    expect(said(cards[0]!)).toBe("I kept the receipts.");
    expect(card(cards, "kept")).toMatchObject({ title: "You kept", cents: usual.totals.net, open: { from: "2025-01-01", to: "2025-12-31", accountIds: ["chk"], counted: "all" } });
    expect(said(card(cards, "kept")!)).toBe("46% of the $60,000 that came in.");
    const month = card(cards, "month")!;
    expect(month).toMatchObject({ title: "July was the big one", cents: 350_000, open: { from: "2025-07-01", to: "2025-07-31", counted: "out" } });
    // Only travel is above its own average in July.
    expect(said(month)).toBe("Travel was $900 of it.");
    expect(card(cards, "spike")).toMatchObject({ title: "You spent on Travel", cents: 110_000, open: { categoryIds: ["Travel"], counted: "out" } });
    expect(said(card(cards, "spike")!)).toBe("The most in one month was $900, in July.");
    expect(card(cards, "category")).toMatchObject({ title: "Food came to", cents: 720_000 });
    expect(said(card(cards, "category")!)).toBe("About $600 a month.");
  });

  it("names the two categories furthest above their own month, the larger first on a tie", () => {
    const cards = yearCards(report({ categories: [line("A", at({ 1: 10_000, 2: 30_000 })), line("B", at({ 1: 30_000, 2: 50_000 })), line("C", at({ 1: 1000, 2: 2000 }))] }), later);
    // A and B are both $100 above; B is the larger.
    expect(said(card(cards, "month")!)).toBe("B and A were $800 of it.");
  });

  it("names no category that had nothing, or more refunds than spending, in the month", () => {
    // Refunds outweigh the year's spending, so both have an average below zero.
    const cards = yearCards(report({ categories: [line("Home", at({ 1: 10_000, 2: 30_000 })), line("Fun", at({ 3: -90_000 })), line("Work", at({ 2: -1000, 3: -90_000 }))] }), later);
    expect(said(card(cards, "month")!)).toBe("Home was $300 of it.");
  });

  it("keeps the earlier month and the person's order on a tie", () => {
    const cards = yearCards(report({ categories: [line("Home", every(100_000)), line("A", at({ 4: 50_000 })), line("B", at({ 4: 50_000 }))] }), later);
    expect(card(cards, "month")!.title).toBe("April was the big one");
    expect(card(cards, "spike")!.title).toBe("You spent on A");
    expect(card(cards, "category")!.title).toBe("B came to");
  });

  it("has no card for a month's category under 3% of money out, or under a quarter in one month", () => {
    const cards = yearCards(report({ categories: [line("Home", every(200_000)), line("Gifts", at({ 12: 1000 })), line("Food", every(60_000))] }), later);
    expect(card(cards, "spike")).toBeUndefined();
    expect(cards[0]!.title).toBe("Your 2025, in four pictures");
    expect(card(cards, "category")!.title).toBe("Food came to");
  });

  it("takes the third largest when the card before has the second", () => {
    const cards = yearCards(report({ categories: [home, line("Travel", at({ 7: 900_000 })), food] }), later);
    expect(card(cards, "spike")!.title).toBe("You spent on Travel");
    expect(card(cards, "category")!.title).toBe("Food came to");
  });

  it("leaves uncategorized out of the subjects and says it on the opening when over 10%", () => {
    const some = yearCards(report({ categories: [home], uncategorized: at({ 5: 500_000 }) }), later);
    expect(said(some[0]!)).toBe("I kept the receipts. $5,000 of what went out has no category yet.");
    expect(some[0]!.line.find((s) => typeof s !== "string")).toMatchObject({ open: { categoryIds: ["uncategorized"], counted: "out" } });
    expect(card(some, "spike")).toBeUndefined();
    expect(card(some, "category")).toBeUndefined();
    expect(said(yearCards(report({ categories: [home], uncategorized: at({ 5: 100_000 }) }), later)[0]!)).toBe("I kept the receipts.");
  });

  it("says when more was spent than came in, and when nothing did", () => {
    const short = card(yearCards(report({ in: every(100_000), categories: [home] }), later), "kept")!;
    expect(short).toMatchObject({ title: "You spent more than came in", cents: 1_200_000 });
    expect(said(short)).toBe("100% more than the $12,000 that came in.");
    const none = card(yearCards(report({ categories: [home] }), later), "kept")!;
    expect(said(none)).toBe("Nothing came in.");
  });

  it("takes a month below zero", () => {
    const cards = yearCards(report({ in: every(100_000), categories: [line("Home", at({ 1: 50_000, 2: -80_000 })), line("Food", every(10_000))] }), later);
    expect(card(cards, "month")!.title).toBe("January was the big one");
    expect(card(cards, "kept")!.chart!.values[1]).toBe(170_000);
  });

  it("averages the months with anything counted, the current one by its days", () => {
    const half = report({ year: 2026, categories: [line("Home", at({ 1: 9000, 2: 9000, 3: 9000, 4: 9000, 5: 9000, 6: 9000 })), line("Food", at({ 1: 3000, 2: 3000, 3: 3000, 4: 3000, 5: 3000, 6: 3000, 7: 1500 }))] });
    // Six whole months and half of July so far.
    const now = { ...half, to: "2026-07-16", periods: half.periods.slice(0, 7).map((p, m) => (m === 6 ? { ...p, to: "2026-07-16" } : p)) };
    const cards = yearCards(now, "2026-07-16");
    expect(said(card(cards, "category")!)).toBe(`About $${Math.round(19_500 / (6 + 16 / 31) / 100)} a month.`);
    expect(cards[0]!.title).toContain("so far");
    expect(yearCards(report({ year: 2026, categories: [home] }), "2026-12-25")[0]!.title).not.toContain("so far");
    expect(yearCards(report({ year: 2026, categories: [home] }), "2026-12-24")[0]!.title).toContain("so far");
  });
});

describe("the page", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduced-motion"), addEventListener: () => {}, removeEventListener: () => {} }));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = async (settings: ReportSettings = {}, periods = report({ categories: [home] }).periods) => {
    const asked = vi.spyOn(api, "inAndOut").mockImplementation(async (s) => (s.dates === "all-time" ? { ...usual, periods } : usual));
    const openList = vi.fn();
    const navigate = vi.fn();
    render(<YearInReview settings={settings} navigate={navigate} seq={1} accounts={[]} closedAccounts={[]} openList={openList} />);
    await act(async () => {});
    await act(async () => {});
    return { asked, openList, navigate };
  };
  const press = (key: string) => fireEvent.keyDown(document.body, { key });
  const title = () => screen.getByRole("heading", { level: 2 }).textContent;

  it("turns with the buttons, the arrow keys and a swipe, and opens a number", async () => {
    const { openList, asked } = await open();
    expect(asked).toHaveBeenCalledWith({ accounts: undefined, dates: { from: "2025-01-01", to: "2025-12-31" }, by: "month" }, expect.any(String), false, true);
    expect(screen.getByRole("link", { name: "Year in review" }).getAttribute("aria-current")).toBe("page");
    expect(title()).toBe("Your 2025, in five pictures");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(title()).toBe("You kept");
    fireEvent.click(screen.getByRole("button", { name: "$27,700.00" }));
    expect(openList).toHaveBeenCalledWith({ from: "2025-01-01", to: "2025-12-31", accountIds: ["chk"], counted: "all" });
    press("ArrowRight");
    expect(title()).toBe("July was the big one");
    press("ArrowLeft");
    expect(title()).toBe("You kept");
    const card = screen.getByRole("group", { name: "Card 2 of 5" });
    fireEvent.pointerDown(card, { pointerType: "touch", clientX: 200, clientY: 10 });
    fireEvent.pointerUp(card, { pointerType: "touch", clientX: 100, clientY: 20 });
    expect(title()).toBe("July was the big one");
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowRight");
    expect(title()).toBe("Food came to");
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(title()).toBe("Your 2025, in five pictures");
  });

  it("says so where no year has six months", async () => {
    await open({}, report({ categories: [home] }).periods.slice(0, 5));
    expect(screen.getByText("A year needs six months of transactions")).toBeTruthy();
  });

  it("keeps the year in the address", () => {
    const route = { kind: "report" as const, report: "year" as const, settings: { accounts: "all" as const }, year: 2025 };
    expect(formatRoute(route)).toBe("/reports/year-in-review?accounts=all&year=2025");
    expect(parseRoute(formatRoute(route))).toEqual(route);
    expect(parseRoute("/reports/year-in-review?year=soon")).toEqual({ kind: "report", report: "year", settings: {} });
  });
});
