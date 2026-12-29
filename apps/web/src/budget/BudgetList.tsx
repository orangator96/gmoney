/** The budget's list: the category tree in its own order, then the cards. */
import type { KeyboardEvent } from "react";
import { money, parseMoney, type BudgetLine, type BudgetView } from "../api.ts";
import { localToday, showDate } from "../dates.ts";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { goalSummary } from "./goals.ts";
import type { Plan } from "./useDistribute.ts";
import { availableTone, Bar, INPUT, lineBar, lineName, AHEAD_NOTE, overNote, type Run } from "./parts.tsx";

/** `other`: a group's own line, which shares the group's category. */
export type Selected = { kind: "category"; id: string; other?: boolean } | { kind: "card"; id: string };

/** More cards than this fold into one line with their totals. */
const MANY_CARDS = 5;

/** On a phone a row is its name over its three amounts; from 640px it is one line, with a bar from 768px. */
const COLS =
  "tw:grid tw:grid-cols-3 tw:sm:grid-cols-[minmax(0,1fr)_6.5rem_6rem_7.5rem] tw:md:grid-cols-[minmax(0,1fr)_5rem_6.5rem_6rem_7.5rem] tw:items-center tw:gap-2 tw:px-3 tw:py-1.5 tw:border-t tw:border-border";
const NAME = "tw:col-span-3 tw:sm:col-span-1 tw:min-w-0";
const BAR = "tw:hidden tw:md:block";
const NUM = "tw:text-right tw:tabular-nums tw:truncate";
const PLAIN = "tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:text-foreground";
const plain = (cents: number) => (cents / 100).toFixed(2);

