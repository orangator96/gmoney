import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, dollars, money, num, type Account, type Category, type ClosedAccount, type IntervalId, type MoneyReport, type ReportSettings } from "../api.ts";
import { localToday } from "../dates.ts";
import { PHONE, useMedia } from "../layout.ts";
import { cameFrom, linkProps, type Navigate, type Route } from "../route.ts";
import { PhoneBarContext } from "../phoneBar.ts";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Card } from "../ui/card.tsx";
import { InOutChart } from "./InOutChart.tsx";
import { AccountsPicker, ByMenu, DatesPicker } from "./Pickers.tsx";
import { ReportTable, type ReportList } from "./ReportTable.tsx";
import { PRESET_LABELS, accountsText, periodName, rangeText } from "./labels.ts";
import { RingView, sliceColor, pointing } from "./Ring.tsx";
import { StackedChart } from "./StackedChart.tsx";
import { levelItems, monthsCounted, slices, stackPieces, type Filter, type Side, type Slice } from "./ring.ts";
import { useFittingReport, useReport, useRoom } from "./useReport.ts";

export type { ReportList };

/** What the chart's amounts and padding take from its box, on a wide screen. A phone has no amounts. */
const AXIS = 64;

/** How In and out's bars are drawn: the pairs, or money out stacked by category. */
function ChartSwitch(p: { spending: boolean; onChange: (spending: boolean) => void }) {
  const choice = (label: string, on: boolean) => (
    <button
      type="button"
      aria-pressed={p.spending === on}
      className={cn("tw:m-0 tw:h-7 tw:flex-1 tw:cursor-pointer tw:rounded-md tw:border-0 tw:px-3 tw:text-sm tw:whitespace-nowrap tw:pointer-coarse:h-10", p.spending === on ? "tw:bg-primary tw:font-semibold tw:text-primary-foreground" : "tw:bg-transparent tw:text-secondary-foreground")}
      onClick={() => p.onChange(on)}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Chart" className="tw:flex tw:rounded-lg tw:border tw:border-border tw:p-px tw:max-lg:flex-1">
      {choice("In and out", false)}
      {choice("Spending", true)}
    </div>
  );
}

/** A small on-off switch with its word. */
function Switch(p: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Button variant="outline" size="control" role="switch" aria-checked={p.on} onClick={() => p.onChange(!p.on)}>
      <span aria-hidden="true" className={cn("tw:flex tw:h-4 tw:w-7 tw:items-center tw:rounded-full tw:p-0.5", p.on ? "tw:justify-end tw:bg-primary" : "tw:justify-start tw:bg-input")}>
        <span className="tw:size-3 tw:rounded-full tw:bg-card" />
      </span>
      {p.label}
    </Button>
  );
}

/**
 * The way out of a category, the same on every report: a button naming the level above, and the category's name. It
 * stays at the top while the page scrolls, since on a phone the category is chosen far below.
 */
