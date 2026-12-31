import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { dollars, money, type Account, type AnswerReport, type Category, type ClosedAccount, type MoneyReport, type ReportName, type ReportSettings, type ReportTile, type TileVisual, type TileWidth } from "../api.ts";
import { Popover } from "../Filters.tsx";
import { localToday } from "../dates.ts";
import { Icon, type IconName } from "../Icons.tsx";
import { PHONE, useMedia } from "../layout.ts";
import { linkProps, type Navigate, type Route } from "../route.ts";
import { Button } from "../ui/button.tsx";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { tileFlow, tileInside, type Flow } from "./flow.ts";
import { FlowChart } from "./FlowChart.tsx";
import { InOutChart } from "./InOutChart.tsx";
import { INTERVAL_LABELS, PRESET_LABELS, accountsText, rangeText } from "./labels.ts";
import { AccountsPicker, AgainstPicker, ByMenu, CHOICE, DatesPicker } from "./Pickers.tsx";
import { againstLabel, againstWords } from "./changes.ts";
import { useChangeTile } from "./ChangeTile.tsx";
import { REPORTS } from "./registry.ts";
import { AvailableCard } from "../budget/TodayCard.tsx";
import type { TodayBudget } from "../budget/today.ts";
import { waitingText } from "./common.tsx";
import { RunningChart } from "./RunningChart.tsx";
import { sliceColor } from "./Ring.tsx";
import { levelItems, slices, stackPieces, type Side } from "./ring.ts";
import { StackedChart } from "./StackedChart.tsx";
import { useChanges } from "./useChanges.ts";
import { useFittingReport, useReport, useRoom } from "./useReport.ts";

/** What any tile needs, on Today or under Glen's answer. */
interface Look {
  seq: number;
  accounts: Account[];
  closedAccounts: ClosedAccount[];
  categories: Category[];
  navigate: Navigate;
}

interface Shared extends Look {
  onChange: (tile: ReportTile) => void;
  onRemove: (id: string) => void;
}

/**
 * The space a tile takes of Today's four columns, by the room there is, not the window's width: Ask Glen can be beside it.
 * Under 1000px a quarter is a half; under 640px a half is full, and two quarters share a row.
 */
const SPANS: Record<TileWidth, string> = {
  quarter: "tw:col-span-2 tw:@min-[1000px]:col-span-1",
  half: "tw:col-span-4 tw:@min-[640px]:col-span-2",
  full: "tw:col-span-4",
};

/** The reports pinned to Today, in the order they were pinned. */
export function Tiles({ tiles, budget, ...p }: Shared & { tiles: ReportTile[]; /** Null until it's here, and while nobody budgets. */ budget: TodayBudget }) {
  // Without a budget its card takes no room.
  const shown = tiles.filter((t) => t.report !== "budget" || budget);
  if (!shown.length) return null;
  return (
    <div className="tw:@container">
      <div className="tw:grid tw:grid-cols-4 tw:gap-4">
        {shown.map((t) =>
          t.report === "budget" ? (
            <AvailableCard key={t.id} budget={budget!} navigate={p.navigate} className={cn("tw:relative tw:has-[[aria-expanded=true]]:z-20", SPANS[t.width])}>
              <TileMenu tile={t} {...p} />
            </AvailableCard>
          ) : (
            <PinnedTile key={t.id} tile={t} {...p} />
          ),
        )}
      </div>
    </div>
  );
}

const datesText = (dates: ReportSettings["dates"] = "this-month") => (typeof dates === "string" ? PRESET_LABELS[dates] : rangeText(dates));

/** Money in and out on one scale. No bar for nothing, or for money out below zero. */
function Bars({ totals, outOnly }: { totals: { in: number; out: number }; outOnly?: boolean }) {
  const top = Math.max(1, totals.in, totals.out);
  const row = (label: string, cents: number, color: string) => (
    <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-x-3 tw:gap-y-1 tw:text-sm">
      <span className="tw:w-8 tw:flex-none tw:text-muted-foreground">{label}</span>
      {/* In a narrow tile the bar goes under its label and amount. */}
      <span aria-hidden="true" className="tw:min-w-0 tw:flex-1 tw:@max-[220px]:order-last tw:@max-[220px]:basis-full">
        {cents > 0 && <span className={cn("tw:block tw:h-4 tw:rounded-r-[4px] tw:@max-[220px]:h-2 tw:@max-[220px]:rounded-[4px]", color)} style={{ width: `${(cents / top) * 100}%` }} />}
      </span>
      <span className="tw:ml-auto tw:min-w-16 tw:flex-none tw:text-right tw:font-semibold tw:tabular-nums" title={money(cents)}>
        {dollars(cents)}
      </span>
    </div>
  );
  return (
    <div className="tw:flex tw:flex-col tw:gap-2">
      {!outOnly && row("In", totals.in, "tw:bg-success")}
      {row("Out", totals.out, "tw:bg-spend")}
    </div>
  );
}

