import { useEffect, useState } from "react";
import { MOVE_REFUSALS, api, money, num, type Account, type MovePreview, type Tx } from "../api.ts";
import { accountLabel } from "../accountLabel.ts";
import { showDate } from "../dates.ts";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { payeeName } from "./rowState.ts";
import type { Run } from "./types.ts";

/**
 * Move rows to another account (docs/mockups/MoveTransactions.dc.html). Both totals, the rows that stay and why, and
 * the move itself all come from the server's preview: nothing is worked out here.
 */
export function MoveDialog(p: {
  ids: string[];
  /** The loaded rows, to name those that stay and to grey out the accounts they can't go to. */
  rows: Tx[];
  accounts: Account[];
  closedAccounts: { id: string; name: string }[];
  full: boolean;
  run: Run;
  onClose: () => void;
  onMoved: () => void;
}) {
  // Held from when it opened: the list behind may change while it is open.
  const [ids] = useState(p.ids);
  const [rows] = useState(() => new Map(p.rows.map((t) => [t.id, t])));
  const chosen = ids.flatMap((id) => rows.get(id) ?? []);
  const single = ids.length === 1 ? chosen[0] : undefined;

  /** What holds for any account: which rows can't move at all. */
  const [base, setBase] = useState<MovePreview | null>(null);
  const [to, setTo] = useState("");
  const [preview, setPreview] = useState<MovePreview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(null);
    setPreview(null);
    api
      .movePreview(ids, to || null)
      .then((r) => {
        if (!live) return;
        if (to) setPreview(r);
        else setBase(r);
      })
      .catch((e) => live && setFailed((e as Error).message));
    return () => {
      live = false;
    };
  }, [ids, to]);

  const shown = to ? preview : base;
  const refused = (shown ?? base)?.refused ?? [];
  const count = shown ? shown.rows.length : base?.rows.length;
  // Nothing can go anywhere: there is no account to choose.
  const stuck = !!base && !base.rows.length;
  
  const title = ids.length === 1 || count === 1 ? "Move transaction" : count ? `Move ${num(count)} transactions` : "Move transactions";
  /** An account's name without the bank and digits a sync puts into it. */
  const shortName = (id: string, name: string) => {
    const a = p.accounts.find((x) => x.id === id);
    return a ? accountLabel(a).name : name;
  };

  // Where the chosen rows are now, and which side of the budget: neither is somewhere to move them to.
  const sources = new Set(chosen.map((t) => t.account_id));
  const budgets = new Set(p.accounts.filter((a) => sources.has(a.id)).map((a) => a.on_budget));
  const unusable = (a: Account) => sources.has(a.id) || (budgets.size > 0 && !budgets.has(a.on_budget));

  const move = async () => {
    if (!preview?.rows.length) return;
    setBusy(true);
    const done = await p.run({ type: "moveTransactions", rows: preview.rows, accountId: to }, (r) => `Moved ${num(r.moved)} to ${shortName(to, "")}`);
    if (done) p.onMoved();
    // A refusal has been said, over newer data than this preview: start over rather than send it again.
    p.onClose();
  };

  return (
    <Modal label={title} onClose={p.onClose} locked={busy} className={p.full ? "phone-full" : undefined}>
      <div
        className={cn(
          "tw:box-border tw:flex tw:w-full tw:flex-col tw:gap-4 tw:bg-card tw:p-6 tw:text-sm",
          p.full ? "tw:min-h-0 tw:flex-1 tw:overflow-auto tw:p-4" : "tw:max-w-[440px] tw:rounded-2xl tw:shadow-lg",
        )}
      >
        <div className="tw:flex tw:items-center">
          <h1 className="tw:m-0 tw:flex-1 tw:text-xl tw:font-bold">{title}</h1>
          <Button variant="icon" size="icon" className="tw:-mr-2" aria-label="Close" title="Close (Esc)" disabled={busy} onClick={p.onClose}>
            <Icon name="close" />
          </Button>
        </div>

        {single && !stuck && (
          <div className="tw:flex tw:items-baseline tw:justify-between tw:gap-3">
            <span className="tw:min-w-0 tw:[overflow-wrap:anywhere]">
              <span className="tw:block tw:font-semibold">{payeeName(single)}</span>
              <span className="tw:block tw:text-xs tw:text-muted-foreground">{showDate(single.date)}</span>
            </span>
            <span className="tw:tabular-nums">{money(single.amount)}</span>
          </div>
        )}

        {failed && <p className="tw:m-0 tw:text-destructive">{failed}</p>}
        {!base && !failed && <p className="tw:m-0 tw:text-muted-foreground">Loading…</p>}

        {base && !stuck && (
          <label className="tw:flex tw:items-center tw:gap-3">
            <span className="tw:w-10 tw:flex-none tw:text-xs tw:font-semibold tw:text-muted-foreground">To</span>
            <select
              className="tw:h-8 tw:w-full tw:min-w-0 tw:rounded-md tw:border tw:border-input tw:bg-card tw:px-2 tw:text-sm tw:text-foreground tw:pointer-coarse:h-11"
              value={to}
              disabled={busy}
              onChange={(e) => setTo(e.target.value)}
            >
              <option value="" disabled>
                Choose an account
              </option>
              {p.accounts.map((a) => {
                const label = accountLabel(a);
                return (
                  <option key={a.id} value={a.id} disabled={unusable(a)}>
                    {label.digits ? `${label.name} ${label.digits}` : label.name}
                  </option>
                );
              })}
              {p.closedAccounts.map((a) => (
                <option key={a.id} value={a.id} disabled>
                  {a.name} (closed)
                </option>
              ))}
            </select>
          </label>
        )}

        {to && !stuck && !failed && <Totals preview={preview} sources={[...sources]} to={to} name={shortName} />}

        {!!preview?.possibleDuplicates && (
          <p className="tw:m-0 tw:rounded-lg tw:bg-warning-soft tw:px-3 tw:py-2">
            {num(preview.possibleDuplicates)} may already be there. You can merge {preview.possibleDuplicates === 1 ? "it" : "them"} after.
          </p>
        )}

        <Stays refused={refused} rows={rows} name={shortName} />

        <div className="tw:flex tw:justify-end tw:gap-2">
          {stuck || (failed && !to) ? (
            <Button variant="outline" size="control" onClick={p.onClose}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="control" disabled={busy} onClick={p.onClose}>
                Cancel
              </Button>
              <Button variant="primary" size="control" disabled={busy || !preview?.rows.length} onClick={move}>
                {ids.length > 1 && count ? `Move ${num(count)}` : "Move"}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

type Name = (id: string, name: string) => string;

/** Each account's total before and after; "…" until the server says. */
function Totals({ preview, sources, to, name }: { preview: MovePreview | null; sources: string[]; to: string; name: Name }) {
  const lines =
    preview?.accounts.map((a) => ({ id: a.id, name: name(a.id, a.name), before: money(a.before), after: money(a.after) })) ??
    [...sources, to].map((id) => ({ id, name: name(id, ""), before: "…", after: "…" }));
  if (!lines.length) return null;
  return (
    <div className="tw:grid tw:grid-cols-[minmax(0,1fr)_auto_auto_auto] tw:gap-x-2 tw:gap-y-1 tw:rounded-lg tw:border tw:border-border tw:bg-background tw:p-3 tw:tabular-nums">
      {lines.map((l) => (
        <div key={l.id} className="tw:contents">
          <span className="tw:[overflow-wrap:anywhere]">{l.name}</span>
          <span className="tw:text-right tw:text-muted-foreground">{l.before}</span>
          <span aria-hidden="true" className="tw:text-muted-foreground">
            →
          </span>
          <span className="tw:text-right tw:font-semibold">{l.after}</span>
        </div>
      ))}
    </div>
  );
}

/** The rows that stay, and why. A whole-list selection holds rows that aren't loaded: those are counted by reason. */
function Stays({ refused, rows, name }: { refused: MovePreview["refused"]; rows: Map<string, Tx>; name: Name }) {
  if (!refused.length) return null;
  const known = refused.flatMap((r) => (rows.has(r.id) ? [{ ...r, tx: rows.get(r.id)! }] : []));
  const others = new Map<string, number>();
  for (const r of refused) if (!rows.has(r.id)) others.set(MOVE_REFUSALS[r.reason], (others.get(MOVE_REFUSALS[r.reason]) ?? 0) + 1);
  const accounts = new Set(known.map((r) => r.tx.account));
  const where = known[0] && name(known[0].tx.account_id, known[0].tx.account);
  const one = refused.length === 1;
  const who = one ? "Stays" : `${num(refused.length)} stay`;
  const heading = !others.size && accounts.size === 1 ? `${who} in ${where}` : `${who} where ${one ? "it is" : "they are"}`;
  const item = "tw:grid tw:grid-cols-[minmax(0,1fr)_auto] tw:gap-x-3 tw:border-t tw:border-border tw:px-3 tw:py-2 tw:first:border-t-0";
  const why = "tw:text-xs tw:text-muted-foreground";
  return (
    <div>
      <h2 className="tw:m-0 tw:mb-1 tw:text-xs tw:font-semibold tw:text-muted-foreground">{heading}</h2>
      <ul className="tw:m-0 tw:max-h-60 tw:list-none tw:overflow-auto tw:rounded-lg tw:border tw:border-border tw:p-0">
        {known.map((r) => (
          <li key={r.id} className={item}>
            <span className="tw:[overflow-wrap:anywhere]">{payeeName(r.tx)}</span>
            <span className="tw:text-right tw:tabular-nums">{money(r.tx.amount)}</span>
            <span className={why}>{MOVE_REFUSALS[r.reason]}</span>
          </li>
        ))}
        {[...others].map(([reason, n]) => (
          <li key={reason} className={item}>
            <span>{num(n)} more</span>
            <span />
            <span className={why}>{reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