export function WayBack({ to, name, onUp }: { to: string; name: string; onUp: () => void }) {
  return (
    <div className="tw:sticky tw:top-14 tw:z-[8] tw:-my-2 tw:flex tw:items-center tw:gap-4 tw:bg-background tw:py-2 tw:max-lg:-mx-4 tw:max-lg:px-4">
      <Button variant="outline" size="control" className="tw:flex-none tw:pointer-coarse:h-11" onClick={onUp}>
        <Icon name="back" size={16} />
        {to}
      </Button>
      <h2 className="tw:m-0 tw:min-w-0 tw:truncate tw:text-xl tw:font-bold">{name}</h2>
    </div>
  );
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
  /** The ring opened large. */
  view?: "ring";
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
  const bar = useContext(PhoneBarContext);
  const [chartBox, room] = useRoom(phone ? 0 : AXIS);
  const { report, failed, current } = useFittingReport(p.settings, p.seq, room, false, true);
  // On a phone, one interval tapped in the chart: its figures and categories show in place of the range's.
  const [picked, setPicked] = useState<string | null>(null);
  // Only from a report of the category now chosen: what shows under a category's name has to be its own.
  const ofChosen = (r: MoneyReport | undefined) => (r && r.categoryId === (p.settings.categoryId ?? null) ? r : undefined);
  const period = phone ? ofChosen(report)?.periods.find((x) => x.from === picked) : undefined;
  const one = useReport(period ? { accounts: p.settings.accounts, categoryId: p.settings.categoryId, dates: { from: period.from, to: period.to } } : null, p.seq, false, true);
  // What the lists and the table are about: nothing until a tapped interval's own report is in, or until the report is
  // of the category now chosen.
  const shown = period ? (one.current ? ofChosen(one.report) : undefined) : ofChosen(report);
  // What is pointed at in the ring or its list; the chart and the table show it too.
  const [over, setOver] = useState<string | null>(null);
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
  const open = (filter: Filter) => shown && p.openList({ from: shown.from, to: shown.to, accountIds: shown.accountIds, categoryIds: shown.categoryId ? [shown.categoryId] : undefined, ...filter });
  const list = (counted: ReportList["counted"]) => open({ counted });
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
  const category = p.settings.categoryId;
  const chosen = category ? p.categories.find((c) => c.id === category) : undefined;
  const categoryName = category && (chosen?.name ?? "Unknown category");
  // A category that was deleted falls back to the whole report.
  const gone = !!category && !!p.categories.length && !chosen;
  useEffect(() => {
    if (gone) p.onSettings({ ...p.settings, categoryId: undefined });
  }, [gone]);
  // Ready to Assign holds money in, so a report about it looks at that side.
  const side: Side = chosen?.role === "ready_to_assign" ? "in" : "out";

  const to = (categoryId: string | undefined, view = p.view): Route => ({ kind: "report", settings: { ...p.settings, categoryId }, view });
  /** Back where the page before is that one, so the history doesn't grow on the way out. */
  const leave = (route: Route) => (cameFrom(route) ? history.back() : p.navigate(route, { replace: true }));
  const inside = (categoryId: string) => {
    setOver(null);
    p.navigate(to(categoryId));
  };
  const parent = chosen?.parent_id ? p.categories.find((c) => c.id === chosen.parent_id) : undefined;
  const upLabel = parent?.name ?? "All categories";
  const up = () => {
    setOver(null);
    leave(to(parent?.id));
  };
  const escape = useRef(up);
  escape.current = up;
  useEffect(() => {
    if (!category || p.covered) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A field, a popover or a dialog that is open has its own use for the key.
      if ((e.target as HTMLElement).closest?.("input, textarea, select") || document.querySelector('[role="dialog"], [role="menu"], dialog[open]')) return;
      escape.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [category, p.covered]);

  // The stacked bars' pieces come from the whole range, so a tapped interval doesn't move or recolor them.
  const spending = p.settings.chart === "spending";
  const range = ofChosen(report);
  const rangeItems = range ? levelItems(range, side) : [];
  const stack = spending ? stackPieces(rangeItems, slices(rangeItems)) : [];
  let level = shown ? slices(levelItems(shown, side)) : [];
  if (spending && period) {
    const colors = new Map(stack.map((s) => [s.key, s.color]));
    level = level.map((s) => ({ ...s, color: colors.get(s.key) ?? "other" }));
  }
  const total = shown ? shown[side].total : 0;
  const lit = level.find((s) => s.key === over) ?? level.flatMap((s) => s.members ?? []).find((s) => s.key === over);
  const marked = new Set(lit ? [lit.key, ...(lit.members?.map((m) => m.key) ?? [])] : []);
  // What's open in the ring's list, at the level it was opened on.
  const [openedAt, setOpened] = useState<{ level?: string; keys: ReadonlySet<string> }>({ keys: new Set() });
  const opened = openedAt.level === category ? openedAt.keys : new Set<string>();
  const toggle = (key: string) => setOpened({ level: category, keys: new Set(opened.has(key) ? [...opened].filter((k) => k !== key) : [...opened, key]) });
  /** What a piece of a bar, or its name, does: the same as its slice. */
  const choose = (s: Slice) => {
    setOver(null);
    if (s.members) toggle(s.key);
    else if (s.categoryId) inside(s.categoryId);
    else if (s.list) open(s.list);
  };
  const ring = (large: boolean) =>
    shown && (
      <RingView
        report={shown}
        side={side}
        slices={level}
        title={categoryName || (side === "out" ? "Out" : "In")}
        total={total}
        large={large}
        payees={large && p.settings.payees}
        over={over}
        onOver={setOver}
        opened={opened}
        onToggle={toggle}
        onInside={inside}
        openList={open}
        up={category ? { label: upLabel, run: up } : undefined}
      />
    );

  const totals = period ? { in: period.in, out: period.out, net: period.in - period.out } : ofChosen(report)?.totals;
  let figures = totals && (
    <>
      <Figure label="In" cents={totals.in} dot="tw:bg-success" open={() => list("in")} />
      <Figure label="Out" cents={totals.out} dot="tw:bg-spend" open={() => list("out")} />
      <Figure label="Difference" cents={totals.net} signed open={() => list("all")} />
    </>
  );
  if (totals && categoryName && report) {
    const amount = totals[side];
    const months = monthsCounted(period?.from ?? report.from, period?.to ?? report.to, localToday());
    const whole = shown?.whole;
    const stat = (label: string, value: string, title?: string) => (
      <div>
        <div className="tw:text-sm tw:text-muted-foreground">{label}</div>
        <div className="tw:text-xl tw:font-bold tw:tabular-nums" title={title}>
          {value}
        </div>
      </div>
    );
    figures = (
      <>
        <Figure label={categoryName} cents={amount} dot={side === "out" ? "tw:bg-spend" : "tw:bg-success"} open={() => list(side)} />
        {months > 1 && stat("A month", dollars(Math.round(amount / months)), money(Math.round(amount / months)))}
        {whole && whole[side] > 0 && amount > 0 && stat(side === "out" ? "Of money out" : "Of money in", `${Math.round((amount * 100) / whole[side])}%`)}
      </>
    );
  }
  const chart =
    range &&
    (spending ? (
      <StackedChart
        periods={range.periods}
        interval={range.interval}
        side={side}
        pieces={stack}
        axis={!phone}
        height={phone ? 200 : 232}
        selected={period?.from}
        onSelect={phone ? setPicked : undefined}
        over={over}
        onOver={setOver}
        onChoose={phone ? undefined : choose}
      />
    ) : (
      <InOutChart periods={range.periods} interval={range.interval} axis={!phone} height={phone ? 96 : 212} selected={period?.from} onSelect={phone ? setPicked : undefined} outOnly={!!category && side === "out"} share={period ? undefined : lit?.periods} />
    ));
  const chartSwitch = <ChartSwitch spending={spending} onChange={(on) => change({ chart: on ? "spending" : undefined })} />;
  // On a phone the stacked pieces are too small to aim at, so their names go inside, listed under the bars.
  const names = phone && spending && level.length > 0 && (
    <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:p-0">
      {level.map((s) => (
        <li key={s.key}>
          <button type="button" aria-expanded={s.members ? opened.has(s.key) : undefined} className="tw:m-0 tw:flex tw:min-h-11 tw:w-full tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:text-foreground" onClick={() => choose(s)} {...pointing(s.key, setOver)}>
            <span aria-hidden="true" className={cn("tw:size-2.5 tw:flex-none tw:rounded-[3px]", s.color === "uncategorized" && "tw:border-[1.5px] tw:border-muted-foreground")} style={{ background: s.color === "uncategorized" ? undefined : sliceColor(s.color) }} />
            <span className="tw:min-w-0 tw:flex-1 tw:truncate">{s.label}</span>
            <span className="tw:font-semibold tw:tabular-nums" title={money(s.cents)}>
              {dollars(s.cents)}
            </span>
          </button>
          {s.members && opened.has(s.key) && (
            <ul className="tw:m-0 tw:list-none tw:p-0 tw:pl-5">
              {s.members.map((m) => (
                <li key={m.key}>
                  <button type="button" className="tw:m-0 tw:flex tw:min-h-11 tw:w-full tw:cursor-pointer tw:justify-between tw:gap-2 tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground" onClick={() => choose(m)}>
                    <span className="tw:truncate">{m.label}</span>
                    <span className="tw:tabular-nums">{dollars(m.cents)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
  const empty = shown && shown.counted === 0;
  const ringCard = shown && (
    <Card className="tw:relative tw:justify-center tw:gap-0 tw:px-6 tw:pt-10 tw:pb-4 tw:max-lg:px-3 tw:@min-[900px]:w-96 tw:@min-[900px]:flex-none">
      <a {...linkProps(to(category, "ring"), () => p.navigate(to(category, "ring")))} aria-label="Open large" title="Open large" className="tw:absolute tw:top-2 tw:right-2 tw:flex tw:size-8 tw:items-center tw:justify-center tw:rounded-lg tw:text-muted-foreground tw:hover:bg-accent tw:pointer-coarse:size-11">
        <Icon name="openLarge" size={16} />
      </a>
      {level.length ? ring(false) : <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Nothing in these dates</p>}
    </Card>
  );
  const wayBack = category && <WayBack to={upLabel} name={categoryName!} onUp={up} />;
  const large = p.view === "ring";
  // The link from the large ring to the whole report. Inside a category on a phone, the way back is the only arrow.
  const whole = to(category, undefined);
  const backLink = large && !(phone && category) && (
    <a {...linkProps(whole, () => leave(whole))} className="tw:flex tw:items-center tw:gap-2 tw:self-start tw:text-sm tw:text-muted-foreground tw:no-underline tw:pointer-coarse:min-h-11">
      <Icon name="back" size={16} />
      In and out
    </a>
  );
  // At the deepest level the slices are payees already.
  const deepest = !!category && !!shown && !shown[side].categories.some((c) => c.parentId === category);
  const payeesSwitch = large && !deepest && <Switch label="Payees" on={!!p.settings.payees} onChange={(on) => change({ payees: on || undefined })} />;

  return (
    <section className="tw:flex tw:flex-col tw:gap-4">
      {/* On a phone the bar names it. */}
      {!phone && (
        <header className="tw:flex tw:items-center tw:justify-between tw:gap-3">
          <h1 className="tw:m-0 tw:text-xl tw:font-bold">In and out</h1>
          {p.onPin && (
            <Button variant="outline" size="control" onClick={p.onPin}>
              <Icon name="pin" size={14} />
              Pin to Today
            </Button>
          )}
        </header>
      )}
      {phone &&
        p.onPin &&
        bar.actions &&
        createPortal(
          <Button variant="icon" size="icon" className="tw:size-11" aria-label="Pin to Today" title="Pin to Today" onClick={p.onPin}>
            <Icon name="pin" size={20} />
          </Button>,
          bar.actions,
        )}
      {backLink}
      {large && phone && wayBack}
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        {large && phone ? (
          // The large ring on a phone has its room for the ring; the dates and accounts are changed on the report.
          <span className="tw:flex-1 tw:text-xs tw:text-muted-foreground">
            {typeof dates === "string" ? PRESET_LABELS[dates] : rangeText(dates)} · {accountsText(accounts, p.accounts, p.closedAccounts)}
          </span>
        ) : (
          <>
            <DatesPicker value={dates} label={datesLabel} onChange={(v) => change({ dates: v })} className="tw:max-lg:flex-1" />
            <AccountsPicker value={accounts} label={accountsText(accounts, p.accounts, p.closedAccounts)} accounts={p.accounts} closedAccounts={p.closedAccounts} onChange={(v) => change({ accounts: v })} className="tw:max-lg:flex-1" />
          </>
        )}
        {payeesSwitch}
        {!phone && <div className="tw:ml-auto">{notes}</div>}
      </div>
      {!(large && phone) && wayBack}
      {failed && <p role="alert" className="tw:m-0 tw:text-destructive">{failed}</p>}
      {!report && !failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>}
      {report && large && (
        <div className={cn("tw:flex tw:flex-col tw:gap-4", !current && "tw:opacity-60")} aria-busy={!current}>
          <Card className={cn("tw:@container tw:p-6", phone && "tw:-mx-4 tw:rounded-none tw:border-x-0 tw:p-4")}>
            {level.length ? (
              ring(true)
            ) : shown ? (
              <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Nothing in these dates</p>
            ) : (
              !failed && !one.failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>
            )}
          </Card>
          {phone && category && (
            <button type="button" className={cn(link, "tw:self-start tw:font-semibold")} onClick={() => list(side)}>
              Transactions
            </button>
          )}
          {phone && notes}
        </div>
      )}
      {report && !large && (
        <div className={cn("tw:@container tw:flex tw:flex-col tw:gap-4", !current && "tw:opacity-60")} aria-busy={!current}>
          <div className="tw:flex tw:flex-col tw:gap-4 tw:@min-[900px]:flex-row">
            {phone ? (
              <Card className="tw:flex tw:flex-col tw:gap-3 tw:p-4">
                <div className="tw:flex tw:justify-between tw:gap-2">{figures}</div>
                <div className="tw:flex tw:items-center tw:gap-2">
                  {chartSwitch}
                  <ByMenu by={p.settings.by ?? "auto"} report={report} onChange={(by) => change({ by })} />
                </div>
                <div ref={chartBox} className="tw:min-h-[116px]">{chart}</div>
                {names}
              </Card>
            ) : (
              <Card className="tw:min-w-0 tw:flex-1 tw:flex-row tw:gap-6 tw:p-6">
                <div className="tw:flex tw:w-40 tw:flex-none tw:flex-col tw:justify-center tw:gap-4">{figures}</div>
                <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col tw:gap-3">
                  <div className="tw:flex tw:items-center tw:justify-end tw:gap-2">
                    {chartSwitch}
                    <ByMenu by={p.settings.by ?? "auto"} report={report} onChange={(by) => change({ by })} />
                  </div>
                  <div ref={chartBox} className="tw:min-h-[232px]">{chart}</div>
                </div>
              </Card>
            )}
            {ringCard}
          </div>
          {phone && notes}
          {period && <h2 className="tw:m-0 tw:text-xs tw:font-semibold tw:text-muted-foreground">{periodName(period, report.interval)}</h2>}
          {period && one.failed && <p role="alert" className="tw:m-0 tw:text-destructive">{one.failed}</p>}
          {!shown ? (
            !failed && !one.failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>
          ) : empty ? (
            <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Nothing in these dates</p>
          ) : (
            <Card className={cn("tw:gap-0 tw:overflow-x-auto tw:px-0 tw:py-1", phone && "tw:-mx-4 tw:rounded-none tw:border-x-0 tw:py-0")}>
              {/* Another category starts with nothing opened. */}
              <ReportTable key={category ?? ""} report={shown} totals={phone} openList={p.openList} inside={category ? { name: categoryName!, side } : undefined} marked={marked} />
            </Card>
          )}
        </div>
      )}
    </section>
  );
}
