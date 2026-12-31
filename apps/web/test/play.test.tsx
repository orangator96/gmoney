import { describe, expect, it } from "vitest";
import type { MoneyReport, ReportLine } from "../src/api.ts";
import { amountAt, begun, fillAt, nextSpeed, playBy, settle, switched } from "../src/reports/play.ts";
import { frameAt, largest, playStreams } from "../src/reports/playFlow.ts";
import { branchStreams, topFlow, total, type Stream } from "../src/reports/flow.ts";

const series = [1000, 0, -250, 4000];

describe("a position", () => {
  it("is the report's amounts to the cent at whole intervals, and part of the next one between", () => {
    expect([0, 1, 2, 3, 4].map((p) => amountAt(series, p, "add"))).toEqual([0, 1000, 1000, 750, 4750]);
    expect(amountAt(series, 3.5, "add")).toBe(2750);
    expect([0, 1, 2, 3].map((p) => amountAt(series, p, "one"))).toEqual(series);
    // Held for a third, then on its way to the next.
    expect(amountAt(series, 0.3, "one")).toBe(1000);
    expect(amountAt(series, 0.5, "one")).toBeLessThan(1000);
    expect(amountAt([500], 0.5, "add")).toBe(250);
    expect(amountAt([500], 1, "one")).toBe(500);
    expect(amountAt([], 0, "add")).toBe(0);
  });

  it("fills the bars so far, or shows one", () => {
    expect(fillAt(3, 1.5, "add")).toEqual([1, 0.5, 0]);
    expect(fillAt(3, 1, "one")).toEqual([0, 1, 0]);
    const between = fillAt(3, 1.8, "one");
    expect(between[1]! + between[2]!).toBeCloseTo(1);
  });

  it("settles on a whole interval, for both ways, and keeps its place between them", () => {
    expect(settle(2.4, "add", 4)).toBe(2);
    expect(settle(0.1, "add", 4)).toBe(1);
    expect(settle(9, "add", 4)).toBe(4);
    expect(settle(1.5, "one", 4)).toBe(1);
    expect(settle(1.8, "one", 4)).toBe(2);
    expect(settle(4, "one", 4)).toBe(3);
    expect(switched(3, "one", 4)).toBe(2);
    expect(switched(2, "add", 4)).toBe(3);
    expect([1, 2, 4, 0.25, 0.5].map(nextSpeed)).toEqual([2, 4, 0.25, 0.5, 1]);
  });
});

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10);
const month = (m: number) => ({ from: `2026-${String(m).padStart(2, "0")}-01`, to: `2026-${String(m).padStart(2, "0")}-28` });
const range = (days: number, periods = [{ from: day(1), to: day(days) }]) => ({ from: day(1), to: day(days), interval: "month" as const, periods: periods.map((x) => ({ ...x, in: 0, out: 0, running: 0 })) });

describe("the interval played", () => {
  it("is days for a short range, weeks past 62, the one drawn from 4 on, and none for a day", () => {
    const later = "2027-01-01";
    expect(playBy(range(1), later)).toBeNull();
    expect(playBy(range(2), later)).toBe("day");
    expect(playBy(range(10), later)).toBe("day");
    expect(playBy(range(62), later)).toBe("day");
    expect(playBy(range(63), later)).toBe("week");
    expect(playBy(range(90, [1, 2, 3].map(month)), later)).toBe("week");
    expect(playBy(range(120, [1, 2, 3, 4].map(month)), later)).toBe("month");
  });

  it("stops at today", () => {
    const months = [1, 2, 3, 4, 5, 6].map(month);
    expect(begun(months, "2026-03-10")).toHaveLength(3);
    expect(playBy(range(180, months), "2026-01-01")).toBeNull();
    expect(playBy(range(180, months), "2026-01-20")).toBe("day");
  });
});

