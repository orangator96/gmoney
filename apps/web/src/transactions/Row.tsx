import { PayeeInput } from "../payees/PayeeInput.tsx";
import { NewTag } from "./NewTag.tsx";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { money, parseMoney, type Account, type Category, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import type { NewCategory } from "../categoryPaths.ts";
import { BAD_DATE, showDate, parseDay } from "../dates.ts";
import { DateField } from "../DateField.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { CategoryCell } from "./CategoryCell.tsx";
import { ClearedMark } from "./ClearedMark.tsx";
import { QuestionLine, rowAsks } from "./RowQuestions.tsx";
import { blocked, canUnapprove, needsApprove, payeeName, renamedNote, ruleRow } from "./rowState.ts";
import { SplitEditor } from "./SplitEditor.tsx";
import { hasOrderNames, OrderNames, PossibleOrderMark } from "./StoreOrder.tsx";
import type { Batch, Run } from "./types.ts";

/** The things a row can do, stable across renders so rows that didn't change don't re-render. */
export interface RowHandlers {
  cursor: (id: string) => void;
  check: (id: string) => void;
  picking: (id: string, on: boolean) => void;
  split: (id: string) => void;
  find: (t: Tx) => void;
  /** Open the details panel on this row, or close it when it's already showing this row. */
  details: (id: string) => void;
  pick: (t: Tx, categoryId: string | null, opts: { next?: boolean }, create?: NewCategory) => void;
  /** Mark the row as a transfer with another account (picked from the category picker). */
  skip: (t: Tx, next: boolean) => void;
  transfer: (t: Tx, accountId: string, opts: { next?: boolean }) => void;
  otherSide: (t: Tx) => void;
  approve: (t: Tx) => void;
  unapprove: (t: Tx) => void;
}

export const Row = memo(function Row(p: {
  t: Tx;
  showAccount: boolean;
  /** The details button; left out where the panel is docked beside the table. */
  showDetails: boolean;
  /** The Bank column; left out where the table is squeezed beside a pinned panel. */
  showBank: boolean;
  compact: boolean;
  /** The Category column has room to say "Order?"; narrower, the mark is the box alone. */
  orderWords: boolean;
  categories: Category[];
  /** Open accounts, offered as transfers in the category picker. */
  accounts: Account[];
  suggestion?: Suggestion;
  pointedAt?: Suggestion;
  splitProposal?: ReviewProposal;
  /** The row's open category guess came from a store order. */
  orderGuess?: boolean;
  lookalike?: ReviewProposal;
  change?: ReviewProposal;
  cursor: boolean;
  checked: boolean;
  picking: boolean;
  splitting: boolean;
  detailing: boolean;
  /** An approve or unapprove of this row is on its way. */
  saving: boolean;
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
  const savePayee = (payee: string) => {
    setEditingPayee(false);
    // The field starts from the name on screen, which a transfer or a check makes differ from the stored one.
    if (payee.trim() && payee !== payeeName(t))
      run({ type: "setPayee", id: t.id, version: t.version, payee }, (res) => renamedNote(t.bank_description, res));
  };
  // Checkbox, approve, date, payee, category and amount, plus the columns that come and go.
  const cols = 6 + (p.showBank ? 1 : 0) + (p.showAccount ? 1 : 0) + (p.showDetails ? 1 : 0);
  const rule = ruleRow(t, false);
  const waiting = needsApprove(rule) || blocked(rule);
  const done = t.approved || (t.tracking && !waiting);
  const { questions, decision } = rowAsks({ ...p, canEdit });
  // A row with something to decide is tinted along with its line, so it's clear which row the line is about.
  const tone = cn(decision && "tw:bg-warning-soft", p.cursor && "tw:bg-sidebar-accent", t.pending && "tw:text-muted-foreground");
  const cell = cn("tw:border-t tw:border-b-0 tw:border-border tw:px-2 tw:align-middle tw:text-sm", p.compact ? "tw:h-8 tw:py-0" : "tw:h-[45px] tw:py-1", tone);

  /** A line under the row starts at the payee and belongs to the row above it: no rule between them. */
  const line = (className: string, body: ReactNode) => {
    const td = cn("tw:border-0 tw:px-2 tw:pt-0 tw:pb-2", tone);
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
          <Approval t={t} waiting={waiting} canEdit={canEdit} compact={p.compact} saving={p.saving} onApprove={() => h.approve(t)} onUnapprove={canEdit && canUnapprove(rule) ? () => h.unapprove(t) : undefined} />
        </td>
        <td className={cn(cell, "d tw:whitespace-nowrap tw:tabular-nums", !t.pending && "tw:text-secondary-foreground")}>
          {edit ? (
            <DateField aria-label="Date, entered by hand" {...editInput("date")} value={dateText} onText={setDateText} />
          ) : (
            <DateText t={t} editable={editable} onEdit={() => begin("date")} />
          )}
        </td>
        <td className={cn(cell, "payee", !editingPayee && "tw:overflow-hidden")}>
          <div className="tw:flex tw:items-center tw:gap-2">
            {editingPayee ? (
              <PayeeInput current={payeeName(t) ?? ""} stored={t.payee} onSave={savePayee} onCancel={() => setEditingPayee(false)} />
            ) : !canEdit ? (
              <div className={cn("tw:min-w-0 tw:truncate", done ? "tw:font-medium" : "tw:font-semibold")} title={t.bank_description ?? undefined}>
                {payeeName(t)}
              </div>
            ) : (
              <button
                type="button"
                className={cn("tw:m-0 tw:block tw:min-w-0 tw:max-w-full tw:cursor-pointer tw:truncate tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:leading-5", done ? "tw:font-medium" : "tw:font-semibold")}
                onClick={() => !t.is_starting_balance && setEditingPayee(true)}
                title={t.bank_description ? `${t.bank_description} · click to rename` : "Rename this payee"}
              >
                {payeeName(t)}
              </button>
            )}
            <NewTag id={t.id} />
          </div>
          {!p.compact &&
            (hasOrderNames(t) ? (
              <OrderNames t={t} className="tw:text-xs tw:text-muted-foreground" />
            ) : (
              t.bank_description && <div className="bank tw:truncate tw:text-xs tw:text-muted-foreground">{t.bank_description}</div>
            ))}
        </td>
        <td className={cn(cell, "cat-cell tw:relative")}>
          <div className="tw:flex tw:items-center tw:gap-2">
            <div className="tw:min-w-0 tw:flex-1">
              <CategoryCell t={p.t} suggestion={p.suggestion} splitProposal={p.splitProposal} orderGuess={p.orderGuess} categories={p.categories} accounts={p.accounts} picking={p.picking} onPicking={(on) => h.picking(t.id, on)} onPick={(id, opts, create) => h.pick(t, id, opts, create)} onSkip={(next) => h.skip(t, next)} onTransfer={(id, opts) => h.transfer(t, id, opts)} onSplit={() => h.split(t.id)} onOtherSide={() => h.otherSide(t)} />
            </div>
            {t.possible_order && <PossibleOrderMark onOpen={() => h.details(t.id)} look={p.orderWords ? "words" : "box"} className="tw:h-5" />}
          </div>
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
        {p.showBank && (
          <td className={cn(cell, "clr tw:px-1 tw:text-center")}>
            <ClearedMark t={t} run={run} />
          </td>
        )}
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
      {questions && line("question", <div className="tw:flex tw:flex-col tw:gap-1">{questions}</div>)}
      {decision && line("decision", <QuestionLine>{decision}</QuestionLine>)}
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
export function Approval(p: { t: Tx; waiting: boolean; canEdit: boolean; compact: boolean; saving?: boolean; onApprove: () => void; /** Left out where a tap on the gray check shouldn't take the approval back. */ onUnapprove?: () => void }) {
  const { t } = p;
  const check = (width: number) => (
    <svg width={width} height={width} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
  if (p.waiting && !p.canEdit) return <span className="sr-only">To review</span>;
  // Filled and pulsing from the press until the server's answer is on screen.
  if (p.saving)
    return (
      <button
        type="button"
        disabled
        aria-busy="true"
        className={cn("saving tw:m-0 tw:inline-flex tw:animate-pulse tw:items-center tw:justify-center tw:rounded-full tw:border tw:border-primary tw:bg-primary tw:p-0 tw:align-middle tw:text-primary-foreground tw:pointer-coarse:size-11", p.compact ? "tw:size-5" : "tw:size-6")}
        aria-label={`Saving ${payeeName(t)}`}
      >
        {check(p.compact ? 12 : 14)}
      </button>
    );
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
  if (p.onUnapprove)
    return (
      <button
        type="button"
        className={cn("ok tw:m-0 tw:inline-flex tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-full tw:border tw:border-transparent tw:bg-transparent tw:p-0 tw:align-middle tw:text-muted-foreground tw:hover:border-input", p.compact ? "tw:size-5" : "tw:size-6")}
        title="Approved. Take it back (U)"
        aria-label={`Unapprove ${payeeName(t)}`}
        onClick={p.onUnapprove}
      >
        {check(14)}
      </button>
    );
  return (
    <span className="ok tw:inline-flex tw:align-middle tw:text-muted-foreground" title="Approved">
      {check(14)}
      <span className="sr-only">Approved</span>
    </span>
  );
}
