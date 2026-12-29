/** One envelope, group or card: what it has and why, and the ways to change it. */
import { useEffect, useState, type ReactNode } from "react";
import { api, money, type BudgetView, type CardActivity, type CardDetail, type Category, type EnvelopeDetail } from "../api.ts";
import { localToday, showDate } from "../dates.ts";
import type { ReportList } from "../reports/ReportTable.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { LINK } from "../reports/common.tsx";
import { AboveRows } from "./AboveRows.tsx";
import { GoalForm } from "./GoalForm.tsx";
import { ends, MoveForm } from "./MoveForm.tsx";
import type { Selected } from "./BudgetList.tsx";
import { availableTone, Bar, lineName, aheadDetail, overNote, type Run } from "./parts.tsx";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface DetailsProps {
  selected: Selected;
  /** Opened by a Cover button: its form shows at once. */
  cover?: boolean;
  view: BudgetView;
  /** Overages on cards this person hasn't answered. */
  notices: BudgetView["wentOver"];
  onCovered: (notice: BudgetView["wentOver"][number], accountId: string, cents: number) => void;
  seq: number;
  run: Run;
  categories: Category[];
  /** Earlier periods and people who only view can't change anything. */
  editable: boolean;
  openList: (list: ReportList) => void;
  onClose: () => void;
}

const Line = ({ label, value, strong, indent, tone }: { label: string; value: string; strong?: boolean; indent?: boolean; tone?: string }) => (
  <div className={cn("tw:flex tw:justify-between tw:gap-3", strong && "tw:font-bold", indent && "tw:pl-3 tw:text-muted-foreground")}>
    <span>{label}</span>
    <span className={cn("tw:tabular-nums", tone)}>{value}</span>
  </div>
);

const Row = ({ date, what, amount, tone }: { date: string; what: string; amount: string; tone?: string }) => (
  <div className="tw:flex tw:gap-2 tw:border-t tw:border-border tw:py-1.5">
    <span className="tw:flex-none tw:text-muted-foreground tw:tabular-nums">{showDate(date)}</span>
    <span className="tw:min-w-0 tw:flex-1 tw:truncate" title={what}>{what}</span>
    <span className={cn("tw:flex-none tw:tabular-nums", tone)}>{amount}</span>
  </div>
);

function Head({ title, big, tone, onClose, children }: { title: string; big: string; tone?: string; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="tw:flex tw:items-start tw:gap-2">
      <div className="tw:min-w-0 tw:flex-1">
        <div className="tw:truncate tw:text-muted-foreground" title={title}>{title}</div>
        <div className={cn("tw:text-xl tw:font-bold tw:tabular-nums", tone)}>{big}</div>
        {children}
      </div>
      <Button variant="icon" size="icon" aria-label="Close" title="Close" onClick={onClose}>✕</Button>
    </div>
  );
}

/** What the server says about one envelope or card, asked again after every change. */
function useDetail<T>(ask: () => Promise<T>, seq: number, key: string) {
  const [state, setState] = useState<{ key: string; value?: T; failed?: string } | null>(null);
  useEffect(() => {
    let stale = false;
    ask().then(
      (value) => void (stale || setState({ key, value })),
      (e: Error) => void (stale || setState({ key, failed: e.message })),
    );
    return () => {
      stale = true;
    };
    // `key` says what `ask` asks for.
  }, [seq, key]);
  return state?.key === key ? state : null;
}

export function Details(p: DetailsProps) {
  return p.selected.kind === "card" ? <CardDetails {...p} /> : <CategoryDetails {...p} />;
}

