import { type FocusEvent, type PointerEvent } from "react";
import { dollars, money, type MoneyReport } from "../api.ts";
import { Icon } from "../Icons.tsx";
import { cn } from "../ui/cn.ts";
import { arcValue, figure, glide } from "./glide.ts";
import { sector } from "./sector.ts";
import { COLORS, payeePieces, type Filter, type Piece, type Side, type Slice } from "./ring.ts";

/** A slice's color. The six are used for slices alone (docs/agents/ui.md). */
export const sliceColor = (color: Slice["color"]) =>
  color === "uncategorized" ? "var(--slice-uncategorized)" : color === "other" || color >= COLORS ? "var(--slice-other)" : `var(--slice-${color + 1})`;

/** The lighter shades of a category's color that its payees take. */
const shade = (color: Slice["color"], i: number) => `color-mix(in srgb, ${sliceColor(color)} ${[62, 46, 32][i] ?? 32}%, var(--panel))`;

/** What lights one thing up: a mouse over it, or the keyboard's focus. A touch only chooses. */
export const pointing = (key: string, over: (key: string | null) => void) => ({
  onPointerEnter: (e: PointerEvent) => e.pointerType !== "touch" && over(key),
  onPointerLeave: () => over(null),
  onFocus: (e: FocusEvent) => focusShows(e.currentTarget) && over(key),
  onBlur: () => over(null),
});

