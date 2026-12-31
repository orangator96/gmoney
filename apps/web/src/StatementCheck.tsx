import { useEffect, useState } from "react";
import { OWED } from "./AddAccountDialog.tsx";
import { api, money, num, parseMoney, shortCategoryLabel, type Account, type Category, type ReconcileRow, type StatementCheck as Answer } from "./api.ts";
import { CategoryPicker } from "./CategoryPicker.tsx";
import { makeNewCategory, newCategoryLabel, type NewCategory } from "./categoryPaths.ts";
import { BAD_DATE, parseDay, showDate } from "./dates.ts";
import { DateField } from "./DateField.tsx";
import { Heading, Line } from "./reconcileParts.tsx";
import type { Batch, Run } from "./transactions/index.ts";
import { Button } from "./ui/button.tsx";

type Picked = { id: string | null; create?: NewCategory };
const UNCATEGORIZED: Picked = { id: null };

/**
 * Whether an account's transactions add up to a paper or PDF statement: its ending date and balance are typed in. The
 * server answers. The person can then lock what adds up, ticking the uncleared rows that are on the statement, or first
 * add an adjustment for the difference; with a bank balance, the server allows either only while the account still agrees
 * with the bank. A card or loan is typed and shown as what is
 * owed, without a minus; its adjustment is shown as its row will read.
 */
