import { useLayoutEffect, useRef, useState } from "react";
import type { IntervalId, ReportPeriod } from "../api.ts";
import { dollars, money } from "../api.ts";
import { cn } from "../ui/cn.ts";
import { glide } from "./glide.ts";
import { scale } from "./InOutChart.tsx";
import { axisLabels, periodName } from "./labels.ts";
import { sliceColor } from "./Ring.tsx";
import type { Side, Slice } from "./ring.ts";

/** A piece thinner than this (px) has no gap above it, which would hide it. */
const THIN = 3;
/** A character of a bar's total (px), to tell whether it fits over its bar. */
const CHAR = 7;

/**
 * Money out per interval as one bar, split by what it went to: the same pieces, colors and order in every bar, from the
 * bottom up. What came back (refunds) hangs under the line. A bar is one stop for the keyboard; its pieces are for a
 * mouse, and the table says the same in words. A `still` chart is a picture for a tile that is one link as a whole.
 */
export function StackedChart(p: {
  periods: ReportPeriod[];
  interval: IntervalId;
  /** Which total a bar is: money out, or in for a report about Ready to Assign. */
  side: Side;
  pieces: Slice[];
  axis?: boolean;
  height: number;
  still?: boolean;
  selected?: string | null;
  /** A phone: a tap picks an interval. */
  onSelect?: (from: string | null) => void;
  over?: string | null;
  onOver?: (key: string | null) => void;
  /** Goes inside a piece. Left out where the pieces are too small to aim at. */
  onChoose?: (piece: Slice) => void;
}) {
  const values = p.periods.map((_, i) => p.pieces.map((s) => s.periods[i] ?? 0));
  const above = Math.max(0, ...values.map((v) => v.reduce((a, b) => a + Math.max(0, b), 0)));
  const below = Math.max(0, ...values.map((v) => v.reduce((a, b) => a - Math.min(0, b), 0)));
  const ticks = scale(above);
  const top = ticks[ticks.length - 1] || 1;
  const all = top + below;
  /** Where an amount is, in percent from the bottom of the plot. */
  const at = (cents: number) => ((cents + below) / all) * 100;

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
  const totals = p.periods.map((x) => x[p.side]);
  const fits = !p.still && width > 0 && Math.max(0, ...totals.map((t) => dollars(t).length)) * CHAR <= width / p.periods.length;
  // What the tip is about: an interval, and the piece in it that a mouse is on.
  const [tip, setTip] = useState<{ from: string; key?: string } | null>(null);
  const index = p.periods.findIndex((x) => x.from === tip?.from);
  const told = p.periods[index];
  const piece = p.pieces.find((s) => s.key === tip?.key);
  const holds = (s: Slice) => p.over === s.key || !!s.members?.some((m) => m.key === p.over);
  const lit = !!p.over && p.pieces.some(holds);

  const bar = (i: number) => {
    let up = 0;
    let down = 0;
    return p.pieces.map((s, n) => {
      const cents = values[i]![n]!;
      if (!cents) return null;
      const from = cents > 0 ? up : (down += cents);
      if (cents > 0) up += cents;
      const tall = (Math.abs(cents) / all) * p.height;
      return (
        <span
          key={s.key}
          data-piece={s.key}
          {...(p.still ? {} : glide(`stack:${i}:${s.key}`, { bottom: `${at(from)}%`, height: `${(Math.abs(cents) / all) * 100}%` }, { from: { bottom: `${at(0)}%`, height: "0%" } }))}
          className={cn("play-fill tw:absolute tw:left-1/2 tw:box-border tw:w-4/5 tw:max-w-16 tw:-translate-x-1/2 tw:rounded-[2px]", p.onChoose && "tw:cursor-pointer")}
          style={{
            bottom: `${at(from)}%`,
            height: `${(Math.abs(cents) / all) * 100}%`,
            background: sliceColor(s.color),
            ...(tall >= THIN ? { borderTop: "1.5px solid var(--panel)" } : {}),
            opacity: lit && !holds(s) ? 0.3 : 1,
          }}
          onPointerEnter={
            p.still
              ? undefined
              : (e) => {
                  if (e.pointerType === "touch") return;
                  setTip({ from: p.periods[i]!.from, key: s.key });
                  p.onOver?.(s.key);
                }
          }
          onPointerLeave={p.still ? undefined : () => (setTip(null), p.onOver?.(null))}
          onClick={p.onChoose && (() => (setTip(null), p.onChoose!(s)))}
        />
      );
    });
  };
  const text = (x: ReportPeriod) => `${periodName(x, p.interval)}: ${p.side} ${money(x[p.side])}`;

  return (
    // A still chart is on a tile that is one link: clicks go through to it.
    <div role={p.still ? "img" : "group"} aria-label={p.still ? p.periods.map(text).join("; ") : "Spending over time"} className={cn("tw:flex tw:min-w-0 tw:gap-2", p.still && "tw:pointer-events-none")}>
      {p.axis && (
        <div aria-hidden="true" className="tw:relative tw:mt-5 tw:w-14 tw:flex-none tw:text-xs tw:text-muted-foreground tw:tabular-nums" style={{ height: p.height }}>
          {ticks.map((t) => (
            <span key={t} className="tw:absolute tw:right-0 tw:translate-y-1/2" style={{ bottom: `${at(t)}%` }}>
              {dollars(t)}
            </span>
          ))}
        </div>
      )}
      <div ref={plot} className={cn("tw:min-w-0 tw:flex-1", !p.still && "tw:pt-5")}>
        <div className="tw:relative" style={{ height: p.height }}>
          {(p.axis ? ticks : [0]).map((t) => (
            <span key={t} aria-hidden="true" className="tw:absolute tw:inset-x-0 tw:border-t tw:border-border" style={{ bottom: `${at(t)}%` }} />
          ))}
          {told && !p.onSelect && (
            <div
              role="tooltip"
              className="tw:pointer-events-none tw:absolute tw:top-0 tw:z-10 tw:flex tw:flex-col tw:rounded-lg tw:border tw:border-border tw:bg-card tw:px-3 tw:py-2 tw:text-xs tw:whitespace-nowrap tw:tabular-nums tw:shadow-lg"
              style={{ left: `${((index + 0.5) / p.periods.length) * 100}%`, transform: `translateX(-${((index + 0.5) / p.periods.length) * 100}%)` }}
            >
              {piece && <span className="tw:font-semibold">{piece.label}</span>}
              <span className={cn(!piece && "tw:font-semibold")}>{periodName(told, p.interval)}</span>
              <span>{money(piece ? (piece.periods[index] ?? 0) : told[p.side])}</span>
            </div>
          )}
          <div className="tw:absolute tw:inset-0 tw:flex">
            {p.periods.map((x, i) => {
              const total = fits && (
                <span aria-hidden="true" className="tw:pointer-events-none tw:absolute tw:inset-x-0 tw:text-center tw:text-xs tw:font-semibold tw:whitespace-nowrap tw:tabular-nums" style={{ bottom: `calc(${at(values[i]!.reduce((a, b) => a + Math.max(0, b), 0))}% + 2px)` }}>
                  {x[p.side] !== 0 && dollars(x[p.side])}
                </span>
              );
              if (p.still)
                return (
                  <span key={x.from} className="tw:relative tw:h-full tw:min-w-0 tw:flex-1">
                    {bar(i)}
                  </span>
                );
              return (
                <button
                  key={x.from}
                  data-col={i}
                  type="button"
                  aria-label={text(x)}
                  aria-pressed={p.onSelect ? p.selected === x.from : undefined}
                  onClick={p.onSelect && (() => p.onSelect!(p.selected === x.from ? null : x.from))}
                  onFocus={() => setTip({ from: x.from })}
                  onBlur={() => setTip(null)}
                  className={cn("tw:relative tw:m-0 tw:h-full tw:min-w-0 tw:flex-1 tw:border-0 tw:bg-transparent tw:p-0 tw:text-foreground tw:focus-visible:bg-accent", p.onSelect ? "tw:cursor-pointer" : "tw:cursor-default", p.selected && p.selected !== x.from && "tw:opacity-45")}
                >
                  {bar(i)}
                  {total}
                </button>
              );
            })}
          </div>
        </div>
        <div aria-hidden="true" className="tw:flex tw:pt-1 tw:text-xs tw:text-muted-foreground" style={{ marginTop: below ? 4 : 0 }}>
          {labels.map((l, i) => (
            <span key={p.periods[i]!.from} className={cn("tw:flex tw:min-w-0 tw:flex-1 tw:justify-center tw:whitespace-nowrap", p.selected === p.periods[i]!.from && "tw:font-semibold tw:text-foreground")}>
              {l}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
