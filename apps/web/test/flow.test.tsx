// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MoneyReport, ReportLine } from "../src/api.ts";
import { allFlow, branchStreams, insideFlow, layout, layoutTree, payeeColumn, SLOT, THIN, tileFlow, topFlow, total, type Stream } from "../src/reports/flow.ts";
import { FlowChart } from "../src/reports/FlowChart.tsx";

afterEach(cleanup);

const line = (id: string | null, name: string, cents: number, more: Partial<ReportLine> = {}): ReportLine => ({ id, name, parentId: null, amounts: [cents], total: cents, ...more });
const sum = (lines: ReportLine[]) => lines.reduce((s, l) => s + l.total, 0);

/** A report from its lines: each side's total is its top categories, tracking lines and uncategorized. */
function report(p: { payers?: ReportLine[]; categories?: ReportLine[]; inTracking?: ReportLine[]; outTracking?: ReportLine[]; inUncategorized?: number; outUncategorized?: number; categoryId?: string } = {}): MoneyReport {
  const side = (categories: ReportLine[], tracking: ReportLine[], uncategorized: number, payees: ReportLine[]) => ({
    total: sum(categories.filter((c) => c.parentId === null)) + sum(tracking) + uncategorized,
    amounts: [],
    categories,
    tracking,
    uncategorized: uncategorized ? line(null, "Uncategorized", uncategorized) : null,
    payees,
  });
  const payers = p.payers ?? [];
  const income = side(payers.length ? [line("rta", "Ready to Assign", sum(payers))] : [], p.inTracking ?? [], p.inUncategorized ?? 0, payers);
  const out = side(p.categories ?? [], p.outTracking ?? [], p.outUncategorized ?? 0, []);
  return { categoryId: p.categoryId ?? null, in: income, out, totals: { in: income.total, out: out.total, net: income.total - out.total } } as unknown as MoneyReport;
}

const acme = line("acme", "Acme Corp", 100000);
const food = line("food", "Food", 30000);
const keys = (streams: Stream[]) => streams.map((s) => s.label);

