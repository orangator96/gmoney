/** Before, a step per category that changed, and now: drawn by hand as SVG. */
import { useLayoutEffect, useState } from "react";
import { dollars, money } from "../api.ts";
import { scale, type Step } from "./changes.ts";
import { glide } from "./glide.ts";

const HEIGHT = 272;
/** Room above the tallest bar for its amount, and below the lowest for a step down's amount and the names. */
const TOP = 22;
const BOTTOM = 44;

const signed = (cents: number) => `${cents > 0 ? "+" : ""}${dollars(cents)}`;

export function StepsChart(p: {
  before: number;
  now: number;
  labels: { before: string; now: string };
  steps: Step[];
  over: string | null;
  onOver: (key: string | null) => void;
  onChoose: (key: string) => void;
}) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => setWidth(el.offsetWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [el]);
  const w = width || 1000;
  const { bottom, top, broken } = scale(p.before, p.now, p.steps);
  const span = top - bottom || 1;
  const y = (cents: number) => TOP + ((top - cents) / span) * (HEIGHT - TOP - BOTTOM);
  const columns = p.steps.length + 2;
  const slot = w / columns;
  const bar = Math.min(64, slot * 0.66);
  const x = (i: number) => slot * i + (slot - bar) / 2;
  const zero = y(Math.max(bottom, 0));
  // All of them drawn within two seconds, one after another.
  const delay = (i: number) => ({ animationDelay: `${(i * Math.min(160, 1500 / columns)).toFixed(0)}ms` });
  const fit = (text: string) => {
    const room = Math.floor(slot / 7);
    return text.length > room ? `${text.slice(0, Math.max(1, room - 1))}…` : text;
  };
  const total = (i: number, cents: number, label: string) => {
    const from = y(cents);
    return (
      <g>
        <rect className="step-in tw:fill-muted-foreground" style={delay(i)} x={x(i)} y={Math.min(from, zero)} width={bar} height={Math.abs(zero - from)} rx={4} {...glide(`total:${i ? "now" : "before"}`, { x: String(x(i)), y: String(Math.min(from, zero)), width: String(bar), height: String(Math.abs(zero - from)) })} />
        {broken && <polyline aria-hidden="true" className="tw:fill-none tw:stroke-card" strokeWidth={4} points={[0, 0.25, 0.5, 0.75, 1].map((t, n) => `${x(i) + t * bar},${zero - 14 + (n % 2 ? 6 : 0)}`).join(" ")} />}
        <text className="tw:fill-foreground tw:text-xs tw:font-semibold tw:tabular-nums" x={x(i) + bar / 2} y={cents < 0 ? from + 14 : from - 6} textAnchor="middle">
          {dollars(cents)}
        </text>
        <text className="tw:fill-muted-foreground tw:text-xs" x={x(i) + bar / 2} y={HEIGHT - 8} textAnchor="middle">
          {fit(label)}
        </text>
      </g>
    );
  };
  const label = `Money out went from ${money(p.before)} in ${p.labels.before} to ${money(p.now)} in ${p.labels.now}.${p.steps.map((s) => ` ${s.label}: ${signed(s.change)}.`).join("")}`;
  return (
    <div ref={setEl}>
      <svg role="img" aria-label={label} viewBox={`0 0 ${w} ${HEIGHT}`} width="100%" height={HEIGHT} className="tw:block">
        <line className="tw:stroke-border" x1={0} x2={w} y1={zero} y2={zero} />
        {total(0, p.before, p.labels.before)}
        {p.steps.map((s, i) => {
          const at = i + 1;
          const up = s.change > 0;
          const high = y(Math.max(s.from, s.to));
          const low = y(Math.min(s.from, s.to));
          const lit = p.over === s.key;
          return (
            <g
              key={s.key}
              data-step={s.key}
              className={s.other ? undefined : "tw:cursor-pointer"}
              onPointerEnter={() => p.onOver(s.key)}
              onPointerLeave={() => p.onOver(null)}
              onClick={s.other ? undefined : () => p.onChoose(s.key)}
            >
              <line className="tw:stroke-input" x1={x(at - 1) + bar} x2={x(at)} y1={y(s.from)} y2={y(s.from)} />
              <rect x={slot * at} y={TOP} width={slot} height={HEIGHT - TOP} fill="transparent" />
              <rect className={`step-in ${up ? "tw:fill-spend" : "tw:fill-success"}`} style={delay(at)} opacity={p.over === null || lit ? 1 : 0.35} x={x(at)} y={high} width={bar} height={Math.max(1, low - high)} rx={3} {...glide(`step:${s.key}`, { x: String(x(at)), y: String(high), width: String(bar), height: String(Math.max(1, low - high)) })} />
              <text className="tw:fill-foreground tw:text-xs tw:font-semibold tw:tabular-nums" x={x(at) + bar / 2} y={up ? high - 6 : low + 14} textAnchor="middle">
                {signed(s.change)}
              </text>
              <text className={`tw:text-xs ${lit ? "tw:fill-foreground tw:font-semibold" : "tw:fill-muted-foreground"}`} x={x(at) + bar / 2} y={HEIGHT - 8} textAnchor="middle">
                {fit(s.label)}
              </text>
            </g>
          );
        })}
        {p.steps.length > 0 && <line className="tw:stroke-input" x1={x(columns - 2) + bar} x2={x(columns - 1)} y1={y(p.now)} y2={y(p.now)} />}
        {total(columns - 1, p.now, p.labels.now)}
      </svg>
    </div>
  );
}
