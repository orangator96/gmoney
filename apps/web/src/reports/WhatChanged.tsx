import { Fragment, useState } from "react";
import { dollars, money, num, type Account, type ChangeCategory, type ChangePayee, type ClosedAccount, type DayRange, type ReportSettings, type WhatChanged as Result } from "../api.ts";
import { showDate } from "../dates.ts";
import { Icon } from "../Icons.tsx";
import { PHONE, useMedia } from "../layout.ts";
import { figure, glide, useGlide } from "./glide.ts";
import { cameFrom, type Navigate, type Route } from "../route.ts";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { ChangeBar } from "./ChangeBar.tsx";
import { changeKey, earlierName, againstLabel, payeeDetail, rangeNames, REASON_LABELS, steps } from "./changes.ts";
import { LINK, Notes, ReportHeader, Stat, WayBack } from "./common.tsx";
import { PRESET_LABELS, accountsText, rangeText } from "./labels.ts";
import { AccountsPicker, AgainstPicker, DatesPicker } from "./Pickers.tsx";
import type { ReportList } from "./ReportTable.tsx";
import { StepsChart } from "./StepsChart.tsx";
import { useChanges } from "./useChanges.ts";

const signed = (cents: number) => `${cents > 0 ? "+" : ""}${dollars(cents)}`;
const CELL = "tw:border-t tw:border-b-0 tw:border-border tw:px-2 tw:py-1 tw:align-middle tw:text-sm tw:h-8";
const NUMBER = "tw:text-right tw:whitespace-nowrap tw:tabular-nums";
/** The bars give up their room first. */
const BAR = "tw:w-48 tw:@max-[860px]:hidden";
const PLAIN = "tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground tw:tabular-nums tw:hover:underline";

/** The rows behind a category's or a payee's figure, in one of the two ranges. */
function listOf(r: Result, range: DayRange, c: ChangeCategory, payee?: ChangePayee): ReportList {
  const base = { from: range.from, to: range.to, accountIds: r.accountIds, counted: "out" as const, ...(payee ? { payees: [{ id: payee.id ?? "none", name: payee.name }] } : {}) };
  return c.kind === "tracking" ? { ...base, accountIds: [c.id!] } : { ...base, categoryIds: [c.id ?? "uncategorized"] };
}

const Tag = ({ children }: { children: string }) => <span className="tw:inline-block tw:flex-none tw:rounded-md tw:bg-accent tw:px-2 tw:text-xs tw:font-semibold tw:text-primary">{children}</span>;

