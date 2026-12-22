import { useCanEdit } from "../access.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { auth } from "../auth.ts";
import { ApiError, api, money, shortCategoryLabel, type Account, type Category, type DetailRecord, type HistoryBody, type HistoryEntry, type Tx, type TransactionDetail as Detail } from "../api.ts";
import { makeNewCategory, newCategoryLabel } from "../categoryPaths.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import { showDate, showMoment } from "../dates.ts";
import { blocked, needsApprove, payeeName, ruleRow } from "./rowState.ts";
import { transferAccounts, transferDone } from "./transfers.ts";
import type { Batch, Run } from "./types.ts";


/**
 * The details panel (docs/mockups/TransactionDetail.dc.html): the user's version, editable in place, next to what
 * each source downloaded (never changed), and a history built from the recorded events. Edits go through the same
 * commands as the table, with the row's version; none of them approves the row.
 */
export function TransactionDetail(p: {
  t: Tx;
  categories: Category[];
  /** Open accounts, offered as transfers in the category picker. */
  accounts: Account[];
  run: Run;
  batch: Batch;
  onClose: () => void;
  onApprove: () => void;
  /** Open the inline split editor under the row; null when S isn't allowed on this row. */
  onSplit: (() => void) | null;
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
  const shown = useRef<string | null>(null);
  // API token names for "via <name>", fetched once while the panel is open (revoked ones included, so old history keeps its names).
  const [tokenNames, setTokenNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    auth.tokens().then((l) => setTokenNames(new Map(l.map((x) => [x.id, x.name])))).catch(() => {});
  }, []);

  // Fetch when the cursor row, or its version, changes. A reply for a row no longer under the cursor is dropped.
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
  }, [t.id, t.version]);

  const starting = !!t.is_starting_balance;
  const records = detail?.records ?? [];
  const primary = records.find((r) => r.matchKind === "new") ?? records[0];
  const others = records.filter((r) => r !== primary);
  const cleared = detail?.transaction.cleared;
  const manual = detail?.transaction.manual ?? false;
  const description = t.bank_description?.trim() ?? "";

  return (
    <aside className="tx-detail" aria-label="Transaction details">
      <header>
        <div className="grow">
          <div className="when">
            {showDate(t.date)} · {t.account}
          </div>
          <h2 className="who">{payeeName(t)}</h2>
          <div className={`big ${t.amount < 0 ? "neg" : "pos"}`}>{money(t.amount)}</div>
        </div>
        <button className="close" aria-label="Close" title="Close (Esc)" onClick={p.onClose}>
          <svg className="x" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
          <svg className="back" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 12H5M11 6l-6 6 6 6" />
          </svg>
        </button>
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
          <section>
            <h3>Yours</h3>
            <PayeeField t={t} run={run} readOnly={starting || !canEdit} />
            {/* A tracking account takes no category; a linked transfer still says so here. */}
            {(!t.tracking || t.transfer_peer_id || starting) && (
              <div className="field">
                <span className="k">Category</span>
                <span className="v">
                  {canEdit ? (
                    <CategoryField t={t} categories={p.categories} accounts={p.accounts} run={run} batch={p.batch} onSplit={p.onSplit} />
                  ) : t.is_starting_balance ? (
                    "Starting balance"
                  ) : t.transfer_peer_id ? (
                    `Transfer · ${t.transfer_account}`
                  ) : t.splits.length ? (
                    `Split into ${t.splits.length} · ${t.splits.map((x) => x.category ?? "?").join(" · ")}`
                  ) : (
                    p.categories.find((c) => c.id === t.category_id)?.name ?? "Uncategorized"
                  )}
                </span>
              </div>
            )}
            <fieldset className="plain" disabled={!canEdit}>
              <MemoField t={t} run={run} />
            </fieldset>
            <div className="field">
              <span className="k">Status</span>
              <span className="v">
                {t.approved && !t.changed_by_bank && !t.needs_review ? (
                  <b className="good">Approved</b>
                ) : t.tracking && !needsApprove(ruleRow(t, false)) && !blocked(ruleRow(t, false)) ? (
                  // A transfer or duplicate question is asked on the row itself; Approve wouldn't answer it.
                  t.to_review ? <b>To review</b> : <span className="muted">Nothing to review</span>
                ) : (
                  <>
                    <b>To review</b>{" "}
                    {canEdit && (
                      <button className="small" onClick={p.onApprove}>
                        Approve
                      </button>
                    )}
                  </>
                )}
                {t.pending && <span className="tag">Pending</span>}
                {cleared === "reconciled" && <span className="tag">Reconciled</span>}
              </span>
            </div>
          </section>

          <section className="downloaded">
            <div className="head">
              <h3>As downloaded</h3>
              <span className="muted">Never changed by gmoney</span>
            </div>
            {!detail && !failed && <p className="muted">Loading…</p>}
            {failed && <p className="muted">Couldn't load the details: {failed}</p>}
            {detail && starting && <p>gmoney added this so your balance matched the bank's when the account was first imported.</p>}
            {detail && !starting && records.length === 0 && (manual ? <p>Added by you. Nothing was downloaded for this one.</p> : <p>The downloaded record for this row is no longer stored.</p>)}
            {primary && <Primary r={primary} />}
            {others.map((r) => (
              <div key={r.id} className="also">
                Also in {r.sourceLabel}, imported {showDate(r.importedAt)}
                {r.gone ? " (gone)" : ""}
              </div>
            ))}
            {records.length > 0 && (
              <button className="link strong" aria-expanded={everything} onClick={() => setEverything(!everything)}>
                {everything ? "Hide everything the bank sent" : "Show everything the bank sent"}
              </button>
            )}
            {everything && records.map((r) => <Everything key={r.id} r={r} />)}
          </section>

          <section className="history">
            <h3>History</h3>
            {detail?.historyCut && <p className="muted">Older entries not shown</p>}
            {detail && detail.history.length === 0 && <p className="muted">Nothing recorded yet.</p>}
            {detail?.history.map((e, i) => (
              <div key={`${e.seq}-${i}`} className="line">
                <span className="at">{showDate(e.at)}</span>
                <span>
                  {sentence(e)}
                  {e.via && <span className="via"> via {tokenNames.get(e.via) ?? "an API token"}</span>}
                </span>
              </div>
            ))}
          </section>

          {canEdit && <div className="actions">
            {!starting && description && description !== t.payee && (
              <button className="outline" onClick={() => run({ type: "setPayee", id: t.id, version: t.version, payee: description }, `Renamed to ${description}`)}>
                Use the bank's description as payee
              </button>
            )}
            {!starting && p.onSplit && (
              <button className="quiet" onClick={p.onSplit}>
                Split
              </button>
            )}
            {t.hand_entered && t.cleared !== "reconciled" && (
              <button
                className="quiet danger"
                onClick={async () => {
                  // No question first: the toast offers Undo (and so does Ctrl+Z).
                  const r = await run({ type: "deleteManualTransaction", id: t.id, version: t.version }, `Deleted ${t.payee ?? "the transaction"}`);
                  if (r) p.onClose();
                }}
              >
                Delete transaction
              </button>
            )}
          </div>}
        </>
      )}
    </aside>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="k">{k}</span>
      <span className="v">{children}</span>
    </div>
  );
}

