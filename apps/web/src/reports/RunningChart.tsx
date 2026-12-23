import { money, type DayRange, type IntervalId, type ReportPeriod } from "../api.ts";
import { INTERVAL_LABELS, dayName } from "./labels.ts";

const WIDTH = 100;

/**
 * Money out adding up through the range, with the period before it in gray. The line stops at today; the gray one runs
 * the whole way. Both start from nothing and rise interval by interval, so a range of one interval still has a line, and
 * the same place on each is the same way in.
 */
export function RunningChart(p: { periods: ReportPeriod[]; interval: IntervalId; before: ReportPeriod[] | null; range: DayRange; today: string; height: number }) {
  const sofar = p.periods.filter((x) => x.from <= p.today);
  const before = p.before ?? [];
  /** How many intervals the drawing is wide; point 0 is the start, with nothing spent. */
  const steps = Math.max(p.periods.length, before.length, 1);
  const values = [...sofar, ...before].map((x) => x.running);
  const low = Math.min(0, ...values);
  const span = Math.max(1, ...values) - low;
  const x = (i: number) => (i / steps) * WIDTH;
  const y = (cents: number) => p.height - 4 - ((cents - low) / span) * (p.height - 8);
  const line = (list: ReportPeriod[]) => `M0 ${y(0)}` + list.map((v, i) => `L${x(i + 1)} ${y(v.running)}`).join("");
  const last = sofar[sofar.length - 1];
  const then = before[Math.min(sofar.length, before.length) - 1];
  const said = !last
    ? "Money out so far: nothing yet"
    : `Money out so far ${money(last.running)}${then ? `, against ${money(then.running)} through the same ${INTERVAL_LABELS[p.interval].toLowerCase()} of the period before` : ""}`;
  return (
    // A picture on a tile that is one link: clicks go through to it.
    <div className="tw:pointer-events-none">
      <div role="img" aria-label={said} className="tw:relative" style={{ height: p.height }}>
        <svg aria-hidden="true" width="100%" height={p.height} viewBox={`0 0 ${WIDTH} ${p.height}`} preserveAspectRatio="none" className="tw:block tw:overflow-visible">
          <line x1="0" x2={WIDTH} y1={y(low)} y2={y(low)} className="tw:stroke-border" vectorEffect="non-scaling-stroke" />
          {last && <path d={`${line(sofar)}L${x(sofar.length)} ${y(low)}L0 ${y(low)}Z`} className="tw:fill-spend tw:opacity-10" />}
          {before.length > 0 && <path data-line="before" d={line(before)} fill="none" className="tw:stroke-muted-foreground tw:opacity-50" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
          {last && <path data-line="now" d={line(sofar)} fill="none" className="tw:stroke-spend" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
        </svg>
        {/* Outside the stretched drawing, so the dot stays round. */}
        {last && <span aria-hidden="true" className="tw:absolute tw:size-2 tw:-translate-x-1/2 tw:-translate-y-1/2 tw:rounded-full tw:bg-spend" style={{ left: `${x(sofar.length)}%`, top: y(last.running) }} />}
      </div>
      <div aria-hidden="true" className="tw:flex tw:justify-between tw:pt-1 tw:text-xs tw:text-muted-foreground">
        <span>{dayName(p.range.from, p.range)}</span>
        <span>{dayName(p.range.to, p.range)}</span>
      </div>
    </div>
  );
}
