import { describe, expect, it } from "vitest";
import type { MoneyReport, ReportLine } from "../src/api.ts";
import { levelItems, monthsCounted, payeePieces, percentages, slices, type Item } from "../src/reports/ring.ts";

const item = (key: string, cents: number): Item => ({ key, label: key, cents, periods: [cents] });
const many = (n: number) => Array.from({ length: n }, (_, i) => item(`c${i}`, 1000 - i));
const whole = (list: ReturnType<typeof slices>) => list.reduce((s, x) => s + (x.percent ?? 0), 0);

describe("the ring's slices", () => {
  it("names up to seven, the seventh in gray; with more, six and Other", () => {
    expect(slices(many(6)).map((s) => s.color)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(slices(many(7)).map((s) => s.color)).toEqual([0, 1, 2, 3, 4, 5, "other"]);
    const eight = slices(many(8));
    expect(eight.map((s) => s.label)).toEqual(["c0", "c1", "c2", "c3", "c4", "c5", "Other (2)"]);
    expect(eight.at(-1)).toMatchObject({ cents: 1987, periods: [1987], color: "other" });
    expect(whole(eight)).toBe(100);
  });

  it("gives no slice below zero, and keeps Uncategorized last and out of Other", () => {
    const list = slices([item("uncategorized", 5000), item("travel", -100), ...many(8)]);
    expect(list.map((s) => s.label).slice(-3)).toEqual(["Other (2)", "travel", "uncategorized"]);
    expect(list.find((s) => s.key === "travel")!.percent).toBeNull();
    expect(whole(list)).toBe(100);
    expect(slices([item("a", -1), item("b", -2)]).every((s) => s.percent === null)).toBe(true);
    expect(slices([item("uncategorized", 10)])).toMatchObject([{ color: "uncategorized", percent: 100 }]);
  });

  it("rounds by largest remainder", () => {
    expect(percentages([1, 1, 1])).toEqual([34, 33, 33]);
    expect(percentages([0, 0])).toEqual([0, 0]);
  });
});

const line = (id: string | null, name: string, total: number, rest: Partial<ReportLine> = {}): ReportLine => ({ id, name, parentId: null, amounts: [total], total, periods: [total], ...rest });
const report = (categories: ReportLine[], rest: object = {}) =>
  ({ categoryId: null, out: { total: 0, categories, tracking: [], uncategorized: null, payees: [], ...rest } }) as unknown as MoneyReport;

describe("what is at a level, and its payees", () => {
  const food = line("food", "Food", 1000, { own: { amounts: [100], total: 100 }, payees: [line("p0", "Stall", 100)] });
  const groceries = line("gro", "Groceries", 900, { parentId: "food", payees: [line("p1", "Market", 500), line("p2", "Corner", 250), line(null, "No payee", 100), line("p3", "Van", 50)] });

  it("shows a chosen category's children and its own rows", () => {
    const r = { ...report([food, groceries]), categoryId: "food" };
    expect(levelItems(r, "out").map((i) => i.label)).toEqual(["Groceries", "Food, other"]);
    expect(levelItems(r, "out")[1]!.list).toEqual({ categoryIds: ["food"], exactCategory: true, counted: "out" });
  });

  it("adds payees up over the category and all under it, up to three pieces that make its total", () => {
    const r = report([food, groceries]);
    const [slice] = slices(levelItems(r, "out"));
    const pieces = payeePieces(r, "out", slice!)!;
    expect(pieces.map((p) => [p.label, p.cents])).toEqual([["Market", 500], ["Corner", 250], ["3 more", 250]]);
    expect(pieces.reduce((s, p) => s + p.cents, 0)).toBe(slice!.cents);
    expect(pieces[2]!.members!.map((m) => m.list!.payees![0]!.id)).toEqual(["none", "p0", "p3"]);
    const [, own] = slices(levelItems({ ...r, categoryId: "food" }, "out"));
    expect(payeePieces(r, "out", own!)).toMatchObject([{ label: "Stall", list: { exactCategory: true } }]);
  });

  it("draws three payees as they are, and folds the fourth into the last piece", () => {
    const pieces = (n: number) => {
      const r = report([line("a", "A", 100 * n, { payees: Array.from({ length: n }, (_, i) => line(`p${i}`, `P${i}`, 100)) })]);
      return payeePieces(r, "out", slices(levelItems(r, "out"))[0]!)!.map((p) => p.label);
    };
    expect(pieces(3)).toEqual(["P0", "P1", "P2"]);
    expect(pieces(4)).toEqual(["P0", "P1", "2 more"]);
  });

  it("has none where a payee is below zero", () => {
    const r = report([line("a", "A", 50, { payees: [line("p1", "Shop", 80), line("p2", "Refunder", -30)] })]);
    expect(payeePieces(r, "out", slices(levelItems(r, "out"))[0]!)).toBeNull();
  });
});

describe("months counted", () => {
  it("counts a month by its days in the span, up to today", () => {
    expect(monthsCounted("2026-07-01", "2026-12-31", "2026-12-23")).toBeCloseTo(5 + 23 / 31);
    expect(monthsCounted("2026-07-01", "2026-09-30", "2026-12-23")).toBeCloseTo(3);
    expect(monthsCounted("2026-02-15", "2026-03-31", "2026-12-23")).toBeCloseTo(14 / 28 + 1);
  });
});