export function StatementCheck(p: {
  account: Account;
  categories: Category[];
  run: Run;
  batch: Batch;
  busy: boolean;
  act: (work: () => Promise<unknown>) => void;
  canEdit: boolean;
  open: (id: string) => void;
  heading: boolean;
}) {
  const owed = OWED.has(p.account.type);
  // With a bank balance the panel already has that side's title and Glen above this.
  const bank = !!p.account.bank_check;
  const [day, setDay] = useState("");
  const [balance, setBalance] = useState("");
  const [asked, setAsked] = useState<{ date: string; balance: number } | null>(null);
  /** The uncleared rows unticked. Null until the person ticks one, so gmoney chooses. */
  const [leftOut, setLeftOut] = useState<string[] | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [again, setAgain] = useState(0);
  const [adjusting, setAdjusting] = useState(false);
  const [category, setCategory] = useState<Picked>(UNCATEGORIZED);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A sync or an undo hands over a new account object, so the question is put again.
  useEffect(() => {
    if (!asked) return;
    let stale = false;
    setWaiting(true);
    api.statementCheck(p.account.id, asked.date, asked.balance, leftOut ?? undefined).then(
      (a) => !stale && (setAnswer(a), setError(null), setWaiting(false)),
      (e) => !stale && (setAnswer(null), setError((e as Error).message), setWaiting(false)),
    );
    return () => {
      stale = true;
    };
  }, [asked, leftOut, again, p.account]);

  const forget = () => {
    setAsked(null);
    setAnswer(null);
    setLeftOut(null);
    setAdjusting(false);
    setCategory(UNCATEGORIZED);
    setPicking(false);
  };
  const typed = (set: (v: string) => void) => (v: string) => {
    set(v);
    forget();
    setError(null);
  };
  // The date box writes its day out in full whenever it is left, which is no edit: only another day is.
  const typedDay = (v: string) => (day && parseDay(v) === parseDay(day) && parseDay(v) ? setDay(v) : typed(setDay)(v));
  const balanceName = owed ? "Amount owed" : "Ending balance";
  const check = () => {
    const date = parseDay(day);
    const cents = parseMoney(balance);
    if (!date) return setError(BAD_DATE);
    if (cents == null) return setError(`Enter the ${balanceName.toLowerCase()} as a number like 1,250.00.`);
    // `0 - x` rather than `-x`, so nothing owed stays 0 and not -0.
    setAsked({ date, balance: owed ? 0 - cents : cents });
  };
  const shown = (cents: number) => money(owed ? 0 - cents : cents);

  const counted = () => answer!.counted.map(({ id, version }) => ({ id, version }));
  // Whatever was refused, what the person was shown may be out of date.
  const afterRefusal = () => {
    setAdjusting(false);
    // A category made on the way to a refused adjustment exists now, so it mustn't be made again.
    setCategory(UNCATEGORIZED);
    setPicking(false);
    setAgain((n) => n + 1);
  };
  const reconcile = () =>
    p.act(async () => {
      const done = await p.run({ type: "reconcileStatement", accountId: p.account.id, date: answer!.date, balance: answer!.balance, counted: counted() }, (x) =>
        x.reconciled ? `Reconciled ${plural(x.reconciled)}` : "Already reconciled",
      );
      if (!done) afterRefusal();
    });
  const adjust = () =>
    p.act(async () => {
      const command = { type: "adjustToStatement", accountId: p.account.id, date: answer!.date, balance: answer!.balance, amount: answer!.adjustment!.amount, counted: counted() };
      // The ticks stay as they are, though the total is about to move.
      const ticks = answer!.notCounted.map((t) => t.id);
      const { id, create } = category;
      const done = create
        ? await p.batch(async (exec) => {
            const categoryId = await makeNewCategory(create, async (cmd) => (await exec(cmd)).id);
            await exec({ ...command, categoryId });
          }, `Added ${newCategoryLabel(create)} and an adjustment`)
        : await p.run({ ...command, categoryId: id }, "Added an adjustment");
      if (!done) return afterRefusal();
      setLeftOut(ticks);
      setAdjusting(false);
      setCategory(UNCATEGORIZED);
    });

  const off = p.busy || waiting;
  const unticked = leftOut ?? answer?.notCounted.map((t) => t.id) ?? [];
  const uncleared = answer ? [...answer.counted, ...answer.notCounted].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)) : [];
  const tick = (id: string) => {
    setAdjusting(false);
    setLeftOut(unticked.includes(id) ? unticked.filter((x) => x !== id) : [...unticked, id]);
  };
  const reconciled = !!answer && answer.status === "adds_up" && answer.canReconcile && answer.toLock === 0;
  const categoryName = category.create ? newCategoryLabel(category.create) : p.categories.find((c) => c.id === category.id);

  return (
    <section className="tw:flex tw:flex-col tw:gap-2">
      {p.heading && <Heading>Check a statement</Heading>}
      <form
        className="tw:flex tw:flex-col tw:gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <div className="field">
          <label htmlFor="statement-date">Statement date</label>
          <DateField id="statement-date" value={day} onText={typedDay} onBad={() => setError(BAD_DATE)} />
        </div>
        <label className="field">
          {balanceName}
          <input inputMode="decimal" value={balance} onChange={(e) => typed(setBalance)(e.target.value)} placeholder="0.00" />
        </label>
        <Button type="submit" variant={answer ? "outline" : "primary"} size="control">
          Check
        </Button>
      </form>
      {error && (
        <p className="error-text tw:m-0" role="alert">
          {error}
        </p>
      )}
      <div className="tw:flex tw:items-center tw:gap-3">
        <div role="status" className="tw:min-w-0 tw:flex-1">
          {answer && (
            <>
              <p className={`tw:m-0 tw:font-bold ${bank ? "tw:text-sm" : "tw:text-xl"}`}>
                {reconciled && `Reconciled through ${showDate(answer.date)}.`}
                {!reconciled && answer.status === "adds_up" && `Adds up through ${showDate(answer.date)}.`}
                {answer.status === "off" && `Off by ${money(Math.abs(answer.difference))}.`}
                {answer.status === "too_early" && (answer.startsOn ? `This account's history starts ${showDate(answer.startsOn)}.` : "No transactions yet.")}
              </p>
              {answer.status === "off" && <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">gmoney adds up to {shown(answer.total)}.</p>}
              {p.canEdit && answer.status === "adds_up" && !answer.canReconcile && (
                <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Locking this would leave the account off from the bank.</p>
              )}
              {p.canEdit && answer.status === "off" && !answer.adjustment && p.account.bank_check?.agrees && (
                <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">The bank's balance agrees now, so an adjustment would put it off.</p>
              )}
            </>
          )}
        </div>
        {reconciled && !bank && <img src="/glen-wave.svg" alt="" className="tw:w-14 tw:flex-none" />}
      </div>
      {p.canEdit && answer?.status === "adds_up" && answer.canReconcile && answer.toLock > 0 && (
        <Button variant="primary" size="control" className="tw:self-start" disabled={off} onClick={reconcile}>
          Reconcile {plural(answer.toLock)}
        </Button>
      )}
      {p.canEdit && answer?.adjustment && !adjusting && (
        <Button variant="outline" size="control" className="tw:self-start" disabled={off} onClick={() => setAdjusting(true)}>
          Add an adjustment
        </Button>
      )}
      {p.canEdit && answer?.adjustment && adjusting && (
        <div className="tw:flex tw:flex-col tw:gap-2 tw:rounded-xl tw:border tw:border-border tw:bg-card tw:p-3">
          <p className="tw:m-0 tw:flex tw:justify-between tw:gap-3 tw:text-sm">
            <span>
              <b>Balance adjustment</b> · {showDate(answer.adjustment.date)}
            </span>
            <b className="tw:flex-none tw:tabular-nums">{money(answer.adjustment.amount)}</b>
          </p>
          {!!p.account.on_budget && (
            <div className="field">
              Category
              <span className="cat-wrap tw:relative tw:block">
                <Button data-picker-toggle variant="outline" size="control" className="tw:w-full tw:justify-start" aria-label="Category" onClick={() => setPicking(!picking)}>
                  {typeof categoryName === "string" ? categoryName : categoryName ? shortCategoryLabel(categoryName) : "Uncategorized"}
                </Button>
                {picking && (
                  <CategoryPicker
                    categories={p.categories}
                    current={category.id}
                    onPick={(id, _opts, create) => {
                      setCategory({ id, create });
                      setPicking(false);
                    }}
                    onClose={() => setPicking(false)}
                  />
                )}
              </span>
            </div>
          )}
          <div className="tw:flex tw:gap-2">
            <Button variant="primary" size="control" disabled={off} onClick={adjust}>
              Add
            </Button>
            <Button
              variant="ghost"
              size="control"
              onClick={() => {
                setAdjusting(false);
                setPicking(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {uncleared.length > 0 && (
        <>
          <Heading>On the statement?</Heading>
          <div className="tw:flex tw:flex-col tw:divide-y tw:divide-border tw:rounded-xl tw:border tw:border-border tw:bg-card">
            {uncleared.map((t) => (
              <Uncleared key={t.id} t={t} on={!unticked.includes(t.id)} canEdit={p.canEdit} disabled={p.busy} tick={tick} open={p.open} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

const plural = (n: number) => `${num(n)} ${n === 1 ? "transaction" : "transactions"}`;

function Uncleared({ t, on, canEdit, disabled, tick, open }: { t: ReconcileRow; on: boolean; canEdit: boolean; disabled: boolean; tick: (id: string) => void; open: (id: string) => void }) {
  return (
    <div className="tw:flex tw:items-center tw:gap-1 tw:px-2 tw:py-1">
      {canEdit && (
        <label className="tw:flex tw:flex-none tw:items-center tw:justify-center tw:p-1 tw:pointer-coarse:size-11">
          <input type="checkbox" className="tw:m-0" checked={on} disabled={disabled} onChange={() => tick(t.id)} aria-label={`On the statement: ${t.payee ?? "No payee"}, ${showDate(t.date)}, ${money(t.amount)}`} />
        </label>
      )}
      <div className={`tw:min-w-0 tw:flex-1 ${on ? "" : "tw:opacity-60"}`}>
        <Line t={t} open={open} />
      </div>
    </div>
  );
}