export function BudgetList(p: {
  view: BudgetView;
  run: Run;
  /** The period's first day, which typed amounts count from. */
  from: string;
  title: string;
  /** Earlier periods and people who only view see amounts, not fields. */
  editable: boolean;
  /** An earlier period's last day, which its Available is for. */
  asOf?: string;
  /** Nobody budgets yet: empty fields, with each category's usual month. */
  starting: boolean;
  /** While distributing: amounts are changed here and nothing is saved. */
  plan?: { add: Plan["add"]; items: Plan["items"]; until: string; set: (key: string, cents: number) => void };
  toggled: ReadonlySet<string>;
  toggle: (id: string) => void;
  selected: Selected | null;
  select: (s: Selected) => void;
}) {
  const { view, plan } = p;
  const added = (key: string) => plan?.add[key] ?? 0;
  /** What is being added to a line: its own, or all the envelopes under a group. */
  const lineAdd = (line: BudgetLine) => {
    if (line.kind === "envelope") return added(`c:${line.categoryId}`);
    if (line.kind !== "group") return 0;
    const at = view.lines.indexOf(line);
    let sum = 0;
    for (const l of view.lines.slice(at + 1)) {
      if (l.depth <= line.depth) break;
      if (l.kind === "envelope") sum += added(`c:${l.categoryId}`);
    }
    return sum;
  };
  const reason = (line: BudgetLine) => {
    const item = plan?.items[`c:${line.categoryId}`];
    if (!item) return "";
    if (item.reason === "negative") return "to cover";
    if (item.reason === "everyday") return `lasts until ${showDate(plan!.until)}`;
    if (item.reason === "bill") return item.due ? `due ${showDate(item.due)}` : "";
    return line.goal ? goalSummary(line.goal) : "";
  };
  const allocate = (to: Record<string, string>, was: number) => async (input: HTMLInputElement) => {
    const typed = input.value.trim() === "" ? 0 : parseMoney(input.value);
    const reset = () => (input.value = p.starting && was === 0 ? "" : plain(was));
    if (typed === null || typed === was) return void reset();
    const done = await p.run({ type: "setAllocated", to, windowFrom: p.from, allocated: typed, date: localToday(), lastMoveId: view.lastMoveId });
    if (done === undefined) reset();
  };
  const field = (name: string, to: Record<string, string>, stored: number, value = stored) =>
    !p.editable ? (
      <span className={NUM}>{money(value)}</span>
    ) : (
      <input
        key={value}
        aria-label={`Allocated to ${name}`}
        inputMode="decimal"
        defaultValue={p.starting && value === 0 ? "" : plain(value)}
        className={INPUT}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          if (!plan) return void allocate(to, value)(e.currentTarget);
          const typed = e.currentTarget.value.trim() === "" ? 0 : parseMoney(e.currentTarget.value);
          // Distributing only adds: less than it has stays as it is.
          const next = typed === null ? value : Math.max(typed, stored);
          e.currentTarget.value = plain(next);
          plan.set("accountId" in to ? `a:${to.accountId}` : `c:${to.categoryId}`, next - stored);
        }}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Escape") e.currentTarget.value = p.starting && value === 0 ? "" : plain(value);
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
        }}
      />
    );
  const header = (first: string, second: string, third: string) => (
    <div className={cn(COLS, "tw:border-t-0 tw:text-xs tw:font-semibold tw:text-muted-foreground")}>
      <span className={NAME}>{first}</span>
      <span className={BAR} />
      <span className="tw:text-right">{second}</span>
      <span className="tw:text-right">{third}</span>
      <span className="tw:text-right">Available{p.asOf ? ` ${showDate(p.asOf)}` : ""}</span>
    </div>
  );
  const arrow = (id: string, name: string, open: boolean) => (
    <button type="button" aria-expanded={open} aria-label={`Show what is under ${name}`} className={cn(PLAIN, "tw:w-4 tw:flex-none")} onClick={() => p.toggle(id)}>
      {open ? "▾" : "▸"}
    </button>
  );
  const chosen = (kind: Selected["kind"], id: string, other = false) =>
    p.selected?.kind === kind && p.selected.id === id && (p.selected.kind === "card" || !!p.selected.other === other) && "tw:bg-sidebar-accent";

  /** A group is open until it's closed; what is under an envelope is closed until it's opened. */
  const rows: { line: BudgetLine; open: boolean | null }[] = [];
  let envelope: string | null = null;
  /** The depth of the closed group whose rows are being left out. */
  let closed: number | null = null;
  /** What is filed on a parent itself has a line of its own under it. */
  const own = (line: BudgetLine): BudgetLine => ({ ...line, kind: "part", other: true, depth: line.depth + 1, spent: line.ownSpent, available: null, allocated: null, onDebt: 0, days: null, goal: null, usual: null, ahead: null, ownSpent: 0 });
  view.lines.forEach((line, i) => {
    if (closed !== null && line.depth > closed) return;
    closed = null;
    if (line.kind === "part") {
      if (envelope && p.toggled.has(envelope)) {
        rows.push({ line, open: null });
        if (line.ownSpent) rows.push({ line: own(line), open: null });
      }
      return;
    }
    envelope = line.kind === "envelope" ? line.categoryId : null;
    const next = view.lines[i + 1];
    if (line.kind === "group") {
      // Distributing shows every envelope, so nothing is saved that can't be seen.
      const open = !!plan || !p.toggled.has(line.categoryId);
      if (!open) closed = line.depth;
      rows.push({ line, open });
    } else {
      const open = next?.kind === "part" ? p.toggled.has(line.categoryId) : null;
      rows.push({ line, open });
      if (open && line.ownSpent) rows.push({ line: own(line), open: null });
    }
  });

  /** The flagged "other" lines a line answers for: itself, or all those hidden in a closed group. */
  const flagged = (line: BudgetLine, open: boolean | null) => {
    if (line.kind !== "group") return line.aboveEnvelopes.length ? [line] : [];
    if (open) return [];
    const at = view.lines.indexOf(line);
    const end = view.lines.findIndex((l, i) => i > at && l.depth <= line.depth);
    return view.lines.slice(at + 1, end < 0 ? view.lines.length : end).filter((l) => l.aboveEnvelopes.length);
  };

  const firstCards = [...view.cards].sort((a, b) => Number(b.debt > 0 || b.available < 0) - Number(a.debt > 0 || a.available < 0));
  const many = view.cards.length > MANY_CARDS;
  const cardsOpen = !many || p.toggled.has("cards") || view.cards.some((c) => added(`a:${c.accountId}`) > 0);
  const debt = view.cards.reduce((n, c) => n + c.debt, 0);
  const sum = (key: "allocated" | "balance" | "available") => view.cards.reduce((n, c) => n + c[key] + (key === "balance" ? 0 : added(`a:${c.accountId}`)), 0);

  return (
    <>
      <Card className="tw:gap-0 tw:overflow-hidden tw:px-0 tw:py-0 tw:text-sm">
        {header(p.title, "Allocated", "Spent")}
        {rows.map(({ line, open }) => {
          const name = lineName(line);
          const group = line.kind === "group";
          const part = line.kind === "part";
          const saving = line.goal?.goal.kind === "by_date" && (line.available ?? 0) >= 0 ? line.goal.goal.amount : null;
          const sub = line.goal ? goalSummary(line.goal) : p.starting && line.kind === "envelope" && line.usual ? `Usually ${money(line.usual)} a month` : line.days !== null ? `About ${line.days} ${line.days === 1 ? "day" : "days"}` : "";
          const flags = part ? [] : flagged(line, open);
          const outside = flags.reduce((n, l) => n + l.aboveEnvelopes.length, 0);
          // A closed group that is flagged opens the flagged line's details, which list the rows.
          const target = group && flags.length ? flags[0]! : line;
          const add = lineAdd(line);
          const available = line.available === null ? null : line.available + add;
          const allocated = line.allocated === null ? null : line.allocated + add;
          const select = () => p.select(part ? { kind: "category", id: parentEnvelope(view.lines, line.categoryId) ?? line.categoryId } : { kind: "category", id: target.categoryId, other: target.other });
          return (
            <div key={`${line.kind}:${line.categoryId}:${line.other}`} className={cn(COLS, group && "tw:bg-muted tw:font-bold", line.kind !== "part" && chosen("category", line.categoryId, line.other))}>
              <span className={cn(NAME, "tw:flex tw:items-start tw:gap-1")} style={{ paddingLeft: `${(line.depth - 1) * 0.75}rem` }}>
                {open === null ? <span className="tw:w-4 tw:flex-none" /> : arrow(line.categoryId, name, open)}
                <span className="tw:min-w-0">
                  <button type="button" className={cn(PLAIN, "tw:block tw:max-w-full tw:truncate", group && "tw:font-bold", part && "tw:text-muted-foreground")} title={name} onClick={select}>
                    {name}
                  </button>
                  {line.kind === "envelope" && add > 0 ? (
                    <span className="tw:block tw:text-xs tw:font-normal tw:text-muted-foreground">
                      <span className="tw:font-semibold tw:text-foreground">+{money(add)}</span>
                      {reason(line) && ` · ${reason(line)}`}
                    </span>
                  ) : outside > 0 ? (
                    <span className="tw:block tw:text-xs tw:font-semibold tw:text-warning"><span aria-hidden="true">⚠ </span>{outside} not in an envelope</span>
                  ) : (
                    sub && <span className="tw:block tw:text-xs tw:font-normal tw:text-muted-foreground">{sub}</span>
                  )}
                </span>
              </span>
              <span className={BAR}>{line.kind === "envelope" && (saving !== null ? <Bar value={line.available ?? 0} of={saving} tone="card" /> : line.inUse && <Bar {...lineBar(line)} />)}</span>
              {line.kind === "envelope" && line.allocated !== null ? field(name, { categoryId: line.categoryId }, line.allocated, allocated!) : <span className={NUM}>{group && allocated !== null ? money(allocated) : ""}</span>}
              <span className={cn(NUM, part && "tw:text-muted-foreground")}>{money(line.spent)}</span>
              <span className={cn(NUM, "tw:font-bold", availableTone({ available, inUse: line.inUse || add > 0 }))}>{available === null ? "" : money(available)}</span>
              {!part && line.onDebt > 0 && (
                <span className="tw:col-span-full tw:text-right tw:text-xs tw:font-normal tw:text-muted-foreground">
                  {group ? `${money(line.onDebt)} over` : overNote(line.onDebt, line.debtCards, view.cards)}
                </span>
              )}
              {/* Money being typed or distributed may cover it, so it goes by what the row shows. */}
              {line.ahead && (available ?? 0) >= 0 && <span className="tw:col-span-full tw:text-right tw:text-xs tw:font-normal tw:text-warning">{AHEAD_NOTE}</span>}
            </div>
          );
        })}
      </Card>
      {view.cards.length > 0 && (
        <Card className="tw:gap-0 tw:overflow-hidden tw:px-0 tw:py-0 tw:text-sm">
          {header("Cards", "Allocated", "Balance")}
          {many && (
            <div className={cn(COLS, "tw:bg-muted tw:font-bold")}>
              <span className={cn(NAME, "tw:flex tw:items-center tw:gap-1")}>
                {arrow("cards", "Cards", cardsOpen)}
                <span className="tw:min-w-0">
                  <span className="tw:block">{view.cards.length} cards</span>
                  {debt > 0 && <span className="tw:block tw:text-xs tw:font-normal tw:text-muted-foreground">{money(debt)} debt</span>}
                </span>
              </span>
              <span className={BAR} />
              <span className={NUM}>{money(sum("allocated"))}</span>
              <span className={NUM}>{money(sum("balance"))}</span>
              <span className={NUM}>{money(sum("available"))}</span>
            </div>
          )}
          {cardsOpen &&
            firstCards.map((c) => (
              <div key={c.accountId} className={cn(COLS, chosen("card", c.accountId))}>
                <span className={NAME}>
                  <button type="button" className={cn(PLAIN, "tw:block tw:max-w-full tw:truncate")} title={c.name} onClick={() => p.select({ kind: "card", id: c.accountId })}>
                    {c.name}
                  </button>
                  {added(`a:${c.accountId}`) > 0 && <span className="tw:block tw:text-xs tw:text-muted-foreground">+{money(added(`a:${c.accountId}`))} · to cover</span>}
                  {c.debt > 0 && <span className="tw:block tw:text-xs tw:text-muted-foreground">{money(c.debt)} debt</span>}
                </span>
                <span className={BAR}>
                  <Bar value={c.available} of={c.balance} tone={c.available < 0 ? "negative" : "card"} />
                </span>
                {field(c.name, { accountId: c.accountId }, c.allocated, c.allocated + added(`a:${c.accountId}`))}
                <span className={NUM}>{money(c.balance)}</span>
                <span className={cn(NUM, "tw:font-bold", c.available + added(`a:${c.accountId}`) < 0 && "tw:text-destructive")}>{money(c.available + added(`a:${c.accountId}`))}</span>
              </div>
            ))}
        </Card>
      )}
    </>
  );
}

/** The envelope a part sits under. */
function parentEnvelope(lines: BudgetLine[], part: string): string | null {
  for (let i = lines.findIndex((l) => l.categoryId === part && l.kind === "part") - 1; i >= 0; i--) if (lines[i]!.kind === "envelope") return lines[i]!.categoryId;
  return null;
}
