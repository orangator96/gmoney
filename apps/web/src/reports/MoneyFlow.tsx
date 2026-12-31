import { useCallback, useEffect, useRef, useState } from "react";
import { dollars, money, type Account, type Category, type ClosedAccount, type MoneyReport, type ReportSettings } from "../api.ts";
import { PHONE, useMedia } from "../layout.ts";
import type { Navigate, Route } from "../route.ts";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { Figure, LINK, Notes, ReportHeader, Stat, Switch, useCategory, WayBack } from "./common.tsx";
import { total, allFlow, branchStreams, insideFlow, payeeColumn, spokenAmount, topFlow, type Flow, type Stream } from "./flow.ts";
import { FlowChart, flowPicture, treePicture } from "./FlowChart.tsx";
import { paintFigures, paintFlow, paintSaid } from "./paint.ts";
import { begun, playBy, type PlayMode } from "./play.ts";
import { PlayerBar, usePlayer } from "./Player.tsx";
import { cutTo, frameAt, largest, playStreams } from "./playFlow.ts";
import { localToday } from "../dates.ts";
import { figure, glide, useGlide } from "./glide.ts";
import { accountsText, PRESET_LABELS, rangeText } from "./labels.ts";
import { AccountsPicker, DatesPicker } from "./Pickers.tsx";
import type { ReportList } from "./ReportTable.tsx";
import type { Filter, Side } from "./ring.ts";
import { useReport } from "./useReport.ts";

/** The chart is this wide at least for the payees to stand as its last column: the desktop layout's narrowest. */
const PAYEES_FROM = 600;
/** A line of the payees' column takes this much of the chart's height. */
const PAYEE_LINE = 24;

