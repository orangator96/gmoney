// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangePayee, ReportSettings, ReportTile, WhatChanged as Result } from "../src/api.ts";
import { Tiles } from "../src/reports/Tiles.tsx";
import { useSavedReports } from "../src/reports/useSavedReports.ts";
import { againstLabel, payeeDetail, scale, shortRange, steps, MAX_STEPS } from "../src/reports/changes.ts";
import { WhatChanged } from "../src/reports/WhatChanged.tsx";
import { formatRoute, parseRoute } from "../src/route.ts";

const line = (name: string, change: number) => ({ id: name, name, change });

describe("the steps chart", () => {
  it("runs from before to now, most added first and most saved last", () => {
    const list = steps(1000, [line("a", 100), line("b", 500), line("still", 0), line("c", -300)]);
    expect(list.map((s) => [s.label, s.from, s.to])).toEqual([["b", 1000, 1500], ["a", 1500, 1600], ["c", 1600, 1300]]);
  });

  it("puts the smallest changes together past eight, where their sum puts them", () => {
    const list = steps(0, [line("a", 900), line("b", 800), line("c", 700), line("d", 600), line("e", 500), line("f", 400), line("g", -950), line("h", -20), line("i", -10)]);
    expect(list).toHaveLength(MAX_STEPS);
    expect(list.map((s) => s.label)).toEqual(["a", "b", "c", "d", "e", "f", "Other (2)", "g"]);
    expect(list[6]).toMatchObject({ change: -30, other: true });
  });

  it("breaks the scale only when both totals are far above small steps, and never above a level drawn", () => {
    expect(scale(400_000, 410_000, steps(400_000, [line("a", 20_000), line("b", -10_000)]))).toEqual({ bottom: 390_000, top: 420_000, broken: true });
    expect(scale(1000, 3000, steps(1000, [line("a", 2000)]))).toEqual({ bottom: 0, top: 3000, broken: false });
    // A refund can take a total to zero or below it.
    expect(scale(500, -200, steps(500, [line("a", -700)]))).toEqual({ bottom: -200, top: 500, broken: false });
    expect(scale(0, 700, steps(0, [line("a", 700)]))).toEqual({ bottom: 0, top: 700, broken: false });
  });
});

const figures = (times: number, charges: number) => ({ times, charges, refunds: 0 });
const payee = (name: string, before: ReturnType<typeof figures>, now: ReturnType<typeof figures>): ChangePayee => ({ id: name, name, before, now, change: now.charges - before.charges, reasons: {}, tag: "moreOften" });

describe("the words", () => {
  it("says how often and how much each time", () => {
    expect(payeeDetail(payee("a", figures(2, 8200), figures(4, 16400)), false)).toBe("2 → 4 times, $41 each");
    expect(payeeDetail(payee("a", figures(3, 42000), figures(3, 48000)), false)).toBe("3 times, $140 → $160 each");
    expect(payeeDetail(payee("a", figures(0, 0), figures(1, 3300)), false)).toBe("1 time, $33");
    expect(payeeDetail(payee("a", figures(2, 4000), figures(0, 0)), false)).toBe("2 times, $20 each");
    expect(payeeDetail(payee("a", figures(6, 14000), figures(3, 16000)), true)).toBe("$140 → $160");
  });

  it("names a range briefly and the choice by what it means", () => {
    expect(shortRange({ from: "2026-12-01", to: "2026-12-23" })).toBe("Dec 1–23");
    expect(shortRange({ from: "2026-10-01", to: "2026-12-31" })).toBe("Oct 1 – Dec 31");
    expect(shortRange({ from: "2025-12-01", to: "2026-01-31" })).toBe("12/01/2025 – 01/31/2026");
    expect(againstLabel({})).toBe("Last month");
    expect(againstLabel({ dates: "year-to-date" })).toBe("Last year");
    expect(againstLabel({ dates: "last-3-months" })).toBe("Period before");
    expect(againstLabel({ against: "average-3" }, { earlier: [{ from: "a", to: "b" }, { from: "c", to: "d" }] })).toBe("Average of 2");
  });

  it("keeps what is compared, and a phone's category, in the address", () => {
    const route = { kind: "report" as const, report: "what-changed" as const, settings: { against: { from: "2026-01-01", to: "2026-01-31" } }, inside: "food" };
    expect(formatRoute(route)).toBe("/reports/what-changed?against=2026-01-01..2026-01-31&inside=food");
    expect(parseRoute(formatRoute(route))).toEqual(route);
    expect(parseRoute("/reports/what-changed?against=before")).toEqual({ kind: "report", report: "what-changed", settings: {} });
  });
});

