import { useEffect, useRef, useState } from "react";
import { api, dollars, money, num, type Account, type ClosedAccount, type IntervalId, type MoneyReport, type ReportSettings } from "../api.ts";
import { localToday } from "../dates.ts";
import { PHONE, useMedia } from "../layout.ts";
import { cn } from "../ui/cn.ts";
import { Card } from "../ui/card.tsx";
import { InOutChart } from "./InOutChart.tsx";
import { AccountsPicker, ByMenu, DatesPicker } from "./Pickers.tsx";
import { ReportTable, type ReportList } from "./ReportTable.tsx";
import { PRESET_LABELS, accountsText, periodName, rangeText } from "./labels.ts";

export type { ReportList };

/** The report for these settings, asked for again when the ledger changes. The last one stays up meanwhile. */
function useReport(settings: ReportSettings | null, seq: number) {
  const key = settings && JSON.stringify(settings);
  const [state, setState] = useState<{ key: string; report?: MoneyReport; failed?: string }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    api.inAndOut(JSON.parse(key), localToday()).then(
      (report) => live && setState({ key, report }),
      (e) => live && setState({ key, failed: (e as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [key, seq]);
  // An error is the request's it came from: one for other settings isn't told under these.
  return { report: state?.report, failed: state?.key === key ? state?.failed : undefined, current: state?.key === key };
}

/** The narrowest an interval of the chart gets: an 8px pair of bars and its padding. */
const SLOT = 10;
/** What the chart's amounts and padding take from its box, on a wide screen and on a phone. */
const AXIS = 64;

/** How many intervals fit in the element; null until it has a width. */
function useRoom(axis: number) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  useEffect(() => {
    if (!el) return;
    const measure = () => setRoom(el.offsetWidth > axis ? Math.floor((el.offsetWidth - axis) / SLOT) : null);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [el, axis]);
  return [setEl, room] as const;
}

/**
 * The report, with a longer interval where the chart is too narrow for the one asked for. The settings keep the person's
 * choice; the report says which interval it drew.
 */
function useFittingReport(settings: ReportSettings, seq: number, room: number | null) {
  const own = `${JSON.stringify(settings)}:${room}`;
  const [longer, setLonger] = useState<{ own: string; by: IntervalId } | null>(null);
  const state = useReport(longer?.own === own ? { ...settings, by: longer.by } : settings, seq);
  const { report, current } = state;
  useEffect(() => {
    if (!report || !current || room === null || report.periods.length <= room) return;
    const drawn = report.intervals.findIndex((x) => x.id === report.interval);
    const next = report.intervals.slice(drawn + 1).find((x) => x.allowed);
    if (next) setLonger({ own, by: next.id });
  }, [report, current, room, own]);
  return state;
}

function Figure(p: { label: string; cents: number; dot?: string; signed?: boolean; open: () => void }) {
  const sign = p.signed && p.cents > 0 ? "+" : "";
  return (
    <button type="button" className="tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-foreground" aria-label={`${p.label}: ${money(p.cents)}`} onClick={p.open}>
      <div className="tw:flex tw:items-center tw:gap-2 tw:text-sm tw:text-muted-foreground">
        {p.dot && <span className={cn("tw:size-3 tw:rounded-[4px]", p.dot)} />}
        {p.label}
      </div>
      <div className={cn("tw:text-xl tw:font-bold tw:tabular-nums", p.signed && p.cents > 0 && "tw:text-success")} title={money(p.cents)}>
        {sign + dollars(p.cents)}
      </div>
    </button>
  );
}

export function InAndOut(p: {
  settings: ReportSettings;
  onSettings: (settings: ReportSettings) => void;
  /** The ledger's last event: a change to it asks again. */
  seq: number;
  accounts: Account[];
  closedAccounts: ClosedAccount[];
  openList: (list: ReportList) => void;
}) {
  const phone = useMedia(PHONE);
  const [chartBox, room] = useRoom(phone ? 0 : AXIS);
  const { report, failed, current } = useFittingReport(p.settings, p.seq, room);
  // On a phone, one interval tapped in the chart: its figures and categories show in place of the range's.
  const [picked, setPicked] = useState<string | null>(null);
  const period = phone ? report?.periods.find((x) => x.from === picked) : undefined;
  const one = useReport(period ? { accounts: p.settings.accounts, dates: { from: period.from, to: period.to } } : null, p.seq);
  // What the lists and the table are about: nothing until a tapped interval's own report is in.
  const shown = period ? (one.current ? one.report : undefined) : report;
  const change = (patch: Partial<ReportSettings>) => {
    setPicked(null);
    p.onSettings({ ...p.settings, ...patch });
  };

  const dates = p.settings.dates ?? "this-month";
  const accounts = p.settings.accounts ?? "on-budget";
  const datesLabel =
    typeof dates === "string" ? (
      <>
        <span>{PRESET_LABELS[dates]}</span>
        {!phone && report && <span className="tw:text-muted-foreground tw:tabular-nums">{rangeText(report)}</span>}
      </>
    ) : (
      <span className="tw:tabular-nums">{rangeText(dates)}</span>
    );
  const list = (counted: ReportList["counted"]) => shown && p.openList({ from: shown.from, to: shown.to, accountIds: shown.accountIds, counted });
  const link = "tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-primary tw:hover:underline tw:pointer-coarse:min-h-11";
  const notes = shown && (
    <div className="tw:flex tw:flex-wrap tw:gap-x-6 tw:gap-y-1 tw:max-lg:flex-col tw:max-lg:items-start">
      {shown.unapproved > 0 && (
        <button type="button" className={link} onClick={() => list("unapproved")}>
          {num(shown.unapproved)} of {num(shown.counted)} not approved
        </button>
      )}
      {shown.leftOut.count > 0 && (
        <button type="button" className={link} title={money(shown.leftOut.amount)} onClick={() => list("leftOut")}>
          {num(shown.leftOut.count)} possible {shown.leftOut.count === 1 ? "transfer" : "transfers"} left out, {dollars(shown.leftOut.amount)}
        </button>
      )}
    </div>
  );
  const totals = period ? { in: period.in, out: period.out, net: period.in - period.out } : report?.totals;
  const figures = totals && (
    <>
      <Figure label="In" cents={totals.in} dot="tw:bg-success" open={() => list("in")} />
      <Figure label="Out" cents={totals.out} dot="tw:bg-spend" open={() => list("out")} />
      <Figure label="Difference" cents={totals.net} signed open={() => list("all")} />
    </>
  );
  const chart = report && (
    <InOutChart periods={report.periods} interval={report.interval} axis={!phone} height={phone ? 96 : 212} selected={period?.from} onSelect={phone ? setPicked : undefined} />
  );
  const empty = shown && shown.counted === 0;

  return (
    <section className="tw:flex tw:flex-col tw:gap-4">
      {/* On a phone the bar names it. */}
      {!phone && <h1 className="tw:m-0 tw:text-xl tw:font-bold">In and out</h1>}
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        <DatesPicker value={dates} label={datesLabel} onChange={(v) => change({ dates: v })} className="tw:max-lg:flex-1" />
        <AccountsPicker value={accounts} label={accountsText(accounts, p.accounts, p.closedAccounts)} accounts={p.accounts} closedAccounts={p.closedAccounts} onChange={(v) => change({ accounts: v })} className="tw:max-lg:flex-1" />
        {!phone && <div className="tw:ml-auto">{notes}</div>}
      </div>
      {failed && <p role="alert" className="tw:m-0 tw:text-destructive">{failed}</p>}
      {!report && !failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>}
      {report && (
        <div className={cn("tw:flex tw:flex-col tw:gap-4", !current && "tw:opacity-60")} aria-busy={!current}>
          {phone ? (
            <>
              <Card className="tw:flex tw:flex-col tw:gap-3 tw:p-4">
                <div className="tw:flex tw:justify-between tw:gap-2">{figures}</div>
                <ByMenu by={p.settings.by ?? "auto"} report={report} onChange={(by) => change({ by })} />
                <div ref={chartBox}>{chart}</div>
              </Card>
              {notes}
            </>
          ) : (
            <Card className="tw:flex-row tw:gap-6 tw:p-6">
              <div className="tw:flex tw:w-40 tw:flex-none tw:flex-col tw:justify-center tw:gap-4">{figures}</div>
              <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col tw:gap-3">
                <ByMenu by={p.settings.by ?? "auto"} report={report} onChange={(by) => change({ by })} className="tw:self-end" />
                <div ref={chartBox}>{chart}</div>
              </div>
            </Card>
          )}
          {period && <h2 className="tw:m-0 tw:text-xs tw:font-semibold tw:text-muted-foreground">{periodName(period, report.interval)}</h2>}
          {period && one.failed && <p role="alert" className="tw:m-0 tw:text-destructive">{one.failed}</p>}
          {!shown ? (
            !one.failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>
          ) : empty ? (
            <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Nothing in these dates</p>
          ) : (
            <Card className={cn("tw:gap-0 tw:overflow-x-auto tw:px-0 tw:py-1", phone && "tw:-mx-4 tw:rounded-none tw:border-x-0 tw:py-0")}>
              <ReportTable report={shown} totals={phone} openList={p.openList} />
            </Card>
          )}
        </div>
      )}
    </section>
  );
}
