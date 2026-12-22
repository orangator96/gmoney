import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { money, parseMoney, type Account, type Category, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import type { NewCategory } from "../categoryPaths.ts";
import { BAD_DATE, showDate, parseDay } from "../dates.ts";
import { DateField } from "../DateField.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { StatusWord } from "../ui/status-word.tsx";
import { CategoryCell } from "./CategoryCell.tsx";
import { DuplicateQuestion, LookalikeQuestion, QuestionLine, RowNotes, rowNotes, TransferQuestion } from "./RowQuestions.tsx";
import { alsoNote, blocked, needsApprove, payeeName, ruleRow } from "./rowState.ts";
import { SplitEditor } from "./SplitEditor.tsx";
import type { Batch, Run } from "./types.ts";

/** The things a row can do, stable across renders so rows that didn't change don't re-render. */
export interface RowHandlers {
  cursor: (id: string) => void;
  check: (id: string) => void;
  picking: (id: string, on: boolean) => void;
  split: (id: string) => void;
  /** Open the details panel on this row, or close it when it's already showing this row. */
  details: (id: string) => void;
  pick: (t: Tx, categoryId: string | null, opts: { approve: boolean; next?: boolean }, create?: NewCategory) => void;
  /** Mark the row as a transfer with another account (picked from the category picker). */
  transfer: (t: Tx, accountId: string, opts: { approve: boolean; next?: boolean }) => void;
  approve: (t: Tx) => void;
}

export const Row = memo(function Row(p: {
  t: Tx;
  showAccount: boolean;
  /** The details button; left out where the panel is docked beside the table. */
  showDetails: boolean;
  compact: boolean;
  categories: Category[];
  /** Open accounts, offered as transfers in the category picker. */
  accounts: Account[];
  suggestion?: Suggestion;
  pointedAt?: Suggestion;
  splitProposal?: ReviewProposal;
  lookalike?: ReviewProposal;
  cursor: boolean;
  checked: boolean;
  picking: boolean;
  splitting: boolean;
  detailing: boolean;
  /** Bumped when E asks this row to start editing its date and amount. */
  editReq: number;
  notify: (text: string, kind?: "info" | "error" | "done" | "trouble") => void;
  h: RowHandlers;
  run: Run;
  batch: Batch;
}) {
  const { t, run, h } = p;
  // A row typed in by hand (no bank record yet): its date and amount are the user's to edit, in place.
  const canEdit = useCanEdit();
  const editable = canEdit && t.hand_entered && t.cleared !== "reconciled";
  const [edit, setEdit] = useState<null | "date" | "amount">(null);
  const [dateText, setDateText] = useState("");
  const [amountText, setAmountText] = useState("");
  const live = useRef(false);
  const begin = (field: "date" | "amount") => {
    setDateText(showDate(t.date));
    setAmountText(signedText(t.amount));
    live.current = true;
    setEdit(field);
  };
  useEffect(() => {
    if (p.editReq && editable) begin("date");
  }, [p.editReq]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Enter or leaving the two fields saves; Escape puts the row back. */
  const finish = (save: boolean) => {
    if (!live.current) return;
    live.current = false;
    setEdit(null);
    if (!save) return;
    const date = parseDay(dateText);
    const amount = parseMoney(amountText);
    if (!date) return p.notify(BAD_DATE, "error");
    if (amount == null || amount === 0) return p.notify("Enter the amount like -40.00 (a minus for money out).", "error");
    if (date === t.date && amount === t.amount) return;
    run({ type: "editManualTransaction", id: t.id, version: t.version, ...(date !== t.date ? { date } : {}), ...(amount !== t.amount ? { amount } : {}) });
  };
  const editInput = (field: "date" | "amount") => ({
    "data-editing": t.id,
    autoFocus: edit === field,
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.target.select(),
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
      if ((e.relatedTarget as HTMLElement | null)?.dataset?.editing === t.id) return;
      finish(true);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") {
        e.stopPropagation();
        finish(false);
      } else if (e.key === "Tab" && field === "date" && !e.shiftKey) {
        e.preventDefault();
        (e.currentTarget.closest("tr")?.querySelector('td.amt input') as HTMLInputElement | null)?.focus();
      } else if (e.key === "Tab" && field === "amount" && e.shiftKey) {
        e.preventDefault();
        (e.currentTarget.closest("tr")?.querySelector('td.d input') as HTMLInputElement | null)?.focus();
      } else return;
      if (e.key !== "Tab") e.preventDefault();
    },
  });
  const [editingPayee, setEditingPayee] = useState(false);
  const [payee, setPayee] = useState(t.payee ?? "");
  useEffect(() => setPayee(t.payee ?? ""), [t.payee]);
  const savePayee = () => {
    setEditingPayee(false);
    if (payee.trim() && payee !== t.payee)
      run({ type: "setPayee", id: t.id, version: t.version, payee }, (res) => `Renamed to ${payee}. Future "${t.bank_description}" rows will use it${alsoNote(res?.alsoUpdated)}.`);
  };
  // Checkbox, approve, date, payee, category, amount and bank, plus the columns that come and go.
  const cols = 7 + (p.showAccount ? 1 : 0) + (p.showDetails ? 1 : 0);
  const rule = ruleRow(t, false);
  const waiting = needsApprove(rule) || blocked(rule);
  const done = t.approved || (t.tracking && !waiting);
  const tone = cn(p.cursor && "tw:bg-sidebar-accent", t.pending && "tw:text-muted-foreground");
  const cell = cn("tw:border-t tw:border-b-0 tw:border-border tw:px-2 tw:align-middle tw:text-sm", p.compact ? "tw:h-8 tw:py-0" : "tw:h-[45px] tw:py-1", tone);

  // Under the row: what it asks, what only needs saying, and what needs deciding because the bank changed something.
  const s = p.suggestion;
  const asks = canEdit && !t.is_starting_balance && !t.transfer_peer_id && s;
  // Asked on both rows of a pair, each naming the other one; either answer settles it for both.
  const other = s && (s.transaction.id === t.id ? s.other : s.transaction);
  const decision = canEdit ? decisionFor(t, run, () => h.split(t.id)) : null;
  const notes = rowNotes(t, !!s, s ? undefined : p.pointedAt, !!decision && !t.needs_review);
  const lookalike = canEdit && p.lookalike && !t.approved ? p.lookalike : null;
  const questions = !!asks || !!lookalike || t.transfer_state === "awaiting" || notes.length > 0;
  /** A line under the row starts at the payee and belongs to the row above it: no rule between them. */
  const line = (className: string, body: ReactNode, warn = false) => {
    const td = cn("tw:border-0 tw:px-2 tw:pt-0 tw:pb-2", tone, warn && "tw:bg-warning-soft");
    return (
      <tr className={className} onClick={() => h.cursor(t.id)}>
        <td className={td} />
        <td className={td} />
        <td className={td} />
        <td className={td} colSpan={cols - 3}>
          {body}
        </td>
      </tr>
    );
  };
  return (
    <>
      <tr aria-current={p.cursor ? "true" : undefined} className={`${p.cursor ? "sel" : ""} ${done ? "" : "unapproved"} ${t.pending ? "pending" : ""}`} onClick={() => h.cursor(t.id)}>
        <td className={cn(cell, "pick-col tw:pl-4 tw:pr-0")}>
          {canEdit && <input type="checkbox" className="tw:m-0 tw:block tw:size-4 tw:accent-primary" aria-label={`Select ${payeeName(t)}`} checked={p.checked} onChange={() => h.check(t.id)} onClick={(e) => e.stopPropagation()} />}
        </td>
        <td className={cn(cell, "status tw:px-0 tw:text-center")}>
          <Approval t={t} waiting={waiting} canEdit={canEdit} compact={p.compact} onApprove={() => h.approve(t)} />
        </td>
        <td className={cn(cell, "d tw:whitespace-nowrap tw:tabular-nums", !t.pending && "tw:text-secondary-foreground")}>
          {edit ? (
            <DateField aria-label="Date, entered by hand" {...editInput("date")} value={dateText} onText={setDateText} />
          ) : (
            <DateText t={t} editable={editable} onEdit={() => begin("date")} />
          )}
        </td>
        <td className={cn(cell, "payee tw:overflow-hidden")}>
          {editingPayee ? (
            <input autoFocus aria-label="Payee" className="tw:h-7 tw:w-full tw:py-0" value={payee} onChange={(e) => setPayee(e.target.value)} onBlur={savePayee} onKeyDown={(e) => e.key === "Enter" && savePayee()} />
          ) : !canEdit ? (
            <div className={cn("tw:truncate", done ? "tw:font-medium" : "tw:font-semibold")} title={t.bank_description ?? undefined}>
              {payeeName(t)}
            </div>
          ) : (
            <button
              type="button"
              className={cn("tw:m-0 tw:block tw:max-w-full tw:cursor-pointer tw:truncate tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:leading-5", done ? "tw:font-medium" : "tw:font-semibold")}
              onClick={() => !t.is_starting_balance && setEditingPayee(true)}
              title={t.bank_description ? `${t.bank_description} · click to rename` : "Rename this payee"}
            >
              {payeeName(t)}
            </button>
          )}
          {!p.compact && t.bank_description && <div className="bank tw:truncate tw:text-xs tw:text-muted-foreground">{t.bank_description}</div>}
        </td>
        <td className={cn(cell, "cat-cell tw:relative")}>
          <CategoryCell t={p.t} suggestion={p.suggestion} splitProposal={p.splitProposal} categories={p.categories} accounts={p.accounts} picking={p.picking} onPicking={(on) => h.picking(t.id, on)} onPick={(id, opts, create) => h.pick(t, id, opts, create)} onTransfer={(id, opts) => h.transfer(t, id, opts)} onSplit={() => h.split(t.id)} />
        </td>
        {p.showAccount && <td className={cn(cell, "acct tw:truncate", !t.pending && "tw:text-muted-foreground")}>{t.account}</td>}
        <td className={cn(cell, "amt tw:text-right tw:whitespace-nowrap tw:tabular-nums", !t.pending && (t.amount < 0 ? "tw:text-destructive" : "tw:text-success"))}>
          {edit ? (
            <input aria-label="Amount, entered by hand" inputMode="decimal" className="tw:h-7 tw:w-full tw:py-0 tw:text-right" {...editInput("amount")} value={amountText} onChange={(e) => setAmountText(e.target.value)} />
          ) : editable ? (
            <button type="button" className="inline-edit" title="Click to edit the amount (E)" onClick={() => begin("amount")}>
              {money(t.amount)}
            </button>
          ) : (
            money(t.amount)
          )}
        </td>
        <td className={cn(cell, "clr tw:px-1 tw:text-center")}>
          <ClearedMark t={t} run={run} />
        </td>
        {p.showDetails && (
          <td className={cn(cell, "info-col tw:pl-0 tw:pr-2 tw:text-center")}>
            <Button variant="icon" size="inline" className="info tw:w-7 tw:rounded-full tw:aria-expanded:text-primary" aria-label="Details" aria-expanded={p.detailing} title="Details (D)" onClick={(e) => { e.stopPropagation(); h.details(t.id); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5M12 8h.01" />
              </svg>
            </Button>
          </td>
        )}
      </tr>
      {questions &&
        line(
          "question",
          <div className="tw:flex tw:flex-col tw:gap-1">
            {asks && (s.kind === "transfer" ? <TransferQuestion s={s} other={other!} run={run} /> : <DuplicateQuestion s={s} other={other!} run={run} />)}
            {lookalike && <LookalikeQuestion proposal={lookalike} run={run} />}
            <RowNotes t={t} notes={notes} run={run} />
          </div>,
        )}
      {decision && line("decision", <QuestionLine>{decision}</QuestionLine>, true)}
      {p.splitting && (
        <tr className="split-row">
          <td className="tw:border-t tw:border-b-0 tw:border-border" colSpan={cols}>
            <SplitEditor t={t} proposal={p.splitProposal} categories={p.categories} batch={p.batch} onDone={() => h.split(t.id)} />
          </td>
        </tr>
      )}
    </>
  );
});

const signedText = (cents: number) => `${cents < 0 ? "-" : ""}${(Math.abs(cents) / 100).toFixed(2)}`;

/** The row's date; on a hand-entered row it's a button that edits in place (dashed underline). */
function DateText({ t, editable, onEdit }: { t: Tx; editable: boolean; onEdit: () => void }) {
  const text = showDate(t.date);
  return editable ? (
    <button type="button" className="inline-edit" title="Click to edit the date (E)" onClick={onEdit}>
      {text}
    </button>
  ) : (
    text
  );
}

/** The approve column: a ringed green check waits, a bare gray one is done. */
function Approval(p: { t: Tx; waiting: boolean; canEdit: boolean; compact: boolean; onApprove: () => void }) {
  const { t } = p;
  const check = (width: number) => (
    <svg width={width} height={width} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
  if (p.waiting && !p.canEdit) return <span className="sr-only">To review</span>;
  if (p.waiting)
    return (
      <button
        type="button"
        className={cn(
          "approve tw:m-0 tw:inline-flex tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-full tw:border tw:border-primary tw:bg-card tw:p-0 tw:align-middle tw:text-primary tw:hover:bg-primary tw:hover:text-primary-foreground tw:pointer-coarse:size-11",
          p.compact ? "tw:size-5" : "tw:size-6",
        )}
        title="Approve (A)"
        aria-label={`Approve ${payeeName(t)}`}
        onClick={p.onApprove}
      >
        {check(p.compact ? 12 : 14)}
      </button>
    );
  if (t.tracking && !t.approved) return null;
  return (
    <span className="ok tw:inline-flex tw:align-middle tw:text-muted-foreground" title="Approved">
      {check(14)}
      <span className="sr-only">Approved</span>
    </span>
  );
}

/**
 * The Bank column. Uncleared and cleared are buttons; pending (not posted yet) and reconciled (locked) can't be changed
 * here. A cleared row looks blank until it's pointed at, focused or selected, and its button stays in place.
 */
function ClearedMark({ t, run }: { t: Tx; run: Run }) {
  const canEdit = useCanEdit();
  if (t.cleared === "reconciled")
    return (
      <span className="clr-mark" role="img" title="Reconciled" aria-label="Reconciled">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      </span>
    );
  if (t.pending)
    return (
      <span className="clr-mark" role="img" title="Pending at the bank: not posted yet, and the amount may change" aria-label="Pending at the bank">
        <StatusWord filled>Pending</StatusWord>
      </span>
    );
  const on = t.cleared === "cleared";
  const word = <StatusWord className="bank-word tw:in-[button:hover]:border-secondary-foreground">{on ? "Cleared" : "Uncleared"}</StatusWord>;
  if (!canEdit) return <span className={`clr-mark ${on ? "is-cleared" : ""}`}>{word}</span>;
  const title = on ? "Cleared: click to mark uncleared" : "Uncleared: click to mark cleared";
  return (
    <button
      type="button"
      className={`clr-mark ${on ? "is-cleared" : ""}`}
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        run({ type: "setCleared", id: t.id, version: t.version, cleared: on ? "uncleared" : "cleared" });
      }}
    >
      {word}
    </button>
  );
}

/** What a row needs decided: a bank change to a reconciled row, a dropped pending charge, a broken split. */
function decisionFor(t: Tx, run: Run, onSplit: () => void): ReactNode {
  const answer = (label: string, onClick: () => void, main = false) => (
    <Button variant={main ? "primary" : "outline"} size="inline" onClick={onClick}>
      {label}
    </Button>
  );
  if (t.needs_review === "reconciled_changed")
    return (
      <>
        <span>The bank changed this reconciled transaction: {describeConflict(t.bank_conflict)}.</span>
        {answer("Use the bank's version", () => run({ type: "resolveConflict", id: t.id, version: t.version, acceptBank: true }, "Took the bank's version"), true)}
        {answer("Keep mine", () => run({ type: "resolveConflict", id: t.id, version: t.version, acceptBank: false }, "Kept your version"))}
      </>
    );
  if (t.needs_review === "pending_disappeared")
    return (
      <>
        <span>The bank dropped this pending charge. It was kept because you edited it.</span>
        {answer("Keep it", () => run({ type: "approve", id: t.id, version: t.version }, "Kept"))}
      </>
    );
  // A tracking row takes no split, so the one stored from before can only be removed.
  if (t.needs_review === "split_mismatch")
    return (
      <>
        <span>The amount changed, so the split no longer adds up.</span>
        {t.tracking ? answer("Remove split", () => run({ type: "categorize", id: t.id, version: t.version, categoryId: null }, "Removed the split")) : answer("Fix the split", onSplit)}
      </>
    );
  if (t.changed_by_bank) return <span>The bank changed this after you approved it. Approve it again if it looks right.</span>;
  return null;
}

function describeConflict(c: Record<string, unknown> | null) {
  if (!c) return "details unavailable";
  return Object.entries(c)
    .map(([k, v]) => `${k} is now ${typeof v === "number" && k === "amount" ? money(v) : String(v)}`)
    .join(", ");
}