let answer: Result;
const asked: ReportSettings[] = [];
const saved: ReportTile[] = [];
vi.mock("../src/api.ts", async (orig) => ({
  ...(await orig<typeof import("../src/api.ts")>()),
  api: {
    whatChanged: async (s: ReportSettings) => (asked.push(s), answer),
    // What the header asks for, to know whether there is a year to tell.
    inAndOut: async () => ({ periods: [] }),
    reportSettings: async () => ({ for: "home/sam", last: null, tiles: [] }),
    saveReportSettings: async (patch: { tiles?: ReportTile[] }) => void saved.push(...(patch.tiles ?? [])),
  },
}));

const bistro = payee("Corner Bistro", figures(2, 8200), figures(4, 16400));
const market = payee("Market", figures(1, 100), figures(1, 100));
const result: Result = {
  now: { from: "2026-12-01", to: "2026-12-23" },
  against: "before",
  earlier: [{ from: "2026-11-01", to: "2026-11-23" }],
  accounts: "on-budget",
  accountIds: ["chk"],
  nothingBefore: null,
  totals: { now: 16500, before: 8300, change: 8200 },
  categories: [{ id: "food", name: "Food", kind: "category", before: 8300, now: 16500, change: 8200, biggest: { payeeId: "Corner Bistro", payee: "Corner Bistro", tag: "moreOften", change: 8200 }, payees: [bistro, market] }],
  unapproved: { count: 0, amount: 0 },
  leftOut: { count: 0, amount: 0 },
};

const open = (over: Partial<Result> = {}) => {
  answer = { ...result, ...over };
  const openList = vi.fn();
  render(<WhatChanged settings={{}} navigate={vi.fn()} onSettings={vi.fn()} seq={0} accounts={[]} closedAccounts={[]} openList={openList} />);
  return openList;
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  asked.length = 0;
  saved.length = 0;
  history.replaceState(null, "", "/");
});

const onPhone = () => vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(max-width: 1023px)", media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
const five = ["A", "B", "C", "D", "E", "F"].map((name, i) => ({ ...result.categories[0]!, id: name, name, change: 600 - i * 100 }));

describe("the What changed page", () => {
  it("shows the difference, opens a category's payees, and each amount's own rows", async () => {
    const openList = open();
    expect(await screen.findByText("More than Nov 1–23")).toBeTruthy();
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Corner Bistro")).toBeTruthy();
    fireEvent.click(table.getByRole("button", { name: "Food" }));
    expect(table.getByText("2 → 4 times, $41 each")).toBeTruthy();
    expect(table.getByText("1 with no change")).toBeTruthy();
    fireEvent.click(table.getByRole("button", { name: "Food, Nov 1–23: $83.00" }));
    expect(openList).toHaveBeenLastCalledWith({ from: "2026-11-01", to: "2026-11-23", accountIds: ["chk"], categoryIds: ["food"], counted: "out" });
    fireEvent.click(table.getByRole("button", { name: "Corner Bistro" }));
    expect(openList).toHaveBeenLastCalledWith({ from: "2026-12-01", to: "2026-12-23", accountIds: ["chk"], categoryIds: ["food"], counted: "out", payees: [{ id: "Corner Bistro", name: "Corner Bistro" }] });
  });

  it("opens nothing for an average's figure", async () => {
    open({ against: "average-3", earlier: [result.earlier[0]!, result.earlier[0]!] });
    expect(await screen.findByText("More than the average of 2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Food, Average of 2: $83.00" })).toBeNull();
  });

  it("shows only the figures for now with nothing to compare with", async () => {
    open({ earlier: [], categories: [], totals: { now: 16500, before: null, change: null }, nothingBefore: "2026-12-02" });
    expect(await screen.findByText("Nothing to compare with")).toBeTruthy();
    expect(screen.getByText("Nothing before 12/02/2026")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says so for dates that all lie ahead", async () => {
    open({ now: null, earlier: [], categories: [], totals: { now: 0, before: null, change: null } });
    await waitFor(() => expect(screen.getByText("Nothing in these dates")).toBeTruthy());
  });
});

describe("What changed on a phone", () => {
  const page = (inside?: string) => {
    const navigate = vi.fn();
    render(<WhatChanged settings={{}} inside={inside} navigate={navigate} onSettings={vi.fn()} seq={0} accounts={[]} closedAccounts={[]} openList={vi.fn()} />);
    return navigate;
  };

  it("lists the steps as rows, and opens one as a page of its own", async () => {
    onPhone();
    answer = result;
    const navigate = page();
    fireEvent.click(await screen.findByRole("button", { name: /Food/ }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(navigate).toHaveBeenCalledWith({ kind: "report", report: "what-changed", settings: {}, inside: "food" });
  });

  it("shows a category's payees, with the way back to all of them", async () => {
    onPhone();
    answer = result;
    const navigate = page("food");
    expect(await screen.findByText("2 → 4 times, $41 each")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "All categories" }));
    expect(navigate).toHaveBeenCalledWith({ kind: "report", report: "what-changed", settings: {}, inside: undefined }, { replace: true });
  });

  it("is ignored on a wide screen", async () => {
    answer = result;
    page("food");
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "All categories" })).toBeNull();
    // Another tab's address has no place for it.
    expect(screen.getByRole("link", { name: "In and out" }).getAttribute("href")).toBe("/reports/in-and-out");
  });

  it("shows hand-picked days on the Against button", async () => {
    onPhone();
    answer = result;
    render(<WhatChanged settings={{ against: { from: "2026-01-01", to: "2026-01-31" } }} navigate={vi.fn()} onSettings={vi.fn()} seq={0} accounts={[]} closedAccounts={[]} openList={vi.fn()} />);
    expect(await screen.findByRole("button", { name: /01\/01\/2026 – 01\/31\/2026/ })).toBeTruthy();
  });
});