function Primary({ r }: { r: DetailRecord }) {
  return (
    <>
      <div className="mono">{r.description ?? "(no description)"}</div>
      <Row k="Amount">{money(r.amount)}</Row>
      <Row k={r.pending ? "Pending" : "Posted"}>{showDate(r.date)}</Row>
      <Row k="From">
        {r.sourceLabel}
        {r.gone && <span className="tag">Gone</span>}
      </Row>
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
  const [text, setText] = useState(t.payee ?? "");
  const cancelled = useRef(false);
  useEffect(() => setText(t.payee ?? ""), [t.payee, t.id]);
  useEffect(() => setEditing(false), [t.id]);
  const save = () => {
    setEditing(false);
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (text.trim() && text !== t.payee)
      run({ type: "setPayee", id: t.id, version: t.version, payee: text }, (res) => `Renamed to ${text}. Future "${t.bank_description}" rows will use it${res?.alsoUpdated ? `; also updated ${res.alsoUpdated} waiting for review` : ""}.`);
  };
  return (
    <div className="field">
      <span className="k">Payee</span>
      <span className="v">
        {editing ? (
          <input
            autoFocus
            aria-label="Payee"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur(); // one save path: blur
              else if (e.key === "Escape") {
                cancelled.current = true;
                setText(t.payee ?? "");
                setEditing(false);
                e.stopPropagation();
              }
            }}
          />
        ) : readOnly ? (
          payeeName(t)
        ) : (
          <button
            className="link"
            onClick={() => {
              cancelled.current = false; // an earlier Escape unmounted the input without a blur to reset it
              setEditing(true);
            }}
            title="Click to rename"
          >
            {payeeName(t)}
          </button>
        )}
      </span>
    </div>
  );
}

