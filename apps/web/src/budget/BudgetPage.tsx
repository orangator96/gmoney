/**
 * The Budget screen (docs/specs/2026-12-24-envelopes, "Screens"): To distribute and card debt, what needs covering, the
 * category tree and the cards for a period, and the details of one of them. Every number is the server's (`GET
 * /budget`); every change is a command.
 */
import { useCallback, useEffect, useState } from "react";
import { useCanEdit } from "../access.ts";
import { api, money, type BudgetView, type Category } from "../api.ts";
import { DateField } from "../DateField.tsx";
import { localToday, parseDay, showDate } from "../dates.ts";
import { PHONE, PINNABLE, useMedia } from "../layout.ts";
import { LINK, waitingText } from "../reports/common.tsx";
import type { ReportList } from "../reports/ReportTable.tsx";
import { linkProps, type Navigate } from "../route.ts";
import { Button } from "../ui/button.tsx";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { BudgetList, type Selected } from "./BudgetList.tsx";
import { Details } from "./Details.tsx";
import { AddCategoryDialog, MoveDialog, SettingsDialog } from "./dialogs.tsx";
import { overNote, type Run } from "./parts.tsx";
import { PeriodPicker } from "./ShowBy.tsx";
import { useBudgetSettings } from "./useBudgetSettings.ts";
import { planTotal } from "./plan.ts";
import { useDistribute } from "./useDistribute.ts";
import { period, type ShowBy } from "./windows.ts";