/** Focus that came by keyboard. A browser that can't say counts it. */
function focusShows(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

const name = (s: { label: string; cents: number }, percent?: number | null) => `${s.label}, ${money(s.cents)}${percent == null ? "" : `, ${percent}%`}`;

interface Look {
  report: MoneyReport;
  side: Side;
  slices: Slice[];
  /** The word over the total in the middle: "Out", or the chosen category. */
  title: string;
  total: number;
  large?: boolean;
  /** Each category's payees around it. */
  payees?: boolean;
  over: string | null;
  onOver: (key: string | null) => void;
  onInside: (categoryId: string) => void;
  openList: (filter: Filter) => void;
  /** What's open in the list: "Other", a category's payees, "2 more". */
  opened: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** Out of the chosen category, by the ring's middle. */
  up?: { label: string; run: () => void };
}

/**
 * The ring of spending and the list beside it. A slice, or its row, goes inside its category or opens its transactions;
 * "Other" and "2 more" open their members in the list.
 */
export function RingView(p: Look) {
  const { opened, onToggle: toggle } = p;
  const pieces = new Map<string, Piece[]>();
  if (p.payees)
    for (const s of p.slices) {
      const found = payeePieces(p.report, p.side, s);
      if (found) pieces.set(s.key, found);
    }
  const choose = (thing: { key: string; categoryId?: string; list?: Filter; members?: unknown[] }) => {
    p.onOver(null);
    if (thing.members) toggle(thing.key);
    else if (thing.categoryId) p.onInside(thing.categoryId);
    else if (thing.list) p.openList(thing.list);
  };
  // What is pointed at: a slice, a member of "Other", or a payee's piece.
  const everything: { key: string; label: string; cents: number; percent?: number | null }[] = [
    ...p.slices,
    ...p.slices.flatMap((s) => s.members ?? []),
    ...[...pieces.values()].flat(),
  ];
  const lit = everything.find((x) => x.key === p.over);

  return (
    <div className={cn("tw:flex tw:items-center tw:gap-5 tw:max-lg:gap-3", p.large && "tw:flex-col tw:gap-6 tw:@min-[760px]:flex-row tw:@min-[760px]:items-center tw:@min-[760px]:justify-center tw:@min-[760px]:gap-16")}>
      <Donut {...p} pieces={pieces} lit={lit} choose={choose} />
      <ul className={cn("tw:m-0 tw:flex tw:min-w-0 tw:list-none tw:flex-col tw:p-0", p.large ? "tw:w-full tw:max-w-[36rem]" : "tw:flex-1")}>
        {p.slices.map((s) => {
          const around = pieces.get(s.key);
          const open = opened.has(s.key);
          return (
            <li key={s.key}>
              <Row
                {...p}
                thing={s}
                percent={s.percent}
                swatch={sliceColor(s.color)}
                choose={choose}
                strong
                arrow={around ? { open, run: () => toggle(s.key), label: `Payees in ${s.label}` } : undefined}
                room={p.large && pieces.size > 0}
                expanded={s.members ? open : undefined}
              />
              {open && (s.members ?? around) && (
                <ul className="tw:m-0 tw:list-none tw:p-0">
                  {s.members?.map((m) => (
                    <li key={m.key}>
                      <Row {...p} thing={m} swatch={sliceColor(m.color)} choose={choose} inner />
                    </li>
                  ))}
                  {!s.members &&
                    around!.map((piece, i) => (
                      <li key={piece.key}>
                        <Row {...p} thing={piece} swatch={shade(s.color, i)} choose={choose} inner expanded={piece.members ? opened.has(piece.key) : undefined} />
                        {piece.members && opened.has(piece.key) && (
                          <ul className="tw:m-0 tw:list-none tw:p-0">
                            {piece.members.map((m) => (
                              <li key={m.key}>
                                <Row {...p} thing={m} choose={choose} inner />
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type Thing = { key: string; label: string; cents: number; categoryId?: string; list?: Filter; members?: unknown[] };

function Row(p: {
  thing: Thing;
  percent?: number | null;
  swatch?: string;
  large?: boolean;
  strong?: boolean;
  inner?: boolean;
  /** Opens its payees under it. */
  arrow?: { open: boolean; run: () => void; label: string };
  /** Keeps the names in line with the rows that have an arrow. */
  room?: boolean;
  expanded?: boolean;
  over: string | null;
  onOver: (key: string | null) => void;
  choose: (thing: Thing) => void;
}) {
  const { thing } = p;
  // The small card has no room for amounts, except where there's no percentage to show.
  const amount = p.large || p.percent == null;
  return (
    <div className={cn("tw:-mx-1.5 tw:flex tw:items-center tw:rounded-md tw:px-1.5", p.over === thing.key && "tw:bg-accent", p.inner && (p.large ? "tw:pl-12" : "tw:pl-6"))}>
      {p.arrow ? (
        <button type="button" aria-label={p.arrow.label} aria-expanded={p.arrow.open} className="tw:m-0 tw:flex tw:size-6 tw:flex-none tw:cursor-pointer tw:items-center tw:justify-center tw:border-0 tw:bg-transparent tw:p-0 tw:text-muted-foreground tw:pointer-coarse:size-11" onClick={p.arrow.run}>
          <Icon name={p.arrow.open ? "chevronDown" : "chevronRight"} size={14} />
        </button>
      ) : (
        p.room && !p.inner && <span aria-hidden="true" className="tw:w-6 tw:flex-none tw:pointer-coarse:w-11" />
      )}
      <button
        type="button"
        aria-expanded={p.expanded}
        data-name={thing.label}
        data-label={[thing.label, dollars(thing.cents), p.percent == null ? "" : `${p.percent}%`].filter(Boolean).join(" ")}
        aria-label={[thing.label, dollars(thing.cents), p.percent == null ? "" : `${p.percent}%`].filter(Boolean).join(" ")}
        className={cn(
          "tw:m-0 tw:flex tw:min-w-0 tw:flex-1 tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:text-foreground tw:pointer-coarse:min-h-11",
          p.large ? "tw:min-h-10" : "tw:min-h-7",
        )}
        onClick={() => p.choose(thing)}
        {...pointing(thing.key, p.onOver)}
      >
        <span aria-hidden="true" className={cn("tw:size-2.5 tw:flex-none tw:rounded-[3px]", !p.swatch && "tw:border-[1.5px] tw:border-muted-foreground")} style={{ background: p.swatch }} />
        <span className={cn("tw:min-w-0 tw:flex-1 tw:truncate", p.large && p.strong && "tw:font-semibold")}>{thing.label}</span>
        <span className={cn("tw:flex-none tw:tabular-nums", p.large && p.strong && "tw:font-semibold", !amount && "tw:sr-only")} title={money(thing.cents)} {...glide(`row:${thing.key}`, { text: figure(thing.cents) })}>
          {dollars(thing.cents)}
        </span>
        <span data-pct={p.percent === undefined ? undefined : thing.key} data-rest={p.percent == null ? "" : `${p.percent}%`} className="tw:w-9 tw:flex-none tw:text-right tw:text-muted-foreground tw:tabular-nums">{p.percent == null ? "" : `${p.percent}%`}</span>
        {p.large && <span aria-hidden="true" className="tw:flex tw:w-3 tw:flex-none tw:text-muted-foreground tw:lg:hidden">{thing.categoryId && <Icon name="chevronRight" size={12} />}</span>}
      </button>
    </div>
  );
}

/** The ring itself. Each slice is a button; the words in the middle are for the eye, since the list says the same. */
function Donut(p: Look & { pieces: Map<string, Piece[]>; lit?: { key: string; label: string; cents: number; percent?: number | null }; choose: (thing: Thing) => void }) {
  const around = p.pieces.size > 0;
  const [outer, inner] = around ? [77, 53] : [100, 68];
  const drawn = p.slices.filter((s) => s.cents > 0);
  const total = drawn.reduce((a, s) => a + s.cents, 0);
  let at = 0;
  const arcs = drawn.map((s) => {
    const from = at;
    at += s.cents / total;
    return { s, from, to: at };
  });
  // A slice stays lit with anything in it pointed at.
  const holds = (s: Slice) => p.over === s.key || !!s.members?.some((m) => m.key === p.over) || !!p.pieces.get(s.key)?.some((x) => x.key === p.over);
  const dimmed = !!p.lit;
  const button = (thing: Thing, label: string) => ({
    role: "button",
    tabIndex: 0,
    "aria-label": label,
    onClick: () => p.choose(thing),
    onKeyDown: (e: { key: string; preventDefault: () => void }) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      p.choose(thing);
    },
    ...pointing(thing.key, p.onOver),
  });
  const shown = p.lit ?? { label: p.title, cents: p.total, percent: null };
  return (
    <div className={cn("tw:relative tw:flex-none", p.large ? "tw:aspect-square tw:w-full tw:max-w-[30rem]" : "tw:size-[152px]")}>
      <svg viewBox="-1 -1 202 202" data-level={p.report.categoryId ?? ""} className="tw:block tw:size-full" role="group" aria-label={p.side === "out" ? "Money out by category" : "Money in by payee"}>
        {!drawn.length && <path d={sector(outer, inner, 0, 1)} fill="var(--line)" />}
        {/* Shown while playing, at a moment when nothing was spent. */}
        <path data-nothing d={sector(outer, inner, 0, 1)} fill="var(--line)" style={{ display: "none" }} />
        {arcs.map(({ s, from, to }) => (
          <path
            key={s.key}
            d={sector(outer, inner, from, to)}
            fill={sliceColor(s.color)}
            data-fill={sliceColor(s.color)}
            {...glide(`arc:${s.key}`, { arc: arcValue(outer, inner, from, to) }, { within: p.report.categoryId ?? undefined })}
            stroke="var(--panel)"
            strokeWidth={p.large ? 0.6 : 1.5}
            opacity={dimmed && !holds(s) ? 0.3 : 1}
            className="tw:cursor-pointer tw:outline-none tw:focus-visible:stroke-[var(--ink)]"
            {...button(s, name(s, s.percent))}
          />
        ))}
        {around &&
          arcs.flatMap(({ s, from, to }) => {
            let start = from;
            return (p.pieces.get(s.key) ?? []).map((piece, i) => {
              const a = start;
              start += (piece.cents / s.cents) * (to - from);
              return (
                <path
                  key={piece.key}
                  d={sector(100, 79, a, Math.min(start, to))}
                  {...glide(`arc:${piece.key}`, { arc: arcValue(100, 79, a, Math.min(start, to)) })}
                  fill={shade(s.color, i)}
                  stroke="var(--panel)"
                  strokeWidth={p.large ? 0.6 : 1.5}
                  opacity={dimmed && p.over !== s.key && p.over !== piece.key ? 0.3 : 1}
                  className="tw:cursor-pointer tw:outline-none tw:focus-visible:stroke-[var(--ink)]"
                  {...button(piece, name(piece))}
                />
              );
            });
          })}
        {p.up && (
          <circle cx="100" cy="100" r={inner - 2} fill="transparent" role="button" tabIndex={0} aria-label={p.up.label} className="tw:cursor-pointer tw:outline-none tw:focus-visible:stroke-[var(--accent)]" onClick={p.up.run} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), p.up!.run())} />
        )}
      </svg>
      <div aria-hidden="true" className="tw:pointer-events-none tw:absolute tw:inset-0 tw:flex tw:flex-col tw:items-center tw:justify-center tw:text-center">
        <span className={cn("tw:max-w-[52%] tw:truncate tw:text-muted-foreground", p.large ? "tw:text-sm" : "tw:text-xs")}>{shown.label}</span>
        <span className={cn("tw:font-bold tw:tabular-nums", p.large ? "tw:text-[28px] tw:leading-9" : "tw:text-base")} {...glide(`ring:${p.lit?.key ?? "total"}`, { text: figure(shown.cents) })}>
          {dollars(shown.cents)}
        </span>
        {p.large && shown.percent != null && (
          <span data-pct={`ring:${p.lit?.key}`} data-rest={`${shown.percent}%`} className="tw:text-sm tw:text-muted-foreground">
            {`${shown.percent}%`}
          </span>
        )}
      </div>
    </div>
  );
}
