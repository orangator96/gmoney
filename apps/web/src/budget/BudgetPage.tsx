/**
 * The Budget screen, first version (docs/specs/2026-12-24-envelopes, "Screens"): To distribute, card debt, the category
 * tree with what was allocated, spent and is available this month, and the cards. Every number is the server's
 * (`GET /budget`); typing an amount sends `setAllocated`.
 */
import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { useCanEdit } from "../access.ts";
import { api, money, parseMoney, type BudgetLine, type BudgetView } from "../api.ts";
import { localToday } from "../dates.ts";
import { linkProps, type Navigate } from "../route.ts";
import { Button } from "../ui/button.tsx";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { LINK, waitingText } from "../reports/common.tsx";
import type { ReportList } from "../reports/ReportTable.tsx";

type Run = (cmd: Record<string, unknown>) => Promise<unknown>;
type End = { categoryId: string } | { accountId: string };

/** On a phone a row is its name over its three amounts; from 640px it is one line. */
const NAME = "tw:col-span-3 tw:sm:col-span-1 tw:min-w-0";
const COLS = "tw:grid tw:grid-cols-3 tw:sm:grid-cols-[minmax(0,1fr)_7rem_6.5rem_6.5rem] tw:items-center tw:gap-2 tw:px-3 tw:py-1.5 tw:border-t tw:border-border";
const NUM = "tw:text-right tw:tabular-nums tw:truncate";
const plain = (cents: number) => (cents / 100).toFixed(2);