function CategoryDetails(p: DetailsProps) {
  const { view } = p;
  const id = p.selected.id;
  const [form, setForm] = useState<"move" | "cover" | null>(p.cover ? "cover" : null);
  /** Asked before going back to one envelope, which drops the goals under it. */
  const [losing, setLosing] = useState(false);
  const other = p.selected.kind === "category" && !!p.selected.other;
  const group = other ? undefined : view.lines.find((l) => l.categoryId === id && l.kind === "group");
  const envelope = group ? undefined : view.lines.find((l) => l.categoryId === id && l.kind === "envelope" && l.other === other);
  const line = group ?? envelope;
  const category = p.categories.find((c) => c.id === id);
  const today = localToday();
  const detail = useDetail<EnvelopeDetail | null>(() => (envelope ? api.budgetCategory(id, today, view.from, view.to) : Promise.resolve(null)), p.seq, `${id} ${view.from} ${view.to} ${!!envelope}`);
  if (!line) return <Head title="" big="Gone" onClose={p.onClose} />;

  const title = category ? category.path.join(" › ") + (line.other ? ", other" : "") : lineName(line);
  const hasKids = p.categories.some((c) => c.parent_id === id && c.visible && c.role !== "ready_to_assign");
  const split = !!group || line.other;
  const level = view.lines.find((l) => l.categoryId === id && l.kind !== "part" && !l.other) ?? line;
  const available = line.available ?? 0;
  const negative = line.kind === "envelope" && line.inUse && available < 0;
  const over = line.kind === "envelope" ? p.notices.find((w) => w.categoryId === id) : undefined;
  const overOn = (key: string) => over?.cards.find((c) => `a:${c.accountId}` === key)?.amount ?? 0;
  const d = detail?.value;
  const flagged = !!envelope && envelope.aboveEnvelopes.length > 0;
  /** The envelope with the most available, one bought from often before any other. */
  const source = [...view.lines]
    .filter((l) => l.kind === "envelope" && l.categoryId !== id && (l.available ?? 0) > 0)
    .sort((a, b) => Number(b.everyday) - Number(a.everyday) || b.available! - a.available!)[0];

  const toOne = () => p.run({ type: "setEnvelopeLevel", categoryId: id, split: false, version: level.version });
  const goalsUnder: string[] = [];
  const under: typeof view.lines = [];
  const top = view.lines.find((l) => l.categoryId === id && l.kind === "group");
  if (top) {
    for (const l of view.lines.slice(view.lines.indexOf(top) + 1)) {
      if (l.depth <= top.depth) break;
      if (group && l.depth === group.depth + 1 && l.kind !== "part") under.push(l);
      // The group's own "other" line keeps its goal.
      if (l.goal && l.categoryId !== id) goalsUnder.push(lineName(l));
    }
  }
  const list = () => {
    const ids = [id];
    for (let i = 0; i < ids.length; i++) ids.push(...p.categories.filter((c) => c.parent_id === ids[i]).map((c) => c.id));
    p.openList({ from: view.from, to: view.to, accountIds: [], categoryIds: line.other ? [id] : ids, counted: "all", exactCategory: line.other });
  };

  // A goal by a date shows how much of it is saved.
  const saving = envelope?.goal?.goal.kind === "by_date" && available >= 0 ? envelope.goal.goal.amount : null;

  return (
    <>
      <Head title={title} big={saving !== null ? `${money(available)} of ${money(saving)}` : `${money(available)} available`} tone={availableTone(line)} onClose={p.onClose}>
        {flagged && <div className="tw:font-semibold tw:text-warning"><span aria-hidden="true">⚠ </span>Not in an envelope</div>}
        {line.onDebt > 0 && <div className="tw:text-muted-foreground">{overNote(line.onDebt, line.debtCards, view.cards)}</div>}
        {line.ahead && <div className="tw:text-warning">{aheadDetail(line.ahead)}</div>}
      </Head>
      {saving !== null && <Bar value={available} of={saving} tone="card" />}
      {p.editable && hasKids && (
        <div className="tw:flex tw:gap-1" role="group" aria-label="Envelope level">
          {[false, true].map((bySub) => (
            <Button
              key={String(bySub)}
              variant={split === bySub ? "primary" : "outline"}
              size="control"
              aria-pressed={split === bySub}
              onClick={() => {
                if (split === bySub) return;
                if (bySub) void p.run({ type: "setEnvelopeLevel", categoryId: id, split: true, version: level.version });
                else if (goalsUnder.length) setLosing(true);
                else void toOne();
              }}
            >
              {bySub ? "By subcategory" : "One envelope"}
            </Button>
          ))}
        </div>
      )}
      {losing && goalsUnder.length > 0 && (
        <div className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:p-3">
          <span>This removes the goals on {goalsUnder.join(", ")}.</span>
          <div className="tw:flex tw:justify-end tw:gap-2">
            <Button variant="ghost" size="control" onClick={() => setLosing(false)}>Cancel</Button>
            <Button variant="primary" size="control" onClick={() => void toOne()}>Remove them</Button>
          </div>
        </div>
      )}
      {flagged ? (
        d && <AboveRows view={view} run={p.run} categories={p.categories} line={envelope} rows={d.above} editable={p.editable} onDone={p.onClose} />
      ) : form && p.editable && (form === "move" || negative || over) ? (
        <div className="tw:rounded-lg tw:border tw:border-border tw:p-3">
          {form === "cover" && negative && (
            <MoveForm view={view} run={p.run} from="td" to={`c:${id}`} amount={-available} short={-available} verb="Cover" choose={{ from: (e) => e.key !== `c:${id}` && (e.key === "td" || e.has > 0) }} onDone={() => setForm(null)} />
          )}
          {form === "cover" && !negative && over && (
            <MoveForm
              view={view}
              run={p.run}
              from={source ? `c:${source.categoryId}` : "td"}
              to={`a:${over.cards[0]!.accountId}`}
              amount={over.cards[0]!.amount}
              amountFor={overOn}
              verb="Cover"
              choose={{ from: (e) => e.key === "td" || (e.key.startsWith("c:") && e.key !== `c:${id}` && e.has > 0), to: (e) => overOn(e.key) > 0 }}
              onDone={() => setForm(null)}
              onMoved={(to, cents) => p.onCovered(over, to.slice(2), cents)}
            />
          )}
          {form === "move" && (
            <MoveForm view={view} run={p.run} from={available > 0 && line.kind === "envelope" ? `c:${id}` : "td"} to={available > 0 ? "td" : `c:${id}`} amount={0} verb="Move" choose={{ from: (e) => e.key === "td" || e.has > 0, to: () => true }} onDone={() => setForm(null)} />
          )}
        </div>
      ) : (
        p.editable && (
          <div className="tw:flex tw:gap-2">
            {(negative || over) && <Button variant="primary" size="control" onClick={() => setForm("cover")}>Cover</Button>}
            {ends(view).some((e) => e.key === `c:${id}`) && <Button variant="outline" size="control" onClick={() => setForm("move")}>Move money</Button>}
          </div>
        )
      )}
      {group && (
        <div>
          {under.map((l) => (
            <Line key={`${l.categoryId}${l.other}`} label={lineName(l)} value={money(l.available ?? 0)} tone={availableTone(l)} />
          ))}
        </div>
      )}
      {envelope && !flagged && (
        <div>
          {envelope.had !== null && (
            <>
              <Line label={`Had on ${showDate(envelope.since ?? view.from)}`} value={money(envelope.had)} />
              <Line label="Put in" value={money(envelope.putIn ?? 0)} />
              <Line label="Allocated" value={money(envelope.allocated ?? 0)} strong />
            </>
          )}
          {envelope.changed !== 0 && <Line label="Categories changed" value={money(envelope.changed)} />}
          <Line label="Spent" value={money(-envelope.spent)} />
          {!!d?.onCards && <Line label="On cards" value={money(-d.onCards)} indent />}
          {envelope.earlier !== 0 && <Line label="Paid before" value={money(envelope.earlier)} />}
          {envelope.onDebt !== 0 && <Line label="Added to card debt" value={money(envelope.onDebt)} />}
          {envelope.toCard !== 0 && <Line label="Refunded to the card" value={money(-envelope.toCard)} />}
          {envelope.available !== null && <Line label={view.to < today ? `Available on ${showDate(view.to)}` : "Available"} value={money(envelope.available)} strong tone={availableTone(envelope)} />}
        </div>
      )}
      {detail?.failed && <div role="alert" className="tw:text-destructive">{detail.failed}</div>}
      {envelope && !flagged && <GoalForm key={`${id} ${envelope.other} ${envelope.version}`} line={envelope} run={p.run} editable={p.editable} />}
      {d && !flagged && (
        <>
          <div>
            <div className="tw:text-xs tw:font-semibold tw:text-muted-foreground">{d.usualMonth ? `Usually ${money(d.usualMonth)} a month` : "By month"}</div>
            <div className="tw:flex tw:items-end tw:gap-2 tw:pt-2">
              {d.months.map((m, i) => (
                <div key={m.month} className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col tw:items-center tw:gap-1 tw:text-xs" title={`${MONTHS[Number(m.month.slice(5)) - 1]}: ${money(m.spent)}`}>
                  <div aria-hidden="true" className={cn("tw:w-full tw:rounded-t", i === d.months.length - 1 ? "tw:bg-warning" : "tw:bg-border")} style={{ height: `${Math.round((Math.max(m.spent, 0) / Math.max(...d.months.map((x) => x.spent), 1)) * 48)}px` }} />
                  <span className="tw:text-muted-foreground">{MONTHS[Number(m.month.slice(5)) - 1]}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            {d.entries.slice(0, 3).map((e) => (
              <Row key={e.transactionId} date={e.date} what={e.payee ?? e.account} amount={money(e.amount)} />
            ))}
            {d.entries.length > 0 && <button type="button" className={cn(LINK, "tw:text-sm")} onClick={list}>Transactions ›</button>}
          </div>
        </>
      )}
    </>
  );
}

function CardDetails(p: DetailsProps) {
  const { view } = p;
  const id = p.selected.id;
  const [form, setForm] = useState<"move" | "cover" | null>(p.cover ? "cover" : null);
  const card = view.cards.find((c) => c.accountId === id);
  const today = localToday();
  const detail = useDetail<CardDetail>(() => api.budgetCard(id, today, view.from, view.to), p.seq, `${id} ${view.from} ${view.to}`);
  if (!card) return <Head title="" big="Gone" onClose={p.onClose} />;
  const activity = detail?.value?.activity ?? [];
  const what = (a: CardActivity) => {
    const whole = (name: string) => (a.of === null ? name : `${name}, ${money(a.of)}`);
    if (a.kind === "put") return "You put in";
    if (a.kind === "took") return whole("You took out");
    if (a.kind === "payment") return whole("Payment");
    if (a.kind === "from-card") return `From ${a.other ?? "another card"}`;
    if (a.kind === "to-card") return `To ${a.other ?? "another card"}`;
    if (a.kind === "returned") return "Back to To distribute";
    return whole(a.payee ?? (a.kind === "refund" ? "Refund" : "Purchase"));
  };

  return (
    <>
      <Head title={card.name} big={card.balance > 0 ? `${money(card.balance)} owed` : "Paid"} onClose={p.onClose} />
      <Bar value={card.available} of={card.balance} tone={card.available < 0 ? "negative" : "card"} />
      {form && p.editable ? (
        <div className="tw:rounded-lg tw:border tw:border-border tw:p-3">
          {form === "cover" && card.available < 0 ? (
            <MoveForm view={view} run={p.run} from="td" to={`a:${id}`} amount={-card.available} short={-card.available} verb="Cover" choose={{ from: (e) => e.key !== `a:${id}` && (e.key === "td" || e.has > 0) }} onDone={() => setForm(null)} />
          ) : (
            <MoveForm view={view} run={p.run} from="td" to={`a:${id}`} amount={0} verb="Move" choose={{ from: (e) => e.key === "td" || e.has > 0, to: () => true }} onDone={() => setForm(null)} />
          )}
        </div>
      ) : (
        p.editable && (
          <div className="tw:flex tw:gap-2">
            {card.available < 0 && <Button variant="primary" size="control" onClick={() => setForm("cover")}>Cover</Button>}
            <Button variant="outline" size="control" onClick={() => setForm("move")}>Move money</Button>
          </div>
        )
      )}
      <div>
        <Line label="Available" value={money(card.available)} strong tone={card.available < 0 ? "tw:text-destructive" : ""} />
        {card.available < 0 && card.setAside > 0 && <Line label="Set aside since" value={money(card.setAside)} />}
        {card.debt > 0 && <Line label="Debt" value={money(card.debt)} />}
      </div>
      {detail?.failed && <div role="alert" className="tw:text-destructive">{detail.failed}</div>}
      {activity.length > 0 && (
        <div>
          <div className="tw:text-xs tw:font-semibold tw:text-muted-foreground">In and out of this envelope</div>
          {activity.slice(0, 10).map((a) => (
            <Row key={a.key} date={a.date} what={what(a)} amount={`${a.amount < 0 ? "" : "+"}${money(a.amount)}`} tone={a.amount > 0 ? "tw:text-success" : ""} />
          ))}
        </div>
      )}
    </>
  );
}