export function BudgetPage(p: { seq: number; run: Run; navigate: Navigate; openList: (list: ReportList) => void; categories: Category[] }) {
  const { settings, change } = useBudgetSettings();
  const [view, setView] = useState<BudgetView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [back, setBack] = useState(0);
  const [selected, setSelected] = useState<(Selected & { cover?: boolean; at: number }) | null>(null);
  const [dialog, setDialog] = useState<"move" | "add" | "settings" | null>(null);
  const canEdit = useCanEdit();
  const docked = useMedia(PINNABLE);
  const phone = useMedia(PHONE);
  const distribute = useDistribute(view, p.run);
  /** "Make it last until" as typed; null shows the suggestion's own day. */
  const [untilText, setUntilText] = useState<string | null>(null);
  const today = localToday();
  const showBy = settings?.showBy;
  const { from, to } = showBy ? period(showBy, today, back) : { from: "", to: "" };
  const load = useCallback(() => {
    if (!from) return () => {};
    let stale = false;
    api.budget(today, from, to).then(
      (v) => {
        if (stale) return;
        setView(v);
        setFailed(null);
      },
      (e: Error) => void (stale || setFailed(e.message)),
    );
    return () => {
      stale = true;
    };
  }, [today, from, to]);
  useEffect(() => load(), [load, p.seq]);

  if (failed) {
    return (
      <div role="alert" className="tw:flex tw:flex-wrap tw:items-center tw:gap-3 tw:text-destructive">
        Couldn't load the budget. {failed}
        <Button variant="ghost" size="control" onClick={() => void load()}>Try again</Button>
      </div>
    );
  }
  if (!view || !settings) return <div className="tw:text-muted-foreground">Loading…</div>;

  const budgeting = view.budgeting || started;
  const starting = started && !view.budgeting;
  // The amounts on screen are the last answer's, which can still be another period's: nothing is changed until it is
  // the one picked, and then only in the current one.
  const shown = view.from === from && view.to === to;
  const editable = canEdit && back === 0 && shown;
  const plan = editable && budgeting ? distribute.plan : null;
  const listed = plan ? distribute.shown! : view;
  const planned = plan ? planTotal(listed, plan.add) : 0;
  const td = view.toDistribute.amount - planned;
  const came = view.toDistribute.came;
  const clearPlan = () => {
    distribute.clear();
    setUntilText(null);
  };
  const planButtons = (
    <>
      <Button variant="ghost" size="control" onClick={clearPlan}>Clear</Button>
      <Button variant="primary" size="control" disabled={!distribute.canSave} onClick={() => void distribute.save().then(() => setUntilText(null))}>Distribute {money(planned)}</Button>
    </>
  );
  const toggled = new Set(settings.toggled);
  const toggle = (id: string) => change({ toggled: toggled.has(id) ? settings.toggled.filter((x) => x !== id) : [...settings.toggled, id] });
  const open = (s: Selected, cover?: boolean) => setSelected({ ...s, cover, at: (selected?.at ?? 0) + 1 });
  /** A group that is below zero or went over did so on its own line. */
  const openFor = (categoryId: string) => open({ kind: "category", id: categoryId, other: view.lines.some((l) => l.categoryId === categoryId && l.kind === "group") }, true);
  type Notice = BudgetView["wentOver"][number];
  type Days = Record<string, number>;
  /** What was covered or OK'd of this month's overages, by card and the day they happened. */
  const answered = (w: Notice): Record<string, Days> => {
    const seen = settings.seen[w.categoryId];
    return seen?.month === w.date.slice(0, 7) ? seen.cards : {};
  };
  const answer = (w: Notice, cards: Record<string, Days>) =>
    change({ seen: { ...settings.seen, [w.categoryId]: { month: w.date.slice(0, 7), cards: { ...answered(w), ...cards } } } });
  const whole = (days: { date: string; amount: number }[]) => Object.fromEntries(days.map((d) => [d.date, d.amount]));
  const unanswered = (days: { date: string; amount: number }[], seen: Days = {}) => days.map((d) => ({ date: d.date, amount: Math.max(d.amount - (seen[d.date] ?? 0), 0) }));
  const ok = (w: Notice) => answer(w, Object.fromEntries(view.wentOver.find((v) => v.categoryId === w.categoryId)!.cards.map((c) => [c.accountId, whole(c.days)])));
  /** A part covered answers the oldest days first. */
  const covered = (w: Notice, accountId: string, cents: number) => {
    const card = view.wentOver.find((v) => v.categoryId === w.categoryId)?.cards.find((c) => c.accountId === accountId);
    if (!card) return;
    const seen: Days = { ...answered(w)[accountId] };
    let left = cents;
    for (const d of unanswered(card.days, seen)) {
      const take = Math.min(d.amount, left);
      if (take) seen[d.date] = (seen[d.date] ?? 0) + take;
      left -= take;
    }
    answer(w, { [accountId]: seen });
  };
  // What is left to answer: nothing covered or OK'd before is asked for again.
  const notices = view.wentOver.flatMap((w) => {
    const seen = answered(w);
    const cards = w.cards.map((c) => ({ ...c, amount: unanswered(c.days, seen[c.accountId]).reduce((n, d) => n + d.amount, 0) })).filter((c) => c.amount > 0);
    return cards.length ? [{ ...w, cards, amount: cards.reduce((n, c) => n + c.amount, 0) }] : [];
  });
  const figure = (label: string, cents: number, bad: boolean) => (
    <div>
      <div className="tw:text-sm tw:text-muted-foreground">{label}</div>
      <div className={cn("tw:font-display tw:text-[28px] tw:font-extrabold tw:tabular-nums", bad && "tw:text-destructive")}>{money(cents)}</div>
    </div>
  );
  const held = view.toDistribute.onTheWay;
  const details = selected && budgeting && (
    <Details
      key={`${selected.kind}:${selected.id}:${selected.at}`}
      selected={selected}
      cover={selected.cover}
      view={view}
      notices={notices}
      onCovered={covered}
      seq={p.seq}
      run={p.run}
      categories={p.categories}
      editable={editable}
      openList={p.openList}
      onClose={() => setSelected(null)}
    />
  );

  return (
    <div className="tw:flex tw:max-w-[1160px] tw:flex-col tw:gap-4">
      {budgeting && view.negative.length > 0 && (
        <div role="alert" className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:bg-destructive tw:p-3 tw:font-bold tw:text-primary-foreground">
          {view.negative.map((n) => (
            <div key={n.categoryId ?? n.accountId} className="tw:flex tw:items-center tw:justify-between tw:gap-3">
              <span>⚠ {n.name} {money(-Math.abs(n.amount))}</span>
              {canEdit && (
                <Button
                  variant="outline"
                  size="inline"
                  aria-label={`Cover ${n.name}`}
                  onClick={() => {
                    setBack(0);
                    if (n.categoryId) openFor(n.categoryId);
                    else open({ kind: "card", id: n.accountId! }, true);
                  }}
                >
                  Cover
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {budgeting &&
        notices.map((w) => (
          <div key={w.categoryId} className="tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:p-3 tw:text-sm">
            <span>{w.name} went {overNote(w.amount, w.cards.map((c) => c.accountId), view.cards)}</span>
            <span className="tw:flex tw:gap-2">
              {canEdit && (
                <Button
                  variant="outline"
                  size="inline"
                  aria-label={`Cover ${w.name}`}
                  onClick={() => {
                    setBack(0);
                    openFor(w.categoryId);
                  }}
                >
                  Cover
                </Button>
              )}
              <Button variant="ghost" size="inline" aria-label={`OK, ${w.name}`} onClick={() => ok(w)}>OK</Button>
            </span>
          </div>
        ))}
      <div className="tw:flex tw:items-center tw:gap-2">
        <h1 className="tw:m-0 tw:flex-1 tw:max-sm:hidden tw:font-display tw:text-[28px] tw:font-extrabold">Budget</h1>
        {view.budgeting && canEdit && (
          <Button variant="icon" size="icon" className="tw:ml-auto" aria-label="Budget settings" title="Budget settings" onClick={() => setDialog("settings")}>⚙</Button>
        )}
      </div>
      <div className="tw:flex tw:items-start tw:gap-4">
        <div className="tw:flex tw:min-w-0 tw:max-w-[820px] tw:flex-1 tw:flex-col tw:gap-4">
          <Card className="tw:flex-row tw:flex-wrap tw:items-center tw:gap-6 tw:p-4">
            {figure(budgeting ? "To distribute" : "Available", td, td < 0)}
            {figure("Card debt", view.cardDebt, false)}
            {plan && (
              <dl className="tw:m-0 tw:grid tw:grid-cols-[auto_auto] tw:gap-x-4 tw:text-sm tw:tabular-nums">
                {came && (
                  <>
                    <dt className="tw:text-muted-foreground">{came.count === 1 ? `${came.payee ?? "Money in"} on ${showDate(came.date)}` : `${came.count} deposits, last on ${showDate(came.date)}`}</dt>
                    <dd className="tw:m-0 tw:text-right">{money(came.amount)}</dd>
                    <dt className="tw:text-muted-foreground">Already there</dt>
                    <dd className="tw:m-0 tw:text-right">{money(view.toDistribute.amount - came.amount)}</dd>
                  </>
                )}
                <dt className="tw:text-muted-foreground">Allocated below</dt>
                <dd className="tw:m-0 tw:text-right">{money(-planned)}</dd>
              </dl>
            )}
            {plan && !phone && <span className="tw:ml-auto tw:flex tw:gap-2">{planButtons}</span>}
            {!plan && budgeting && editable && (
              <span className="tw:ml-auto tw:flex tw:gap-2">
                <Button variant="outline" size="control" onClick={() => setDialog("move")}>Move money</Button>
                <Button variant={came && td > 0 ? "primary" : "outline"} size="control" onClick={() => void distribute.suggest()}>Distribute</Button>
              </span>
            )}
            {distribute.error && <div role="alert" className="tw:w-full tw:text-sm tw:text-destructive">{distribute.error}</div>}
            {budgeting && view.toDistribute.filled && (
              <div className="tw:w-full tw:text-sm tw:text-muted-foreground">
                {view.toDistribute.filled.name ?? `${view.toDistribute.filled.count} categories`} got {money(view.toDistribute.filled.amount)} automatically on {showDate(view.toDistribute.filled.date)}
              </div>
            )}
            {budgeting && held.length > 0 && (
              <div className="tw:w-full tw:text-sm tw:text-muted-foreground">
                {held.map((h) => {
                  const toName = view.cards.find((c) => c.accountId === h.toAccountId)?.name;
                  return <div key={h.transactionId}>On the way {toName ? `to ${toName}` : `from ${h.account}`} {money(Math.abs(h.amount))}</div>;
                })}
              </div>
            )}
          </Card>
          {budgeting && view.unapproved.count > 0 && (
            <div>
              <button type="button" className={cn(LINK, "tw:text-sm")} title={money(view.unapproved.amount)} onClick={() => p.openList({ from: view.unapproved.from, to: view.to, accountIds: [], counted: "unapproved" })}>
                {waitingText(view.unapproved)}
              </button>
            </div>
          )}
          {budgeting && td < 0 && <div className="tw:text-destructive">You're over-allocated</div>}
          {!budgeting ? (
            <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-4">
              {canEdit && <Button variant="primary" size="control" onClick={() => setStarted(true)}>Start budgeting</Button>}
              <a {...linkProps({ kind: "report", settings: {} }, () => p.navigate({ kind: "report", settings: {} }))}>In and out</a>
            </div>
          ) : (
            <>
              <div className="tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-2">
                <PeriodPicker
                  showBy={settings.showBy}
                  today={today}
                  back={back}
                  onBack={(n) => {
                    clearPlan();
                    setBack(n);
                  }}
                  onShowBy={(showBy: ShowBy) => {
                    setBack(0);
                    change({ showBy });
                  }}
                />
                {plan && (
                  <label className="tw:ml-auto tw:flex tw:items-center tw:gap-2 tw:text-sm">
                    Make it last until
                    <DateField
                      aria-label="Make it last until"
                      className="tw:w-36"
                      value={untilText ?? showDate(plan.suggestion.until)}
                      onText={(text) => {
                        setUntilText(text);
                        const day = text.length === 10 ? parseDay(text) : null;
                        if (day && day > today && day !== plan.suggestion.until) void distribute.suggest(day);
                      }}
                      onBlur={() => setUntilText(null)}
                    />
                  </label>
                )}
                {editable && <Button variant="outline" size="control" onClick={() => setDialog("add")}>+ Add</Button>}
              </div>
              <BudgetList
                view={listed}
                run={p.run}
                from={view.from}
                title="Category"
                editable={editable}
                asOf={back > 0 && shown ? view.to : undefined}
                starting={starting}
                plan={plan ? { add: plan.add, items: plan.items, until: plan.suggestion.until, set: distribute.set } : undefined}
                toggled={toggled}
                toggle={toggle}
                selected={selected}
                select={(s) => open(s)}
              />
              {plan && phone && <div className="tw:sticky tw:bottom-0 tw:flex tw:justify-end tw:gap-2 tw:border-t tw:border-border tw:bg-background tw:p-3">{planButtons}</div>}
            </>
          )}
        </div>
        {details && docked && (
          <Card role="complementary" aria-label="Details" className="tw:sticky tw:top-4 tw:max-h-[calc(100dvh-32px)] tw:w-[320px] tw:flex-none tw:gap-3 tw:overflow-y-auto tw:p-4 tw:text-sm">
            {details}
          </Card>
        )}
      </div>
      {details && !docked && (
        <Modal label="Details" className="side-panel" onClose={() => setSelected(null)}>
          <div className="side-panel-box tw:flex tw:flex-col tw:gap-3 tw:p-4 tw:text-sm">{details}</div>
        </Modal>
      )}
      {dialog === "move" && editable && <MoveDialog view={view} run={p.run} onClose={() => setDialog(null)} />}
      {dialog === "add" && <AddCategoryDialog categories={p.categories} run={p.run} onClose={() => setDialog(null)} />}
      {dialog === "settings" && (
        <SettingsDialog
          run={p.run}
          onClose={() => setDialog(null)}
          onStopped={() => {
            setStarted(false);
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}
