import { useEffect, useState, type ReactNode } from "react";
import { useCanEdit } from "./access.ts";
import { accountLabel } from "./accountLabel.ts";
import { api, money, num, type Account, type AssistantSuggestion, type Category, type ReconcileCause, type ReconcileReport, type ReconcileRow, type TypedPair } from "./api.ts";
import { showDate } from "./dates.ts";
import { Heading, Line } from "./reconcileParts.tsx";
import { StatementCheck } from "./StatementCheck.tsx";
import { suggestionWord } from "./suggestions.ts";
import { SuggestionsLine } from "./SuggestionsLine.tsx";
import type { Batch, Run } from "./transactions/index.ts";
import { Button } from "./ui/button.tsx";
import { Modal } from "./ui/modal.tsx";

const plural = (n: number) => `${num(n)} ${n === 1 ? "transaction" : "transactions"}`;

/**
 * Reconcile one account (docs/mockups/Reconcile.dc.html): one click when gmoney agrees with the bank, and when it
 * doesn't, when it went off and the most likely causes. The server says which; this only shows it and acts on it.
 * A statement can be checked here too, and reconciled that way too. What assistants suggested for the account is
 * applied on its own screen; here it only links there, and leaves out the causes a suggestion already covers.
 */
export function ReconcilePanel(p: { account: Account; categories: Category[]; run: Run; batch: Batch; open: (id: string) => void; review: () => void; onClose: () => void }) {
  const [report, setReport] = useState<ReconcileReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bank = !!p.account.bank_check;
  const [checking, setChecking] = useState(false);
  const canEdit = useCanEdit();
  const waiting = p.account.suggestions ?? 0;
  const [suggested, setSuggested] = useState<AssistantSuggestion[]>([]);
  useEffect(() => {
    if (!waiting) return setSuggested([]);
    let stale = false;
    // Without it the causes are all shown, which the line above them still explains.
    api.suggestions(p.account.id).then(
      (r) => !stale && setSuggested(r.suggestions),
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [p.account, waiting]);
  // Every reload of the accounts hands over a new object, so a sync or an undo refreshes the panel too.
  useEffect(() => {
    if (!bank) return;
    let stale = false;
    api.reconcileReport(p.account.id).then(
      (r) => !stale && (setReport(r), setError(null)),
      (e) => !stale && setError((e as Error).message),
    );
    return () => {
      stale = true;
    };
  }, [p.account, bank]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };

  const list = waiting > 0 && <SuggestionsLine words={suggestionWord(waiting)} to={{ kind: "suggestions", accountId: p.account.id }} onReview={p.review} />;
  const usable = suggested.filter((x) => !x.stale && (x.kind === "duplicate" || x.kind === "cleared" || x.kind === "delete"));
  const ids = (rows: AssistantSuggestion["row"][]) => new Set(rows.flatMap((t) => (t ? [t.id] : [])));
  // A cause about one of these rows is said by the suggestion already.
  const fixed = ids(usable.flatMap((x) => (x.kind === "duplicate" ? [x.row, x.other, x.rowPeer, x.otherPeer] : [x.row])));
  // Rows a suggestion marks cleared or removes aren't waiting for the bank.
  const settled = ids(usable.flatMap((x) => [x.row, x.rowPeer]));
  const body = { ...p, canEdit, busy, act, fixes: list, fixed, settled };
  return (
    <Modal label={`Reconcile ${p.account.name}`} className="side-panel" onClose={p.onClose}>
      <div className="side-panel-box tw:flex tw:flex-col tw:gap-4 tw:p-6">
        <div className="tw:flex tw:items-start tw:justify-between tw:gap-3">
          <div className="tw:min-w-0 tw:text-sm tw:text-muted-foreground">
            Reconcile · {accountLabel(p.account).name}
          </div>
          <Button variant="ghost" size="inline" onClick={p.onClose}>
            Close
          </Button>
        </div>
        {bank && error && <p className="error-text tw:m-0">{error}</p>}
        {bank && !report && !error && <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Loading…</p>}
        {!bank && list}
        {bank && report && (report.check.agrees ? <Agrees r={report} {...body} /> : <Off r={report} {...body} />)}
        {!bank || checking ? (
          <StatementCheck account={p.account} categories={p.categories} run={p.run} batch={p.batch} busy={busy} act={act} canEdit={canEdit} open={p.open} heading={bank} />
        ) : (
          <Button variant="outline" size="control" onClick={() => setChecking(true)}>
            Check a statement
          </Button>
        )}
      </div>
    </Modal>
  );
}

type Body = { r: ReconcileReport; account: Account; run: Run; batch: Batch; open: (id: string) => void; onClose: () => void; busy: boolean; act: (work: () => Promise<unknown>) => void; fixes: ReactNode; fixed: ReadonlySet<string>; settled: ReadonlySet<string>; canEdit: boolean };

/** The causes and typed pairs still to show: one about a row that a fix changes is said by the fix already. */
const rowsOf = (c: ReconcileCause) => (c.kind === "typed" ? [c.hand, c.bank] : c.kind === "missing" ? [] : c.rows);

function Title(p: { title: string; glen: string; children: ReactNode }) {
  return (
    <header className="tw:-mt-2 tw:flex tw:items-start tw:gap-3">
      <div className="tw:flex-1">
        <h1 className="tw:m-0 tw:text-xl tw:font-bold">{p.title}</h1>
        <p className="tw:m-0 tw:mt-1 tw:text-sm tw:text-muted-foreground">{p.children}</p>
      </div>
      <img src={p.glen} alt="" className="tw:w-14 tw:flex-none" />
    </header>
  );
}

function Agrees({ r, account, run, open, onClose, busy, act, fixes, fixed, canEdit }: Body) {
  const typed = r.typed.filter((pair) => !fixed.has(pair.hand.id) && !fixed.has(pair.bank.id));
  const through = r.check.through!;
  return (
    <>
      <Title title="Agrees with the bank" glen="/glen-wave.svg">
        Bank says {money(r.balance)}
        {r.balanceDate && ` as of ${showDate(r.balanceDate)}`}
      </Title>
      {fixes}
      {canEdit && <Button
        variant="primary"
        size="control"
        disabled={busy}
        onClick={() =>
          act(async () => {
            const done = await run({ type: "reconcile", accountId: account.id, throughDate: through, balance: r.balance }, (x) => (x.reconciled ? `Reconciled ${plural(x.reconciled)}` : "Already reconciled"));
            if (done) onClose();
          })
        }
      >
        Reconcile
      </Button>}
      {typed.length > 0 && (
        <section className="tw:flex tw:flex-col tw:gap-2">
          <Heading>Typed differently?</Heading>
          {typed.map((pair) => (
            <Typed key={pair.hand.id} pair={pair} run={run} open={open} busy={busy} act={act} canEdit={canEdit} />
          ))}
        </section>
      )}
      {r.waiting.length > 0 && (
        <section className="tw:flex tw:flex-col tw:gap-2">
          <Heading>Waiting for the bank</Heading>
          {r.waiting.map((t) => (
            <Line key={t.id} t={t} open={open} />
          ))}
        </section>
      )}
    </>
  );
}

function Off({ r, run, batch, open, busy, act, fixes, fixed, settled, canEdit }: Body) {
  const causes = r.causes.filter((c) => !rowsOf(c).some((t) => fixed.has(t.id)));
  // A row a suggestion marks cleared or removes isn't waiting for the bank.
  const unmarked = r.waiting.filter((t) => !settled.has(t.id));
  // The posted total matches, and only rows not marked cleared are in the way.
  const markOnly = r.check.difference === 0;
  return (
    <>
      <Title title={markOnly ? "Not marked cleared" : `Off by ${money(Math.abs(r.check.difference))}`} glen="/glen-puzzled.svg">
        Bank says {money(r.balance)} · gmoney adds up to {money(r.total)}
      </Title>
      {fixes}
      {markOnly ? (
        unmarked.length > 0 && <section className="tw:flex tw:flex-col tw:gap-2">
          <p className="tw:m-0 tw:text-sm">The bank's total already includes these.</p>
          {unmarked.map((t) => (
            <Line key={t.id} t={t} open={open} />
          ))}
          {canEdit && <Button
            variant="primary"
            size="control"
            disabled={busy}
            onClick={() =>
              act(() =>
                batch(async (exec) => {
                  for (const t of unmarked) await exec({ type: "setCleared", id: t.id, version: t.version, cleared: "cleared" });
                }, "Marked cleared"),
              )
            }
          >
            Mark cleared
          </Button>}
        </section>
      ) : (
        <>
          <WentOff r={r} />
          {(causes.length > 0 || !fixes) && (
            <section className="tw:flex tw:flex-col tw:gap-2">
              <Heading>Most likely causes</Heading>
              {causes.map((cause, i) => (
                <Cause key={i} cause={cause} first={i === 0} run={run} open={open} busy={busy} act={act} canEdit={canEdit} />
              ))}
              <Checked causes={r.causes} />
            </section>
          )}
          {unmarked.length > 0 && (
            <section className="tw:flex tw:flex-col tw:gap-2">
              <Heading>Waiting for the bank</Heading>
              <p className="tw:m-0 tw:text-xs tw:text-muted-foreground">Counted in gmoney's total, not in the bank's yet.</p>
              {unmarked.map((t) => (
                <Line key={t.id} t={t} open={open} />
              ))}
            </section>
          )}
        </>
      )}
    </>
  );
}

function WentOff({ r }: { r: ReconcileReport }) {
  const said = r.lastAgreed ? (
    <>
      Matched the bank's balance through <b>{showDate(r.lastAgreed)}</b>.
      {r.firstOff && (
        <>
          {" "}
          Off since <b>{showDate(r.firstOff)}</b>.
        </>
      )}
    </>
  ) : (
    "The balance history starts too late to say when."
  );
  const off = r.days.filter((d) => !d.agrees).length;
  return (
    <section className="tw:flex tw:flex-col tw:gap-2 tw:rounded-xl tw:border tw:border-border tw:bg-card tw:p-3">
      <Heading>When it went off</Heading>
      {r.days.length > 1 && (
        <>
          <div role="img" aria-label={`${r.days.length - off} days matched the bank and ${off} didn't`} className="tw:flex tw:h-8 tw:gap-0.5">
            {r.days.map((d) => (
              <span key={d.date} title={`${showDate(d.date)}: ${d.agrees ? "matched" : "off"}`} className={`tw:flex-1 tw:rounded-sm ${d.agrees ? "tw:bg-primary/40" : "tw:bg-destructive/60"}`} />
            ))}
          </div>
          <div className="tw:flex tw:justify-between tw:text-xs tw:text-muted-foreground">
            <span>{showDate(r.days[0]!.date)}</span>
            <span>{showDate(r.days.at(-1)!.date)}</span>
          </div>
        </>
      )}
      <p className="tw:m-0 tw:text-sm">{said}</p>
    </section>
  );
}

type Acts = Pick<Body, "run" | "open" | "busy" | "act" | "canEdit">;

const Card = (p: { first?: boolean; children: ReactNode }) => (
  <div className={`tw:flex tw:flex-col tw:gap-1.5 tw:rounded-xl tw:border tw:bg-card tw:p-3 ${p.first ? "tw:border-2 tw:border-primary" : "tw:border-border"}`}>{p.children}</div>
);
const Says = (p: { children: ReactNode }) => <p className="tw:m-0 tw:px-1 tw:text-sm">{p.children}</p>;

/** Both rows in full: what each says and where it came from. */
function Compare({ rows, open }: { rows: [ReconcileRow, ReconcileRow]; open: (id: string) => void }) {
  const [shown, setShown] = useState(false);
  if (!shown)
    return (
      <Button variant="outline" size="inline" className="tw:self-start" onClick={() => setShown(true)}>
        Compare the two
      </Button>
    );
  return (
    <div className="tw:flex tw:flex-col tw:gap-1 tw:border-t tw:border-border tw:pt-2">
      {rows.map((t) => (
        <Line key={t.id} t={t} open={open} note={t.description ? `From the bank: ${t.description}` : "Typed by hand"} />
      ))}
    </div>
  );
}

function Typed({ pair, first, run, open, busy, act, canEdit }: Acts & { pair: TypedPair; first?: boolean }) {
  const { hand, bank } = pair;
  return (
    <Card first={first}>
      <Line t={hand} open={open} />
      <Says>
        Typed by hand{pair.swapped && ", with two digits swapped"}. The bank shows <b>{money(bank.amount)}</b>.
        {!pair.canMerge && ` It's part of the starting balance, so deleting it changes the total by ${money(Math.abs(hand.amount))}.`}
      </Says>
      {pair.canMerge ? (
        canEdit && <Button
          variant="outline"
          size="inline"
          className="tw:self-start"
          disabled={busy}
          onClick={() => act(() => run({ type: "useBankAmount", handId: hand.id, handVersion: hand.version, bankId: bank.id, bankVersion: bank.version }, "Took the bank's amount"))}
        >
          Use the bank's amount
        </Button>
      ) : (
        <Compare rows={[hand, bank]} open={open} />
      )}
    </Card>
  );
}

function Cause({ cause: c, first, ...acts }: Acts & { cause: ReconcileCause; first: boolean }) {
  const { open } = acts;
  if (c.kind === "typed") return <Typed pair={c} first={first} {...acts} />;
  if (c.kind === "missing")
    return (
      <Card first={first}>
        <Says>
          A transaction of <b>{money(c.amount)}</b> looks to be missing.
        </Says>
      </Card>
    );
  if (c.kind === "pending")
    return (
      <Card first={first}>
        {c.rows.map((t) => (
          <Line key={t.id} t={t} open={open} />
        ))}
        <Says>The bank's balance counts these pending charges. Nothing to fix.</Says>
      </Card>
    );
  const why = {
    twice: "Here twice, and exactly the size of the difference.",
    changed: "The bank changed this reconciled transaction.",
    removed: "Removed from the list, but the bank's balance still counts it.",
    sign: "The sign may be the wrong way round.",
    size: "Exactly the size of the difference.",
  }[c.kind];
  return (
    <Card first={first}>
      <Line t={c.rows[0]} open={c.kind === "removed" ? undefined : open} />
      <Says>{why}</Says>
      {c.kind === "removed" && c.putBack && acts.canEdit && (
        <Button
          variant="outline"
          size="inline"
          className="tw:self-start"
          disabled={acts.busy}
          onClick={() => acts.act(() => acts.run({ type: "restoreTransaction", ...c.putBack! }, "Put back"))}
        >
          Put back
        </Button>
      )}
      {c.kind === "twice" && <Compare rows={c.rows} open={open} />}
    </Card>
  );
}

const LOOKED_FOR: [ReconcileCause["kind"][], string][] = [
  [["twice"], "a doubled transaction"],
  [["typed"], "a mistyped amount"],
  [["pending"], "pending charges"],
  [["changed", "removed"], "a changed or removed transaction"],
  [["sign"], "a flipped sign"],
];

function Checked({ causes }: { causes: ReconcileCause[] }) {
  const none = LOOKED_FOR.filter(([kinds]) => !causes.some((c) => kinds.includes(c.kind))).map(([, words]) => words);
  return none.length ? <p className="tw:m-0 tw:text-xs tw:text-muted-foreground">Also checked, nothing found: {none.join(", ")}.</p> : null;
}
