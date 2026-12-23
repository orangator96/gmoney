import { useEffect, useState } from "react";
import { api, money, type TransferCandidate, type Tx } from "../api.ts";
import { showDate } from "../dates.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import type { Run } from "./types.ts";

/** Each press of "Widen search" looks further in time and in amount. */
export const SEARCHES = [
  { days: 7, within: 2500 },
  { days: 30, within: 10_000 },
  { days: 90, within: 25_000 },
];

type Choice = { kind: "link"; candidate: TransferCandidate } | { kind: "expected" | "history" | "not" };

const shift = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const card = "tw:flex tw:items-start tw:gap-3 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:p-3 tw:text-sm";
const heading = "tw:m-0 tw:text-xs tw:font-semibold tw:text-muted-foreground";

/**
 * "Find the other side" of a transfer (docs/mockups/FindMatch.dc.html). Only equal and opposite amounts can be linked;
 * a near amount is listed with its difference so the user can see what's there.
 */
export function FindTransfer({ t, accounts, run, onClose }: { t: Tx; accounts: { id: string; name: string }[]; run: Run; onClose: () => void }) {
  const [level, setLevel] = useState(0);
  const [accountId, setAccountId] = useState("");
  const [found, setFound] = useState<TransferCandidate[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const { days, within } = SEARCHES[level];

  useEffect(() => {
    let live = true;
    setFound(null);
    setFailed(null);
    setChoice(null);
    api.transferCandidates(t.id, { days, within, accountId: accountId || undefined }).then(
      (r) => {
        if (!live) return;
        setFound(r.candidates);
        const first = r.candidates.find((c) => c.difference === 0);
        if (first) setChoice({ kind: "link", candidate: first });
      },
      (e: Error) => {
        if (live) setFailed(e.message);
      },
    );
    return () => {
      live = false;
    };
  }, [t.id, t.version, days, within, accountId]);

  const submit = async () => {
    if (!choice || busy) return;
    setBusy(true);
    const done =
      choice.kind === "link"
        ? await run({ type: "linkTransfer", id: t.id, version: t.version, otherId: choice.candidate.id, otherVersion: choice.candidate.version }, "Linked as a transfer. Similar ones will link automatically.")
        : choice.kind === "not"
          ? await run({ type: "notTransfer", id: t.id, version: t.version }, "Not a transfer")
          : await run({ type: "setTransferWait", id: t.id, version: t.version, until: choice.kind === "history" ? "history" : "account" }, choice.kind === "history" ? "Counted as a transfer" : "Waiting for that account");
    setBusy(false);
    if (done !== undefined) onClose();
  };

  const mine = accounts.find((a) => a.id === t.account_id);
  const others = accounts.filter((a) => a.id !== t.account_id);
  const option = (kind: "expected" | "history" | "not", title: string, more: string) => (
    <label className={card}>
      <input type="radio" name="other-side" className="tw:mt-1" checked={choice?.kind === kind} onChange={() => setChoice({ kind })} />
      <span>
        <b>{title}</b>
        <br />
        <span className="tw:text-secondary-foreground">{more}</span>
      </span>
    </label>
  );

  return (
    <Modal label="Find the other side of this transfer" onClose={onClose} locked={busy}>
      <div className="modal tw:flex tw:max-w-[480px] tw:flex-col tw:gap-3">
        <div className="tw:flex tw:items-start tw:gap-3">
          <div className="tw:min-w-0 tw:flex-1">
            <div className="tw:text-xs tw:text-muted-foreground">Looks like a transfer, but no match was found</div>
            <h1 className="tw:m-0 tw:text-xl tw:font-bold">Find the other side</h1>
          </div>
          <Button variant="icon" size="icon" aria-label="Close" title="Close" onClick={onClose}>
            ✕
          </Button>
        </div>
        <div className="tw:flex tw:items-start tw:gap-3 tw:rounded-lg tw:border tw:border-border tw:bg-background tw:p-3 tw:text-sm">
          <div className="tw:min-w-0 tw:flex-1">
            <b>{mine?.name ?? t.account}</b>
            <div className="tw:[overflow-wrap:anywhere] tw:text-xs tw:text-secondary-foreground">{t.bank_description}</div>
          </div>
          <div className="tw:text-right tw:tabular-nums">
            <div>{money(t.amount)}</div>
            <div className="tw:text-xs tw:text-muted-foreground">{showDate(t.date)}</div>
          </div>
        </div>
        <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:text-xs tw:text-secondary-foreground">
          <span>
            {t.amount < 0 ? "+" : "−"}
            {money(Math.abs(t.amount))} ± {money(within)}
          </span>
          <span className="tw:tabular-nums">
            {showDate(shift(t.date, -days))} – {showDate(shift(t.date, days))}
          </span>
          <select aria-label="Account to search" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">All other accounts</option>
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          {level < SEARCHES.length - 1 && (
            <Button variant="outline" size="inline" onClick={() => setLevel(level + 1)}>
              Widen search
            </Button>
          )}
        </div>

        <h2 className={heading}>Likely matches</h2>
        {failed && <p className="tw:m-0 tw:text-sm tw:text-destructive">Couldn't search: {failed}</p>}
        {!failed && !found && <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Searching…</p>}
        {found?.length === 0 && <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">None found.</p>}
        {found?.map((c) => {
          const linkable = c.difference === 0;
          const why = [linkable ? "Same amount" : `${money(Math.abs(c.difference))} ${c.difference < 0 ? "less" : "more"}, so it can't be linked`, ...c.reasons].join(" · ");
          return (
            <label key={c.id} className={cn(card, !linkable && "tw:text-muted-foreground")}>
              <input type="radio" name="other-side" className="tw:mt-1" disabled={!linkable} checked={choice?.kind === "link" && choice.candidate.id === c.id} onChange={() => setChoice({ kind: "link", candidate: c })} />
              <span className="tw:min-w-0 tw:flex-1">
                <b>{c.account}</b> · {showDate(c.date)}
                <br />
                <span className="tw:[overflow-wrap:anywhere] tw:text-xs">{c.description}</span>
                <br />
                <span className="tw:text-xs tw:text-secondary-foreground">{why}</span>
              </span>
              <span className="tw:whitespace-nowrap tw:tabular-nums">
                {c.amount > 0 ? "+" : ""}
                {money(c.amount)}
              </span>
            </label>
          );
        })}

        <h2 className={heading}>Or</h2>
        {option("expected", "The other account isn't in gmoney yet", "This waits as a transfer until that account's transactions arrive.")}
        {option("history", "The other side is older than that account's history", "Counts as a transfer, and pairs if older history is imported.")}
        {option("not", "It isn't a transfer", "Give it a category instead.")}

        {choice?.kind === "link" && t.bank_description && (
          <p className="tw:m-0 tw:text-xs tw:text-muted-foreground">
            gmoney will remember this pair: future “{t.bank_description}” rows will match {choice.candidate.account} {t.amount < 0 ? "deposits" : "withdrawals"} on their own.
          </p>
        )}
        <div className="tw:flex tw:justify-end tw:gap-2">
          <Button variant="ghost" size="control" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="control" disabled={!choice || busy} onClick={submit}>
            {choice?.kind === "link" ? "Link as transfer" : "Save"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
