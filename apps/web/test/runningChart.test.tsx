// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RunningChart } from "../src/reports/RunningChart.tsx";

afterEach(cleanup);

const months = (year: number, running: number[]) => running.map((v, i) => ({ from: `${year}-0${i + 1}-01`, to: `${year}-0${i + 1}-28`, in: 0, out: 0, running: v }));
/** The points a line is drawn through. */
const points = (el: HTMLElement, line: string) => el.querySelector(`[data-line="${line}"]`)?.getAttribute("d")?.match(/[ML]/g)?.length ?? 0;

describe("the running total", () => {
  it("stops the line at today and runs the period before all the way", () => {
    const { container } = render(<RunningChart interval="month" periods={months(2026, [100, 200, 200, 200])} before={months(2025, [50, 80, 120, 150])} range={{ from: "2026-01-01", to: "2026-04-30" }} today="2026-02-15" height={64} />);
    // Each line starts from nothing, then has a point an interval.
    expect(points(container, "now")).toBe(3);
    expect(points(container, "before")).toBe(5);
  });

  it("draws one line where there is no period before, and none for days not yet come", () => {
    const { container } = render(<RunningChart interval="month" periods={months(2026, [0, 0])} before={null} range={{ from: "2026-01-01", to: "2026-02-28" }} today="2025-12-31" height={64} />);
    expect(points(container, "now")).toBe(0);
    expect(points(container, "before")).toBe(0);
  });

  it("draws a line for a range of one interval", () => {
    const { container } = render(<RunningChart interval="month" periods={months(2026, [100])} before={months(2025, [50])} range={{ from: "2026-01-01", to: "2026-01-31" }} today="2026-01-05" height={64} />);
    expect(points(container, "now")).toBe(2);
    expect(points(container, "before")).toBe(2);
  });
});
