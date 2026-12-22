import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { money, parseMoney, type Account, type Category, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import type { NewCategory } from "../categoryPaths.ts";
import { BAD_DATE, showDate, parseDay } from "../dates.ts";
import { DateField } from "../DateField.tsx";
import { CategoryCell } from "./CategoryCell.tsx";
import { Chips, LookalikeQuestion } from "./RowQuestions.tsx";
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
  const cols = (p.showAccount ? 7 : 6) + 2;
  const rule = ruleRow(t, false);
  const waiting = needsApprove(rule) || blocked(rule);
  return (
    <>
      <tr aria-current={p.cursor ? "true" : undefined} className={`${p.cursor ? "sel" : ""} ${t.approved || (t.tracking && !waiting) ? "" : "unapproved"} ${t.pending ? "pending" : ""}`} onClick={() => h.cursor(t.id)}>
        <td className="pick-col">
          {canEdit && <input type="checkbox" aria-label={`Select ${payeeName(t)}`} checked={p.checked} onChange={() => h.check(t.id)} onClick={(e) => e.stopPropagation()} />}
        </td>
        <td className="status">
          {waiting && !canEdit ? (
            <span className="sr-only">To review</span>
          ) : waiting ? (
            <button className="approve" title="Approve (A)" aria-label={`Approve ${payeeName(t)}`} onClick={() => h.approve(t)}>
              ✓
            </button>
          ) : t.tracking && !t.approved ? null : (
            <span className="ok" title="Approved">
              ✓<span className="sr-only">Approved</span>
            </span>
          )}
        </td>
        <td className="d">
          {edit ? (
            <DateField aria-label="Date, entered by hand" {...editInput("date")} value={dateText} onText={setDateText} />
          ) : (
            <DateText t={t} editable={editable} onEdit={() => begin("date")} />
          )}
        </td>
        <td className="payee">
          {editingPayee ? (
            <input autoFocus aria-label="Payee" value={payee} onChange={(e) => setPayee(e.target.value)} onBlur={savePayee} onKeyDown={(e) => e.key === "Enter" && savePayee()} />
          ) : !canEdit ? (
            <span title={t.bank_description ?? undefined}>{payeeName(t)}</span>
          ) : (
            <button className="link" onClick={() => !t.is_starting_balance && setEditingPayee(true)} title={t.bank_description ? `${t.bank_description} · click to rename` : "Rename this payee"}>
              {payeeName(t)}
            </button>
          )}
          {t.bank_description && <div className="bank">{t.bank_description}</div>}
          {t.hand_entered && <div className="bank">Entered by hand</div>}
          {canEdit && p.lookalike && !t.approved && <LookalikeQuestion proposal={p.lookalike} run={run} />}
        </td>
        <td className="cat-cell">
          <div className="cat-line">
          <CategoryCell t={p.t} suggestion={p.suggestion} splitProposal={p.splitProposal} categories={p.categories} accounts={p.accounts} picking={p.picking} onPicking={(on) => h.picking(t.id, on)} onPick={(id, opts, create) => h.pick(t, id, opts, create)} onTransfer={(id, opts) => h.transfer(t, id, opts)} onSplit={() => h.split(t.id)} run={run} />
          <Chips t={t} asked={!!p.suggestion} pointedAt={p.suggestion ? undefined : p.pointedAt} run={run} />
          </div>
        </td>
        {p.showAccount && <td className="acct">{t.account}</td>}
        <td className={`r amt ${t.amount < 0 ? "neg" : "pos"}`}>
          {edit ? (
            <input aria-label="Amount, entered by hand" inputMode="decimal" {...editInput("amount")} value={amountText} onChange={(e) => setAmountText(e.target.value)} />
          ) : editable ? (
            <button type="button" className="inline-edit" title="Click to edit the amount (E)" onClick={() => begin("amount")}>
              {money(t.amount)}
            </button>
          ) : (
            money(t.amount)
          )}
        </td>
        <td className="clr">
          <ClearedMark t={t} run={run} />
        </td>
        <td className="info-col">
          <button className="info" aria-label="Details" aria-expanded={p.detailing} title="Details (D)" onClick={(e) => { e.stopPropagation(); h.details(t.id); }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5M12 8h.01" />
            </svg>
          </button>
        </td>
      </tr>
      <Decision t={t} cols={cols} run={run} onSplit={() => h.split(t.id)} />
      {p.splitting && (
        <tr className="split-row">
          <td colSpan={cols}>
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

/**
 * The Bank column. Uncleared and cleared are buttons; pending (not posted yet) and reconciled (locked) can't be changed
 * here. A cleared row looks blank until it's pointed at, focused or selected, and its button stays in place.
 */
function ClearedMark({ t, run }: { t: Tx; run: Run }) {
  const canEdit = useCanEdit();
  if (t.cleared === "reconciled")
    return (
      <span className="clr-mark" role="img" title="Reconciled" aria-label="Reconciled">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      </span>
    );
  if (t.pending)
    return (
      <span className="clr-mark" role="img" title="Pending at the bank: not posted yet, and the amount may change" aria-label="Pending at the bank">
        <span className="bank-word pending">Pending</span>
      </span>
    );
  const on = t.cleared === "cleared";
  if (!canEdit)
    return (
      <span className={`clr-mark ${on ? "is-cleared" : ""}`}>
        <span className="bank-word">{on ? "Cleared" : "Uncleared"}</span>
      </span>
    );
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
      <span className="bank-word">{on ? "Cleared" : "Uncleared"}</span>
    </button>
  );
}

/** What a row needs decided, under it: a bank change to a reconciled row, a dropped pending charge, a broken split. */
function Decision({ t, cols, run, onSplit }: { t: Tx; cols: number; run: Run; onSplit: () => void }) {
  const canEdit = useCanEdit();
  let body: ReactNode = null;
  if (t.needs_review === "reconciled_changed")
    body = (
      <>
        <span className="grow">The bank changed this reconciled transaction: {describeConflict(t.bank_conflict)}.</span>
        <button className="primary" onClick={() => run({ type: "resolveConflict", id: t.id, version: t.version, acceptBank: true }, "Took the bank's version")}>
          Use the bank's version
        </button>
        <button onClick={() => run({ type: "resolveConflict", id: t.id, version: t.version, acceptBank: false }, "Kept your version")}>Keep mine</button>
      </>
    );
  else if (t.needs_review === "pending_disappeared")
    body = (
      <>
        <span className="grow">The bank dropped this pending charge. It was kept because you edited it.</span>
        <button onClick={() => run({ type: "approve", id: t.id, version: t.version }, "Kept")}>Keep it</button>
      </>
    );
  else if (t.needs_review === "split_mismatch" && t.tracking)
    // A tracking row takes no split, so the one stored from before can only be removed.
    body = (
      <>
        <span className="grow">The amount changed, so the split no longer adds up.</span>
        <button onClick={() => run({ type: "categorize", id: t.id, version: t.version, categoryId: null }, "Removed the split")}>Remove split</button>
      </>
    );
  else if (t.needs_review === "split_mismatch")
    body = (
      <>
        <span className="grow">The amount changed, so the split no longer adds up.</span>
        <button onClick={onSplit}>Fix the split</button>
      </>
    );
  else if (t.changed_by_bank) body = <span className="grow">The bank changed this after you approved it. Approve it again if it looks right.</span>;
  if (!body || !canEdit) return null;
  return (
    <tr className="decision">
      <td />
      <td colSpan={cols - 1}>
        <div className="row">{body}</div>
      </td>
    </tr>
  );
}

function describeConflict(c: Record<string, unknown> | null) {
  if (!c) return "details unavailable";
  return Object.entries(c)
    .map(([k, v]) => `${k} is now ${typeof v === "number" && k === "amount" ? money(v) : String(v)}`)
    .join(", ");
}
