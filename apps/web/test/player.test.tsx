// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, money, type MoneyReport, type ReportSettings } from "../src/api.ts";
import { InAndOut } from "../src/reports/InAndOut.tsx";
import { MoneyFlow } from "../src/reports/MoneyFlow.tsx";

let frames: FrameRequestCallback[] = [];
let now = 0;
let phone = false;

/** Runs frames for this long, 100ms at a time. */
const run = async (ms: number) => {
  for (let done = 0; done < ms; done += 100) {
    await act(async () => {
      now += 100;
      const waiting = frames;
      frames = [];
      waiting.forEach((f) => f(now));
    });
  }
};

beforeEach(() => {
  frames = [];
  now = 0;
  phone = false;
  localStorage.clear();
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("matchMedia", () => ({ matches: phone, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Four months of made-up spending, the largest moment not the last: a refund in April.
const periods = [1, 2, 3, 4].map((m) => ({ from: `2025-0${m}-01`, to: `2025-0${m}-28`, in: 0, out: 0, running: 0 }));
const line = (id: string, name: string, by: number[]) => ({ id, name, parentId: null, amounts: [], total: by.reduce((a, b) => a + b, 0), periods: by });
const food = [200_000, 200_000, 100_000, -50_000];
const home = [10_000, 10_000, 20_000, 20_000];
const out = food.map((x, i) => x + home[i]!);
const spent = out.reduce((a, b) => a + b, 0);
const report: MoneyReport = {
  from: "2025-01-01",
  to: "2025-04-28",
  accounts: "on-budget",
  accountIds: [],
  categoryId: null,
  by: "auto",
  interval: "month",
  intervals: [],
  totals: { in: 0, out: spent, net: -spent },
  periods: periods.map((x, i) => ({ ...x, out: out[i]! })),
  columns: [],
  in: { total: 0, amounts: [], uncategorized: null, categories: [], tracking: [] },
  out: { total: spent, amounts: [], uncategorized: null, categories: [line("food", "Food", food), line("home", "Home", home)], tracking: [] },
  counted: 1,
  unapproved: { count: 0, amount: 0 },
  leftOut: { count: 0, amount: 0 },
};

async function page(settings: ReportSettings = {}) {
  vi.spyOn(api, "inAndOut").mockResolvedValue(report);
  const view = (s: ReportSettings) => <MoneyFlow settings={s} navigate={() => {}} onSettings={() => {}} seq={1} accounts={[]} closedAccounts={[]} categories={[]} openList={() => {}} />;
  const rendered = render(view(settings));
  await act(async () => {});
  return { ...rendered, change: (s: ReportSettings) => rendered.rerender(view(s)) };
}

/** Everything a person or a screen reader is told. */
const told = () =>
  [...document.querySelectorAll("[aria-label], [data-glide], title")]
    .filter((e) => !e.closest("input"))
    .map((e) => `${e.getAttribute("aria-label") ?? ""}|${e.matches("path, rect") ? (e.getAttribute("height") ?? e.getAttribute("d")) : e.textContent}`);
const slider = () => screen.getByRole("slider") as HTMLInputElement;
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("playing a report", () => {
  it("leaves every number and name as they were once it reaches the end", async () => {
    await page();
    await run(1000);
    const before = told();
    await press("Play");
    await run(1000);
    expect(told()).not.toEqual(before);
    await run(10_000);
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    expect(told()).toEqual(before);
  });

  it("keeps its place when the speed changes, pauses on a whole interval, and names real amounts", async () => {
    await page();
    await press("Play");
    await run(2500);
    const place = slider().value;
    await press("Speed, 1×");
    expect(slider().value).toBe(place);
    await press("Pause");
    await run(500);
    const at = Number(slider().value);
    expect(Number.isInteger(at)).toBe(true);
    expect(screen.getByRole("button", { name: /^Out: / }).getAttribute("aria-label")).toBe(`Out: ${money(out.slice(0, at).reduce((a, b) => a + b, 0))}`);
  });

  it("rests on a whole interval however the bar is moved", async () => {
    await page();
    const bar = slider();
    fireEvent.keyDown(bar, { key: "Home" });
    await run(500);
    expect(bar.value).toBe("1");
    fireEvent.keyDown(bar, { key: "PageUp" });
    await run(500);
    expect(bar.value).toBe("2");
    fireEvent.pointerDown(bar);
    fireEvent.change(bar, { target: { value: "2.6" } });
    fireEvent.pointerCancel(bar);
    await run(1000);
    expect(bar.value).toBe("3");
    fireEvent.change(bar, { target: { value: "1.2" } });
    await run(500);
    expect(bar.value).toBe("1");
  });

  it("ends when the dates change", async () => {
    const { change, container } = await page();
    await press("Play");
    await run(500);
    expect(container.querySelector("[data-playing]")).toBeTruthy();
    await act(async () => change({ dates: "last-month" }));
    expect(container.querySelector("[data-playing]")).toBeNull();
  });
});

// Nine categories, so two of them make "Other".
const many = [...Array(9).keys()].map((i) => line(`c${i}`, `Cat${i}`, [(20 - i) * 1000, (20 - i) * 1000, 500, 500]));
const manyOut = [0, 1, 2, 3].map((p) => many.reduce((a, c) => a + c.periods[p]!, 0));
const wide: MoneyReport = {
  ...report,
  periods: periods.map((x, i) => ({ ...x, out: manyOut[i]! })),
  out: { ...report.out, total: manyOut.reduce((a, b) => a + b, 0), categories: many },
};

async function inAndOut(settings: ReportSettings) {
  vi.spyOn(api, "inAndOut").mockResolvedValue(wide);
  render(<InAndOut settings={settings} navigate={() => {}} onSettings={() => {}} seq={1} accounts={[]} closedAccounts={[]} categories={[]} openList={() => {}} />);
  await act(async () => {});
}

const pausedAtFirst = async () => {
  fireEvent.keyDown(slider(), { key: "Home" });
  await run(500);
};

describe("playing In and out", () => {
  it("names the position's amount in the ring's middle when a member of Other is pointed at", async () => {
    await inAndOut({});
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: /^Other \(3\)/ }).at(-1)!);
    });
    await pausedAtFirst();
    const member = screen.getByRole("button", { name: /^Cat8 / });
    await act(async () => {
      fireEvent.pointerEnter(member);
    });
    expect(document.querySelector('[data-glide="ring:c8"]')?.textContent).toBe("$120");
  });

  it("moves a phone's names under the Spending bars, each thing that glides under its own key", async () => {
    phone = true;
    await inAndOut({ chart: "spending" });
    await pausedAtFirst();
    expect(document.querySelector('[data-glide="listed:c0"]')?.textContent).toBe("$200");
    const keys = [...document.querySelectorAll("[data-glide]")].map((e) => e.getAttribute("data-glide"));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("stops playing when a phone's bar is tapped, and shows that interval's own figures", async () => {
    phone = true;
    await inAndOut({});
    await pausedAtFirst();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Feb 2025/ }));
    });
    expect(document.querySelector("[data-playing]")).toBeNull();
    expect(screen.getByRole("button", { name: /^Out: / }).getAttribute("aria-label")).toBe(`Out: ${money(manyOut[1]!)}`);
  });
});
