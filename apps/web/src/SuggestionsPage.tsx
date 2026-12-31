// What assistants suggested, applied in one step (docs/mockups/AssistantSuggestions.dc.html). The server says what each
// one would change, which are out of date and what the ticked ones come to; no screen adds that up.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCanEdit } from "./access.ts";
import { accountLabel } from "./accountLabel.ts";
import { api, money, num, type Account, type ApplySuggestionsResult, type AssistantSuggestion, type AssistantSuggestions, type CategorySetView, type CategoryStepView, type SuggestionRow, type SuggestionsOutcome } from "./api.ts";
import { showDate } from "./dates.ts";
import { MID, useMedia } from "./layout.ts";
import { ReviewList, type ReviewGroup, type ReviewRow } from "./ReviewList.tsx";
import { appliedWords, changes, grouped, stepFlags, stepParts, stepWords, subject, suggester, titleWords, type Grouped } from "./suggestions.ts";
import type { Batch, Run } from "./transactions/index.ts";
import { Button } from "./ui/button.tsx";

/** How long after the last tick the figures are asked for. */
const PAUSE = 300;
/** The most one dismissal takes. */
const DISMISS_MAX = 5000;
/** How many accounts' figures show before "2 more". */
const ACCOUNTS_SHOWN = 3;

/** A step of the category set, in the same set of ticks as the suggestions. */
const stepKey = (setId: string, n: number) => `${setId}:${n}`;
const keysOf = (d: AssistantSuggestions) => [...d.suggestions.map((s) => s.id), ...(d.categories?.steps.map((s) => stepKey(d.categories!.id, s.n)) ?? [])];

interface Loaded {
  data: AssistantSuggestions;
  /** Counts the loads, so the figures are asked for again after each. */
  rev: number;
}

/**
 * The suggestions, loaded again whenever something changes. What arrives while the screen is open starts unticked, so
 * Apply never takes what wasn't there when the person looked.
 */
function useSuggestions(accountId: string | undefined, seq: number, again: number) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef<Set<string> | null>(null);
  const asked = useRef(0);
  const applied = useRef(0);
  useEffect(() => {
    const n = ++asked.current;
    api.suggestions(accountId).then(
      (data) => {
        // An older answer than the one shown is dropped; a newer request doesn't throw this one away.
        if (n <= applied.current) return;
        applied.current = n;
        const keys = keysOf(data);
        const fresh = seen.current ? keys.filter((k) => !seen.current!.has(k)) : [];
        seen.current = new Set([...(seen.current ?? []), ...keys]);
        if (fresh.length) setUnticked((was) => new Set([...was, ...fresh]));
        setLoaded({ data, rev: n });
        setError(null);
      },
      (e) => n > applied.current && setError((e as Error).message),
    );
  }, [accountId, seq, again]);
  return { loaded, error, unticked, setUnticked };
}