/** The category line: the existing picker, but picking here never approves the row. */
function CategoryField({ t, categories, accounts, run, batch, onSplit }: { t: Tx; categories: Category[]; accounts: Account[]; run: Run; batch: Batch; onSplit: (() => void) | null }) {
  const [picking, setPicking] = useState(false);
  useEffect(() => setPicking(false), [t.id]);
  if (t.is_starting_balance) return <span className="muted">Starting balance</span>;
  if (t.transfer_peer_id)
    return (
      <span>
        Transfer · {t.transfer_account}{" "}
        <button className="link" onClick={() => run({ type: "unlinkTransfer", id: t.id }, "Unlinked. Both rows now need a category.")} title="Not a transfer between these two: unlink both sides">
          Unlink
        </button>
      </span>
    );
  if (t.splits.length)
    return (
      <>
        Split into {t.splits.length} · {t.splits.map((x) => x.category ?? "?").join(" · ")}
        {onSplit && (
          <button className="link" onClick={onSplit}>
            {" "}
            Edit
          </button>
        )}
      </>
    );
  const cat = categories.find((c) => c.id === t.category_id);
  return (
    <span className="cat-wrap">
      <button data-picker-toggle className="cat-button" onClick={() => setPicking(!picking)} title={cat ? `${cat.path.join(" › ")}${cat.visible ? "" : " (hidden)"}. Change the category` : "Change the category"}>
        {cat ? shortCategoryLabel(cat) : "Uncategorized"}
      </button>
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
    <div className="field">
      <span className="k">Memo</span>
      <span className="v">
        <textarea
          aria-label="Memo"
          rows={1}
          placeholder="Add a memo"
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
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
        />
      </span>
    </div>
  );
}

/** "Glen (using Claude)": every guess is Glen's; the model (or, failing that, the assistant) is his brain for this one. */
const glen = (o?: { name: string; model?: string }) => (o ? <>Glen <span className="sub">(using {o.model || o.name})</span></> : <>Glen</>);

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
    case "transfer_linked":
      return `linked as a transfer${b.otherAccount ? ` with ${b.otherAccount}` : ""}`;
    case "transfer_unlinked":
      return "unlinked from its transfer";
    case "not_transfer":
      return "said it isn't a transfer";
    case "reconciled":
      return "reconciled";
    case "cleared_set":
      return b.cleared ? "marked it cleared" : "marked it uncleared";
    case "conflict_resolved":
      // Follows "Dana undid:", so it can't say whose version.
      return b.tookBank ? "took the bank's change" : "kept the version here";
    case "split_off":
      return "split off from another transaction";
    case "payee_named":
      return `payee named “${b.payee}”`;
    case "category_guessed":
      return `category guessed as ${b.category}`;
    case "manual_edited":
      return `changed the ${b.changes.map((c) => c.field).join(" and ")}`;
    case "deleted":
      return "deleted it";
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
      ) : e.how === "model" ? (
        <>
          Category guessed by {glen(e.suggestedBy)}: {e.category}
        </>
      ) : (
        `Category guessed: ${e.category}, from last time`
      );
    case "proposed":
      if (e.proposal === "payee_merge") return `Glen asked: same as ${e.otherPayee ?? "another payee"}?`;
      return e.proposal === "split" ? (
        <>
          Split guessed by {glen(e.origin)}: {e.parts ?? "several"} categories
        </>
      ) : (
        "Guessed by Glen"
      );
    case "proposal_accepted":
      return `${you} kept Glen's ${e.proposal === "split" ? "split" : "guess"}`;
    case "proposal_dismissed":
      return e.proposal === "payee_merge" ? `${you} kept them separate` : `${you} dismissed Glen's guess`;
    case "proposal_changed":
      return `${you} changed Glen's guess`;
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
    case "transfer_linked":
      return `Linked as a transfer${e.otherAccount ? ` with ${e.otherAccount}` : ""}${e.by === "you" ? ` by ${byYou}` : ""}`;
    case "transfer_unlinked":
      return "Unlinked from its transfer";
    case "not_transfer":
      return e.by === "you" ? `${you} said this isn't a transfer` : "Not treated as a transfer: you said an earlier one from this payee wasn't";
    case "reconciled":
      return "Reconciled";
    case "split_off":
      return "Split off from another transaction";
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