describe("money flow's streams", () => {
  it.each([
    ["more in", report({ payers: [acme], categories: [food] })],
    ["more out", report({ payers: [line("acme", "Acme Corp", 1000)], categories: [food] })],
    ["nothing in", report({ categories: [food] })],
    ["a refunded category", report({ payers: [acme], categories: [food, line("trip", "Travel", -5000)] })],
    ["a returned payer", report({ payers: [acme, line("b", "Blue Heron", -700)], categories: [food] })],
    ["tracking and uncategorized on both sides", report({ payers: [acme], categories: [food], inTracking: [line("t", "Brokerage", 900)], outTracking: [line("t", "Brokerage", 400)], inUncategorized: 50, outUncategorized: 70 })],
  ])("add up to the same cents on both sides: %s", (_, r) => {
    const flow = topFlow(r);
    expect(total(flow.left)).toBe(total(flow.right));
    for (const s of [...flow.left, ...flow.right]) expect(s.cents).toBeGreaterThan(0);
  });

  it("gives every stream its own key, uncategorized money on both sides too", () => {
    const flow = topFlow(report({ payers: [acme], categories: [food], inUncategorized: 50, outUncategorized: 70 }));
    const all = [...flow.left, ...flow.right].map((s) => s.key);
    expect(new Set(all).size).toBe(all.length);
  });

  it("names what wasn't spent, what went out beyond what came in, and what crossed over", () => {
    expect(keys(topFlow(report({ payers: [acme], categories: [food] })).right)).toEqual(["Not spent", "Food"]);
    const short = topFlow(report({ payers: [line("b", "Blue Heron", -700)], categories: [line("trip", "Travel", -500), food] }));
    expect(keys(short.left)).toEqual(["Travel, refunded", "More out than in"]);
    expect(keys(short.right)).toEqual(["Food", "Blue Heron, returned"]);
  });

  it("opens for each stream the list that makes its number", () => {
    const flow = topFlow(report({ payers: [acme], categories: [food, line("trip", "Travel", -500)], inTracking: [line("t", "Brokerage", 9000)], outUncategorized: 70 }));
    const list = (label: string) => [...flow.left, ...flow.right].find((s) => s.label === label)!.list;
    expect(list("Acme Corp")).toEqual({ categoryIds: ["rta"], payees: [{ id: "acme", name: "Acme Corp" }], counted: "in" });
    expect(list("Brokerage")).toEqual({ accountIds: ["t"], counted: "in" });
    expect(list("Uncategorized")).toEqual({ categoryIds: ["uncategorized"], counted: "out" });
    expect(list("Travel, refunded")).toEqual({ categoryIds: ["trip"], counted: "out" });
    expect(list("Food")).toEqual({ categoryIds: ["food"], counted: "out" });
  });

  it("puts two or more small ones, and what goes over the limit, in Other, never Uncategorized", () => {
    const many = Array.from({ length: 12 }, (_, i) => line(`c${i}`, `C${String(i).padStart(2, "0")}`, 1000));
    const over = topFlow(report({ categories: many, outUncategorized: 1 })).right;
    expect(keys(over).slice(-2)).toEqual(["Other (2)", "Uncategorized"]);
    expect(over).toHaveLength(12);
    // One over the limit takes another with it: "Other (1)" says nothing.
    expect(keys(topFlow(report({ categories: many.slice(0, 11) })).right).at(-1)).toBe("Other (2)");
    const small = [line("a", "A", 100000), line("b", "B", 200), line("c", "C", 100)];
    const other = topFlow(report({ categories: small })).right.find((s) => s.key === "other")!;
    expect([other.label, other.cents]).toEqual(["Other (2)", 300]);
    // One small one keeps its name.
    expect(keys(topFlow(report({ categories: small.slice(0, 2) })).right)).toEqual(["A", "B"]);
  });

  it("keeps the tile to the three largest categories, with Uncategorized in Other", () => {
    const categories = [5, 4, 3, 2, 1].map((n) => line(`c${n}`, `C${n}`, n * 1000));
    const flow = tileFlow(report({ payers: [acme], categories, outUncategorized: 9000 }));
    expect(keys(flow.right)).toEqual(["Not spent", "C5", "C4", "C3", "Other (3)"]);
    expect(total(flow.right)).toBe(total(flow.left));
  });

  it("names a fourth category in the tile rather than an Other of one", () => {
    const categories = [4, 3, 2, 1].map((n) => line(`c${n}`, `C${n}`, n * 1000));
    expect(keys(tileFlow(report({ categories })).right)).toEqual(["C4", "C3", "C2", "C1"]);
  });

  const under = (id: string, name: string, cents: number, payees: ReportLine[], parentId: string | null = null, more: Partial<ReportLine> = {}) => line(id, name, cents, { parentId, payees, ...more });
  const pay = (id: string, cents: number) => line(id, id.toUpperCase(), cents);

  it("lists what is inside a category, and no streams with a line below zero", () => {
    const categories = [under("food", "Food", 700, [pay("p", 100)], null, { own: { amounts: [], total: 100 } }), under("milk", "Milk", 600, [pay("p", 600)], "food")];
    const inside = insideFlow(report({ categories, categoryId: "food" }), "out");
    expect(keys(inside.flow!.right)).toEqual(["Milk", "Food, other"]);
    expect(inside.flow!.left).toEqual([]);
    const refunded = insideFlow(report({ categories: [categories[0]!, under("milk", "Milk", -600, [], "food")], categoryId: "food" }), "out");
    expect(refunded.flow).toBeNull();
    expect(refunded.lines.map((l) => l.cents)).toContain(-600);
  });

  describe("the payees' column", () => {
    const categories = [
      under("food", "Food", 1000, [pay("p1", 100)], null, { own: { amounts: [], total: 100 } }),
      under("milk", "Milk", 900, [pay("p1", 400), pay("p2", 200)], "food"),
      under("oat", "Oat milk", 300, [pay("p3", 200), pay("p4", 100)], "milk"),
      under("back", "Returns", 100, [pay("p5", 130), pay("p6", -30)]),
      under("fun", "Fun", 200, [pay("p7", 200)]),
    ];
    const r = report({ categories, outTracking: [line("t", "Brokerage", 500)], outUncategorized: 40 });
    const { right } = topFlow(r);

    it("adds each category up by payee over everything under it, three lines at most", () => {
      const column = payeeColumn(r, "out", right, 100);
      const of = (parent: string) => column.filter((s) => s.parent === parent);
      // Three levels: p1 500, p2 200, p3 200, p4 100 become two and "2 more".
      expect(keys(of("food"))).toEqual(["P1", "P2", "2 more"]);
      expect(total(of("food"))).toBe(1000);
      expect(of("food")[2]!.members!.map((m) => m.cents)).toEqual([200, 100]);
      expect(of("fun")).toHaveLength(1);
      // A payee below zero, Other, Uncategorized, Not spent and a tracking account have none.
      expect(of("back")).toEqual([]);
      expect(column.every((s) => s.parent === "food" || s.parent === "fun")).toBe(true);
      expect(of("food")[0]!.list).toEqual({ categoryIds: ["food"], payees: [{ id: "p1", name: "P1" }], counted: "out" });
    });

    it("leaves the categories with the least without payees when the lines don't fit", () => {
      expect(payeeColumn(r, "out", right, 3).map((s) => s.parent)).toEqual(["food", "food", "food"]);
      expect(payeeColumn(r, "out", right, 0)).toEqual([]);
    });

    it("takes a parent's own rows alone, and none for what Other holds", () => {
      const inside = insideFlow({ ...r, categoryId: "food" }, "out").flow!;
      const own = payeeColumn(r, "out", inside.right, 100).filter((s) => s.parent === "food:own");
      expect(own.map((s) => [s.cents, s.list!.exactCategory])).toEqual([[100, true]]);
      const small = report({ categories: [under("a", "A", 100000, [pay("p", 100000)]), under("b", "B", 2, [pay("p", 2)]), under("c", "C", 1, [pay("p", 1)])] });
      expect(payeeColumn(small, "out", topFlow(small).right, 100).map((s) => s.parent)).toEqual(["a"]);
    });
  });

  it.each([1, 10, 40])("lays out %i categories with no bars or labels on top of each other", (n) => {
    const streams = Array.from({ length: n }, (_, i): Stream => ({ key: `c${i}`, label: `C${i}`, cents: i ? 10 : 1_000_000, kind: "out" }));
    const at = layout({ left: [{ ...streams[0]!, cents: total(streams) }], right: streams }, 300);
    at.right.forEach((b, i) => {
      expect(b.h).toBeGreaterThanOrEqual(THIN);
      const middle = b.y + b.h / 2;
      if (i) expect(middle - (at.right[i - 1]!.y + at.right[i - 1]!.h / 2)).toBeGreaterThanOrEqual(SLOT);
      if (i) expect(b.y).toBeGreaterThanOrEqual(at.right[i - 1]!.y + at.right[i - 1]!.h);
    });
    expect(at.right.at(-1)!.y + at.right.at(-1)!.h).toBeLessThanOrEqual(at.height);
    expect(at.middle.h).toBeLessThanOrEqual(at.height);
  });

  it("keeps the payees' column inside the chart, in order", () => {
    const right = [{ key: "a", label: "A", cents: 1000, kind: "out" as const }, { key: "b", label: "B", cents: 1, kind: "out" as const }];
    const payees = [1, 2, 3].map((n): Stream => ({ key: `p${n}`, label: "P", cents: n === 3 ? 1 : 500, kind: "out", parent: n === 3 ? "b" : "a" }));
    const at = layout({ left: [], right, payees }, 200);
    at.payees.forEach((b, i) => i && expect(b.y).toBeGreaterThanOrEqual(at.payees[i - 1]!.y + at.payees[i - 1]!.h));
    expect(at.payees.at(-1)!.y + at.payees.at(-1)!.h).toBeLessThanOrEqual(at.height);
  });
});

