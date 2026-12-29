// The fixes assistants suggested for an account, inside the Reconcile panel (docs/mockups/ReconcileFixes.dc.html).
// The server says what each fix is, which can't be applied, and what the ticked ones would leave; this only shows it.
import { useEffect, useState } from "react";
import { api, money, num, type Account, type AccountOutcome, type Brought, type Fixes, type FixView, type Tx } from "./api.ts";
import { showDate, showMoment } from "./dates.ts";
import { fixWord } from "./fixWords.ts";
import { SourceMark, type Run } from "./transactions/index.ts";
import { Button } from "./ui/button.tsx";

export interface FixesState {
  data: Fixes;
  /** The fixes that will be applied: ticked, and not out of date. */
  ticked: FixView[];
  /** The numbers shown aren't for the ticks yet. */
  pending: boolean;
  toggle: (id: string) => void;
}

/**
 * The account's fixes and what the ticked ones would do, asked again when a tick or the account changes.
 * Null until there is something to show. Every tick starts on, so a fix suggested while the panel is open is ticked.
 */
export function useFixes(account: Account): { fixes: FixesState | null; error: string | null } {
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [answer, setAnswer] = useState<{ data: Fixes; unticked: ReadonlySet<string> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const waiting = !!account.fixes;
  useEffect(() => {
    if (!waiting) {
      setAnswer(null);
      return;
    }
    let stale = false;
    (async () => {
      // Which to ask for is every fix but the unticked ones, so their ids are needed first.
      const wanted = (list: Fixes) => list.fixes.map((f) => f.id).filter((id) => !unticked.has(id));
      let ids = unticked.size ? wanted(await api.fixes(account.id, [])) : undefined;
      let data = await api.fixes(account.id, ids);
      // One suggested between the two requests is listed and ticked but not in the numbers, so ask with it.
      while (!stale && ids && wanted(data).some((id) => !ids!.includes(id))) {
        ids = wanted(data);
        data = await api.fixes(account.id, ids);
      }
      if (!stale) {
        setAnswer({ data, unticked });
        setError(null);
      }
    })().catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [account, unticked, waiting]);

  if (!waiting || !answer?.data.fixes.length) return { fixes: null, error: waiting ? error : null };
  const toggle = (id: string) =>
    setUnticked((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const { data } = answer;
  return {
    fixes: { data, ticked: data.fixes.filter((f) => !f.stale && !unticked.has(f.id)), pending: answer.unticked !== unticked || !!error, toggle },
    error,
  };
}

/** The ids of the rows that a fix in the list would change, so a cause about one isn't shown a second time. */
export const rowsInFixes = (f: FixesState | null) =>
  new Set((f?.data.fixes ?? []).filter((x) => !x.stale).flatMap((x) => [x.remove, x.keep, x.row, x.removeOther, x.keepOther].flatMap((t) => (t ? [t.id] : []))));

/** The rows the ticked fixes mark cleared or remove. A kept copy stays as it is, so it isn't one. */
export const rowsSettled = (f: FixesState | null) =>
  new Set((f?.ticked ?? []).flatMap((x) => [x.row, x.remove, x.removeOther].flatMap((t) => (t ? [t.id] : []))));

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const bankText = (t: Tx) => t.bank_description ?? (t.payee ? `${t.payee} (typed by hand)` : "Typed by hand");
const broughtTitle = (by: Brought[] | undefined) => (by?.length ? by.map((b) => `${b.label}, ${showMoment(b.at)}`).join("\n") : "Typed by hand");
const suggester = (o: FixView["origin"]) => `Suggested by ${o.name}${o.model ? `, ${o.model}` : ""}`;

/** One fix: its tick, and a body that opens the transaction it is about. */
function Fix({ fix: f, canEdit, ticked, onToggle, open, accountName }: { fix: FixView; canEdit: boolean; ticked: boolean; onToggle: () => void; open: (id: string) => void; accountName: (id: string) => string }) {
  const t = f.keep ?? f.row ?? f.remove;
  const payee = f.add ? f.add.payee : (t?.payee ?? "A transaction");
  const date = f.add?.date ?? t?.date;
  const amount = f.add?.amount ?? t?.amount;
  const Label = ({ children }: { children: string }) => <b className="tw:w-13 tw:flex-none tw:font-semibold">{children}</b>;
  const line = (label: string, text: string, title?: string) => (
    <span className="tw:flex tw:gap-2 tw:text-xs tw:text-secondary-foreground" title={title}>
      <Label>{label}</Label>
      <span className="tw:min-w-0 tw:truncate">{text}</span>
    </span>
  );
  const body = (
    <>
      <span className="tw:flex tw:w-full tw:justify-between tw:gap-3 tw:text-sm">
        {/* A long payee is cut; the date never is. */}
        <span className="tw:flex tw:min-w-0 tw:gap-1">
          <b className="tw:truncate tw:font-semibold">{payee}</b>
          {date && <span className="tw:flex-none tw:text-muted-foreground">· {showDate(date)}</span>}
        </span>
        {amount !== undefined && <span className="tw:flex-none tw:tabular-nums">{money(amount)}</span>}
      </span>
      {f.kind === "duplicate" && f.remove && line("Remove", bankText(f.remove), broughtTitle(f.brought?.remove))}
      {f.kind === "duplicate" && f.keep && !f.stale && line("Keep", bankText(f.keep), broughtTitle(f.brought?.keep))}
      {f.kind === "cleared" && <span className="tw:text-xs tw:font-semibold tw:text-secondary-foreground">Mark cleared</span>}
      {f.add && line("Add", [f.add.categoryPath, f.add.memo].filter(Boolean).join(" · ") || "A new transaction")}
      {f.removeOther && !f.stale && <span className="tw:text-xs tw:text-muted-foreground">⇄ Also removes its copy in {accountName(f.removeOther.account_id)}</span>}
      {f.stale && <span className="tw:text-xs tw:font-semibold tw:text-warning">{capital(f.stale)}</span>}
    </>
  );
  const dim = f.stale || !ticked ? "tw:opacity-60" : "";
  return (
    <li className="tw:flex tw:items-start tw:gap-2 tw:border-t tw:border-border tw:px-3 tw:py-2 tw:first:border-t-0">
      {canEdit && (
        <label className="tw:flex tw:flex-none tw:pt-0.5 tw:pointer-coarse:-my-2 tw:pointer-coarse:-ml-3 tw:pointer-coarse:size-11 tw:pointer-coarse:items-start tw:pointer-coarse:justify-center tw:pointer-coarse:pt-2.5">
          <input type="checkbox" className="tw:m-0 tw:size-4 tw:accent-primary" checked={ticked} disabled={!!f.stale} onChange={onToggle} aria-label={`Apply the fix for ${payee}${date ? `, ${showDate(date)}` : ""}${amount === undefined ? "" : `, ${money(amount)}`}`} />
        </label>
      )}
      {t ? (
        <Button variant="ghost" className={`tw:min-w-0 tw:flex-1 tw:flex-col tw:items-stretch tw:gap-0.5 ${dim}`} title="Open the transaction" onClick={() => open(t.id)}>
          {body}
        </Button>
      ) : (
        <span className={`tw:flex tw:min-w-0 tw:flex-1 tw:flex-col tw:gap-0.5 ${dim}`}>{body}</span>
      )}
    </li>
  );
}

/** The fixes, grouped by the reason given for them. */
export function FixList({ fixes, canEdit, open }: { fixes: FixesState; canEdit: boolean; open: (id: string) => void }) {
  const { data, ticked, toggle } = fixes;
  const groups = new Map<string, FixView[]>();
  for (const f of data.fixes) groups.set(f.reason, [...(groups.get(f.reason) ?? []), f]);
  const names = new Map(data.accounts.map((a) => [a.accountId, a.name]));
  const on = new Set(ticked.map((f) => f.id));
  const suggesters = [...new Set(data.fixes.map((f) => suggester(f.origin)))].join("; ");
  return (
    <section aria-label="Suggested fixes" className="tw:flex tw:flex-col tw:gap-3">
      <h2 className="tw:m-0 tw:flex tw:items-center tw:gap-2 tw:text-sm tw:font-semibold">
        <SourceMark source="model" label={suggesters} />
        Glen suggests {fixWord(data.fixes.length)}
      </h2>
      {[...groups].map(([reason, list]) => (
        <div key={reason} className="tw:flex tw:flex-col tw:gap-1">
          <h3 className="tw:m-0 tw:flex tw:justify-between tw:gap-3 tw:text-xs tw:font-semibold">
            <span className="tw:min-w-0 tw:break-words">{reason}</span>
            <span className="tw:flex-none tw:text-muted-foreground">{num(list.length)}</span>
          </h3>
          <ul className="tw:m-0 tw:list-none tw:overflow-hidden tw:rounded-xl tw:border tw:border-border tw:bg-card tw:p-0">
            {list.map((f) => (
              <Fix key={f.id} fix={f} canEdit={canEdit} ticked={on.has(f.id) || (!canEdit && !f.stale)} onToggle={() => toggle(f.id)} open={open} accountName={(id) => names.get(id) ?? "another account"} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** What one side of "now → after" says: the bank check where there is one, else the total. */
const standing = (s: AccountOutcome["now"]) => (!s.check ? money(s.total) : s.check.agrees ? "Agrees" : s.check.difference ? `Off by ${money(Math.abs(s.check.difference))}` : "Not marked cleared");

/** The bar that stays at the bottom of the panel: what the ticked fixes would leave, and applying or dismissing them. */
export function FixBar({ fixes, run, busy, act }: { fixes: FixesState; run: Run; busy: boolean; act: (work: () => Promise<unknown>) => void }) {
  const { data, ticked, pending } = fixes;
  // With nothing that can be ticked, Dismiss is how the out-of-date ones are cleared away.
  const dismiss = ticked.length ? ticked : data.fixes.every((f) => f.stale) ? data.fixes : [];
  const apply = () =>
    act(() =>
      run(
        { type: "applyFixes", fixes: ticked.map((f) => ({ id: f.id, version: f.version })), expected: data.accounts.map((a) => ({ accountId: a.accountId, total: a.after.total })) },
        `Applied ${fixWord(ticked.length)}`,
      ),
    );
  return (
    <div className="tw:sticky tw:-bottom-6 tw:z-10 tw:-mx-6 tw:mt-auto tw:-mb-6 tw:flex tw:flex-col tw:gap-3 tw:border-t tw:border-border tw:bg-card tw:px-6 tw:pt-3 tw:pb-4">
      <div aria-live="polite" aria-busy={pending} className={`tw:flex tw:max-h-[30dvh] tw:flex-col tw:gap-1 tw:overflow-y-auto tw:text-sm ${pending ? "tw:opacity-60" : ""}`}>
        <h2 className="tw:m-0 tw:text-xs tw:font-semibold">After these fixes</h2>
        {data.accounts.map((a) => (
          // Where the two don't fit on one line, the numbers go under the name.
          <div key={a.accountId} className="tw:flex tw:flex-wrap tw:justify-between tw:gap-x-3">
            <span className="tw:max-w-full tw:truncate" title={a.name}>{a.name}</span>
            <span className="tw:ml-auto tw:flex-none tw:tabular-nums">
              <span className="tw:text-muted-foreground">{standing(a.now)} →</span>{" "}
              <b className={`tw:font-semibold ${!a.after.check ? "" : a.after.check.agrees ? "tw:text-success" : "tw:text-destructive"}`}>{standing(a.after)}</b>
            </span>
          </div>
        ))}
      </div>
      <div className="tw:flex tw:gap-2">
        <Button variant="primary" size="control" disabled={busy || pending || !ticked.length} onClick={apply}>
          Apply {fixWord(ticked.length)}
        </Button>
        <Button variant="ghost" size="control" disabled={busy || pending || !dismiss.length} onClick={() => act(() => run({ type: "dismissProposals", ids: dismiss.map((f) => f.id) }, `Dismissed ${fixWord(dismiss.length)}`))}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