/** Money out against an earlier stretch of time, and why. Every number is the server's. */
export function WhatChanged(p: {
  settings: ReportSettings;
  /** On a phone, the category whose payees are shown. */
  inside?: string;
  navigate: Navigate;
  onSettings: (settings: ReportSettings) => void;
  seq: number;
  accounts: Account[];
  closedAccounts: ClosedAccount[];
  openList: (list: ReportList) => void;
  onPin?: () => void;
}) {
  const phone = useMedia(PHONE);
  const gliding = useGlide();
  const { result, failed, current } = useChanges(p.settings, p.seq);
  const [over, setOver] = useState<string | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const change = (patch: Partial<ReportSettings>) => p.onSettings({ ...p.settings, ...patch });
  const chosenDates = p.settings.dates ?? "this-month";
  // All has nothing before it, so Year to date stands in; the setting stays as it was.
  const dates = chosenDates === "all-time" ? "year-to-date" : chosenDates;
  const accounts = p.settings.accounts ?? "on-budget";
  const now = result?.now;
  const compared = !!result && result.totals.before !== null;
  const average = !!result && typeof result.against === "string" && result.against.startsWith("average-");
  const names = now && result?.earlier[0] ? rangeNames(now, result.earlier[0]) : null;
  const before = result && compared ? earlierName(result) : "";
  const nowName = now ? (names?.now ?? rangeText(now)) : "";
  // The range the button shows: the one compared with, or from the first to the last of an average's.
  const span = result?.earlier.length ? { from: result.earlier.at(-1)!.from, to: result.earlier[0]!.to } : null;
  const route = (inside?: string): Route => ({ kind: "report", report: "what-changed", settings: p.settings, inside });
  const leave = () => (cameFrom(route()) ? history.back() : p.navigate(route(), { replace: true }));
  const inside = phone && p.inside ? result?.categories.find((c) => changeKey(c) === p.inside) : undefined;
  const largest = Math.max(0, ...(result?.categories.map((c) => Math.abs(c.change)) ?? []));
  const list = steps(result?.totals.before ?? 0, result?.categories ?? []);

  const toggle = (key: string) => setOpened((s) => new Set(s.has(key) ? [...s].filter((x) => x !== key) : [...s, key]));
  const choose = (key: string) => {
    setOpened((s) => new Set([...s, key]));
    document.getElementById(`changed-${key}`)?.scrollIntoView?.({ block: "nearest" });
  };
  const amount = (cents: number, what: string, open?: () => void) =>
    cents === 0 ? (
      <span className="tw:text-muted-foreground">–</span>
    ) : !open ? (
      <span className="tw:tabular-nums" title={money(cents)}>
        {dollars(cents)}
      </span>
    ) : (
      <button type="button" className={PLAIN} title={money(cents)} aria-label={`${what}: ${money(cents)}`} onClick={open}>
        {dollars(cents)}
      </button>
    );

  const figures = result && now && (
    <div className="tw:flex tw:flex-wrap tw:gap-x-10 tw:gap-y-2">
      <button
        type="button"
        className="tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-foreground"
        onClick={() => p.openList({ from: now.from, to: now.to, accountIds: result.accountIds, counted: "out", ...(inside ? { ...listOf(result, now, inside) } : {}) })}
      >
        <div className="tw:text-sm tw:text-muted-foreground">Out, {nowName}</div>
        <div role="img" aria-label={dollars(inside ? inside.now : result.totals.now)} className="tw:text-xl tw:font-bold tw:tabular-nums" {...glide("fig:now", { text: figure(inside ? inside.now : result.totals.now) })}>
          {dollars(inside ? inside.now : result.totals.now)}
        </div>
      </button>
      {compared &&
        (() => {
          const diff = inside ? inside.change : result.totals.change!;
          const than = average ? `the ${before.charAt(0).toLowerCase()}${before.slice(1)}` : before;
          return <Stat label={diff > 0 ? `More than ${than}` : diff < 0 ? `Less than ${than}` : `Same as ${than}`} value={signed(diff)} title={money(diff)} />;
        })()}
    </div>
  );

  /** A category's payees, the ones that didn't change counted on one line. */
  const split = (c: ChangeCategory) => ({ moved: c.payees.filter((x) => x.change !== 0), still: c.payees.filter((x) => x.change === 0).length });

  const payeeList = (c: ChangeCategory) => {
    const { moved, still } = split(c);
    return (
      <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:p-0">
        {moved.map((x) => {
          const range = x.now.charges || x.now.refunds ? now! : average ? null : result!.earlier[0]!;
          return (
            <li key={x.id ?? "none"} className="tw:border-t tw:border-border">
              <button type="button" disabled={!range} className="tw:m-0 tw:flex tw:min-h-11 tw:w-full tw:cursor-pointer tw:flex-col tw:gap-1 tw:border-0 tw:bg-transparent tw:px-0 tw:py-2 tw:text-left tw:text-sm tw:text-foreground" onClick={range ? () => p.openList(listOf(result!, range, c, x)) : undefined}>
                <span className="tw:flex tw:justify-between tw:gap-3 tw:font-semibold">
                  <span className="tw:min-w-0 tw:truncate">{x.name}</span>
                  <span className="tw:tabular-nums">{signed(x.change)}</span>
                </span>
                <span className="tw:flex tw:justify-between tw:gap-3 tw:text-muted-foreground">
                  <span className="tw:tabular-nums">{payeeDetail(x, average)}</span>
                  {x.tag && <Tag>{REASON_LABELS[x.tag]}</Tag>}
                </span>
              </button>
            </li>
          );
        })}
        {still > 0 && <li className="tw:border-t tw:border-border tw:py-2 tw:text-sm">{num(still)} with no change</li>}
      </ul>
    );
  };

  const table = result && now && compared && (
    <Card className="tw:@container tw:gap-0 tw:overflow-x-auto tw:px-0 tw:py-1">
      <table className="tw:w-full tw:border-separate tw:border-spacing-0">
        <thead>
          <tr className="tw:text-xs tw:text-muted-foreground">
            <th scope="col" className="tw:px-4 tw:py-2 tw:text-left tw:font-semibold">Category</th>
            <th scope="col" className="tw:px-2 tw:text-right tw:font-semibold tw:whitespace-nowrap">{before}</th>
            <th scope="col" className="tw:px-2 tw:text-right tw:font-semibold tw:whitespace-nowrap">{nowName}</th>
            <th scope="col" className="tw:px-2 tw:text-right tw:font-semibold">Change</th>
            <th aria-hidden="true" className={BAR} />
            <th scope="col" className="tw:px-2 tw:pr-4 tw:text-left tw:font-semibold" colSpan={2}>Biggest reason</th>
          </tr>
        </thead>
        <tbody>
          {result.categories.map((c) => {
            const key = changeKey(c);
            const open = opened.has(key);
            const { moved, still } = split(c);
            const earlier = average ? null : result.earlier[0]!;
            return (
              <Fragment key={`${c.kind}:${key}`}>
                <tr id={`changed-${key}`} className={over === key ? "tw:bg-accent" : "tw:bg-card"} onPointerEnter={() => setOver(key)} onPointerLeave={() => setOver(null)}>
                  <th scope="row" className={cn(CELL, "tw:pl-4 tw:text-left tw:font-semibold tw:whitespace-nowrap")}>
                    {moved.length ? (
                      <button type="button" aria-expanded={open} className="tw:m-0 tw:flex tw:cursor-pointer tw:items-center tw:gap-1 tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:font-semibold tw:text-foreground tw:pointer-coarse:min-h-11" onClick={() => toggle(key)}>
                        <Icon name={open ? "chevronDown" : "chevronRight"} size={16} />
                        {c.name}
                      </button>
                    ) : (
                      <span className="tw:pl-5 tw:font-normal">{c.name}</span>
                    )}
                  </th>
                  <td className={cn(CELL, NUMBER)}>{amount(c.before, `${c.name}, ${before}`, earlier ? () => p.openList(listOf(result, earlier, c)) : undefined)}</td>
                  <td className={cn(CELL, NUMBER)}>{amount(c.now, `${c.name}, ${nowName}`, () => p.openList(listOf(result, now, c)))}</td>
                  <td className={cn(CELL, NUMBER, "tw:font-semibold")} title={money(c.change)}>{signed(c.change)}</td>
                  <td className={cn(CELL, BAR)}>
                    <ChangeBar cents={c.change} largest={largest} />
                  </td>
                  <td className={cn(CELL, "tw:whitespace-nowrap")}>
                    {!open && c.biggest && (
                      <span className="tw:flex tw:items-center tw:gap-2">
                        <Tag>{REASON_LABELS[c.biggest.tag]}</Tag>
                        {c.biggest.payee}
                      </span>
                    )}
                  </td>
                  <td className={cn(CELL, NUMBER, "tw:pr-4")}>{!open && c.biggest && <span title={money(c.biggest.change)}>{signed(c.biggest.change)}</span>}</td>
                </tr>
                {open &&
                  moved.map((x) => {
                    const range = x.now.charges || x.now.refunds ? now : earlier;
                    return (
                      <tr key={x.id ?? "none"} className="tw:bg-card">
                        <th scope="row" className={cn(CELL, "tw:pl-11 tw:text-left tw:font-normal")}>
                          {range ? (
                            <button type="button" className={PLAIN} onClick={() => p.openList(listOf(result, range, c, x))}>
                              {x.name}
                            </button>
                          ) : (
                            x.name
                          )}
                        </th>
                        <td className={cn(CELL, "tw:text-muted-foreground tw:tabular-nums")} colSpan={3}>{payeeDetail(x, average)}</td>
                        <td className={cn(CELL, BAR)}>
                          <ChangeBar cents={x.change} largest={largest} />
                        </td>
                        <td className={CELL}>{x.tag && <Tag>{REASON_LABELS[x.tag]}</Tag>}</td>
                        <td className={cn(CELL, NUMBER, "tw:pr-4 tw:font-semibold")} title={money(x.change)}>{signed(x.change)}</td>
                      </tr>
                    );
                  })}
                {open && still > 0 && (
                  <tr className="tw:bg-card">
                    <td className={cn(CELL, "tw:pl-11")} colSpan={7}>{num(still)} with no change</td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </Card>
  );

  /** On a phone the steps are rows, each bar starting where the last one ended. */
  const rows = () => {
    const total = result!.totals;
    const levels = [0, total.before!, total.now];
    const all = result!.categories.filter((c) => c.change !== 0);
    let level = total.before!;
    const placed = all.map((c) => ({ c, from: level, to: (level += c.change) }));
    levels.push(...placed.map((s) => s.to));
    const low = Math.min(...levels);
    const width = Math.max(...levels) - low || 1;
    const bar = (key: string, from: number, to: number, color: string) => {
      const at = { left: `${((Math.min(from, to) - low) / width) * 100}%`, width: `${(Math.abs(to - from) / width) * 100}%` };
      return (
      <span aria-hidden="true" className="tw:relative tw:block tw:h-3 tw:w-full">
        <span className={cn("tw:absolute tw:inset-y-0 tw:min-w-0.5 tw:rounded-[3px]", color)} style={at} {...glide(`change:${key}`, at, { from: { left: at.left, width: "0%" } })} />
      </span>
      );
    };
    const end = (key: string, label: string, cents: number) => (
      <li className="tw:flex tw:flex-col tw:gap-1 tw:border-t tw:border-border tw:py-2 tw:first:border-t-0">
        <span className="tw:flex tw:justify-between tw:gap-3 tw:pr-5 tw:text-sm">
          <span>{label}</span>
          <span className="tw:font-semibold tw:tabular-nums" title={money(cents)}>{dollars(cents)}</span>
        </span>
        {bar(key, 0, cents, "tw:bg-muted-foreground")}
      </li>
    );
    return (
      <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:p-0">
        {end("before", before, total.before!)}
        {placed.map(({ c, from, to }) => (
          <li key={`${c.kind}:${changeKey(c)}`} className="tw:border-t tw:border-border">
            <button type="button" className="tw:m-0 tw:flex tw:min-h-11 tw:w-full tw:cursor-pointer tw:flex-col tw:gap-1 tw:border-0 tw:bg-transparent tw:px-0 tw:py-2 tw:text-left tw:text-sm tw:text-foreground" onClick={() => p.navigate(route(changeKey(c)))}>
              <span className="tw:flex tw:items-center tw:justify-between tw:gap-2">
                <span className="tw:min-w-0 tw:flex-1 tw:truncate">{c.name}</span>
                <span className="tw:font-semibold tw:tabular-nums">{signed(c.change)}</span>
                <Icon name="chevronRight" size={12} />
              </span>
              {bar(`${c.kind}:${changeKey(c)}`, from, to, c.change > 0 ? "tw:bg-spend" : "tw:bg-success")}
            </button>
          </li>
        ))}
        {end("now", nowName, total.now)}
      </ul>
    );
  };

  const nothing = result && !now ? "Nothing in these dates" : result && !compared && !result.totals.now ? "Nothing in these dates" : null;
  return (
    <section ref={gliding} className="tw:flex tw:flex-col tw:gap-4">
      <ReportHeader report="what-changed" settings={p.settings} phone={phone} onPin={p.onPin} navigate={p.navigate} />
      {inside ? (
        <WayBack to="All categories" name={inside.name} onUp={leave} />
      ) : (
        <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
          <DatesPicker
            value={dates}
            label={
              typeof dates === "string" ? (
                <>
                  <span>{PRESET_LABELS[dates]}</span>
                  {!phone && now && <span className="tw:text-muted-foreground tw:tabular-nums">{rangeText(now)}</span>}
                </>
              ) : (
                <span className="tw:tabular-nums">{rangeText(dates)}</span>
              )
            }
            onChange={(v) => change({ dates: v })}
            className="tw:max-lg:flex-1"
          />
          {!phone && <span className="tw:text-sm tw:text-muted-foreground">against</span>}
          <AgainstPicker
            value={p.settings.against}
            label={
              <>
                <span>{againstLabel(p.settings, result)}</span>
                {!phone && span && typeof (p.settings.against ?? "before") === "string" && <span className="tw:text-muted-foreground tw:tabular-nums">{rangeText(span)}</span>}
              </>
            }
            onChange={(v) => change({ against: v === "before" ? undefined : v })}
            className="tw:max-lg:flex-1"
          />
          <AccountsPicker value={accounts} label={accountsText(accounts, p.accounts, p.closedAccounts)} accounts={p.accounts} closedAccounts={p.closedAccounts} onChange={(v) => change({ accounts: v })} className="tw:max-lg:flex-1" />
          {!phone && result && <div className="tw:ml-auto"><Notes report={result} open={(counted) => now && p.openList({ from: now.from, to: now.to, accountIds: result.accountIds, counted })} /></div>}
        </div>
      )}
      {failed && <p role="alert" className="tw:m-0 tw:text-destructive">{failed}</p>}
      {!result && !failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>}
      {result && (
        <div className={cn("tw:flex tw:flex-col tw:gap-4", !current && "tw:opacity-60")} aria-busy={!current}>
          {nothing ? (
            <p className="tw:m-0 tw:text-center tw:text-muted-foreground">{nothing}</p>
          ) : (
            <Card className="tw:gap-4 tw:p-6 tw:max-lg:p-4">
              {figures}
              {result.nothingBefore && <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Nothing before {showDate(result.nothingBefore)}</p>}
              {!compared ? (
                <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Nothing to compare with</p>
              ) : inside ? (
                payeeList(inside)
              ) : phone ? (
                rows()
              ) : (
                // Another choice of dates draws the steps again, one after another.
                <StepsChart key={JSON.stringify([result.now, result.earlier, result.accountIds])} before={result.totals.before!} now={result.totals.now} labels={{ before, now: nowName }} steps={list} over={over} onOver={setOver} onChoose={choose} />
              )}
            </Card>
          )}
          {!phone && table}
          {phone && inside && (
            <button type="button" className={cn(LINK, "tw:self-start tw:font-semibold")} onClick={() => p.openList(listOf(result, now!, inside))}>
              Transactions
            </button>
          )}
          {phone && !inside && <Notes report={result} open={(counted) => now && p.openList({ from: now.from, to: now.to, accountIds: result.accountIds, counted })} />}
        </div>
      )}
    </section>
  );
}