export function BudgetPage(p: { seq: number; run: Run; navigate: Navigate; openList: (list: ReportList) => void }) {
  const [view, setView] = useState<BudgetView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const canEdit = useCanEdit();
  const load = useCallback(() => {
    api.budget(localToday()).then(
      (v) => {
        setView(v);
        setFailed(null);
      },
      (e: Error) => setFailed(e.message),
    );
  }, []);
  useEffect(() => {
    load();
  }, [load, p.seq]);

  if (failed) {
    return (
      <div role="alert" className="tw:flex tw:flex-wrap tw:items-center tw:gap-3 tw:text-destructive">
        Couldn't load the budget. {failed}
        <Button variant="ghost" size="control" onClick={load}>Try again</Button>
      </div>
    );
  }
  if (!view) return <div className="tw:text-muted-foreground">Loading…</div>;

  const td = view.toDistribute.amount;
  const budgeting = view.budgeting || started;
  const figure = (label: string, cents: number, bad: boolean) => (
    <Card className="tw:flex-1 tw:p-4">
      <div className="tw:text-sm tw:text-muted-foreground">{label}</div>
      <div className={cn("tw:text-2xl tw:font-bold tw:tabular-nums", bad && "tw:text-destructive")}>{money(cents)}</div>
    </Card>
  );

  const allocate = (to: End, was: number) => async (input: HTMLInputElement) => {
    const typed = input.value.trim() === "" ? 0 : parseMoney(input.value);
    if (typed === null || typed === was) {
      input.value = plain(was);
      return;
    }
    const done = await p.run({ type: "setAllocated", to, windowFrom: view.from, allocated: typed, date: localToday(), lastMoveId: view.lastMoveId });
    if (done === undefined) input.value = plain(was);
  };
  const field = (name: string, to: End, value: number) =>
    !canEdit ? (
      <span className={NUM}>{money(value)}</span>
    ) : (
      <input
        key={value}
        aria-label={`Allocated to ${name}`}
        inputMode="decimal"
        defaultValue={plain(value)}
        className="tw:w-full tw:min-w-0 tw:text-right tw:tabular-nums"
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => void allocate(to, value)(e.currentTarget)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Escape") e.currentTarget.value = plain(value);
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
        }}
      />
    );
  const header = (first: string, second: string, third: string) => (
    <div className={cn(COLS, "tw:border-t-0 tw:text-xs tw:text-muted-foreground")}>
      <span className={NAME}>{first}</span>
      <span className="tw:text-right">{second}</span>
      <span className="tw:text-right">{third}</span>
      <span className="tw:text-right">Available</span>
    </div>
  );
  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };

  /** What is under an envelope stays closed until its arrow is pressed. */
  const rows: { line: BudgetLine; under: boolean }[] = [];
  let envelope: string | null = null;
  view.lines.forEach((line, i) => {
    if (line.kind === "part") {
      if (envelope && open.has(envelope)) rows.push({ line, under: false });
      return;
    }
    envelope = line.kind === "envelope" ? line.categoryId : null;
    rows.push({ line, under: line.kind === "envelope" && view.lines[i + 1]?.kind === "part" });
  });

  return (
    <div className="tw:flex tw:max-w-[760px] tw:flex-col tw:gap-4">
      <h1 className="tw:m-0 tw:max-sm:hidden tw:font-display tw:text-[28px] tw:font-extrabold">Budget</h1>
      <div className="tw:flex tw:gap-3">
        {figure(budgeting ? "To distribute" : "Available", td, td < 0)}
        {figure("Card debt", view.cardDebt, false)}
      </div>
      {budgeting && view.unapproved.count > 0 && (
        <div>
          <button type="button" className={cn(LINK, "tw:text-sm")} title={money(view.unapproved.amount)} onClick={() => p.openList({ from: view.unapproved.from, to: view.to, accountIds: [], counted: "unapproved" })}>
            {waitingText(view.unapproved)}
          </button>
        </div>
      )}
      {budgeting && td < 0 && <div className="tw:text-destructive">You're over-allocated</div>}
      {budgeting && view.negative.length > 0 && (
        <div role="alert" className="tw:rounded-lg tw:border tw:border-destructive tw:p-3 tw:font-bold tw:text-destructive">
          {view.negative.map((n) => (
            <div key={n.categoryId ?? n.accountId}>{n.name} {money(-Math.abs(n.amount))}</div>
          ))}
        </div>
      )}
      {!budgeting ? (
        <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-4">
          {canEdit && <Button variant="primary" size="control" onClick={() => setStarted(true)}>Start budgeting</Button>}
          <a {...linkProps({ kind: "report", settings: {} }, () => p.navigate({ kind: "report", settings: {} }))}>In and out</a>
        </div>
      ) : (
        <>
          <Card className="tw:overflow-hidden tw:text-sm">
            {header("This month", "Allocated", "Spent")}
            {rows.map(({ line, under }) => {
              const name = line.other ? `${line.name}, other` : line.name;
              const group = line.kind === "group";
              return (
                <div key={`${line.kind}:${line.categoryId}:${line.other}`} className={cn(COLS, group && "tw:bg-muted tw:font-bold")}>
                  <span className={cn(NAME, "tw:flex tw:items-center tw:gap-1")} style={{ paddingLeft: `${(line.depth - 1) * 0.75}rem` }}>
                    {under && (
                      <button type="button" aria-expanded={open.has(line.categoryId)} aria-label={`Show what is under ${name}`} className="tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-foreground" onClick={() => toggle(line.categoryId)}>
                        {open.has(line.categoryId) ? "▾" : "▸"}
                      </button>
                    )}
                    <span className="tw:truncate" title={name}>{name}</span>
                    {canEdit && (group || (under && open.has(line.categoryId))) && (
                      <button type="button" className={cn(LINK, "tw:shrink-0 tw:text-xs tw:font-normal")} onClick={() => void p.run({ type: "setEnvelopeLevel", categoryId: line.categoryId, split: !group, version: line.version })}>
                        {group ? "One envelope" : "By subcategory"}
                      </button>
                    )}
                  </span>
                  {line.kind === "envelope" ? field(name, { categoryId: line.categoryId }, line.allocated ?? 0) : <span className={NUM}>{group && line.allocated !== null ? money(line.allocated) : ""}</span>}
                  <span className={NUM}>{money(line.spent)}</span>
                  <span className={cn(NUM, "tw:font-bold", (line.available ?? 0) < 0 && (line.inUse ? "tw:text-destructive" : "tw:text-muted-foreground"))}>{line.available === null ? "" : money(line.available)}</span>
                  {line.kind === "envelope" && line.onDebt > 0 && <span className="tw:col-span-full tw:text-right tw:text-xs tw:text-muted-foreground">Went {money(line.onDebt)} over, on card debt</span>}
                </div>
              );
            })}
          </Card>
          {view.cards.length > 0 && (
            <Card className="tw:overflow-hidden tw:text-sm">
              {header("Cards", "Allocated", "Balance")}
              {view.cards.map((c) => (
                <div key={c.accountId} className={COLS}>
                  <span className={NAME}>
                    <span className="tw:block tw:truncate" title={c.name}>{c.name}</span>
                    {c.debt > 0 && <span className="tw:block tw:text-xs tw:text-muted-foreground">{money(c.debt)} debt</span>}
                  </span>
                  {field(c.name, { accountId: c.accountId }, c.allocated)}
                  <span className={NUM}>{money(c.balance)}</span>
                  <span className={cn(NUM, "tw:font-bold", c.available < 0 && "tw:text-destructive")}>{money(c.available)}</span>
                </div>
              ))}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
