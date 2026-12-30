import { useState, type KeyboardEvent } from "react";
import { dollars, money } from "../api.ts";
import { cn } from "../ui/cn.ts";
import { figure, glide } from "./glide.ts";
import { isUncategorized, layout, layoutTree, type Branch, type Flow, type Stream } from "./flow.ts";
import { pointing } from "./Ring.tsx";

/** A bar's width, and a character of a label (px). */
const BAR = 10;
const CHAR = 7;
/** Room for the names beside the first and last columns. */
const LEFT = 190;
const RIGHT = 210;
/** With every level, the least a column takes, and a phone's: past the chart's width it scrolls sideways. */
const COLUMN = 180;
const NARROW_COLUMN = 165;

const COLOR = { in: "var(--pos)", spare: "var(--pos)", out: "var(--spend)", gap: "var(--neg)" };

type Ends = [number, number, number, number, number];

/** Along the middle of a ribbon, for the dots that run while it plays. */
export const middleLine = ([x0, y0, x1, y1, h]: Ends) => {
  const c = (x0 + x1) / 2;
  return `M${x0} ${y0 + h / 2}C${c} ${y0 + h / 2} ${c} ${y1 + h / 2} ${x1} ${y1 + h / 2}`;
};

export const ribbon = (x0: number, y0: number, x1: number, y1: number, h: number) => {
  const c = (x0 + x1) / 2;
  return `M${x0} ${y0}C${c} ${y0} ${c} ${y1} ${x1} ${y1}V${y1 + h}C${c} ${y1 + h} ${c} ${y0 + h} ${x0} ${y0 + h}Z`;
};

/** A name and amount in `room` px: the name is cut, never the amount. */
function fitted(label: string, amount: string, room: number) {
  const most = Math.max(3, Math.floor(room / CHAR) - amount.length - 1);
  return label.length > most ? `${label.slice(0, most - 1)}…` : label;
}

/** A stream as drawn: its ribbon, its bar and where its name goes. */
interface Drawn {
  stream: Stream;
  /** Its ribbon's ends and thickness: x0, y0, x1, y1, h. */
  ends: Ends;
  bar: { x: number; y: number; h: number };
  label: { x: number; room: number; anchor: "start" | "end" };
  strength: number;
}

export interface Picture {
  /** Px a cent takes. */
  k: number;
  width: number;
  height: number;
  middle: { x: number; y: number; h: number };
  drawn: Drawn[];
}

/** Today's picture: who paid, everything together, the categories and the payees, in the width there is. */
export function flowPicture(flow: Flow, payees: Stream[], width: number, wanted: number, hasLeft: boolean, still: boolean, k?: number): Picture {
  const left = hasLeft ? flow.left : [];
  // A tile is small, so its bars sit closer.
  const at = layout({ left, right: flow.right, payees }, wanted, still ? 4 : undefined, k);
  const narrow = width < 640;
  const leftRoom = left.length ? Math.min(LEFT, width * 0.22) : 0;
  const rightRoom = narrow ? Math.min(RIGHT, width * 0.55) : RIGHT;
  const last = width - rightRoom;
  const middleX = left.length ? leftRoom + (last - leftRoom) * (payees.length ? 0.16 : 0.2) : 0;
  const rightX = payees.length ? middleX + (last - middleX) * 0.45 : last;
  return {
    k: at.k,
    width,
    height: at.height,
    middle: { x: middleX, ...at.middle },
    drawn: [
      ...left.map((s, i): Drawn => {
        const b = at.left[i]!;
        return { stream: s, ends: [leftRoom + BAR, b.y, middleX, b.at, b.h], bar: { x: leftRoom, ...b }, label: { x: leftRoom - 8, room: leftRoom - 8, anchor: "end" }, strength: 0.4 };
      }),
      ...flow.right.map((s, i): Drawn => {
        const b = at.right[i]!;
        return { stream: s, ends: [middleX + BAR, b.from, rightX, b.y, b.h], bar: { x: rightX, ...b }, label: { x: rightX + BAR + 8, room: payees.length ? last - rightX - BAR - 8 : rightRoom - BAR - 8, anchor: "start" }, strength: 0.4 };
      }),
      ...payees.map((s, i): Drawn => {
        const b = at.payees[i]!;
        return { stream: s, ends: [rightX + BAR, b.from, last, b.y, b.h], bar: { x: last, ...b }, label: { x: last + BAR + 8, room: rightRoom - BAR - 8, anchor: "start" }, strength: 0.22 };
      }),
    ],
  };
}