describe("every level of money flow", () => {
  const under = (id: string, name: string, cents: number, parentId: string | null = null, more: Partial<ReportLine> = {}) => line(id, name, cents, { parentId, payees: [line(`p-${id}`, `P ${name}`, cents)], ...more });
  const categories = [
    under("home", "Home", 100000, null, { own: { amounts: [], total: 1000 }, payees: [line("h", "Hardware", 1000)] }),
    under("bills", "Utilities", 9000, "home"),
    under("water", "Water", 3000, "bills"),
    under("power", "Power", 6000, "bills"),
    under("loan", "Mortgage", 90000, "home"),
    under("med", "Medical", 200),
    ...Array.from({ length: 12 }, (_, i) => under(`s${i}`, `Small ${String(i).padStart(2, "0")}`, 10)),
  ];
  const r = report({ payers: [acme], categories, outUncategorized: 70 });

  it("has every category under its parent, none in Other, and each parent the sum of its own", () => {
    const flow = allFlow(r, "out", false)!;
    const streams = branchStreams(flow.tree);
    expect(keys(streams).filter((l) => l.startsWith("Other"))).toEqual([]);
    expect(keys(streams.filter((s) => !s.parent))).toHaveLength(15);
    expect(keys(streams.filter((s) => !s.parent)).slice(0, 3)).toEqual(["Home", "Medical", "Small 00"]);
    expect(keys(streams.filter((s) => !s.parent)).at(-1)).toBe("Uncategorized");
    expect(keys(streams.filter((s) => s.parent === "home"))).toEqual(["Mortgage", "Utilities", "Home, other"]);
    expect(keys(streams.filter((s) => s.parent === "bills"))).toEqual(["Power", "Water"]);
    for (const s of streams) {
      const inside = streams.filter((c) => c.parent === s.key);
      if (inside.length) expect(total(inside)).toBe(s.cents);
    }
  });

  it("shows everything below a chosen category", () => {
    const flow = allFlow({ ...r, categoryId: "home" }, "out", true)!;
    expect(flow.left).toEqual([]);
    expect(keys(branchStreams(flow.tree))).toEqual(["Mortgage", "Utilities", "Power", "Water", "Home, other"]);
  });

  /** The same categories with Water and Home's own rows at other amounts, each parent the sum of what is in it. */
  const having = (water: number, own = 1000) => {
    const bills = 6000 + water;
    const totals: Record<string, number> = { water, bills, home: bills + 90000 + own };
    return categories.map((c) => (c.id! in totals ? { ...c, total: totals[c.id!]!, ...(c.own ? { own: { amounts: [], total: own } } : {}) } : c));
  };

  it("draws the rest of a category with a refund in it, the refund coming in on the left", () => {
    const flow = allFlow(report({ payers: [acme], categories: having(-3000) }), "out", false)!;
    const streams = branchStreams(flow.tree);
    expect(keys(streams.filter((s) => s.parent === "bills"))).toEqual(["Power"]);
    expect(keys(flow.left)).toContain("Water, refunded");
    const refund = flow.left.find((s) => s.label === "Water, refunded")!;
    expect(refund).toMatchObject({ cents: 3000, kind: "in", list: { categoryIds: ["water"], counted: "out" } });
    expect(refund.categoryId).toBeUndefined();
  });

  it("gives every parent what is drawn inside it, and keeps the net beside it, at every level", () => {
    const r = report({ payers: [acme], categories: having(-3000, -500) });
    const flow = allFlow(r, "out", false)!;
    const streams = branchStreams(flow.tree);
    for (const s of streams) {
      const inside = streams.filter((c) => c.parent === s.key);
      if (inside.length) expect(total(inside)).toBe(s.cents);
    }
    const back = (label: string) => flow.left.find((s) => s.label === label)!.cents;
    expect(back("Home, other refunds")).toBe(500);
    // Drawn, less the refunds under it, is the report's own figure, which is kept beside it.
    const find = (id: string) => streams.find((s) => s.categoryId === id)!;
    expect(find("bills")).toMatchObject({ cents: 6000, refunded: 3000 });
    expect(find("bills").cents - back("Water, refunded")).toBe(3000);
    expect(find("home")).toMatchObject({ cents: 96000, refunded: 3500 });
    expect(find("home").cents - back("Water, refunded") - back("Home, other refunds")).toBe(92500);
    expect(total(flow.left)).toBe(total(flow.tree.map((b) => b.stream)));
  });

  it("does the same inside a chosen category, and lists one that is below zero itself", () => {
    const flow = allFlow({ ...report({ categories: having(-3000) }), categoryId: "bills" }, "out", true)!;
    expect(keys(flow.left)).toEqual(["Water, refunded"]);
    expect(keys(branchStreams(flow.tree))).toEqual(["Power"]);
    expect(allFlow({ ...report({ categories: having(-7000) }), categoryId: "bills" }, "out", true)).toBeNull();
  });

  it("lays out branches and payees without two names on each other, early ends going on to the payees", () => {
    const flow = allFlow(r, "out", false)!;
    const streams = branchStreams(flow.tree);
    const ends = streams.filter((s) => !streams.some((c) => c.parent === s.key));
    const payees = payeeColumn(r, "out", ends, Infinity);
    const at = layoutTree({ left: flow.left, tree: flow.tree, payees }, 500);
    expect(at.columns).toBe(4);
    expect(at.placed).toHaveLength(streams.length + payees.length);
    expect(at.placed.find((n) => n.stream.parent === "med")!.column).toBe(3);
    for (let column = 0; column < at.columns; column++) {
      const bars = at.placed.filter((n) => n.column === column).map((n) => n.bar).sort((a, b) => a.y - b.y);
      bars.forEach((b, i) => i && expect(b.y + b.h / 2 - (bars[i - 1]!.y + bars[i - 1]!.h / 2)).toBeGreaterThanOrEqual(SLOT));
      for (const b of bars) expect(b.y + b.h).toBeLessThanOrEqual(at.height);
    }
  });

  it("is wider than the room when the levels need it, with a button for every category", () => {
    const flow = allFlow(r, "out", false)!;
    const { container } = render(<FlowChart flow={{ left: flow.left, right: flow.tree.map((b) => b.stream) }} tree={flow.tree} width={320} height={440} onChoose={vi.fn()} />);
    expect(Number(container.querySelector("svg")!.getAttribute("width"))).toBeGreaterThan(320);
    expect(screen.getByRole("button", { name: "Water, $30.00" })).toBeTruthy();
  });
});

describe("the flow chart", () => {
  const flow = topFlow(report({ payers: [acme], categories: [food] }));

  it("is a button for each stream that opens something, by click or keyboard", () => {
    const choose = vi.fn();
    render(<FlowChart flow={flow} width={900} height={400} left onChoose={choose} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Acme Corp, $1,000.00", "Food, $300.00"]);
    fireEvent.click(screen.getByRole("button", { name: "Food, $300.00" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Acme Corp, $1,000.00" }), { key: "Enter" });
    expect(choose.mock.calls.map((c) => (c[0] as Stream).label)).toEqual(["Food", "Acme Corp"]);
  });

  it("lights one stream and dims the rest, and is one picture on a tile", () => {
    const { container, unmount } = render(<FlowChart flow={flow} width={900} height={400} left onChoose={vi.fn()} />);
    const strength = (key: string) => Number(container.querySelector(`[data-stream="${key}"] path`)!.getAttribute("opacity"));
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Food, $300.00" }));
    expect(strength("food")).toBeGreaterThan(strength("spare"));
    unmount();
    render(<FlowChart flow={flow} width={400} height={160} still />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("img").getAttribute("class")).toContain("tw:pointer-events-none");
    expect(screen.queryByText("Acme Corp")).toBeNull();
  });
});