/** The category set as it goes with some steps unticked, which is where the others' problems come from. */
function useSteps(set: CategorySetView | null | undefined, rev: number, unticked: ReadonlySet<string>) {
  const off = set ? set.steps.filter((s) => unticked.has(stepKey(set.id, s.n))).map((s) => s.n) : [];
  const key = JSON.stringify([rev, off]);
  const [answer, setAnswer] = useState<{ key: string; view: CategorySetView | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asking = !!set && off.length > 0;
  useEffect(() => {
    if (!asking) return;
    let stale = false;
    api.categoryChanges(off).then(
      (view) => !stale && (setAnswer({ key, view }), setError(null)),
      (e) => !stale && setError((e as Error).message),
    );
    return () => {
      stale = true;
    };
  }, [key, asking]);
  if (!set) return { steps: [] as CategoryStepView[], current: true, error: null };
  if (!off.length) return { steps: set.steps, current: true, error: null };
  const view = answer?.view?.id === set.id ? answer.view : null;
  return { steps: view?.steps ?? set.steps, current: answer?.key === key, error };
}

/**
 * What applying the ticked ones comes to. Asked a short pause after the last tick, one request at a time; an answer is
 * only used for the ticks it was asked about.
 */
function useOutcome(key: string | null, body: Parameters<typeof api.suggestionsOutcome>[0]) {
  const [answer, setAnswer] = useState<{ key: string; data?: SuggestionsOutcome; error?: string } | null>(null);
  const [last, setLast] = useState<SuggestionsOutcome | null>(null);
  const [finished, setFinished] = useState(0);
  const busy = useRef(false);
  const asked = useRef(false);
  const latest = useRef(body);
  latest.current = body;
  useEffect(() => {
    if (!key || busy.current || answer?.key === key) return;
    const timer = window.setTimeout(
      () => {
        busy.current = true;
        asked.current = true;
        api
          .suggestionsOutcome(latest.current)
          .then(
            (data) => (setAnswer({ key, data }), setLast(data)),
            (e) => setAnswer({ key, error: (e as Error).message }),
          )
          .finally(() => {
            busy.current = false;
            setFinished((n) => n + 1);
          });
      },
      asked.current ? PAUSE : 0,
    );
    return () => window.clearTimeout(timer);
  }, [key, finished, answer?.key]);
  const current = !!key && answer?.key === key && !!answer.data;
  return { current, figures: last, error: answer?.key === key ? (answer?.error ?? null) : null };
}

export function SuggestionsPage({ accountId, accounts = [], seq, run, batch }: { accountId?: string; accounts?: Account[]; seq: number; run: Run; batch: Batch }) {
  /** Accounts by the short names the sidebar uses. */
  const names = new Map(accounts.map((a) => [a.id, accountLabel(a).name]));
  const nameOf = (id: string, otherwise: string) => names.get(id) ?? otherwise;
  const canEdit = useCanEdit();
  const wide = useMedia(MID);
  const [again, setAgain] = useState(0);
  const [busy, setBusy] = useState(false);
  const { loaded, error, unticked, setUnticked } = useSuggestions(accountId, seq, again);
  const data = loaded?.data;
  const set = data?.categories ?? null;
  const rev = loaded?.rev ?? 0;
  const { steps, current: stepsCurrent, error: stepsError } = useSteps(set, rev, unticked);

  const list = data?.suggestions ?? [];
  const chosenSteps = steps.filter((s) => !s.problem && !unticked.has(stepKey(set!.id, s.n)));
  /** A row for a new category can't go without the step that creates it. */
  const needs = (s: AssistantSuggestion) => (s.made && !(s.made.setId === set?.id && chosenSteps.some((x) => x.n === s.made!.step)) ? `Needs ${s.made.name}` : null);
  const chosen = list.filter((s) => !s.stale && !needs(s) && !unticked.has(s.id));
  const leaveOut = list.filter((s) => !s.stale && (needs(s) || unticked.has(s.id))).map((s) => s.id);
  const leaveOutSteps = steps.filter((s) => s.problem || unticked.has(stepKey(set!.id, s.n))).map((s) => s.n);
  const total = list.length + steps.length;
  const picked = chosen.length + chosenSteps.length;
  const key = canEdit && total && stepsCurrent ? JSON.stringify([rev, leaveOut, leaveOutSteps]) : null;
  const outcome = useOutcome(key, { leaveOut, leaveOutSteps, ...(accountId ? { account: accountId } : {}) });

  const heading = "tw:m-0 tw:text-xl tw:font-bold";
  const problem = error ?? stepsError ?? outcome.error;
  const alert = problem && (
    <p role="alert" className="tw:m-0 tw:text-sm tw:text-destructive">
      {data ? problem : `Couldn't load the suggestions: ${problem}`}
    </p>
  );
  if (!data) return <div className="tw:flex tw:flex-col tw:gap-4">{alert ?? <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Loading…</p>}</div>;
  if (!total)
    return (
      <div className="tw:flex tw:flex-col tw:gap-4">
        {alert}
        <h1 className={heading}>No suggestions</h1>
      </div>
    );

  const origins = [...list.map((s) => suggester(s.origin)), ...(set ? [suggester(set.origin)] : [])];
  const tick = (ids: string[], on: boolean) =>
    setUnticked((was) => {
      const next = new Set(was);
      for (const id of ids) {
        if (on) next.delete(id);
        else next.add(id);
      }
      return next;
    });

  const refused = new Map((outcome.current ? outcome.figures!.refused : []).map((r) => [r.id, r.reason]));
  const suggestionRow = (s: AssistantSuggestion): ReviewRow => ({
    id: s.id,
    label: `${subject(s)}${s.row ? `, ${showDate(s.row.date)}, ${money(s.row.amount)}` : ""}`,
    ticked: !unticked.has(s.id),
    unusable: !!(s.stale || needs(s)),
    content: <Suggestion s={s} wide={wide} blocked={s.stale ?? needs(s)} refused={refused.get(s.id)} nameOf={nameOf} />,
  });
  const stepRow = (s: CategoryStepView): ReviewRow => ({
    id: stepKey(set!.id, s.n),
    label: stepWords(s),
    ticked: !unticked.has(stepKey(set!.id, s.n)),
    unusable: !!s.problem,
    content: <Step step={s} wide={wide} />,
  });
  const toGroup = (g: Grouped): ReviewGroup => ({
    id: g.id,
    title: g.title,
    ...(g.groups ? { groups: g.groups.map(toGroup) } : { rows: g.steps ? g.steps.map(stepRow) : g.rows!.map(suggestionRow) }),
  });

  const apply = async () => {
    setBusy(true);
    const asked = chosen.length + chosenSteps.length;
    try {
      await run(
        {
          type: "applySuggestions",
          items: chosen.map((s) => ({ id: s.id, version: s.version })),
          ...(chosenSteps.length ? { categories: { id: set!.id, version: set!.version, basis: set!.basis, leaveOut: leaveOutSteps } } : {}),
        },
        (r: ApplySuggestionsResult) => appliedWords(r.applied, asked - r.applied),
      );
    } finally {
      setBusy(false);
      setAgain((n) => n + 1);
    }
  };
  const dismiss = async () => {
    setBusy(true);
    const ids = [...list.map((s) => s.id), ...(set ? [set.id] : [])];
    try {
      await batch(async (exec) => {
        for (let i = 0; i < ids.length; i += DISMISS_MAX) await exec({ type: "dismissProposals", ids: ids.slice(i, i + DISMISS_MAX) });
      }, `Dismissed ${num(total)}`);
    } finally {
      setBusy(false);
      setAgain((n) => n + 1);
    }
  };

  return (
    <div className="tw:flex tw:max-w-[1200px] tw:flex-col tw:gap-4">
      <div className="tw:flex tw:flex-wrap tw:items-baseline tw:gap-x-3">
        <h1 className={heading}>{titleWords(total, origins)}</h1>
        {accountId && <span className="tw:text-sm tw:text-muted-foreground">{names.get(accountId)}</span>}
      </div>
      {alert}
      <ReviewList groups={grouped(list, steps).map(toGroup)} canEdit={canEdit} onTick={tick} />
      {canEdit && (
        <Bar figures={outcome.figures} pending={!outcome.current} nameOf={nameOf}>
          <Button variant="primary" size="control" disabled={busy || !outcome.current || !picked} onClick={apply}>
            Apply {num(picked)}
          </Button>
          <Button variant="outline" size="control" disabled={busy} onClick={dismiss}>
            Dismiss
          </Button>
        </Bar>
      )}
    </div>
  );
}

/** The bar that stays at the bottom: what the ticked ones change in the figures, then the buttons. */
function Bar({ figures, pending, nameOf, children }: { figures: SuggestionsOutcome | null; pending: boolean; nameOf: NameOf; children: ReactNode }) {
  const [all, setAll] = useState(false);
  const off = (s: SuggestionsOutcome["accounts"][number]["now"]) => s.check?.difference;
  const accounts = (figures?.accounts ?? []).filter((a) => off(a.now) !== undefined && off(a.after) !== undefined && off(a.now) !== off(a.after));
  const distribute = figures?.toDistribute && figures.toDistribute.now !== figures.toDistribute.after ? figures.toDistribute : null;
  const more = accounts.length - ACCOUNTS_SHOWN;
  return (
    <div className="tw:sticky tw:bottom-3 tw:z-10 tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-3 tw:rounded-xl tw:border tw:border-border tw:bg-card tw:p-3 tw:shadow-lg">
      <div aria-live="polite" aria-busy={pending} className={`tw:flex tw:max-h-[30dvh] tw:min-w-0 tw:flex-col tw:overflow-y-auto tw:text-xs tw:text-muted-foreground tw:tabular-nums ${pending ? "tw:opacity-60" : ""}`}>
        {(all ? accounts : accounts.slice(0, ACCOUNTS_SHOWN)).map((a) => (
          <span key={a.accountId}>
            {nameOf(a.accountId, a.name)} difference from bank: <Change from={off(a.now)!} to={off(a.after)!} />
          </span>
        ))}
        {more > 0 && !all && (
          <button type="button" onClick={() => setAll(true)} className="tw:m-0 tw:cursor-pointer tw:self-start tw:border-0 tw:bg-transparent tw:p-0 tw:text-xs tw:text-muted-foreground tw:underline tw:pointer-coarse:min-h-11">
            {num(more)} more
          </button>
        )}
        {distribute && (
          <span>
            To distribute: <Change from={distribute.now} to={distribute.after} />
          </span>
        )}
      </div>
      <div className="tw:ml-auto tw:flex tw:gap-2">{children}</div>
    </div>
  );
}

/** "$18.00 → $0.00", never broken inside an amount. */
const Change = ({ from, to }: { from: number; to: number }) => (
  <span className="tw:inline-block tw:whitespace-nowrap">
    {money(from)} → {money(to)}
  </span>
);

type NameOf = (id: string, otherwise: string) => string;

const QUIET = "tw:text-xs tw:text-muted-foreground";
const WARN = "tw:text-xs tw:font-semibold tw:text-warning";
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The columns on a wide screen; the second line of a pair lines up under the first. */
const COLUMNS = "tw:grid tw:grid-cols-[6rem_minmax(0,1.4fr)_minmax(0,1fr)_6rem_minmax(0,1.7fr)_minmax(0,1.5fr)] tw:items-center tw:gap-x-3";

function Step({ step: s, wide }: { step: CategoryStepView; wide: boolean }) {
  return (
    <div className={wide ? "tw:grid tw:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] tw:items-center tw:gap-x-3 tw:py-1.5" : "tw:flex tw:flex-col tw:py-1"}>
      <span className="tw:flex tw:min-w-0 tw:flex-col">
        <span className="tw:break-words">
          {stepParts(s).map((p, i) => (p.bold ? <b key={i} className="tw:font-semibold">{p.text}</b> : <span key={i}>{p.text}</span>))}
        </span>
        {stepFlags(s).map((f) => (
          <span key={f} className={WARN}>
            {f}
          </span>
        ))}
      </span>
      <span className="tw:flex tw:min-w-0 tw:flex-col">
        {s.reason && <span className={`tw:break-words ${QUIET}`}>{s.reason}</span>}
        {s.problem && <span className={WARN}>{s.problem}</span>}
      </span>
    </div>
  );
}

/** A suggestion: the row it is about, what changes, and why. A duplicate or transfer shows both rows. */
function Suggestion({ s, wide, blocked, refused, nameOf }: { s: AssistantSuggestion; wide: boolean; blocked: string | null; refused?: string; nameOf: NameOf }) {
  const short = (t: SuggestionRow | null) => t && { ...t, account: nameOf(t.accountId, t.account) };
  const first = s.add ? { date: s.add.date, payee: s.add.payee, bankDescription: null, account: nameOf(s.add.accountId, s.add.account), amount: s.add.amount } : short(s.row);
  const change = (
    <span className="tw:flex tw:min-w-0 tw:flex-col">
      {changes(s).map((c, i) => (
        <span key={i} className="tw:break-words" title={c.title}>
          {c.label && <span className={`${QUIET} tw:mr-1`}>{c.label}</span>}
          {c.old !== undefined && <del className="tw:mr-1.5 tw:text-muted-foreground">{c.old}</del>}
          <span>{c.new}</span>
        </span>
      ))}
      {s.kind === "delete" && s.other && <span className={QUIET}>Leaves the other side in {nameOf(s.other.accountId, s.other.account)} unlinked</span>}
      {s.rowPeer && <span className={QUIET}>Also removes its copy in {nameOf(s.rowPeer.accountId, s.rowPeer.account)}</span>}
    </span>
  );
  const why = (
    <span className="tw:flex tw:min-w-0 tw:flex-col">
      {s.reason && <span className={`tw:break-words ${QUIET}`}>{s.reason}</span>}
      {blocked && <span className={WARN}>{capital(blocked)}</span>}
      {!blocked && refused && <span className={WARN}>{capital(refused)}</span>}
    </span>
  );
  const pair = s.kind === "duplicate" || s.kind === "link" || s.kind === "unlink" ? short(s.other) : null;
  const pairWord = s.kind === "duplicate" ? "Keep" : "With";
  return (
    <div className={`tw:flex tw:flex-col tw:py-1 ${pair && !wide ? "tw:gap-1" : ""}`}>
      {/* On a narrow screen the reason goes under both rows of a pair. */}
      <Line t={first} wide={wide} change={change} why={pair && !wide ? undefined : why} />
      {pair && <Line t={pair} wide={wide} change={<span>{pairWord}</span>} why={wide ? undefined : why} />}
    </div>
  );
}

type Shown = Pick<SuggestionRow, "date" | "payee" | "bankDescription" | "account" | "amount">;

/** One transaction on a suggestion's row. On a narrow screen the account goes under the payee, then the change. */
function Line({ t, wide, change, why }: { t: Shown | null; wide: boolean; change: ReactNode; why?: ReactNode }) {
  if (!t)
    return (
      <div className="tw:flex tw:flex-col">
        <span className={QUIET}>The transaction is gone</span>
        {change}
        {why}
      </div>
    );
  const payee = t.payee ?? t.bankDescription ?? "Typed by hand";
  const who = (
    <span className="tw:flex tw:min-w-0 tw:flex-col">
      <span className="tw:truncate" title={payee}>
        {payee}
      </span>
      {t.bankDescription && (
        <span className={`tw:truncate ${QUIET}`} title={t.bankDescription}>
          {t.bankDescription}
        </span>
      )}
    </span>
  );
  const date = <span className="tw:tabular-nums">{showDate(t.date)}</span>;
  const amount = <span className="tw:flex-none tw:text-right tw:whitespace-nowrap tw:tabular-nums">{money(t.amount)}</span>;
  if (wide)
    return (
      <div className={COLUMNS}>
        {date}
        {who}
        <span className={`tw:truncate ${QUIET}`} title={t.account}>
          {t.account}
        </span>
        {amount}
        {change}
        {why}
      </div>
    );
  return (
    <div className="tw:flex tw:flex-col">
      <div className="tw:flex tw:items-start tw:justify-between tw:gap-3">
        {who}
        {amount}
      </div>
      <span className={`tw:flex tw:gap-2 ${QUIET}`}>
        {date}
        <span className="tw:min-w-0 tw:truncate">{t.account}</span>
      </span>
      {change}
      {why}
    </div>
  );
}