/** Every level: columns of one width, as wide as the room allows and never narrower than a name needs. */
export function treePicture(flow: Flow, tree: Branch[], payees: Stream[], width: number, tall: number, hasLeft: boolean): Picture {
  const left = hasLeft ? flow.left : [];
  const at = layoutTree({ left, tree, payees }, tall);
  const narrow = width < 640;
  const least = narrow ? NARROW_COLUMN : COLUMN;
  const leftRoom = left.length ? Math.min(LEFT, width * 0.22) : 0;
  const lastRoom = narrow ? NARROW_COLUMN : RIGHT;
  // From one bar to the next: who paid to the middle, then each column right of it.
  const gaps = at.columns + (left.length ? 1 : 0);
  const column = Math.max(least, (width - leftRoom - lastRoom) / (gaps || 1));
  const middleX = leftRoom + (left.length ? column : 0);
  const x = (i: number) => middleX + column * (i + 1);
  const xs = new Map(at.placed.map((n) => [n.stream.key, x(n.column)]));
  return {
    k: tall / (tree.reduce((a, b) => a + b.stream.cents, 0) || 1),
    width: Math.max(width, leftRoom + gaps * column + lastRoom),
    height: at.height,
    middle: { x: middleX, ...at.middle },
    drawn: [
      ...left.map((s, i): Drawn => {
        const b = at.left[i]!;
        return { stream: s, ends: [leftRoom + BAR, b.y, middleX, b.at, b.h], bar: { x: leftRoom, ...b }, label: { x: leftRoom - 8, room: leftRoom - 8, anchor: "end" }, strength: 0.4 };
      }),
      ...at.placed.map((n): Drawn => {
        const from = (n.stream.parent ? xs.get(n.stream.parent)! : middleX) + BAR;
        const to = x(n.column);
        const room = (n.column === at.columns - 1 ? lastRoom : column) - BAR - 8;
        return { stream: n.stream, ends: [from, n.from, to, n.bar.y, n.bar.h], bar: { x: to, ...n.bar }, label: { x: to + BAR + 8, room, anchor: "start" }, strength: payees.includes(n.stream) ? 0.22 : 0.4 };
      }),
    ],
  };
}

/**
 * The streams, left to right: who paid (where there is a left side), everything together, where it went, and the payees.
 * With a `tree`, every level of categories has its own column. A stream that opens something is a button; a `still`
 * chart is a picture for a tile that is one link as a whole.
 */
