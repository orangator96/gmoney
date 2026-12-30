import { useLayoutEffect, useRef, useState } from "react";
import type { IntervalId, ReportPeriod } from "../api.ts";
import { dollars, money } from "../api.ts";
import { cn } from "../ui/cn.ts";
import { glide } from "./glide.ts";
import { axisLabels, periodName } from "./labels.ts";

/** About four steps of a round size that reach the largest amount (cents). */
export function scale(max: number): number[] {
  if (max <= 0) return [0];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

/**
 * Money in and out per interval, as pairs of bars on one scale. No bar for nothing, or for money out below zero. Each
 * pair is a button: hover and focus give its dates and amounts, and `onSelect` (a phone) picks one. A `still` chart is
 * a picture, described in words, for a tile that is one link as a whole.
 */
export function InOutChart(p: {
  periods: ReportPeriod[];
  interval: IntervalId;
  /** Gridlines and their amounts; left out where there's no room. */
  axis?: boolean;
  height: number;
  selected?: string | null;
  still?: boolean;
  /** Money out alone, for one category. */
  outOnly?: boolean;
  /** What one thing pointed at came to in each interval, shown inside the bar of money out. */
  share?: number[];
  onSelect?: (from: string | null) => void;
}) {
  const ticks = scale(Math.max(0, ...p.periods.flatMap((x) => (p.outOnly ? [x.out] : [x.in, x.out]))));
  const top = ticks[ticks.length - 1] || 1;
  // The interval pointed at or focused, whose dates and amounts show over the chart.
  const [over, setOver] = useState<string | null>(null);
  const at = p.periods.findIndex((x) => x.from === over);
  const told = p.periods[at];
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = plot.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const labels = axisLabels(p.periods, p.interval, width);
  const bar = (cents: number, color: string, key: string, part?: number) =>
    cents > 0 && (
      <span className="play-fill tw:relative tw:block tw:min-w-0 tw:flex-1" style={{ height: `${(cents / top) * 100}%`, maxWidth: 24 }} {...(p.still ? {} : glide(key, { height: `${(cents / top) * 100}%` }, { from: { height: "0%" } }))}>
        <span className={cn("tw:absolute tw:inset-0 tw:rounded-t-[4px]", color, p.share && "tw:opacity-30")} />
        {/* A share below zero has nothing to draw. */}
        {part !== undefined && part > 0 && <span data-share className={cn("tw:absolute tw:inset-x-0 tw:bottom-0", color)} style={{ height: `${Math.min(1, part / cents) * 100}%` }} />}
      </span>
    );
  return (
    <div
      role={p.still ? "img" : "group"}
      aria-label={p.still ? p.periods.map((x) => `${periodName(x, p.interval)}: ${p.outOnly ? "" : `in ${money(x.in)}, `}out ${money(x.out)}`).join("; ") : "Money in and out over time"}
      className={cn("tw:flex tw:min-w-0 tw:gap-2", p.still && "tw:pointer-events-none")}
    >
      {p.axis && (
        <div aria-hidden="true" className="tw:relative tw:w-14 tw:flex-none tw:text-xs tw:text-muted-foreground tw:tabular-nums" style={{ height: p.height }}>
          {ticks.map((t) => (
            <span key={t} className="tw:absolute tw:right-0 tw:translate-y-1/2" style={{ bottom: `${(t / top) * 100}%` }}>
              {dollars(t)}
            </span>
          ))}
        </div>
      )}
      <div ref={plot} className="tw:min-w-0 tw:flex-1">
        <div className="tw:relative" style={{ height: p.height }}>
          {(p.axis ? ticks : [0]).map((t) => (
            <span key={t} aria-hidden="true" className="tw:absolute tw:inset-x-0 tw:border-t tw:border-border" style={{ bottom: `${(t / top) * 100}%` }} />
          ))}
          {/* A phone shows the tapped interval's figures instead. */}
          {told && !p.onSelect && (
            <div
              role="tooltip"
              className="tw:pointer-events-none tw:absolute tw:top-0 tw:z-10 tw:flex tw:flex-col tw:rounded-lg tw:border tw:border-border tw:bg-card tw:px-3 tw:py-2 tw:text-xs tw:whitespace-nowrap tw:tabular-nums tw:shadow-lg"
              // Slides from its left edge to its right one along the chart, so it never leaves it.
              style={{ left: `${((at + 0.5) / p.periods.length) * 100}%`, transform: `translateX(-${((at + 0.5) / p.periods.length) * 100}%)` }}
            >
              <span className="tw:font-semibold">{periodName(told, p.interval)}</span>
              {!p.outOnly && <span>In {money(told.in)}</span>}
              <span>Out {money(told.out)}</span>
            </div>
          )}
          <div className="tw:absolute tw:inset-0 tw:flex">
            {p.periods.map((x, i) => {
              const text = `${periodName(x, p.interval)}: ${p.outOnly ? "" : `in ${money(x.in)}, `}out ${money(x.out)}`;
              if (p.still)
                return (
                  <span key={x.from} className="tw:flex tw:h-full tw:min-w-0 tw:flex-1 tw:items-end tw:justify-center tw:gap-0.5 tw:px-px">
                    {!p.outOnly && bar(x.in, "tw:bg-success", `in:${i}`)}
                    {bar(x.out, "tw:bg-spend", `out:${i}`)}
                  </span>
                );
              return (
                <button
                  key={x.from}
                  data-col={i}
                  type="button"
                  aria-label={text}
                  onPointerEnter={() => setOver(x.from)}
                  onPointerLeave={() => setOver(null)}
                  onFocus={() => setOver(x.from)}
                  onBlur={() => setOver(null)}
                  aria-pressed={p.onSelect ? p.selected === x.from : undefined}
                  onClick={p.onSelect && (() => p.onSelect!(p.selected === x.from ? null : x.from))}
                  className={cn(
                    "tw:m-0 tw:flex tw:h-full tw:min-w-0 tw:flex-1 tw:items-end tw:justify-center tw:gap-0.5 tw:border-0 tw:bg-transparent tw:p-0 tw:px-px tw:hover:bg-accent tw:focus-visible:bg-accent",
                    p.onSelect ? "tw:cursor-pointer" : "tw:cursor-default",
                    p.selected && p.selected !== x.from && "tw:opacity-45",
                  )}
                >
                  {!p.outOnly && bar(x.in, "tw:bg-success", `in:${i}`)}
                  {bar(x.out, "tw:bg-spend", `out:${i}`, p.share?.[i])}
                </button>
              );
            })}
          </div>
        </div>
        <div aria-hidden="true" className="tw:flex tw:pt-1 tw:text-xs tw:text-muted-foreground">
          {labels.map((l, i) => (
            // A label may run over its neighbors, which have none.
            <span key={p.periods[i]!.from} className={cn("tw:flex tw:min-w-0 tw:flex-1 tw:justify-center tw:whitespace-nowrap", p.selected === p.periods[i]!.from && "tw:font-semibold tw:text-foreground")}>
              {l}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
