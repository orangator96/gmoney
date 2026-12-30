import { NewTag } from "./NewTag.tsx";
import { memo, type ReactNode } from "react";
import { money, type Account, type Category, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { showDate } from "../dates.ts";
import { cn } from "../ui/cn.ts";
import { CategoryCell } from "./CategoryCell.tsx";
import { BankMark } from "./ClearedMark.tsx";
import { EmptyText, type EmptyProps } from "./EmptyText.tsx";
import { QuestionLine, rowAsks } from "./RowQuestions.tsx";
import { Approval, type RowHandlers } from "./Row.tsx";
import { blocked, needsApprove, payeeName, ruleRow } from "./rowState.ts";
import { SplitEditor } from "./SplitEditor.tsx";
import type { useRowWindow } from "../table/useRowWindow.ts";
import type { Batch, Run } from "./types.ts";

/**
 * The list on a phone and up to 1023px (docs/mockups/TransactionsNewPhone): a row opens its details, while approve and
 * the category keep their own taps. Only the rows near the viewport are drawn, as in the table.
 */
export function PhoneList(
  p: EmptyProps & {
    rows: Tx[];
    window: ReturnType<typeof useRowWindow<HTMLDivElement>>;
    pinned: Tx[];
    renderRow: (t: Tx) => ReactNode;
    loadingMore: boolean;
  },
) {
  const { virt, items } = p.window;
  return (
    <div className="phone-list tw:border-t tw:border-border tw:bg-card">
      {p.pinned.map(p.renderRow)}
      <div ref={p.window.topRef} style={{ height: p.window.padTop }} />
      {items.map((vi) => {
        const t = p.rows[vi.index];
        if (!t) return null;
        return (
          <div key={t.id} data-index={vi.index} ref={virt.measureElement}>
            {p.renderRow(t)}
          </div>
        );
      })}
      <div style={{ height: p.window.padBottom }} />
      {p.loadingMore && <p className="tw:m-0 tw:p-3 tw:text-center tw:text-sm tw:text-muted-foreground">Loading more…</p>}
      {p.rows.length === 0 && (
        <div className="empty">
          <EmptyText {...p} />
        </div>
      )}
    </div>
  );
}
import { hasOrderNames, OrderNames, PossibleOrderMark } from "./StoreOrder.tsx";

export const PhoneRow = memo(function PhoneRow(p: {
  t: Tx;
  categories: Category[];
  accounts: Account[];
  suggestion?: Suggestion;
  pointedAt?: Suggestion;
  splitProposal?: ReviewProposal;
  /** The row's open category guess came from a store order. */
  orderGuess?: boolean;
  lookalike?: ReviewProposal;
  change?: ReviewProposal;
  picking: boolean;
  splitting: boolean;
  saving: boolean;
  h: RowHandlers;
  run: Run;
  batch: Batch;
}) {
  const { t, h } = p;
  const canEdit = useCanEdit();
  const rule = ruleRow(t, false);
  const waiting = needsApprove(rule) || blocked(rule);
  const done = t.approved || (t.tracking && !waiting);
  const { questions, decision } = rowAsks({ ...p, canEdit });
  const open = () => h.details(t.id);
  // A category that is only text or a plain button starts level with the payee; a guess or an empty one has its border there.
  const boxed = canEdit && !t.transfer_peer_id && !t.is_starting_balance && !p.suggestion && !t.splits.length && !t.approved && ((!t.category_id && t.transfer_state !== "before_history") || (!!t.category_source && t.category_source !== "user" && t.category_source !== "system"));
  return (
    <div data-row={t.id} className={cn("tw:border-b tw:border-border", decision && "tw:bg-warning-soft", t.pending && "tw:text-muted-foreground")}>
      <div className="tw:flex tw:min-h-16 tw:items-stretch tw:pr-4 tw:pl-1" onClick={open}>
        {/* The approve ring is 28px to the eye and 44px to a finger. */}
        <div className="tw:flex tw:w-11 tw:flex-none tw:items-center tw:justify-center tw:[&>button]:relative tw:[&>button]:size-7 tw:[&>button]:after:absolute tw:[&>button]:after:-inset-2" onClick={(e) => e.stopPropagation()}>
          <Approval t={t} waiting={waiting} canEdit={canEdit} compact={false} saving={p.saving} onApprove={() => h.approve(t)} />
        </div>
        <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col tw:justify-center tw:gap-1 tw:py-1.5">
          <div className="tw:flex tw:items-baseline tw:gap-3">
            <button
              type="button"
              className={cn("payee tw:m-0 tw:min-w-0 tw:flex-1 tw:cursor-pointer tw:truncate tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:leading-5", done ? "tw:font-medium" : "tw:font-semibold")}
              onClick={(e) => {
                e.stopPropagation();
                open();
              }}
            >
              {payeeName(t)}
            </button>
            <NewTag id={t.id} />
            <span className={cn("tw:text-sm tw:whitespace-nowrap tw:tabular-nums", !t.pending && (t.amount < 0 ? "tw:text-destructive" : "tw:text-success"))}>{money(t.amount)}</span>
          </div>
          {hasOrderNames(t) && <OrderNames t={t} className="tw:text-xs tw:text-muted-foreground" />}
          <div className="tw:flex tw:min-h-7 tw:items-center tw:gap-2">
            <div className="tw:flex tw:min-w-0 tw:flex-1 tw:items-center tw:gap-2">
              <div
                className={cn(
                  "tw:relative tw:w-fit tw:min-w-0 tw:max-w-[200px] tw:[&_button[data-picker-toggle]]:relative tw:[&_button[data-picker-toggle]]:h-7 tw:[&_button[data-picker-toggle]]:after:absolute tw:[&_button[data-picker-toggle]]:after:inset-x-0 tw:[&_button[data-picker-toggle]]:after:-inset-y-2",
                  !boxed && "tw:-ml-[9px]",
                )}
                onClick={(e) => e.stopPropagation()}
              >
                <CategoryCell t={t} suggestion={p.suggestion} splitProposal={p.splitProposal} orderGuess={p.orderGuess} categories={p.categories} accounts={p.accounts} picking={p.picking} onPicking={(on) => h.picking(t.id, on)} onPick={(id, opts, create) => h.pick(t, id, opts, create)} onSkip={(next) => h.skip(t, next)} onTransfer={(id, opts) => h.transfer(t, id, opts)} onSplit={() => h.split(t.id)} onOtherSide={() => h.otherSide(t)} />
              </div>
              {/* 26px to the eye and 44px to a finger. */}
              {t.possible_order && <PossibleOrderMark onOpen={open} className="tw:relative tw:h-[26px] tw:after:absolute tw:after:inset-x-0 tw:after:-inset-y-2.5" />}
            </div>
            <RowBankMark t={t} />
            <span className="tw:text-xs tw:whitespace-nowrap tw:text-muted-foreground tw:tabular-nums">{showDate(t.date)}</span>
          </div>
        </div>
      </div>
      {questions && <div className="question tw:flex tw:flex-col tw:gap-2 tw:pr-4 tw:pb-2 tw:pl-12">{questions}</div>}
      {decision && (
        <div className="decision tw:pr-4 tw:pb-2 tw:pl-12">
          <QuestionLine>{decision}</QuestionLine>
        </div>
      )}
      {p.splitting && (
        <div className="tw:border-t tw:border-border tw:bg-background tw:px-4">
          <SplitEditor t={t} proposal={p.splitProposal} categories={p.categories} batch={p.batch} onDone={() => h.split(t.id)} />
        </div>
      )}
    </div>
  );
});

/** Where the bank is with a row: the details panel is where it's changed. */
function RowBankMark({ t }: { t: Tx }) {
  const state = t.cleared === "reconciled" ? "reconciled" : t.pending ? "pending" : t.cleared === "cleared" ? "cleared" : "uncleared";
  const label = { uncleared: "Uncleared", pending: "Pending at the bank", cleared: "Cleared", reconciled: "Reconciled" }[state];
  return (
    <span className="tw:flex tw:text-muted-foreground" role="img" title={label} aria-label={label}>
      <BankMark state={state} />
    </span>
  );
}
