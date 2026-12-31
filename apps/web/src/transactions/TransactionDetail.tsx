import { DeleteDialog } from "./DeleteDialog.tsx";
import type { OtherSide } from "./otherSides.ts";
import { go } from "../route.ts";
import { PayeeInput } from "../payees/PayeeInput.tsx";
import { useCanEdit } from "../access.ts";
import { accountLabel } from "../accountLabel.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { auth } from "../auth.ts";
import { type ReviewProposal, ApiError, api, money, shortCategoryLabel, type Account, type Category, type DetailRecord, type HistoryBody, type HistoryEntry, type Tx, type TransactionDetail as Detail } from "../api.ts";
import { makeNewCategory, newCategoryLabel } from "../categoryPaths.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import { Icon } from "../Icons.tsx";
import { showDate, showMoment } from "../dates.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Field } from "../ui/field.tsx";
import { Kbd } from "../ui/kbd.tsx";
import { categoryTip, CONTROL, EMPTY, GUESS, SETTLED } from "./CategoryCell.tsx";
import { TipButton } from "../ui/tip-button.tsx";
import { ClearedMark } from "./ClearedMark.tsx";
import { Guesses } from "./Guesses.tsx";
import { markOf, SourceMark } from "./SourceMark.tsx";
import { OrderSection, PossibleOrder } from "./OrderSection.tsx";
import { storeName } from "../orders/stores.ts";
import { splitGuess } from "./StoreOrder.tsx";
import { needsApprove, payeeName, renamedNote, ruleRow } from "./rowState.ts";
import { transferAccounts, transferDone } from "./transfers.ts";
import type { Batch, Run } from "./types.ts";


/**
 * The details panel (docs/mockups/TransactionDetail.dc.html): the user's version, editable in place, next to what
 * each source downloaded (never changed), and a history built from the recorded events. Edits go through the same
 * commands as the table, with the row's version; none of them approves the row.
 */