/** Amounts that swing, with refunds in a category, in one inside another, and from a payee, and a returned payment. */
function generated(): MoneyReport {
  let seed = 7;
  const random = (low: number) => ((seed = (seed * 16807) % 2147483647), (seed % 100_000) - low);
  const n = 8;
  const line = (id: string | null, name: string, parentId: string | null, periods: number[], more: Partial<ReportLine> = {}): ReportLine => ({ id, name, parentId, amounts: [], total: periods.reduce((a, b) => a + b, 0), periods, ...more });
  const some = (low: number) => Array.from({ length: n }, () => random(low));
  const add = (...lists: number[][]) => lists[0]!.map((_, i) => lists.reduce((a, l) => a + l[i]!, 0));
  const inner = (id: string, parent: string) => {
    const payees = [line(`${id}-a`, "A", null, some(20_000)), line(`${id}-b`, "B", null, some(10_000))];
    return line(id, id, parent, add(...payees.map((x) => x.periods!)), { payees });
  };
  const top = (id: string) => {
    const children = [inner(`${id}1`, id), inner(`${id}2`, id)];
    return [line(id, id, null, add(...children.map((c) => c.periods!))), ...children];
  };
  const categories = [...top("food"), ...top("home"), ...top("fun")];
  const payers = [line("job", "Job", null, some(1000)), line("sale", "Sale", null, some(60_000))];
  const out = add(...categories.filter((c) => !c.parentId).map((c) => c.periods!));
  const into = add(...payers.map((x) => x.periods!));
  return {
    from: "2026-01-01",
    to: "2026-08-28",
    accounts: "on-budget",
    accountIds: [],
    categoryId: null,
    by: "month",
    interval: "month",
    intervals: [],
    totals: { in: 0, out: 0, net: 0 },
    periods: into.map((x, i) => ({ ...month(i + 1), in: x, out: out[i]!, running: 0 })),
    columns: [],
    in: { total: 0, amounts: [], uncategorized: null, categories: [line("rta", "Ready", null, into)], tracking: [], payees: payers },
    out: { total: out.reduce((a, b) => a + b, 0), amounts: [], uncategorized: null, categories, tracking: [] },
    counted: 1,
    unapproved: { count: 0, amount: 0 },
    leftOut: { count: 0, amount: 0 },
  };
}