const HEIGHT_OF_FLOW = 160;

/** Money flow drawn small: where it went, and in a full tile who it came from. */
function FlowDrawn({ tile, report, side }: { tile: ReportTile; report: MoneyReport; side: Side }) {
  const phone = useMedia(PHONE);
  const [measure, setMeasure] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!measure) return;
    const read = () => setWidth(measure.offsetWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(measure);
    return () => watch.disconnect();
  }, [measure]);
  const category = tile.settings.categoryId;
  let flow: Flow | null;
  if (category) {
    const inside = tileInside(report, side);
    // The category itself stands on the left of its three largest and Other.
    flow = inside.flow;
    if (!flow)
      return (
        <ul className="tw:m-0 tw:list-none tw:p-0 tw:text-sm">
          {inside.lines.slice(0, 3).map((l) => (
            <li key={l.key} className="tw:flex tw:justify-between tw:gap-3">
              <span className="tw:truncate">{l.label}</span>
              <span className="tw:tabular-nums">{dollars(l.cents)}</span>
            </li>
          ))}
        </ul>
      );
  } else flow = tileFlow(report);
  return (
    <div ref={setMeasure}>
      {report.counted && flow.right.length ? <FlowChart flow={flow} width={width || 480} height={HEIGHT_OF_FLOW} left={!category && !phone && tile.width === "full"} still /> : <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Nothing in these dates</p>}
    </div>
  );
}

/** A quarter has room for the two bars alone. */
const widthOf = (tile: ReportTile): TileWidth => (tile.width === "quarter" && tile.visual !== "bars" ? "half" : tile.width);

/** In and out as two figures, over a chart that shows when. */
function Legend({ totals }: { totals: { in: number; out: number } }) {
  const item = (label: string, cents: number, dot: string) => (
    <span className="tw:flex tw:items-center tw:gap-2">
      <span aria-hidden="true" className={cn("tw:size-2.5 tw:rounded-[3px]", dot)} />
      {label}
      <b className="tw:font-semibold tw:tabular-nums" title={money(cents)}>
        {dollars(cents)}
      </b>
    </span>
  );
  return (
    <div className="tw:flex tw:flex-wrap tw:gap-x-6 tw:gap-y-1 tw:text-sm">
      {item("In", totals.in, "tw:bg-success")}
      {item("Out", totals.out, "tw:bg-spend")}
    </div>
  );
}

const CHART_HEIGHT = 64;