export function FlowChart(p: {
  flow: Flow;
  /** Every level of categories, in place of the flow's right side alone. */
  tree?: Branch[];
  payees?: Stream[];
  width: number;
  /** The chart's height; with a `tree`, the height of everything together. */
  height: number;
  /** Draw who paid. A phone and a half tile don't. */
  left?: boolean;
  still?: boolean;
  /** What a stream does when chosen; one without stays still. */
  onChoose?: (stream: Stream) => void;
  /** Which "Other" and "2 more" are open. */
  opened?: ReadonlySet<string>;
  /** Playing: small light dots run along the streams. */
  dots?: boolean;
}) {
  const [over, setOver] = useState<string | null>(null);
  const picture = p.tree ? treePicture(p.flow, p.tree, p.payees ?? [], p.width, p.height, !!p.left) : flowPicture(p.flow, p.payees ?? [], p.width, p.height, !!p.left, !!p.still);
  // Lit with a stream: what it comes off, all the way back, and what comes off it.
  const parents = new Map(picture.drawn.map((d) => [d.stream.key, d.stream.parent]));
  const under = (key: string | undefined, of: string): boolean => !!key && (key === of || under(parents.get(key), of));
  const dim = (s: Stream) => !!over && !under(s.key, over) && !under(over, s.key);
  const chooses = (s: Stream) => !p.still && !!p.onChoose && !!(s.members || s.categoryId || s.list);
  const color = (s: Stream) => (isUncategorized(s) ? "var(--slice-uncategorized)" : COLOR[s.kind]);

  const moving = (key: string, to: Record<string, string>, from?: Record<string, string>) => (p.still ? {} : glide(key, to, { from }));
  const text = (x: number, y: number, s: Stream, room: number, anchor: "start" | "end") => (
    <text x={x} y={y + 4.5} {...moving(`name:${s.key}`, { x: String(x), y: String(y + 4.5) })} textAnchor={anchor} className="tw:fill-foreground" stroke="var(--panel)" strokeOpacity="0.8" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke">
      {fitted(s.label, dollars(s.cents), room)}
      <tspan className="tw:fill-muted-foreground" dx="6" {...moving(`amount:${s.key}`, { text: figure(s.cents) })}>
        {dollars(s.cents)}
      </tspan>
    </text>
  );

  const ribbonOf = (d: Drawn) => (
    <>
      <path d={ribbon(...d.ends)} {...moving(`ribbon:${d.stream.key}`, { d: ribbon(...d.ends) }, { d: ribbon(d.ends[0], d.ends[1], d.ends[2], d.ends[3], 0) })} fill={color(d.stream)} opacity={dim(d.stream) ? d.strength * 0.3 : d.strength} />
      {p.dots && <path data-dot={d.stream.key} d={middleLine(d.ends)} strokeWidth={Math.min(7, d.ends[4] / 2)} className="play-dot" />}
    </>
  );

  const stream = (d: Drawn, withRibbon: boolean) => {
    const s = d.stream;
    const button = chooses(s);
    return (
      <g
        key={s.key}
        data-stream={s.key}
        data-title={`${s.label}, ${money(s.cents)}`}
        role={button ? "button" : undefined}
        tabIndex={button ? 0 : undefined}
        aria-label={button ? `${s.label}, ${money(s.cents)}` : undefined}
        data-label={button ? `${s.label}, ${money(s.cents)}` : undefined}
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
        {withRibbon && ribbonOf(d)}
        <rect x={d.bar.x} y={d.bar.y} width={BAR} height={d.bar.h} {...moving(`bar:${s.key}`, { x: String(d.bar.x), y: String(d.bar.y), height: String(d.bar.h) }, { x: String(d.bar.x), y: String(d.bar.y), height: "0" })} rx="2" fill={color(s)} opacity={dim(s) ? 0.3 : 1} />
        {text(d.label.x, d.bar.y + d.bar.h / 2, s, d.label.room, d.label.anchor)}
      </g>
    );
  };

  const { middle } = picture;
  return (
    <svg
      width={p.tree ? picture.width : "100%"}
      height={picture.height + 8}
      viewBox={`0 -4 ${picture.width} ${picture.height + 8}`}
      role={p.still ? "img" : "group"}
      aria-label={p.still ? [...(p.left ? p.flow.left : []), ...p.flow.right].map((s) => `${s.label} ${money(s.cents)}`).join("; ") : "Where the money came from and went"}
      className={cn("tw:block tw:overflow-visible tw:text-[13px] tw:tabular-nums", p.still && "tw:pointer-events-none")}
    >
      {/* With every level a ribbon passes under its parent's name, so all ribbons are drawn before any name. */}
      {p.tree &&
        picture.drawn.map((d) => (
          <g key={d.stream.key} aria-hidden="true" className={cn(chooses(d.stream) && "tw:cursor-pointer")} onClick={chooses(d.stream) ? () => (setOver(null), p.onChoose!(d.stream)) : undefined} {...pointing(d.stream.key, setOver)}>
            {ribbonOf(d)}
          </g>
        ))}
      <rect x={middle.x} y={middle.y} width={BAR} height={middle.h} {...moving("middle", { x: String(middle.x), y: String(middle.y), height: String(middle.h) })} rx="2" fill="var(--accent)" />
      {picture.drawn.map((d) => stream(d, !p.tree))}
    </svg>
  );
}