describe("Money flow while it plays", () => {
  const report = generated();
  const n = report.periods.length;

  it.each([
    ["flat", false, true],
    ["with every level", true, true],
  ])("keeps its two sides equal and each parent's streams adding up, %s", (_, levels, payees) => {
    const flow = playStreams(report, { side: "out", chosen: false, levels, payees, room: 1000 })!;
    for (let i = 0; i <= 50; i++) {
      const p = (i / 50) * n;
      for (const mode of ["add", "one"] as const) {
        const f = frameAt(flow, p, mode);
        expect(Math.abs(total(f.left) - total(f.right)), `${mode} ${p}`).toBe(0);
        const columns: [Stream[], Stream[]][] = [[f.right, f.payees], ...(f.tree ?? []).map((b): [Stream[], Stream[]] => [[b.stream], b.children.map((c) => c.stream)])];
        for (const [parents, children] of columns)
          for (const parent of parents) {
            const own = children.filter((c) => c.parent === parent.key);
            if (!own.length) continue;
            const sum = total(own);
            if (sum) expect(Math.abs(sum - parent.cents), `${parent.key} ${mode} ${p}`).toBeLessThanOrEqual(Number.isInteger(p) ? 0 : 3);
          }
      }
    }
  });

  it("never says a gap or a spare below zero, and keeps what came and went back within the range", () => {
    const passing = generated();
    const none = Array.from({ length: n }, () => 0);
    passing.in.payees!.push({ id: "gift", name: "Gift", parentId: null, amounts: [], total: 0, periods: none.map((_, i) => (i === 0 ? 70_000 : i === 2 ? -70_000 : 0)) });
    const flow = playStreams(passing, { side: "out", chosen: false, levels: false, payees: true, room: 1000 })!;
    expect(frameAt(flow, 1, "add").left.find((s) => s.key === "payer:gift")?.cents).toBe(70_000);
    for (let p = 0; p < n; p++)
      for (const mode of ["add", "one"] as const) {
        const f = frameAt(flow, p, mode);
        for (const key of ["gap", "spare"]) expect(f.says.get(key) ?? 0).toBeGreaterThanOrEqual(0);
        expect(total(f.left)).toBe(total(f.right));
      }
  });

  it("says each member of Other at the position, a minus included", () => {
    const many = generated();
    const none = Array.from({ length: n }, () => 0);
    for (let i = 0; i < 14; i++) {
      const by = none.map((_, p) => (p === 1 && i === 13 ? -100 : 100 + i));
      many.out.categories.push({ id: `s${i}`, name: `S${i}`, parentId: null, amounts: [], total: by.reduce((a, b) => a + b, 0), periods: by });
      many.in.payees!.push({ id: `p${i}`, name: `P${i}`, parentId: null, amounts: [], total: by.reduce((a, b) => a + b, 0), periods: by });
    }
    const flow = playStreams(many, { side: "out", chosen: false, levels: false, payees: false, room: 1000 })!;
    const f = frameAt(flow, 1, "one");
    const members = [...f.left, ...f.right].flatMap((s) => s.members ?? []);
    expect(members.length).toBeGreaterThan(2);
    for (const m of members) {
      const source = [...many.out.categories, ...many.in.payees!].find((x) => m.key === x.id || m.key === `payer:${x.id}`);
      if (source) expect(f.says.get(m.key), m.key).toBe(source.periods![1]);
    }
    expect(members.some((m) => f.says.get(m.key)! < 0)).toBe(true);
  });

  it("comes to the report's amounts at the end, with small refunded and returned lines gathered in Other", () => {
    const months = 4;
    const at = (first: number, last: number) => Array.from({ length: months }, (_, i) => (i === 0 ? first : i === months - 1 ? last : 0));
    const line = (id: string, by: number[]) => ({ id, name: id, parentId: null, amounts: [], total: by.reduce((a, b) => a + b, 0), periods: by });
    const base = generated();
    const report: MoneyReport = {
      ...base,
      periods: base.periods.slice(0, months),
      in: { ...base.in, categories: [], payees: [line("job", at(500_000, 0)), line("back1", at(1000, -3000)), line("back2", at(1000, -3000))] },
      out: { ...base.out, categories: [line("home", at(300_000, 0)), line("ref1", at(1000, -3000)), line("ref2", at(1000, -3000))] },
    };
    const flat = (streams: Stream[]) => streams.flatMap((s) => s.members ?? [s]);
    const whole = topFlow(report);
    const sumOf = (streams: Stream[], test: (key: string) => boolean) => total(flat(streams).filter((s) => test(s.key)));
    const flow = playStreams(report, { side: "out", chosen: false, levels: false, payees: false, room: 1000 })!;
    const f = frameAt(flow, months, "add");
    const spare = (streams: Stream[]) => sumOf(streams, (k) => k === "spare");
    expect(spare(f.right)).toBe(spare(whole.right));
    expect(sumOf(f.left, (k) => k === "refunded")).toBe(sumOf(whole.left, (k) => k.endsWith(":refunded")));
    expect(sumOf(f.right, (k) => k.endsWith(":returned"))).toBe(sumOf(whole.right, (k) => k.endsWith(":returned")));
    expect(flat(f.right).filter((s) => s.key.includes(":refunded"))).toEqual([]);
    expect(total(f.left)).toBe(total(f.right));
  });

  /** Lines of every awkward kind: ones that net to nothing, that are below zero over the range, and plain ones. */
  function awkward(seed: number): MoneyReport {
    const next = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    const months = 4;
    const amounts = () => {
      const by = Array.from({ length: months }, () => (next(3) ? next(90_000) - 30_000 : 0));
      if (!next(3)) by[months - 1] = -by.slice(0, -1).reduce((a, b) => a + b, 0);
      return by;
    };
    const line = (id: string, by: number[], more: Partial<ReportLine> = {}): ReportLine => ({ id, name: id, parentId: null, amounts: [], total: by.reduce((a, b) => a + b, 0), periods: by, ...more });
    const base = generated();
    const payees = (id: string) => [line(`${id}-a`, amounts()), line(`${id}-b`, amounts())];
    const add = (lists: ReportLine[]) => lists[0]!.periods!.map((_, i) => lists.reduce((a, l) => a + l.periods![i]!, 0));
    const categories = ["a", "b", "c"].map((id) => {
      const own = payees(id);
      return line(id, add(own), { payees: own });
    });
    const payers = ["p", "q", "r"].map((id) => line(id, amounts()));
    return { ...base, periods: base.periods.slice(0, months), in: { ...base.in, categories: [], payees: payers }, out: { ...base.out, categories } };
  }

  it.each(Array.from({ length: 200 }, (_, i) => i + 1))("says the report's own amounts at every whole interval, both ways (%i)", (seed) => {
    const report = awkward(seed);
    const flow = playStreams(report, { side: "out", chosen: false, levels: false, payees: true, room: 1000 })!;
    for (const mode of ["add", "one"] as const)
      for (let p = mode === "add" ? 1 : 0; p <= (mode === "add" ? 4 : 3); p++) {
        const f = frameAt(flow, p, mode);
        expect(total(f.left), `${mode} ${p}`).toBe(total(f.right));
        const of = (line: ReportLine) => amountAt(line.periods!, p, mode);
        const spent = report.out.categories.reduce((a, c) => a + Math.max(0, of(c)), 0);
        const back = report.out.categories.reduce((a, c) => a + Math.max(0, -of(c)), 0);
        const gave = report.in.payees!.reduce((a, x) => a + Math.max(0, of(x)), 0);
        const returned = report.in.payees!.reduce((a, x) => a + Math.max(0, -of(x)), 0);
        expect(total(f.left.filter((s) => s.key !== "gap")), `in ${mode} ${p}`).toBe(gave + back);
        expect(total(f.right.filter((s) => s.key !== "spare")), `out ${mode} ${p}`).toBe(spent + returned);
        for (const c of report.out.categories) {
          const pieces = f.payees.filter((x) => x.parent === c.id);
          const whole = of(c) > 0 && c.payees!.every((x) => of(x) >= 0);
          if (pieces.length && whole) expect(total(pieces), `payees of ${c.id} ${mode} ${p}`).toBe(of(c));
        }
      }
  });

  it("keeps a category's own rows that net to nothing over the range", () => {
    const report = generated();
    const none = report.periods.map(() => 0);
    const food = report.out.categories.find((c) => c.id === "food")!;
    food.own = { amounts: [], total: 0, periods: none.map((_, i) => (i === 0 ? 900 : i === 1 ? -900 : 0)) };
    const flow = playStreams({ ...report, categoryId: "food" }, { side: "out", chosen: true, levels: false, payees: false, room: 1000 })!;
    expect(flow.right.map((s) => s.key)).toContain("food:own");
  });

  it("keeps the names of subcategories below zero over the range, with every level", () => {
    const report = generated();
    for (const c of report.out.categories)
      if (c.parentId) {
        c.periods = c.periods!.map((_, i) => (i ? -100 : 50));
        c.total = c.periods.reduce((a, b) => a + b, 0);
      }
    const flow = playStreams(report, { side: "out", chosen: false, levels: true, payees: false, room: 1000 })!;
    expect(flow.tree!.flatMap((b) => b.children.map((c) => c.stream.key)).sort()).toEqual(["food1", "food2", "fun1", "fun2", "home1", "home2"]);
  });

  it.each([false, true])("draws the rest of a category while one inside it is below zero, inside a category: %s", (chosen) => {
    const report = generated();
    const up = report.periods.map(() => 500);
    const down = report.periods.map(() => -200);
    for (const c of report.out.categories) {
      if (c.id === "food1" || c.id === "food2") c.periods = c.id === "food1" ? up : down;
      else if (c.id === "food") c.periods = up.map((v) => v - 200);
      if (c.id!.startsWith("food")) c.total = c.periods!.reduce((a, b) => a + b, 0);
    }
    const food = report.out.categories.find((c) => c.id === "food")!;
    food.own = { amounts: [], total: 0, periods: report.periods.map(() => 0) };
    const flow = playStreams(chosen ? { ...report, categoryId: "food" } : report, { side: "out", chosen, levels: true, payees: false, room: 1000 })!;
    const f = frameAt(flow, 1, "one");
    const all = branchStreams(f.tree!);
    const drawn = (key: string) => all.find((s) => s.key === key)!.cents;
    expect(drawn("food1")).toBe(500);
    expect(drawn("food2")).toBe(0);
    if (!chosen) expect(drawn("food")).toBe(500);
    expect(f.left.find((s) => s.key === "refunded")!.cents).toBeGreaterThanOrEqual(200);
    expect(total(f.left.length ? f.left : f.right)).toBe(chosen ? 200 : total(f.right));
  });

  it("is largest at a whole interval, and keeps a refunded category's minus in its label", () => {
    const flow = playStreams(report, { side: "out", chosen: false, levels: false, payees: false, room: 1000 })!;
    expect(Number.isInteger(largest(flow, n, "add"))).toBe(true);
    const below = Array.from({ length: n }, (_, p) => frameAt(flow, p, "one")).find((f) => [...f.says.values()].some((v) => v < 0));
    expect(below).toBeDefined();
    for (const s of [...below!.left, ...below!.right]) expect(s.cents).toBeGreaterThanOrEqual(0);
  });
});
