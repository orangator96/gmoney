// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportPeriod } from "../src/api.ts";
import { slices, stackPieces, type Item } from "../src/reports/ring.ts";
import { StackedChart } from "../src/reports/StackedChart.tsx";

afterEach(cleanup);

const item = (key: string, periods: number[]): Item => ({ key, label: key, cents: periods.reduce((a, b) => a + b, 0), periods });
/** Eight categories (so two make "Other"), one below zero, one that nets to nothing, and Uncategorized. */
const items = [item("uncategorized", [5, 5]), ...Array.from({ length: 8 }, (_, i) => item(`c${i}`, [100 - i, 50])), item("back", [10, -60]), item("even", [40, -40])];
const pieces = stackPieces(items, slices(items));
const periods = (list: Item[]): ReportPeriod[] =>
  (list[0]?.periods ?? []).map((_, i) => ({ from: `2026-0${i + 1}-01`, to: `2026-0${i + 1}-28`, in: 0, out: list.reduce((s, x) => s + x.periods[i]!, 0), running: 0 }));

const chart = (list = items, more: Partial<Parameters<typeof StackedChart>[0]> = {}) => {
  const drawn = stackPieces(list, slices(list));
  return render(<StackedChart periods={periods(list)} interval="month" side="out" pieces={drawn} height={200} {...more} />);
};

describe("the stacked bars' pieces", () => {
  it("add up to every interval's money out, to the cent", () => {
    periods(items).forEach((x, i) => expect(pieces.reduce((s, p) => s + p.periods[i]!, 0)).toBe(x.out));
  });

  it("are the ring's slices and colors, with what has no slice in gray and Uncategorized on top", () => {
    expect(pieces.map((p) => p.key)).toEqual(["c0", "c1", "c2", "c3", "c4", "c5", "other", "back", "even", "uncategorized"]);
    const ring = slices(items);
    for (const p of pieces.slice(0, 7)) expect(p.color).toBe(ring.find((s) => s.key === p.key)!.color);
    expect(pieces.find((p) => p.key === "back")!.color).toBe("other");
  });
});

describe("the stacked chart", () => {
  it("has one stop for each bar, named by its interval and total", () => {
    chart();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringContaining("Jan 2026: out $"), expect.stringContaining("Feb 2026: out $")]);
  });

  it("hangs what came back under the line, and goes into a piece that is clicked", () => {
    const choose = vi.fn();
    const { container } = chart(items, { onChoose: choose });
    const [, second] = [...container.querySelectorAll<HTMLElement>('[data-piece="back"]')];
    const [first] = [...container.querySelectorAll<HTMLElement>('[data-piece="c0"]')];
    expect(parseFloat(second!.style.bottom)).toBeLessThan(parseFloat(first!.style.bottom));
    fireEvent.click(first!);
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ key: "c0" }));
  });

  it("lights one category in every bar", () => {
    const { container } = chart(items, { over: "c7" });
    const dim = (key: string) => [...container.querySelectorAll<HTMLElement>(`[data-piece="${key}"]`)].map((e) => e.style.opacity);
    // c7 is inside "Other".
    expect(dim("other")).toEqual(["1", "1"]);
    expect(dim("c0")).toEqual(["0.3", "0.3"]);
  });

  it("draws one bar, an empty interval and a range all below zero", () => {
    expect(chart([item("a", [100])]).container.querySelectorAll("[data-piece]")).toHaveLength(1);
    cleanup();
    expect(chart([item("a", [100, 0])]).container.querySelectorAll("[data-piece]")).toHaveLength(1);
    cleanup();
    const { container } = chart([item("a", [-100, -50])]);
    for (const e of container.querySelectorAll<HTMLElement>("[data-piece]")) expect(parseFloat(e.style.height)).toBeGreaterThan(0);
  });
});