export function TransactionDetail(p: {
  t: Tx;
  /** On a phone it fills the screen: its own bar with the way back, and the actions in a bar at the bottom. */
  full?: boolean;
  /** An approve or unapprove of this row is on its way. */
  saving?: boolean;
  categories: Category[];
  /** Open accounts, offered as transfers in the category picker. */
  accounts: Account[];
  run: Run;
  batch: Batch;
  /** Delete this row and the other side of its transfer; says whether this row went. */
  onDeleteBoth: (others: OtherSide[]) => Promise<boolean>;
  onClose: () => void;
  onOtherSide: () => void;
  /** Offered where the panel can be pinned beside the list instead of floating over it. */
  pin?: { on: boolean; toggle: () => void };
  /** Open the Move dialog for this row. */
  onMove: () => void;
  onApprove: () => void;
  /** Null where there is no approval to take back. */
  onUnapprove?: (() => void) | null;
  /** Open the inline split editor under the row; null when S isn't allowed on this row. */
  onSplit: (() => void) | null;
  /** A split suggested for this row and not yet saved. */
  splitProposal?: ReviewProposal;
  /** The row's open category guess came from a store order. */
  orderGuess?: boolean;
  /** The row this one was merged into, when that row is in the loaded list. */
  onGoto: (id: string) => void;
  isLoaded: (id: string) => boolean;
}) {
  const canEdit = useCanEdit();
  const { t, run } = p;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [gone, setGone] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [everything, setEverything] = useState(false);
  /** Bumped when answering a possible order failed, to fetch again. */
  const [again, setAgain] = useState(0);
  const shown = useRef<string | null>(null);
  // API token names for "via <name>", fetched once while the panel is open (revoked ones included, so old history keeps its names).
  const [asking, setAsking] = useState(false);
  const [tokenNames, setTokenNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    auth.tokens().then((l) => setTokenNames(new Map(l.map((x) => [x.id, x.name])))).catch(() => {});
  }, []);

  // Fetch when the cursor row, its version or its order changes (attaching an order leaves the version alone). A reply for a row no longer under the cursor is dropped.
  useEffect(() => {
    let live = true;
    if (shown.current !== t.id) {
      setDetail(null);
      setGone(false);
      setFailed(null);
      setEverything(false);
      shown.current = t.id;
    }
    api
      .transactionDetail(t.id)
      .then((d) => {
        if (!live) return;
        setDetail(d);
        setGone(d.transaction.deleted);
        setFailed(null);
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setGone(true);
        else setFailed((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [t.id, t.version, t.store_order?.suggested, t.store_order === null, t.store_order?.items.join(), t.possible_order, again]); // eslint-disable-line react-hooks/exhaustive-deps

  const starting = !!t.is_starting_balance;
  const here = p.accounts.find((a) => a.id === t.account_id);
  const accountName = here ? accountLabel(here).name : t.account;
  const records = detail?.records ?? [];
  const primary = records.find((r) => r.matchKind === "new") ?? records[0];
  const others = records.filter((r) => r !== primary);
  const manual = detail?.transaction.manual ?? false;
  const description = t.bank_description?.trim() ?? "";

  const heading = "tw:m-0 tw:text-xs tw:font-semibold tw:text-muted-foreground";
  const quiet = "tw:m-0 tw:text-muted-foreground";

  const approvable = needsApprove(ruleRow(t, false));
  const splittable = !starting && p.onSplit;
  const quieter = !starting && !!description && description !== t.payee;
  const deletable = !starting && t.cleared !== "reconciled";
  const name = t.payee ?? "the transaction";
  // On a phone the keys aren't named on the buttons, and they're a finger tall.
  const unapprovable = canEdit && p.onUnapprove;
  const actions = (approvable || unapprovable || splittable) && (
    <div className="tw:flex tw:gap-2">
      {approvable && (
        <Button variant="primary" size="control" className={cn("tw:flex-1", p.full && "tw:h-11")} aria-label="Approve" disabled={p.saving} onClick={p.onApprove}>
          {p.saving ? "Saving…" : "Approve"}
          {!p.full && !p.saving && (
            <Kbd aria-hidden="true" className="tw:border-primary-foreground/40 tw:bg-transparent tw:text-primary-foreground">
              A
            </Kbd>
          )}
        </Button>
      )}
      {unapprovable && (
        <Button variant="outline" size="control" className={cn("tw:flex-1", p.full && "tw:h-11")} aria-label="Unapprove" disabled={p.saving} onClick={p.onUnapprove!}>
          {p.saving ? "Saving…" : "Unapprove"}
          {!p.full && !p.saving && <Kbd aria-hidden="true">U</Kbd>}
        </Button>
      )}
      {splittable && (
        <Button variant="outline" size="control" className={cn("tw:flex-1", p.full && "tw:h-11")} aria-label="Split" onClick={p.onSplit!}>
          Split
          {!p.full && <Kbd aria-hidden="true">S</Kbd>}
        </Button>
      )}
    </div>
  );
  const close = (
    <Button variant="icon" size="control" className={p.full ? "close tw:w-11 tw:px-0" : "close tw:-mr-2 tw:w-8 tw:px-0"} aria-label={p.full ? "Back" : "Close"} title="Close (Esc)" onClick={p.onClose}>
      <svg className="x" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
      <svg className="back" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M19 12H5M11 6l-6 6 6 6" />
      </svg>
    </Button>
  );

  return (
    <aside className={p.full ? "tx-detail full" : "tx-detail"} aria-label="Transaction details">
      {p.full && <div className="tw:-m-4 tw:mb-0 tw:flex tw:h-14 tw:flex-none tw:items-center tw:border-b tw:border-border tw:bg-sidebar tw:px-1">{close}</div>}
      <header className="tw:flex tw:items-start tw:gap-2">
        <div className="tw:min-w-0 tw:flex-1">
          <h2 className="tw:m-0 tw:text-xl tw:font-bold tw:[overflow-wrap:anywhere]">{payeeName(t)}</h2>
          <div className="tw:text-xs tw:text-muted-foreground">
            {showDate(t.date)}
            {/* The Account field says which account, while it is there. */}
            {gone && ` · ${t.account}`}
          </div>
        </div>
        <div className={cn("tw:text-xl tw:font-bold tw:whitespace-nowrap tw:tabular-nums", t.amount < 0 ? "tw:text-destructive" : "tw:text-success")}>{money(t.amount)}</div>
        {!p.full && p.pin && (
          <Button variant="link" className="tw:self-center tw:text-xs" aria-pressed={p.pin.on} onClick={p.pin.toggle} title={p.pin.on ? "Let the panel float over the list again" : "Keep the panel beside the list"}>
            {p.pin.on ? "Unpin" : "Pin"}
          </Button>
        )}
        {!p.full && close}
      </header>

      {gone ? (
        <div className="notice">
          <p>This transaction is no longer here.</p>
          {detail?.mergedInto && p.isLoaded(detail.mergedInto) && (
            <button className="link" onClick={() => p.onGoto(detail.mergedInto!)}>
              Show the one it was merged into
            </button>
          )}
        </div>
      ) : (
        <>
          <section className="tw:flex tw:flex-col tw:gap-1">
            <PayeeField t={t} run={run} readOnly={starting || !canEdit} />
            {/* A tracking account takes no category; a linked transfer still says so here. */}
            {(!t.tracking || t.transfer_peer_id || starting) && (
              <Field label="Category">
                {canEdit ? (
                  <CategoryField t={t} onOtherSide={p.onOtherSide} categories={p.categories} accounts={p.accounts} run={run} batch={p.batch} onSplit={p.onSplit} splitProposal={p.splitProposal} orderGuess={p.orderGuess} />
                ) : (
                  <span className="tw:px-2">
                    {t.is_starting_balance
                      ? "Starting balance"
                      : t.transfer_peer_id
                        ? `Transfer · ${t.transfer_account}`
                        : t.splits.length
                          ? `Split into ${t.splits.length} · ${t.splits.map((x) => x.category ?? "?").join(" · ")}`
                          : p.categories.find((c) => c.id === t.category_id)?.name ?? (t.transfer_state === "before_history" ? "Transfer" : "Uncategorized")}
                  </span>
                )}
              </Field>
            )}
            <Field label="Account">
              {canEdit && !starting ? (
                <button type="button" className={cn(CONTROL, SETTLED)} onClick={p.onMove} title="Move to another account">
                  <span className="tw:truncate">{accountName}</span>
                  <span className="tw:ml-auto tw:flex tw:flex-none tw:text-muted-foreground">
                    <Icon name="chevronDown" size={16} />
                  </span>
                </button>
              ) : (
                <span className="tw:px-2">{accountName}</span>
              )}
            </Field>
            <fieldset className="plain" disabled={!canEdit}>
              <MemoField t={t} run={run} />
            </fieldset>
            <Field label="Bank">
              <span className="tw:inline-flex tw:items-center tw:gap-3 tw:px-2">
                <ClearedMark t={t} run={run} labeled />
                {/* The starting balance is gmoney's own figure, and a waiting bank change is about the locked row. */}
                {canEdit && t.cleared === "reconciled" && !starting && t.needs_review !== "reconciled_changed" && (
                  <Button variant="link" onClick={() => run({ type: "unlockTransaction", id: t.id, version: t.version }, "Unlocked", "Couldn't unlock")}>
                    Unlock
                  </Button>
                )}
              </span>
            </Field>
          </section>

          {detail?.order && detail.transaction.id === t.id && <OrderSection order={detail.order} run={run} canEdit={canEdit} />}
          {detail?.possibleOrder && detail.transaction.id === t.id && <PossibleOrder order={detail.possibleOrder} run={run} canEdit={canEdit} onFailed={() => setAgain((n) => n + 1)} />}

          <section className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:bg-background tw:p-3">
            <h3 className={heading}>As downloaded</h3>
            {!detail && !failed && <p className={quiet}>Loading…</p>}
            {failed && <p className={quiet}>Couldn't load the details: {failed}</p>}
            {detail && starting && <p className="tw:m-0">gmoney added this so your balance matched the bank's when the account was first imported.</p>}
            {detail && !starting && records.length === 0 && <p className="tw:m-0">{manual ? "Added by you. Nothing was downloaded for this one." : "The downloaded record for this row is no longer stored."}</p>}
            {primary && <Primary r={primary} />}
            {others.map((r) => (
              <div key={r.id} className="tw:text-xs tw:text-secondary-foreground">
                Also in {r.sourceLabel}, imported {showDate(r.importedAt)}
                {r.gone ? " (gone)" : ""}
              </div>
            ))}
            {records.length > 0 && (
              <Button variant="link" className="tw:self-start" aria-expanded={everything} onClick={() => setEverything(!everything)}>
                {everything ? "Hide everything the bank sent" : "Show everything the bank sent"}
              </Button>
            )}
            {everything && records.map((r) => <Everything key={r.id} r={r} />)}
          </section>

          <section className="history tw:flex tw:flex-col tw:gap-2">
            <h3 className={heading}>History</h3>
            {detail?.historyCut && <p className={quiet}>Older entries not shown</p>}
            {detail && detail.history.length === 0 && <p className={quiet}>Nothing recorded yet.</p>}
            {detail?.history.map((e, i) => (
              <div key={`${e.seq}-${i}`} className="tw:flex tw:gap-2">
                <span className="tw:w-[88px] tw:flex-none tw:text-muted-foreground tw:tabular-nums">{showDate(e.at)}</span>
                <span className="tw:min-w-0 tw:[overflow-wrap:anywhere]">
                  {sentence(e)}
                  {e.via && <span className="via"> via {tokenNames.get(e.via) ?? "an API token"}</span>}
                </span>
              </div>
            ))}
          </section>

          {/* Nothing to guess for a transfer, a starting balance, a tracking account or a row the bank didn't describe. */}
          {!starting && !t.transfer_peer_id && !t.tracking && !!description && <Guesses key={t.id} t={t} categories={p.categories} run={run} />}

          {canEdit && (
            <>
              {!p.full && actions}
              {(quieter || deletable) && (
                <div className="tw:flex tw:flex-col tw:gap-2">
                  {quieter && (
                    <Button variant="ghost" size="control" className="tw:font-medium tw:text-primary" onClick={() => run({ type: "setPayee", id: t.id, version: t.version, payee: description }, (res) => renamedNote(t.bank_description, res))}>
                      Use the bank's description as payee
                    </Button>
                  )}
                  {deletable && (
                    <Button
                      variant="ghost"
                      size="control"
                      className="tw:text-destructive"
                      onClick={async () => {
                        // Typed rows go with no question first: the toast offers Undo (and so does Ctrl+Z).
                        // A typed side of a transfer asks too: the other side is offered there.
                        if (!t.hand_entered || t.transfer_peer_id) return setAsking(true);
                        const r = await run({ type: "deleteManualTransaction", id: t.id, version: t.version }, `Deleted ${name}`);
                        if (r) p.onClose();
                      }}
                    >
                      Delete transaction
                    </Button>
                  )}
                </div>
              )}
              {asking && (
                <DeleteDialog
                  rows={[t]}
                  row={t}
                  onClose={() => setAsking(false)}
                  onDelete={async (others) => {
                    if (others.length) return void ((await p.onDeleteBoth(others)) && p.onClose());
                    // A typed row on its own goes as it always has.
                    const r = await run(t.hand_entered ? { type: "deleteManualTransaction", id: t.id, version: t.version } : { type: "deleteTransactions", rows: [{ id: t.id, version: t.version }] }, `Deleted ${name}`);
                    if (r) p.onClose();
                  }}
                />
              )}
              {p.full && actions && <div className="tw:sticky tw:-bottom-4 tw:-mx-4 tw:-mb-4 tw:mt-auto tw:border-t tw:border-border tw:bg-card tw:p-4">{actions}</div>}
            </>
          )}
        </>
      )}
    </aside>
  );
}

const FIX_WORDS: Record<string, string> = { duplicate: "removing a duplicate", cleared: "marking it cleared", delete: "deleting it", link: "linking it as a transfer", unlink: "unlinking the transfer" };
const isFix = (proposal: string) => proposal in FIX_WORDS;

function Primary({ r }: { r: DetailRecord }) {
  const label = "tw:text-muted-foreground";
  return (
    <>
      <div className="mono tw:text-xs">{r.description ?? "(no description)"}</div>
      <div className="tw:grid tw:grid-cols-[76px_1fr] tw:gap-x-2 tw:gap-y-1">
        <span className={label}>{r.pending ? "Pending" : "Posted"}</span>
        <span>{showDate(r.date)}</span>
        <span className={label}>Amount</span>
        <span>{money(r.amount)}</span>
        <span className={label}>From</span>
        <span className="tw:[overflow-wrap:anywhere]">
          {r.sourceLabel}
          {r.gone && <span className="tag">Gone</span>}
        </span>
      </div>
    </>
  );
}

/** Every field of a record and the bank's own data, as received. */
function Everything({ r }: { r: DetailRecord }) {
  const fields: [string, unknown][] = [
    ["Source", r.sourceLabel],
    ["Bank's id", r.externalId],
    ["Date", showDate(r.date)],
    ["Amount", money(r.amount)],
    ["Description", r.description],
    ["Pending", r.pending ? "yes" : "no"],
    ["Gone from the bank", r.gone ? "yes" : "no"],
    ["Matched as", r.matchKind],
    ["Match score", r.matchScore],
    ["First seen", showMoment(r.importedAt)],
    ["Last seen", showMoment(r.lastSeenAt)],
  ];
  return (
    <div className="everything" aria-label={`Everything from ${r.sourceLabel}`}>
      <h4>{r.sourceLabel}</h4>
      <KeyValues entries={fields} />
      {r.raw != null && (
        <>
          <h4>As sent</h4>
          <Raw value={r.raw} />
        </>
      )}
    </div>
  );
}

function KeyValues({ entries }: { entries: [string, unknown][] }) {
  return (
    <dl>
      {entries
        .filter(([, v]) => v != null && v !== "")
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{String(v)}</dd>
          </div>
        ))}
    </dl>
  );
}

/** The stored raw record, shown as it was received: objects indented, long values wrapping. Never edited. */
function Raw({ value }: { value: unknown }) {
  if (value && typeof value === "object") {
    const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value as Record<string, unknown>);
    if (!entries.length) return <span className="muted">{Array.isArray(value) ? "[]" : "{}"}</span>;
    return (
      <dl className="raw">
        {entries.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>
              <Raw value={v} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span>{value === null ? "null" : String(value)}</span>;
}

function PayeeField({ t, run, readOnly }: { t: Tx; run: Run; readOnly: boolean }) {
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [t.id]);
  const save = (payee: string) => {
    setEditing(false);
    if (payee.trim() && payee !== payeeName(t))
      run({ type: "setPayee", id: t.id, version: t.version, payee }, (res) => renamedNote(t.bank_description, res));
  };
  return (
    <Field label="Payee">
      {editing ? (
        <PayeeInput key={t.id} current={payeeName(t) ?? ""} stored={t.payee} onSave={save} onCancel={() => setEditing(false)} />
      ) : readOnly ? (
        <span className="tw:px-2">{payeeName(t)}</span>
      ) : (
        <button
          type="button"
          className={cn(CONTROL, SETTLED)}
          onClick={() => setEditing(true)}
          title="Click to rename"
        >
          <span className="tw:truncate">{payeeName(t)}</span>
        </button>
      )}
    </Field>
  );
}

/** The category line: the existing picker, but picking here never approves the row. */
function CategoryField({ t, onOtherSide, categories, accounts, run, batch, onSplit, splitProposal, orderGuess }: { t: Tx; onOtherSide: () => void; categories: Category[]; accounts: Account[]; run: Run; batch: Batch; onSplit: (() => void) | null; splitProposal?: ReviewProposal; orderGuess?: boolean }) {
  const [picking, setPicking] = useState(false);
  useEffect(() => setPicking(false), [t.id]);
  if (t.is_starting_balance) return <span className="tw:px-2 tw:text-muted-foreground">Starting balance</span>;
  if (t.transfer_peer_id)
    return (
      <span className="tw:px-2">
        Transfer · {t.transfer_account}{" "}
        <button className="link" onClick={onOtherSide}>
          Go to other side
        </button>{" "}
        <button className="link" onClick={() => run({ type: "unlinkTransfer", id: t.id }, "Unlinked. Both rows now need a category.")} title="Not a transfer between these two: unlink both sides">
          Unlink
        </button>
      </span>
    );
  if (t.splits.length)
    return (
      <span className="tw:px-2">
        Split into {t.splits.length} · {t.splits.map((x) => x.category ?? "?").join(" · ")}
        {onSplit && (
          <>
            {" "}
            <button className="link" onClick={onSplit}>
              Edit
            </button>
          </>
        )}
      </span>
    );
  const split = splitGuess(t, splitProposal);
  if (split && onSplit)
    return (
      <button type="button" className={cn(CONTROL, split.unfilled ? EMPTY : GUESS)} onClick={onSplit} title={split.why}>
        {!split.unfilled && <SourceMark source={split.order ? "order" : "model"} label={split.why} />}
        <span className="tw:truncate">{split.label}</span>
      </button>
    );
  const cat = categories.find((c) => c.id === t.category_id);
  const guessed = !t.approved && t.category_id && t.category_source && t.category_source !== "user" && t.category_source !== "system";
  return (
    <span className="cat-wrap tw:w-full">
      <TipButton data-picker-toggle className={cn(CONTROL, guessed ? GUESS : cat || t.approved ? SETTLED : EMPTY)} onClick={() => setPicking(!picking)} tip={cat ? categoryTip(cat) : null} quiet={picking}>
        {guessed && <SourceMark source={markOf(t, orderGuess)} />}
        <span className="tw:truncate">{cat ? shortCategoryLabel(cat) : "Uncategorized"}</span>
      </TipButton>
      {picking && (
        <CategoryPicker
          categories={categories}
          current={t.category_id}
          onPick={(id, _opts, create) => {
            setPicking(false);
            // A new category and filing the row under it are one action.
            if (create) {
              batch(async (exec) => {
                const categoryId = await makeNewCategory(create, async (cmd) => (await exec(cmd)).id);
                await exec({ type: "categorize", id: t.id, version: t.version, categoryId });
              }, `Added ${newCategoryLabel(create)} and filed the row under it`);
              return;
            }
            if (id !== t.category_id || t.category_source !== "user") run({ type: "categorize", id: t.id, version: t.version, categoryId: id });
          }}
          onClose={() => setPicking(false)}
          onSplit={
            onSplit
              ? () => {
                  setPicking(false);
                  onSplit();
                }
              : undefined
          }
          manage={() => {
            setPicking(false);
            go({ kind: "settings", section: "categories", id: t.category_id ?? undefined });
          }}
          transfer={{
            accounts: transferAccounts(accounts, t.account_id),
            outflow: t.amount < 0,
            onPick: (accountId) => {
              setPicking(false);
              const name = accounts.find((a) => a.id === accountId)?.name ?? "the other account";
              run({ type: "markTransfer", id: t.id, version: t.version, accountId }, (r) => transferDone(t.amount, name, !!r?.added));
            },
          }}
        />
      )}
    </span>
  );
}

/** A memo: saves when the field loses focus or on Enter (Shift+Enter for a new line); Escape cancels. */
function MemoField({ t, run }: { t: Tx; run: Run }) {
  // null: showing the saved memo. A string: unsaved text, kept if saving fails so nothing typed is lost.
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  useEffect(() => setDraft(null), [t.id]);
  const save = async () => {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    if (draft == null) return;
    const next = draft.trim();
    if (next === (t.memo ?? "")) {
      setDraft(null);
      return;
    }
    const r = await run({ type: "setMemo", id: t.id, version: t.version, memo: next || null });
    if (r !== undefined) setDraft(null);
  };
  return (
    <Field label="Memo">
        <textarea
          aria-label="Memo"
          rows={1}
          placeholder="Add"
          maxLength={500}
          value={draft ?? t.memo ?? ""}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              cancelled.current = true;
              e.preventDefault(); // a dialog around it stays open
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
        />
    </Field>
  );
}

/** "Glen (using Claude)": every guess is Glen's; the model (or, failing that, the assistant) is his brain for this one. */
const glen = (o?: { name: string; model?: string }) => (o ? <>Glen <span className="sub">(using {o.model || o.name})</span></> : <>Glen</>);

/** Suggestions from a store order are gmoney's, not Glen's (the core's name for their origin). */
const fromOrder = (o?: { name: string }) => o?.name === "Store order" || o?.name === "Amazon order";
/** "order 111-1", or for a receipt, which has no number worth showing, "receipt 11/14/2026". */
const orderNames = (e: { orders: string[]; receipts: string[] }) =>
  [...(e.orders.length ? [`order ${e.orders.join(", ")}`] : []), ...(e.receipts.length ? [`receipt ${e.receipts.map(showDate).join(", ")}`] : [])].join(" and ");

const mono = (s: string) => <span className="mono-inline">{s}</span>;

function fieldValue(field: string, v: unknown): ReactNode {
  if (field === "amount" && typeof v === "number") return money(v);
  if (field === "date" && typeof v === "string") return showDate(v);
  if (field === "pending") return v ? "pending" : "posted";
  if (field === "description" && typeof v === "string") return mono(v);
  return String(v);
}

/** What a change was, to follow "You undid:" ("categorized as Groceries"). */
function phrase(b: HistoryBody): string {
  switch (b.kind) {
    case "payee_set":
      return `renamed the payee to “${b.payee}”`;
    case "payee_restored":
      return `payee put back to “${b.payee}”`;
    case "categorized":
      return b.category ? `categorized as ${b.category}` : "cleared the category";
    case "category_moved":
      return `category moved from ${b.from ?? "none"} to ${b.to ?? "none"}`;
    case "split":
      return b.parts ? `split into ${b.parts} parts` : "split";
    case "memo_set":
      return b.memo ? `set the memo “${b.memo}”` : "cleared the memo";
    case "approved":
      return "approved";
    case "unapproved":
      return "took the approval back";
    case "date_kept":
      return `kept the date ${showDate(b.date)}`;
    case "transfer_linked":
      return `linked as a transfer${b.otherAccount ? ` with ${b.otherAccount}` : ""}`;
    case "transfer_unlinked":
      return "unlinked from its transfer";
    case "transfer_expected":
      return "said the other account isn't in gmoney yet";
    case "transfer_before_history":
      return "said the other side is older than that account's history";
    case "not_transfer":
      return "said it isn't a transfer";
    case "reconciled":
      return "reconciled";
    case "unlocked":
      return "unlocked it";
    case "cleared_set":
      return b.cleared ? "marked it cleared" : "marked it uncleared";
    case "conflict_resolved":
      // Follows "Dana undid:", so it can't say whose version.
      return b.tookBank ? "took the bank's change" : "kept the version here";
    case "split_off":
      return "split off from another transaction";
    case "moved":
      return `moved it from ${b.from} to ${b.to}`;
    case "payee_named":
      return `payee named “${b.payee}”`;
    case "category_guessed":
      return `category guessed as ${b.category}`;
    case "manual_edited":
      return `changed the ${b.changes.map((c) => c.field).join(" and ")}`;
    case "deleted":
      return "deleted it";
    case "order_matched":
      return "matched to an order";
    case "order_accepted":
      return b.attached ? `attached ${orderNames(b)}` : "kept the order match";
    case "order_dismissed":
      return "dismissed the order match";
    default:
      return "a change";
  }
}

/** One history line in words. Details the log didn't record are left out, never guessed. */
export function sentence(e: HistoryEntry): ReactNode {
  // "You", or the other person's name.
  const you = e.who ?? "You";
  const byYou = e.who ?? "you";
  switch (e.kind) {
    case "undone":
    case "redone":
      return `${you} ${e.kind === "undone" ? "undid" : "redid"}: ${e.items.map(phrase).join(", ")}`;
    case "downloaded":
      return (
        <>
          {e.imported ? "Imported" : e.pending ? "Seen as pending" : "Downloaded"} from {e.sourceLabel}
          {e.imported && ` by ${byYou}`}
          {e.description != null && <>: {mono(e.description)}</>}
          {e.amount != null && <>, {money(e.amount)}</>}
        </>
      );
    case "added_by_you":
      return `Added by ${byYou}`;
    case "history_added":
      return `Imported from ${e.sourceLabel}${e.imported ? ` by ${byYou}` : ""}`;
    case "history_matched":
      return `Matched with ${e.sourceLabel}${e.fields.length ? `: took the ${e.fields.map((f) => (f === "approved" ? "approval" : f)).join(", ")}` : ""}`;
    case "transfer_side_added":
      return `Added as the other side of a transfer ${byYou} marked${e.otherAccount ? ` in ${e.otherAccount}` : ""}; your bank's copy will match it when it arrives`;
    case "starting_balance":
      return `gmoney added a starting balance of ${money(e.amount)} so your balance matched the bank's`;
    case "starting_balance_adjusted":
      return e.recomputed
        ? `Recalculated (${money(-e.delta)}) after older transactions were merged, split or undone`
        : `Adjusted by ${money(-e.delta)} when an older transaction from ${e.date ? showDate(e.date) : "before it"} arrived`;
    case "payee_named":
      return e.how === "rule" ? (
        <>Payee named “{e.payee}” by {e.rulePattern ? <>your rule {mono(e.rulePattern)}</> : "a rule"}</>
      ) : e.how === "alias" ? (
        `Payee set to “${e.payee}”, a name you gave this description before`
      ) : e.how === "learned" ? (
        `Payee guessed from similar rows: “${e.payee}”`
      ) : e.how === "bank" ? (
        `Payee named “${e.payee}” from the bank's payee`
      ) : e.how === "name" ? (
        `Payee named “${e.payee}” from the bank's description`
      ) : (
        `Payee named “${e.payee}”`
      );
    case "category_guessed":
      return e.how === "rule" ? (
        <>Category guessed: {e.category}, by {e.rulePattern ? <>your rule {mono(e.rulePattern)}</> : "a rule"}</>
      ) : e.how === "inflow" ? (
        `Category guessed: ${e.category}, money coming into this account`
      ) : e.how === "similar" ? (
        `Category guessed by Glen: ${e.category}, ${e.similarCount ? `like ${e.similarCount} similar rows` : "from similar rows"} you approved`
      ) : e.how === "imported" ? (
        e.importedFrom ? `Category guessed: ${e.category}, from ${e.importedFrom.label}'s “${e.importedFrom.text}”` : `Category guessed: ${e.category}, from the file's own category`
      ) : e.how === "model" && fromOrder(e.suggestedBy) ? (
        `Category from your ${storeName(e.suggestedBy?.retailer)} order: ${e.category}`
      ) : e.how === "model" ? (
        <>
          Category guessed by {glen(e.suggestedBy)}: {e.category}
        </>
      ) : (
        `Category guessed: ${e.category}, from last time`
      );
    case "proposed":
      if (e.proposal === "payee_merge") return `Glen asked: same as ${e.otherPayee ?? "another payee"}?`;
      if (fromOrder(e.origin)) return e.proposal === "split" ? `Split from your ${storeName(e.origin.retailer)} order: ${e.parts ?? "several"} categories` : `Category from your ${storeName(e.origin.retailer)} order`;
      if (e.proposal === "change") return <>{glen(e.origin)} suggested a change</>;
      if (isFix(e.proposal)) return <>{glen(e.origin)} suggested {e.uncleared ? "marking it uncleared" : FIX_WORDS[e.proposal]}</>;
      return e.proposal === "split" ? (
        <>
          Split guessed by {glen(e.origin)}: {e.parts ?? "several"} categories
        </>
      ) : (
        "Guessed by Glen"
      );
    case "proposal_accepted":
      if (e.proposal === "change") return `${you} took Glen's change`;
      if (isFix(e.proposal)) return `${you} applied Glen's fix`;
      return `${you} kept ${fromOrder(e.origin) ? "the order's" : "Glen's"} ${e.proposal === "split" ? "split" : "guess"}`;
    case "proposal_dismissed":
      if (e.proposal === "change") return `${you} turned down Glen's change`;
      if (isFix(e.proposal)) return `${you} dismissed Glen's fix`;
      return e.proposal === "payee_merge" ? `${you} kept them separate` : `${you} dismissed ${fromOrder(e.origin) ? "the order's" : "Glen's"} guess`;
    case "proposal_changed":
      if (e.proposal === "change") return `${you} made another change than Glen suggested`;
      return `${you} changed ${fromOrder(e.origin) ? "the order's" : "Glen's"} guess`;
    case "order_matched":
      return `Matched to ${storeName(e.retailer)} ${orderNames(e)}`;
    case "order_accepted":
      if (e.attached) return `${you} attached ${orderNames(e)}`;
      return e.byItem ? `${you} filed ${e.byItem} items from the ${orderNames(e)} one by one` : `${you} kept the match to ${orderNames(e)}`;
    case "order_dismissed":
      return `${you} dismissed the match to ${orderNames(e)}`;
    case "posted":
      return e.description ? <>Posted. The bank's description is now {mono(e.description)}</> : "Posted";
    case "bank_changed":
      return (
        <>
          The bank changed{" "}
          {e.changes.map((c, i) => (
            <span key={c.field}>
              {i > 0 && "; "}the {c.field}
              {c.before != null && c.field !== "pending" && <> from {fieldValue(c.field, c.before)}</>} to {fieldValue(c.field, c.after)}
            </span>
          ))}
        </>
      );
    case "bank_conflict":
      return (
        <>
          The bank sent a change to this reconciled transaction ({e.changes.map((c, i) => <span key={c.field}>{i > 0 && ", "}{c.field} is now {fieldValue(c.field, c.after)}</span>)}) and is waiting for your decision
        </>
      );
    case "conflict_resolved":
      return e.tookBank ? `${you} took the bank's change` : `${you} kept ${e.who ? "their" : "your"} version`;
    case "matched":
      return e.how === "fingerprint" ? `Matched to the same row in ${e.sourceLabel}: nothing added` : `Matched to a similar row in ${e.sourceLabel}`;
    case "merged":
      return e.how === "pending-replaced" ? `Took over from the pending version in ${e.sourceLabel}` : `Merged with a duplicate from ${e.sourceLabel}`;
    case "record_gone":
      return `${e.sourceLabel} stopped sending this row`;
    case "pending_disappeared":
      return "The bank dropped this pending charge. It was kept because you had edited it";
    case "removed":
      return "Removed from your list";
    case "restored":
      return "Brought back";
    case "payee_set":
      return `${you} renamed the payee to “${e.payee}”`;
    case "payee_restored":
      return `Payee put back to “${e.payee}”`;
    case "categorized":
      return e.category ? `${you} set the category to ${e.category}` : `${you} cleared the category`;
    case "category_moved":
      return `Category moved from ${e.from ?? "none"} to ${e.to ?? "none"} (categories reorganized)`;
    case "split":
      return e.parts ? `${you} split it into ${e.parts} parts` : `${you} split it`;
    case "memo_set":
      return e.memo ? `${you} set the memo: “${e.memo}”` : `${you} cleared the memo`;
    case "approved":
      return `Approved by ${byYou}`;
    case "unapproved":
      return `Approval taken back by ${byYou}`;
    case "transfer_linked":
      return `Linked as a transfer${e.otherAccount ? ` with ${e.otherAccount}` : ""}${e.by === "you" ? ` by ${byYou}` : ""}`;
    case "transfer_unlinked":
      return "Unlinked from its transfer";
    case "transfer_expected":
      return `${you} said the other account isn't in gmoney yet`;
    case "transfer_before_history":
      return `${you} said the other side is older than that account's history`;
    case "not_transfer":
      return e.by === "you" ? `${you} said this isn't a transfer` : "Not treated as a transfer: you said an earlier one from this payee wasn't";
    case "reconciled":
      return "Reconciled";
    case "unlocked":
      return `${you} unlocked it`;
    case "split_off":
      return "Split off from another transaction";
    case "moved":
      return `${you} moved it from ${e.from} to ${e.to}`;
    case "import_undone":
      return "The import it came in with was undone";
    case "cleared_set":
      return `${you} marked it ${e.cleared ? "cleared" : "uncleared"}`;
    case "manual_edited":
      return (
        <>
          {you} changed{" "}
          {e.changes.map((c, i) => (
            <span key={c.field}>
              {i > 0 && "; "}the {c.field}
              {c.before != null && <> from {fieldValue(c.field, c.before)}</>} to {fieldValue(c.field, c.after)}
            </span>
          ))}
        </>
      );
    case "deleted":
      return `${you} deleted it`;
  }
}