/** Money out by interval, stacked by category, with the names below. */
function Spending({ report, side }: { report: MoneyReport; side: Side }) {
  if (!report.counted) return <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Nothing in these dates</p>;
  const items = levelItems(report, side);
  const pieces = stackPieces(items, slices(items));
  return (
    <>
      <StackedChart periods={report.periods} interval={report.interval} side={side} pieces={pieces} height={CHART_HEIGHT + 32} still />
      <ul className="tw:m-0 tw:flex tw:list-none tw:flex-wrap tw:gap-x-4 tw:gap-y-1 tw:p-0 tw:text-xs">
        {pieces.map((s) => (
          <li key={s.key} className="tw:flex tw:items-center tw:gap-1.5">
            <span aria-hidden="true" className="tw:size-2.5 tw:rounded-[3px]" style={{ background: sliceColor(s.color) }} />
            {s.label}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The running total is of money out, so an income category's tile draws it by interval instead. */
function Drawn({ tile, report, side }: { tile: ReportTile; report: MoneyReport; side: Side }) {
  // A spending category's tile is about money out alone, its total in the corner. An income one draws in and out.
  const outOnly = !!tile.settings.categoryId && side === "out";
  if (tile.visual === "bars") return <Bars totals={report.totals} outOnly={outOnly} />;
  if (tile.visual === "flow") return <FlowDrawn tile={tile} report={report} side={side} />;
  if (tile.visual === "stacked") return <Spending report={report} side={side} />;
  return (
    <>
      {!outOnly && <Legend totals={report.totals} />}
      {!report.counted ? (
        <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Nothing in these dates</p>
      ) : tile.visual === "over-time" || (!!tile.settings.categoryId && side === "in") ? (
        <InOutChart periods={report.periods} interval={report.interval} height={CHART_HEIGHT} still outOnly={outOnly} />
      ) : (
        <RunningChart periods={report.periods} interval={report.interval} before={report.before?.periods ?? null} range={report} today={localToday()} height={CHART_HEIGHT} />
      )}
    </>
  );
}

/** The ⋯ button in a pinned tile's corner, and the settings it opens. */
function TileMenu({ tile, ...p }: Shared & { tile: ReportTile }) {
  const [settings, setSettings] = useState(false);
  const corner = useRef<HTMLDivElement>(null);
  return (
    <div ref={corner} className="tw:relative tw:z-10">
      <Button variant="icon" size="icon" className="tw:-my-1 tw:-mr-2" aria-label="Tile settings" title="Tile settings" aria-haspopup="dialog" aria-expanded={settings} onClick={() => setSettings(!settings)}>
        <Icon name="more" size={18} />
      </Button>
      {settings && <TileSettings tile={tile} anchor={corner} close={() => setSettings(false)} {...p} />}
    </div>
  );
}

function PinnedTile({ tile, onChange, onRemove, ...p }: Shared & { tile: ReportTile }) {
  const Drawing = tile.report === "what-changed" ? ChangesTile : Tile;
  return (
    <Drawing tile={tile} {...p} onOpen={(route) => p.navigate(route)}>
      <TileMenu tile={tile} onChange={onChange} onRemove={onRemove} {...p} />
    </Drawing>
  );
}

/**
 * `asOf` draws the figures as of that day, `named` is what the tile calls them, and `opens` where it goes: an answer
 * of Glen's from an earlier day.
 */
function ChangesTile({ tile, asOf, named = tile.settings, opens, onOpen, children, ...p }: Look & { tile: ReportTile; asOf?: string; named?: ReportSettings; opens?: Route; onOpen: (route: Route) => void; children?: ReactNode }) {
  const full = tile.width === "full";
  const { body, difference, result, words } = useChangeTile(tile.settings, p.seq, full, asOf);
  const accounts = tile.settings.accounts ?? "on-budget";
  const against = named === tile.settings ? words : againstWords(named, result);
  const about = `${datesText(named.dates === "all-time" ? "year-to-date" : named.dates)} against ${against} · ${accountsText(accounts, p.accounts, p.closedAccounts)}`;
  const route = opens ?? REPORTS["what-changed"].route(named);
  return (
    <Card role="group" aria-label={`What changed, ${about}`} className={cn("tw:@container tw:relative tw:gap-3 tw:p-4 tw:has-[[aria-expanded=true]]:z-20", SPANS[full ? "full" : "half"])}>
      <div className="tw:flex tw:items-start tw:gap-2">
        <div className="tw:min-w-0 tw:flex-1">
          <h2 className="tw:m-0 tw:text-[16px] tw:font-semibold">
            <a {...linkProps(route, () => onOpen(route))} className="tw:text-foreground tw:no-underline tw:after:absolute tw:after:inset-0 tw:after:rounded-2xl">
              What changed
            </a>
          </h2>
          <div className="tw:text-xs tw:text-muted-foreground">{about}</div>
        </div>
        {difference !== null && (
          <span className="tw:text-base tw:font-bold tw:tabular-nums" title={money(difference)}>
            {(difference > 0 ? "+" : "") + dollars(difference)}
          </span>
        )}
        {children}
      </div>
      {body}
    </Card>
  );
}

/**
 * The tile under one of Glen's answers. It draws the days the question meant, so an old answer keeps its meaning: it
 * names the preset ("This month") while that still means them, and the dates after. Pinning keeps the preset, so the
 * pinned tile moves on.
 */
export function AnswerTile(props: Look & { answer: AnswerReport; onPin?: (settings: ReportSettings, visual: TileVisual, report: ReportName) => void; onOpen: () => void }) {
  return props.answer.report === "what-changed" ? <ChangesAnswer {...props} /> : <InAndOutAnswer {...props} />;
}

function PinButton({ onPin }: { onPin: () => void }) {
  return (
    <Button variant="icon" size="icon" className="tw:relative tw:z-10 tw:-my-1 tw:-mr-2" aria-label="Pin to Today" title="Pin to Today" onClick={onPin}>
      <Icon name="pin" size={16} />
    </Button>
  );
}

/**
 * The same for why spending changed. Its figures are counted as of the day it was asked, so both ranges, an average's
 * too, stay the ones Glen spoke of. Once the preset means other days, it names the days, and opens them: an average
 * can't be written as days, so that one opens as the preset means now.
 */
function ChangesAnswer({ answer, onPin, onOpen, ...p }: Parameters<typeof AnswerTile>[0]) {
  const preset = typeof answer.settings.dates !== "object";
  const now = useChanges(preset ? answer.settings : null, p.seq);
  if (preset && !now.result && !now.failed) return <Card className="tw:p-4 tw:text-sm tw:text-muted-foreground">Loading…</Card>;
  const days = now.result?.now;
  const moved = !!days && (days.from !== answer.days.from || days.to !== answer.days.to);
  const named = moved ? { ...answer.settings, dates: answer.days, ...(answer.earlier ? { against: answer.earlier } : {}) } : answer.settings;
  const average = !answer.earlier && typeof answer.settings.against === "string" && answer.settings.against.startsWith("average-");
  return (
    <ChangesTile
      tile={{ id: "answer", report: "what-changed", settings: answer.settings, visual: "changes", width: "half" }}
      asOf={moved ? answer.asked : undefined}
      named={named}
      opens={REPORTS["what-changed"].route(average ? answer.settings : named)}
      {...p}
      onOpen={(route) => {
        p.navigate(route);
        onOpen();
      }}
    >
      {onPin && <PinButton onPin={() => onPin(answer.settings, "changes", "what-changed")} />}
    </ChangesTile>
  );
}

function InAndOutAnswer({ answer, onPin, onOpen, ...p }: Parameters<typeof AnswerTile>[0]) {
  const preset = typeof answer.settings.dates !== "object";
  // What the preset means today, which only the server can say.
  const now = useReport(preset ? answer.settings : null, p.seq);
  if (preset && !now.report && !now.failed) return <Card className="tw:p-4 tw:text-sm tw:text-muted-foreground">Loading…</Card>;
  const moved = !!now.report && (now.report.from !== answer.days.from || now.report.to !== answer.days.to);
  const settings = moved ? { ...answer.settings, dates: answer.days } : answer.settings;
  const tile: ReportTile = { id: "answer", report: answer.report, settings, visual: answer.visual, width: "half" };
  return (
    <Tile
      tile={tile}
      {...p}
      onOpen={(route) => {
        p.navigate(route);
        onOpen();
      }}
    >
      {onPin && <PinButton onPin={() => onPin(answer.settings, answer.visual, "in-and-out")} />}
    </Tile>
  );
}

/** One report drawn small. `children` is the button in its corner. */
function Tile({ tile, onOpen, children, ...p }: Look & { tile: ReportTile; onOpen: (route: Route) => void; children?: ReactNode }) {
  const kind = REPORTS[tile.report as ReportName];
  // Only bars over time need the chart's room measured: too narrow for them, a longer interval is drawn.
  const [measure, room] = useRoom(0);
  const overTime = tile.visual === "over-time" || tile.visual === "stacked";
  const { report, failed } = useFittingReport(tile.settings, p.seq, overTime ? room : null, tile.visual === "running-total", tile.visual === "stacked" || tile.visual === "flow");
  const width = widthOf(tile);
  const accounts = tile.settings.accounts ?? "on-budget";
  const category = tile.settings.categoryId;
  // Spending is about money out alone, so its corner holds that total.
  const spending = tile.visual === "stacked";
  const name = category ? (p.categories.find((c) => c.id === category)?.name ?? "Unknown category") : spending ? "Spending" : kind.name;
  // A quarter has no room to say what is usual.
  const about = [
    datesText(tile.settings.dates),
    ...(width === "quarter" && accounts === "on-budget" ? [] : [accountsText(accounts, p.accounts, p.closedAccounts)]),
    ...(tile.visual !== "bars" && tile.visual !== "flow" && report ? [`by ${INTERVAL_LABELS[report.interval].toLowerCase()}`] : []),
  ].join(" · ");
  // The visual says how the report it opens draws its bars.
  const route = kind.route(spending ? { ...tile.settings, chart: "spending" } : tile.settings);
  // In the corner: the difference, or what one category came to.
  const out = !!category || spending;
  // An income category holds money in, so its tile shows that, as the report does.
  const side: Side = p.categories.find((c) => c.id === category)?.income ? "in" : "out";
  const net = out ? report?.totals[side] : report?.totals.net;
  const difference = (className: string) =>
    net !== undefined && (
      <span className={cn("tw:text-base tw:font-bold tw:tabular-nums", !out && (net > 0 ? "tw:text-success" : net < 0 && "tw:text-destructive"), className)} title={money(net)}>
        {(!out && net > 0 ? "+" : "") + dollars(net)}
      </span>
    );
  return (
    <Card role="group" aria-label={`${name}, ${about}`} className={cn("tw:@container tw:relative tw:gap-3 tw:p-4 tw:has-[[aria-expanded=true]]:z-20", SPANS[width])}>
      <div className="tw:flex tw:items-start tw:gap-2">
        <div className="tw:min-w-0 tw:flex-1">
          <h2 className="tw:m-0 tw:text-[16px] tw:font-semibold">
            {/* The link covers the tile, so a click anywhere on it opens the report. */}
            <a {...linkProps(route, () => onOpen(route))} className="tw:text-foreground tw:no-underline tw:after:absolute tw:after:inset-0 tw:after:rounded-2xl">
              {name}
            </a>
          </h2>
          <div className="tw:text-xs tw:text-muted-foreground">{about}</div>
        </div>
        {difference("tw:@max-[220px]:hidden")}
        {children}
      </div>
      {failed ? (
        <p role="alert" className="tw:m-0 tw:text-sm tw:text-destructive">{failed}</p>
      ) : !report ? (
        <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Loading…</p>
      ) : (
        <>
          <Drawn tile={tile} report={report} side={side} />
          {difference("tw:hidden tw:@max-[220px]:block")}
          {/* Only where categories show: their amounts leave out what waits. */}
          {(!!category || spending || tile.visual === "flow") && report.unapproved.count > 0 && (
            <div className="tw:text-xs tw:text-muted-foreground" title={money(report.unapproved.amount)}>
              {waitingText(report.unapproved)}
            </div>
          )}
        </>
      )}
      {/* As wide as the chart, drawn or not. */}
      <div ref={measure} aria-hidden="true" className="tw:-mt-3 tw:h-0" />
    </Card>
  );
}

const WIDTHS: [TileWidth, string][] = [
  ["quarter", "Quarter"],
  ["half", "Half"],
  ["full", "Full"],
];

const VISUALS: [TileVisual, string, IconName][] = [
  ["bars", "Bars", "bars"],
  ["over-time", "Over time", "reports"],
  ["running-total", "Running total", "line"],
  ["stacked", "Spending", "stacked"],
];

/** A tile's own dates, accounts, visual and width: a panel under its corner, or on a phone the whole screen. */
function TileSettings({ tile, anchor, close, ...p }: Shared & { tile: ReportTile; anchor: RefObject<HTMLDivElement | null>; close: () => void }) {
  const phone = useMedia(PHONE);
  const [draft, setDraft] = useState(tile);
  const set = (patch: ReportSettings) => setDraft((d) => ({ ...d, settings: { ...d.settings, ...patch } }));
  const apply = () => {
    p.onChange(draft);
    close();
  };
  const remove = () => {
    close();
    p.onRemove(tile.id);
  };
  const dates = draft.settings.dates ?? "this-month";
  const accounts = draft.settings.accounts ?? "on-budget";
  const flow = draft.visual === "flow";
  const changes = draft.visual === "changes";
  const budget = draft.report === "budget";
  // Which intervals these dates allow, which is the server's to say. Bars have none.
  const { report } = useReport(draft.visual === "bars" || flow || changes || budget ? null : draft.settings, p.seq, draft.visual === "running-total");
  const heading = "tw:text-xs tw:font-semibold tw:text-muted-foreground";
  const body = (
    <>
      {!budget && <>
      <div className="tw:flex tw:flex-col tw:gap-1">
        <span className={heading}>Dates</span>
        <DatesPicker value={dates} label={datesText(dates)} onChange={(v) => set({ dates: v })} />
      </div>
      <div className="tw:flex tw:flex-col tw:gap-1">
        <span className={heading}>Accounts</span>
        <AccountsPicker value={accounts} label={accountsText(accounts, p.accounts, p.closedAccounts)} accounts={p.accounts} closedAccounts={p.closedAccounts} onChange={(v) => set({ accounts: v })} />
      </div>
      {changes && (
        <div className="tw:flex tw:flex-col tw:gap-1">
          <span className={heading}>Against</span>
          <AgainstPicker value={draft.settings.against} label={againstLabel(draft.settings)} onChange={(v) => set({ against: v === "before" ? undefined : v })} />
        </div>
      )}
      {/* Money flow and What changed are drawn one way, with no time axis. */}
      {!flow && !changes && <div className="tw:flex tw:flex-col tw:gap-1">
        <span className={heading}>Show</span>
        <div className="tw:flex tw:flex-wrap tw:gap-2" role="group" aria-label="Show">
          {VISUALS.map(([id, label, icon]) => (
            <Button key={id} variant="outline" className={cn(CHOICE, "opt tw:flex-auto")} aria-pressed={draft.visual === id} onClick={() => setDraft((d) => ({ ...d, visual: id, width: id !== "bars" && d.width === "quarter" ? "half" : d.width }))}>
              <Icon name={icon} size={16} />
              {label}
            </Button>
          ))}
        </div>
      </div>}
      {draft.visual !== "bars" && !flow && !changes && report && (
        <div className="tw:flex tw:flex-col tw:items-start tw:gap-1">
          <span className={heading}>By</span>
          <ByMenu by={draft.settings.by ?? "auto"} report={report} onChange={(by) => set({ by })} />
        </div>
      )}
      </>}
      <div className="tw:flex tw:flex-col tw:gap-1">
        <span className={heading}>Width</span>
        <div className={cn("tw:grid tw:gap-2", flow || changes || budget ? "tw:grid-cols-2" : "tw:grid-cols-3")} role="group" aria-label="Width">
          {WIDTHS.filter(([id]) => !(flow || changes || budget) || id !== "quarter").map(([id, label]) => (
            <Button key={id} variant="outline" className={cn(CHOICE, "opt")} aria-pressed={draft.width === id} disabled={id === "quarter" && draft.visual !== "bars"} title={id === "quarter" && !budget && draft.visual !== "bars" ? "Quarter is for bars only" : undefined} onClick={() => setDraft((d) => ({ ...d, width: id }))}>
              {label}
            </Button>
          ))}
        </div>
      </div>
    </>
  );
  if (!phone)
    return (
      <Popover title="Tile settings" align="right" wide anchor={anchor} onClose={close} onApply={apply} canApply onClear={remove} clearLabel="Remove">
        {body}
      </Popover>
    );
  return (
    <Modal label="Tile settings" className="phone-full" onClose={close}>
      <div className="tw:flex tw:h-14 tw:flex-none tw:items-center tw:gap-1 tw:border-b tw:border-border tw:bg-sidebar tw:px-1">
        <Button variant="icon" size="icon" className="tw:size-11" aria-label="Close" onClick={close}>
          <Icon name="close" size={20} />
        </Button>
        <h2 className="tw:m-0 tw:text-xl tw:font-bold">Tile settings</h2>
      </div>
      <div className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:gap-4 tw:overflow-y-auto tw:p-4">
        {body}
        <Button variant="ghost" className="tw:self-start tw:pointer-coarse:min-h-11" onClick={remove}>
          Remove
        </Button>
      </div>
      <div className="tw:flex-none tw:border-t tw:border-border tw:p-4">
        <Button variant="primary" size="control" className="tw:h-11 tw:w-full" onClick={apply}>
          Apply
        </Button>
      </div>
    </Modal>
  );
}