describe("choosing what to compare with", () => {
  it("takes a named choice or two days, and no days that run backwards", async () => {
    answer = result;
    const onSettings = vi.fn();
    render(<WhatChanged settings={{ dates: "all-time" }} navigate={vi.fn()} onSettings={onSettings} seq={0} accounts={[]} closedAccounts={[]} openList={vi.fn()} />);
    // All has nothing before it.
    expect(await screen.findByRole("button", { name: /Year to date/ })).toBeTruthy();
    const open = () => {
      fireEvent.click(screen.getByRole("button", { name: /Last year/ }));
      return within(screen.getByRole("dialog", { name: "Against" }));
    };
    let picker = open();
    fireEvent.click(picker.getByRole("button", { name: "Average of the 3 before" }));
    fireEvent.click(picker.getByRole("button", { name: "Apply" }));
    expect(onSettings).toHaveBeenLastCalledWith({ dates: "all-time", against: "average-3" });
    picker = open();
    const type = (name: string, value: string) => fireEvent.change(picker.getByRole("textbox", { name }), { target: { value } });
    type("From", "02/01/2026");
    type("To", "01/01/2026");
    expect((picker.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
    type("To", "02/28/2026");
    fireEvent.click(picker.getByRole("button", { name: "Apply" }));
    expect(onSettings).toHaveBeenLastCalledWith({ dates: "all-time", against: { from: "2026-02-01", to: "2026-02-28" } });
  });
});

describe("the What changed tile", () => {
  const tile = (over: Partial<ReportTile> = {}): ReportTile => ({ id: "c", report: "what-changed", settings: {}, visual: "changes", width: "half", ...over });
  const draw = (t: ReportTile) => render(<Tiles tiles={[t]} budget={null} seq={0} accounts={[]} closedAccounts={[]} categories={[]} navigate={vi.fn()} onChange={vi.fn()} onRemove={vi.fn()} />);

  it("shows three changes at half width and five at full", async () => {
    answer = { ...result, categories: five };
    draw(tile());
    expect(await screen.findByText("C")).toBeTruthy();
    expect(screen.queryByText("D")).toBeNull();
    cleanup();
    draw(tile({ width: "full" }));
    expect(await screen.findByText("E")).toBeTruthy();
    expect(screen.queryByText("F")).toBeNull();
  });

  it("names the average it really is, and reads All as Year to date", async () => {
    answer = { ...result, against: "average-3", earlier: [result.earlier[0]!, result.earlier[0]!] };
    draw(tile({ settings: { dates: "all-time", against: "average-3" } }));
    expect(await screen.findByRole("group", { name: "What changed, Year to date against average of 2 · On budget" })).toBeTruthy();
  });

  it("has Against in its settings, and no Show, By or Quarter", async () => {
    answer = result;
    draw(tile({ settings: { against: { from: "2026-01-01", to: "2026-01-31" } } }));
    fireEvent.click(await screen.findByRole("button", { name: "Tile settings" }));
    const panel = within(screen.getByRole("dialog", { name: "Tile settings" }));
    expect(panel.getByRole("button", { name: /01\/01\/2026 – 01\/31\/2026/ })).toBeTruthy();
    expect(panel.queryByRole("group", { name: "Show" })).toBeNull();
    expect(panel.queryByRole("button", { name: /^By / })).toBeNull();
    expect(panel.queryByRole("button", { name: "Quarter" })).toBeNull();
  });

  it("is pinned with what it is compared with, without an interval or a category", async () => {
    const { result: reports } = renderHook(() => useSavedReports(true, vi.fn()));
    await waitFor(() => expect(reports.current.tiles).toEqual([]));
    reports.current.pin("what-changed", { against: "last-year", by: "week", categoryId: "food", dates: "this-year" });
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ report: "what-changed", visual: "changes", width: "half", settings: { against: "last-year", dates: "this-year" } });
    expect(Object.keys(saved[0]!.settings).sort()).toEqual(["against", "dates"]);
  });
});
