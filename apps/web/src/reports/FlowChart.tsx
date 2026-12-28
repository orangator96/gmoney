import { useState, type KeyboardEvent } from "react";
import { dollars, money } from "../api.ts";
import { cn } from "../ui/cn.ts";
import { isUncategorized, layout, type Flow, type Stream } from "./flow.ts";
import { pointing } from "./Ring.tsx";

/** A bar's width, and a character of a label (px). */
const BAR = 10;
const CHAR = 7;
/** Room for the names beside the first and last columns. */
const LEFT = 190;
const RIGHT = 210;

const COLOR = { in: "var(--pos)", spare: "var(--pos)", out: "var(--spend)", gap: "var(--neg)" };

const ribbon = (x0: number, y0: number, x1: number, y1: number, h: number) => {
  const c = (x0 + x1) / 2;
  return `M${x0} ${y0}C${c} ${y0} ${c} ${y1} ${x1} ${y1}V${y1 + h}C${c} ${y1 + h} ${c} ${y0 + h} ${x0} ${y0 + h}Z`;
};

/** A name and amount in `room` px: the name is cut, never the amount. */
function fitted(label: string, amount: string, room: number) {
  const most = Math.max(3, Math.floor(room / CHAR) - amount.length - 1);
  return label.length > most ? `${label.slice(0, most - 1)}…` : label;
}

/**
 * The streams, left to right: who paid (where there is a left side), everything together, where it went, and the payees.
 * A stream that opens something is a button; a `still` chart is a picture for a tile that is one link as a whole.
 */
export function FlowChart(p: {
  flow: Flow;
  payees?: Stream[];
  width: number;
  height: number;
  /** Draw who paid. A phone and a half tile don't. */
  left?: boolean;
  still?: boolean;
  /** What a stream does when chosen; one without stays still. */
  onChoose?: (stream: Stream) => void;
  /** Which "Other" and "2 more" are open. */
  opened?: ReadonlySet<string>;
}) {
  const [over, setOver] = useState<string | null>(null);
  const left = p.left ? p.flow.left : [];
  const payees = p.payees ?? [];
  // A tile is small, so its bars sit closer.
  const at = layout({ left, right: p.flow.right, payees }, p.height, p.still ? 4 : undefined);
  const narrow = p.width < 640;
  const leftRoom = left.length ? Math.min(LEFT, p.width * 0.22) : 0;
  const rightRoom = narrow ? Math.min(RIGHT, p.width * 0.55) : RIGHT;
  const last = p.width - rightRoom;
  const middleX = left.length ? leftRoom + (last - leftRoom) * (payees.length ? 0.16 : 0.2) : 0;
  const rightX = payees.length ? middleX + (last - middleX) * 0.45 : last;
  const overParent = payees.find((s) => s.key === over)?.parent;
  const dim = (s: Stream) => !!over && s.key !== over && s.parent !== over && s.key !== overParent;
  const chooses = (s: Stream) => !p.still && !!p.onChoose && !!(s.members || s.categoryId || s.list);

  const text = (x: number, y: number, s: Stream, room: number, anchor: "start" | "end") => (
    <text x={x} y={y + 4.5} textAnchor={anchor} className="tw:fill-foreground" stroke="var(--panel)" strokeOpacity="0.8" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke">
      {fitted(s.label, dollars(s.cents), room)}
      <tspan className="tw:fill-muted-foreground" dx="6">
        {dollars(s.cents)}
      </tspan>
    </text>
  );

  const stream = (s: Stream, path: string, bar: { x: number; y: number; h: number }, label: { x: number; room: number; anchor: "start" | "end" }, strength = 0.4) => {
    const button = chooses(s);
    const color = isUncategorized(s) ? "var(--slice-uncategorized)" : COLOR[s.kind];
    return (
      <g
        key={s.key}
        data-stream={s.key}
        role={button ? "button" : undefined}
        tabIndex={button ? 0 : undefined}
        aria-label={button ? `${s.label}, ${money(s.cents)}` : undefined}
        aria-expanded={button && s.members ? !!p.opened?.has(s.key) : undefined}
        className={cn(button && "tw:cursor-pointer tw:outline-none tw:focus-visible:[&>rect]:stroke-ring tw:focus-visible:[&>rect]:stroke-2")}
        onClick={button ? () => (setOver(null), p.onChoose!(s)) : undefined}
        onKeyDown={
          button
            ? (e: KeyboardEvent) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                p.onChoose!(s);
              }
            : undefined
        }
        {...(p.still ? {} : pointing(s.key, setOver))}
      >
        <title>{`${s.label}, ${money(s.cents)}`}</title>
        <path d={path} fill={color} opacity={dim(s) ? strength * 0.3 : strength} />
        <rect x={bar.x} y={bar.y} width={BAR} height={bar.h} rx="2" fill={color} opacity={dim(s) ? 0.3 : 1} />
        {text(label.x, bar.y + bar.h / 2, s, label.room, label.anchor)}
      </g>
    );
  };

  return (
    <svg
      width="100%"
      height={at.height + 8}
      viewBox={`0 -4 ${p.width} ${at.height + 8}`}
      role={p.still ? "img" : "group"}
      aria-label={p.still ? [...left, ...p.flow.right].map((s) => `${s.label} ${money(s.cents)}`).join("; ") : "Where the money came from and went"}
      className={cn("tw:block tw:overflow-visible tw:text-[13px] tw:tabular-nums", p.still && "tw:pointer-events-none")}
    >
      {left.map((s, i) => {
        const b = at.left[i]!;
        const x = leftRoom;
        return stream(s, ribbon(x + BAR, b.y, middleX, b.at, b.h), { x, ...b }, { x: x - 8, room: leftRoom - 8, anchor: "end" });
      })}
      <rect x={middleX} y={at.middle.y} width={BAR} height={at.middle.h} rx="2" fill="var(--accent)" />
      {p.flow.right.map((s, i) => {
        const b = at.right[i]!;
        return stream(s, ribbon(middleX + BAR, b.from, rightX, b.y, b.h), { x: rightX, ...b }, { x: rightX + BAR + 8, room: payees.length ? last - rightX - BAR - 8 : rightRoom - BAR - 8, anchor: "start" });
      })}
      {payees.map((s, i) => {
        const b = at.payees[i]!;
        return stream(s, ribbon(rightX + BAR, b.from, last, b.y, b.h), { x: last, ...b }, { x: last + BAR + 8, room: rightRoom - BAR - 8, anchor: "start" }, 0.22);
      })}
    </svg>
  );
}