/** An element's width in px, followed as it changes; 0 until it has one. */
function useWidth() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    const measure = () => setWidth(el.offsetWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

export function MoneyFlow(p: {
  settings: ReportSettings;
  navigate: Navigate;
  /** Something is open over the page, so Escape is its own. */
  covered?: boolean;
  onSettings: (settings: ReportSettings) => void;
  /** The ledger's last event: a change to it asks again. */
  seq: number;
  accounts: Account[];
  closedAccounts: ClosedAccount[];
  categories: Category[];
  openList: (list: ReportList) => void;
  /** Pins what is on screen to Today. Left out until the tiles are known. */
  onPin?: () => void;
}) {
  const phone = useMedia(PHONE);
  const gliding = useGlide();
  const [measure, width] = useWidth();
  // There is no time axis here, so "By" asks for nothing; it stays in the settings for In and out.
  const { by: _, chart: __, ...asked } = p.settings;
  const { report, failed, current } = useReport(asked, p.seq, false, true);
  const playedBy = report && current ? playBy(report, localToday()) : null;
  const finer = useReport(report && playedBy && playedBy !== report.interval ? { ...asked, by: playedBy } : null, p.seq, false, true);
  const playable = playedBy && report ? (playedBy === report.interval ? report : finer.current ? finer.report : undefined) : undefined;
  const root = useRef<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => {
    root.current = el;
    return gliding(el);
  }, [gliding]);
  const paint = useRef<(at: number, mode: PlayMode) => void>(() => {});
  const player = usePlayer({
    root,
    periods: playable ? begun(playable.periods, localToday()) : [],
    interval: playable?.interval ?? "month",
    what: JSON.stringify([p.settings.dates, p.settings.accounts, p.settings.categoryId]),
    paint: (at, mode) => paint.current(at, mode),
  });
  // Only a report of the category now chosen shows under its name.
  const shown = report && report.categoryId === (p.settings.categoryId ?? null) ? report : undefined;
  // What is open in the lists under the chart, at the level it was opened on: the browser's Back changes the level too.
  const [openedAt, setOpened] = useState<{ level?: string; keys: ReadonlySet<string> }>({ keys: new Set() });
  const opened = openedAt.level === p.settings.categoryId ? openedAt.keys : new Set<string>();
  const to = (categoryId: string | undefined): Route => ({ kind: "report", report: "money-flow", settings: { ...p.settings, categoryId } });
  const { category, chosen, name, inside, up, upLabel } = useCategory({ ...p, to, moving: () => setOpened({ keys: new Set() }) });
  const side: Side = chosen?.income ? "in" : "out";
  const change = (patch: Partial<ReportSettings>) => {
    setOpened({ keys: new Set() });
    p.onSettings({ ...p.settings, ...patch });
  };

  const open = (filter: Filter) => shown && p.openList({ from: shown.from, to: shown.to, accountIds: shown.accountIds, categoryIds: shown.categoryId ? [shown.categoryId] : undefined, ...filter });
  const list = (counted: ReportList["counted"]) => open({ counted });
  const choose = (s: Stream) => {
    if (s.members) setOpened({ level: category, keys: new Set(opened.has(s.key) ? [...opened].filter((k) => k !== s.key) : [...opened, s.key]) });
    else if (s.categoryId) inside(s.categoryId);
    else if (s.list) open(s.list);
  };

  const dates = p.settings.dates ?? "this-month";
  const accounts = p.settings.accounts ?? "on-budget";
  // At the deepest level the streams are payees already.
  const deepest = !!category && !!shown && !shown[side].categories.some((c) => c.parentId === category);
  const room = !phone && width >= PAYEES_FROM && !deepest;
  const within = shown && category ? insideFlow(shown, side) : undefined;
  const levels = !!p.settings.levels && !deepest;
  const every = levels && shown ? allFlow(shown, side, !!category) : undefined;
  const flow: Flow | null | undefined = shown && (levels ? every && { left: every.left, right: every.tree.map((b) => b.stream) } : within ? within.flow : topFlow(shown));
  const withPayees = room && !!p.settings.payees && !!flow;
  // With every level, this is the height of everything together: the chart grows from there.
  const height = levels ? (phone ? 440 : 520) : phone ? (category ? 240 : 480) : withPayees ? 620 : category ? 460 : 560;
  const streams = every ? branchStreams(every.tree) : (flow?.right ?? []);
  // With every level, payees come off each branch's end, and the height makes room for them all.
  const ends = every ? streams.filter((s) => !streams.some((c) => c.parent === s.key)) : (flow?.right ?? []);
  const payees = withPayees ? payeeColumn(shown!, side, ends, every ? Infinity : Math.floor(height / PAYEE_LINE)) : [];
  const all = flow ? [...flow.left, ...streams, ...payees] : [];
  // While it plays, the chart holds every stream there can be, sized for the moment with the most, and frames are drawn over it.
  const played = player.active && playable && playable.categoryId === (p.settings.categoryId ?? null) ? playable : undefined;
  const count = played ? begun(played.periods, localToday()).length : 0;
  const trimmed = played && cutTo(played, count);
  const structure = trimmed ? playStreams(trimmed, { side, chosen: !!category, levels, payees: withPayees, room: Math.floor(height / PAYEE_LINE) }) : null;
  const top = structure ? frameAt(structure, largest(structure, count, player.mode), player.mode) : undefined;
  const hasLeft = !phone;
  const chartWidth = width || 800;
  const peak = top && (top.tree ? treePicture(top, top.tree, top.payees, chartWidth, height, hasLeft) : flowPicture(top, top.payees, chartWidth, height, hasLeft, false));
  // A phone draws no left side, so what only stands there is said in words: inside a category too, with every level.
  const unsaid = phone ? ((top ?? flow)?.left ?? []).flatMap((s) => s.members ?? [s]).filter((s) => s.kind === "gap" || s.key === "refunded" || s.key.endsWith(":refunded")) : [];
  paint.current = (position, mode) => {
    const el = root.current;
    if (!el || !played || !structure || !peak) return;
    const periods = played.periods.slice(0, count);
    const ins = periods.map((x) => x.in);
    const outs = periods.map((x) => x.out);
    paintFigures(el, category ? { [name!]: side === "out" ? outs : ins } : { In: ins, Out: outs, Difference: periods.map((x) => x.in - x.out) }, position, mode);
    const f = frameAt(structure, position, mode);
    // Every level keeps its scale by giving everything together the height its amount takes.
    const picture = f.tree ? treePicture(f, f.tree, f.payees, chartWidth, peak.k * total(f.tree.map((b) => b.stream)), hasLeft) : flowPicture(f, f.payees, chartWidth, height, hasLeft, false, peak.k);
    paintFlow(el, picture, f.says);
    paintSaid(el, [...f.left, ...f.right, ...f.payees], f.says);
  };

  const figures = shown && !category && (
    <>
      <Figure label="In" cents={shown.totals.in} dot="tw:bg-success" open={() => list("in")} />
      <Figure label="Out" cents={shown.totals.out} dot="tw:bg-spend" open={() => list("out")} />
      <Figure label="Difference" cents={shown.totals.net} signed open={() => list("all")} />
    </>
  );
  const share = (r: MoneyReport) => (r.whole && r.whole[side] > 0 && r[side].total > 0 ? Math.round((r[side].total * 100) / r.whole[side]) : null);
  const percent = shown && category ? share(shown) : null;

  /** A line of a list under the chart: what a stream would do, for those a stream can't stand for. */
  const row = (s: Stream) => (
    <li key={s.key} data-said={s.kind === "gap" ? s.key : undefined}>
      {s.kind === "gap" ? (
        <span className="tw:flex tw:min-h-8 tw:items-center tw:justify-between tw:gap-3 tw:text-sm">
          <span>{s.label}</span>
          <span className="tw:font-semibold tw:text-destructive tw:tabular-nums" title={money(s.cents)} {...glide(`said:${s.key}`, { text: figure(s.cents) })}>
            {dollars(s.cents)}
          </span>
        </span>
      ) : (
        <button type="button" aria-expanded={s.members ? opened.has(s.key) : undefined} className="tw:m-0 tw:flex tw:min-h-8 tw:w-full tw:cursor-pointer tw:items-center tw:justify-between tw:gap-3 tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:text-foreground tw:pointer-coarse:min-h-11" onClick={() => choose(s)}>
          <span className="tw:min-w-0 tw:truncate">{s.label}</span>
          <span className="tw:font-semibold tw:tabular-nums" title={money(s.cents)} {...glide(`said:${s.key}`, { text: figure(s.cents) })}>
            {dollars(s.cents)}
          </span>
        </button>
      )}
      {s.members && opened.has(s.key) && <ul className="tw:m-0 tw:list-none tw:p-0 tw:pl-5">{s.members.map(row)}</ul>}
    </li>
  );
  const listed = (streams: Stream[], label: string) => (
    <ul aria-label={label} className="tw:m-0 tw:flex tw:max-w-md tw:list-none tw:flex-col tw:p-0">
      {streams.map(row)}
    </ul>
  );

  return (
    <section ref={attach} className="tw:flex tw:flex-col tw:gap-4">
      <ReportHeader report="money-flow" settings={p.settings} phone={phone} onPin={p.onPin} navigate={p.navigate} />
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        <DatesPicker
          value={dates}
          label={
            typeof dates === "string" ? (
              <>
                <span>{PRESET_LABELS[dates]}</span>
                {!phone && report && <span className="tw:text-muted-foreground tw:tabular-nums">{rangeText(report)}</span>}
              </>
            ) : (
              <span className="tw:tabular-nums">{rangeText(dates)}</span>
            )
          }
          onChange={(v) => change({ dates: v })}
          className="tw:max-lg:flex-1"
        />
        <AccountsPicker value={accounts} label={accountsText(accounts, p.accounts, p.closedAccounts)} accounts={p.accounts} closedAccounts={p.closedAccounts} onChange={(v) => change({ accounts: v })} className="tw:max-lg:flex-1" />
        {!deepest && shown && <Switch label="All levels" on={levels} onChange={(on) => change({ levels: on || undefined })} />}
        {room && <Switch label="Payees" on={!!p.settings.payees} onChange={(on) => change({ payees: on || undefined })} />}
        {!phone && shown && (
          <div className="tw:ml-auto">
            <Notes report={shown} open={list} />
          </div>
        )}
      </div>
      {category && <WayBack to={upLabel} name={name!} onUp={up} />}
      {playable && flow && <PlayerBar player={player} periods={begun(playable.periods, localToday())} />}
      {failed && <p role="alert" className="tw:m-0 tw:text-destructive">{failed}</p>}
      {!shown && !failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>}
      <Card className={cn("tw:gap-6 tw:p-4 tw:lg:p-6", !shown && "tw:hidden", !current && "tw:opacity-60")} aria-busy={!current}>
        {category && shown ? (
          <div className="tw:flex tw:gap-8">
            <Figure label={name!} cents={shown[side].total} dot={side === "out" ? "tw:bg-spend" : "tw:bg-success"} open={() => list(side)} />
            {percent !== null && <Stat label={side === "out" ? "Of money out" : "Of money in"} value={`${percent}%`} />}
          </div>
        ) : (
          <div className={cn("tw:flex tw:gap-8", phone && "tw:justify-between tw:gap-2")}>{figures}</div>
        )}
        {unsaid.length > 0 && listed(unsaid, "Also")}
        {/* Always there, so it has a width to measure before the report is in. */}
        <div ref={measure} className={cn("tw:min-w-0", levels && "tw:overflow-x-auto")}>
          {shown && shown.counted === 0 ? (
            <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Nothing in these dates</p>
          ) : flow ? (
            flow.right.length > 0 && <FlowChart flow={top ?? flow} tree={top ? top.tree : every?.tree} payees={top ? top.payees : payees} width={chartWidth} height={height} left={hasLeft} onChoose={choose} opened={opened} dots={!!top} />
          ) : (
            within && listed(within.lines, `Inside ${name}`)
          )}
        </div>
        {all.filter((s) => s.members && opened.has(s.key)).map((s) => (
          <div key={s.key}>
            <h3 className="tw:m-0 tw:text-xs tw:font-semibold tw:text-muted-foreground">{s.label}</h3>
            {listed(s.members!, s.label)}
          </div>
        ))}
        {flow && (
          <table className="tw:sr-only">
            <caption>Money flow</caption>
            <tbody>
              {all.map((s) => (
                <tr key={s.key}>
                  <th scope="row">{s.label}</th>
                  <td>{spokenAmount(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {category && shown && (
        <button type="button" className={cn(LINK, "tw:self-start tw:font-semibold")} onClick={() => list(side)}>
          Transactions
        </button>
      )}
      {phone && shown && <Notes report={shown} open={list} />}
    </section>
  );
}
