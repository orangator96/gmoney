// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RingView } from "../src/reports/Ring.tsx";
import { slices, type Item } from "../src/reports/ring.ts";
import { arcValue, between, figure, glide, GLIDE_MS, startArc, useGlide } from "../src/reports/glide.ts";

let frames: FrameRequestCallback[] = [];
let now = 0;
let reduced = false;
/** Runs the frames waiting, `ms` later, and lets the observer see what React changed. */
const frame = async (ms: number) => {
  await Promise.resolve();
  now += ms;
  const run = frames;
  frames = [];
  run.forEach((f) => f(now));
};

beforeEach(() => {
  frames = [];
  now = 0;
  reduced = false;
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Bars({ tall, cents, empty }: { tall: number; cents: number; empty?: boolean }) {
  const ref = useGlide();
  return (
    <div ref={ref}>
      {!empty && (
        <>
          <span data-testid="bar" style={{ height: `${tall}%` }} {...glide("bar", { height: `${tall}%` }, { from: { height: "0%" } })} />
          <b data-testid="sum" {...glide("sum", { text: figure(cents) })}>
            {`$${cents / 100}`}
          </b>
        </>
      )}
    </div>
  );
}

describe("between", () => {
  it("moves every number, ends on the second string, and jumps where the shapes differ", () => {
    expect(between("M0 10L20 -4Z", "M10 20L20 4Z", 0.5)).toBe("M5 15L20 0Z");
    expect(between("10%", "20%", 1)).toBe("20%");
    expect(between("M0 0", "M0 0L1 1", 0.5)).toBe("M0 0L1 1");
  });
});

describe("startArc", () => {
  it("splits the chosen slice's arc into what is inside it", () => {
    expect(startArc(arcValue(100, 68, 0.5, 1), arcValue(100, 68, 0.2, 0.4), undefined)).toBe(arcValue(100, 68, 0.30000000000000004, 0.4));
  });
  it("comes back out of the ends of the slice that was the whole ring", () => {
    const around = arcValue(100, 68, 0.25, 0.75);
    expect(startArc(around, undefined, around)).toBe(arcValue(100, 68, 0, 1));
    expect(startArc(arcValue(100, 68, 0, 0.25), undefined, around)).toBe(arcValue(100, 68, 0, 0));
    expect(startArc(arcValue(100, 68, 0.75, 1), undefined, around)).toBe(arcValue(100, 68, 1, 1));
  });
});

describe("useGlide", () => {
  it("grows what is new, moves from where things are now, and rests on the real numbers", async () => {
    const { getByTestId, rerender } = render(<Bars tall={50} cents={1000} />);
    const bar = () => getByTestId("bar").style.height;
    expect(bar()).toBe("0%");
    await frame(GLIDE_MS / 2);
    expect(bar()).toBe("25%");
    await frame(GLIDE_MS);
    expect(bar()).toBe("50%");

    rerender(<Bars tall={100} cents={3000} />);
    await frame(GLIDE_MS / 2);
    expect(bar()).toBe("75%");
    expect(getByTestId("sum").textContent).toBe("$20");
    // Another change starts from where this one had got.
    rerender(<Bars tall={25} cents={1000} />);
    await frame(0);
    expect(bar()).toBe("75%");
    await frame(GLIDE_MS);
    expect(bar()).toBe("25%");
    expect(getByTestId("sum").textContent).toBe("$10");
    expect(frames).toHaveLength(0);
  });

  it("goes on from the last numbers after a report was away", async () => {
    const { getByTestId, rerender } = render(<Bars tall={50} cents={1000} />);
    await frame(GLIDE_MS);
    rerender(<Bars tall={50} cents={1000} empty />);
    await frame(0);
    rerender(<Bars tall={100} cents={1000} />);
    await frame(0);
    expect(getByTestId("bar").style.height).toBe("50%");
  });

  it("writes what React drew where a key changes and its text does not", async () => {
    function Center({ name, cents }: { name: string; cents: number }) {
      const ref = useGlide();
      return (
        <div ref={ref}>
          <b data-testid="sum" {...glide(name, { text: figure(cents) })}>
            {name === "total" && cents === 100_000 ? "$1,000" : "$500"}
          </b>
        </div>
      );
    }
    const { getByTestId, rerender } = render(<Center name="total" cents={50_000} />);
    rerender(<Center name="total" cents={100_000} />);
    await frame(GLIDE_MS / 2);
    rerender(<Center name="slice" cents={100_000} />);
    await frame(0);
    expect(getByTestId("sum").textContent).toBe("$1,000");
  });

  it("splits the chosen slice into what is inside it, out of its color", async () => {
    const items = (keys: string[]): Item[] => keys.map((key) => ({ key, label: key, cents: 100, periods: [], categoryId: key }));
    function Page({ categoryId, keys }: { categoryId: string | null; keys: string[] }) {
      const ref = useGlide();
      const report = { categoryId } as Parameters<typeof RingView>[0]["report"];
      return (
        <div ref={ref}>
          <RingView report={report} side="out" slices={slices(items(keys))} title="Out" total={200} over={null} onOver={() => {}} onInside={() => {}} openList={() => {}} opened={new Set()} onToggle={() => {}} />
        </div>
      );
    }
    const { container, rerender } = render(<Page categoryId={null} keys={["food", "home"]} />);
    await frame(GLIDE_MS);
    const arcs = () => [...container.querySelectorAll("svg path[data-glide]")];
    const home = arcs()[1]!;
    const [color, whole] = [home.getAttribute("fill")!, home.getAttribute("d")!];
    rerender(<Page categoryId="home" keys={["rent", "power"]} />);
    await frame(0);
    // Both start inside the chosen slice, in its color.
    for (const arc of arcs()) expect(arc.getAttribute("fill")).toMatch(new RegExp(` 0%, ${color.replace(/[()]/g, "\\$&")}\\)$`));
    expect(arcs()[0]!.getAttribute("d")).not.toBe(whole);
    await frame(GLIDE_MS);
    expect(arcs().map((a) => a.getAttribute("fill"))).toEqual(arcs().map((a) => a.getAttribute("data-fill")));
  });

  it("moves nothing with reduced motion", async () => {
    reduced = true;
    const { getByTestId, rerender } = render(<Bars tall={50} cents={1000} />);
    rerender(<Bars tall={100} cents={3000} />);
    await frame(0);
    expect(getByTestId("bar").style.height).toBe("100%");
    expect(frames).toHaveLength(0);
  });
});
