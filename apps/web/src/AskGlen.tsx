import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { accountLabel } from "./accountLabel.ts";
import { showDate } from "./dates.ts";
import { suggestionWord } from "./suggestions.ts";
import { api, money, type Account, type AiFeature, type BulkResult, type Category, type ClosedAccount, type PreviewRow, type ReportName, type ReportSettings, type TileVisual, type Tx } from "./api.ts";
import {
  askQuestion,
  cancelQuestion,
  clearConversation,
  getConversation,
  setPreviewOutcome,
  subscribeConversation,
  type PreviewOutcome,
  type Turn,
} from "./askConversation.ts";
import { sendUndoable } from "./undo.ts";
import { parseMarkdown, type Inline } from "./markdown.ts";
import { checkPayee } from "./checks.ts";
import { placeFor } from "./askPlaces.ts";
import { PHONE, useMedia } from "./layout.ts";
import { go, linkProps, type Navigate } from "./route.ts";
import { AnswerTile } from "./reports/Tiles.tsx";

const EXAMPLES = ["How much did I spend on groceries last month?", "What was my biggest charge this year?", "Which payees did I pay most often?"];

const TOOL_LABEL: Record<string, string> = {
  list_accounts: "your accounts",
  list_categories: "your categories",
  find_payees: "payees",
  list_transactions: "transactions",
  get_transaction: "one transaction",
  get_account_balance_history: "balance history",
  get_bank_balance: "the bank's balance",
  spending_summary: "spending totals",
  in_and_out: "money in and out",
  what_changed: "what changed in spending",
  get_budget: "your budget",
  check_account: "how an account compares with its bank",
  check_statement: "a statement check",
  find_duplicates: "look-alike transactions",
  propose_changes: "the changes to suggest",
  suggest_fixes: "the fixes to suggest",
  app_help: "gmoney's help",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One field's before and after, the after in bold. */
function Change({ label, from, to }: { label: string; from: string | null; to: string | null }) {
  return (
    <div className="ask-change-field">
      <span className="ask-change-label">{label}</span>
      <span className="ask-change-from">{from ?? "none"}</span>
      <span aria-label="becomes"> → </span>
      <b>{to ?? "none"}</b>
    </div>
  );
}

/**
 * Glen's proposed changes, as a preview: a checkbox per transaction, all ticked, and Apply for the ticked ones (one
 * action, so one Undo reverts them all). Nothing changes until Apply. A transaction someone changed after the preview
 * is left alone and said so. Once applied or discarded, `onOutcome` keeps that with the conversation, so a reopened
 * panel shows what happened instead of offering the preview again.
 */
export function ChangesPreview(p: { summary: string; rows: PreviewRow[]; outcome?: PreviewOutcome; onOutcome?: (o: PreviewOutcome) => void }) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(p.rows.map((r) => r.id)));
  const [state, setState] = useState<{ kind: "open" } | { kind: "busy" } | { kind: "done"; result: BulkResult } | { kind: "discarded" } | { kind: "failed"; error: string }>(
    p.outcome ?? { kind: "open" },
  );
  const finish = (o: PreviewOutcome) => {
    setState(o);
    p.onOutcome?.(o);
  };
  const all = picked.size === p.rows.length;
  const open = state.kind === "open" || state.kind === "failed";
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const apply = async () => {
    const changes = p.rows
      .filter((r) => picked.has(r.id))
      .map((r) => ({
        id: r.id,
        ...(r.payee ? { payee: r.payee } : {}),
        ...(r.category ? { categoryId: { from: r.category.from, to: r.category.to } } : {}),
        ...(r.memo ? { memo: r.memo } : {}),
        ...(r.approve ? { approve: true } : {}),
      }));
    if (!changes.length) return;
    setState({ kind: "busy" });
    try {
      const r = await sendUndoable({ type: "applyChanges", changes }, `Applied ${plural(changes.length, "change")} from Glen`);
      finish({ kind: "done", result: r.result as BulkResult });
    } catch (e) {
      setState({ kind: "failed", error: (e as Error).message });
    }
  };
  const reasons = state.kind === "done" ? state.result.skipped : [];
  const byId = new Map(p.rows.map((r) => [r.id, r]));

  return (
    <div className="ask-changes" role="group" aria-label="Proposed changes">
      <div className="ask-label">
        {p.summary} · {plural(p.rows.length, "transaction")}
      </div>
      {open && p.rows.length > 1 && (
        <button type="button" className="link" onClick={() => setPicked(all ? new Set() : new Set(p.rows.map((r) => r.id)))}>
          {all ? "Select none" : "Select all"}
        </button>
      )}
      <ul className="ask-change-list">
        {p.rows.map((r) => (
          <li key={r.id} className={picked.has(r.id) ? "" : "off"}>
            <label>
              <input type="checkbox" checked={picked.has(r.id)} disabled={!open} onChange={() => toggle(r.id)} />
              <span className="ask-change-body">
                <span>
                  <b>{checkPayee(r.currentPayee, r.description) ?? r.currentPayee ?? r.description ?? "Transaction"}</b>{" "}
                  <span className="sub">
                    {showDate(r.date)} · {r.account} · <span className="nowrap">{money(r.amount)}</span>
                  </span>
                </span>
                {r.payee && <Change label="Payee" from={r.payee.from} to={r.payee.to} />}
                {r.category && <Change label="Category" from={r.category.fromName} to={r.category.toName} />}
                {r.memo && <Change label="Memo" from={r.memo.from} to={r.memo.to} />}
                {r.approve && (
                  <div className="ask-change-field">
                    <span className="ask-change-label">Review</span> <b>Approve</b>
                  </div>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {open && (
        <div className="ask-change-actions">
          <button className="primary" type="button" disabled={!picked.size} onClick={apply}>
            {picked.size === p.rows.length && picked.size > 1 ? `Apply all ${picked.size}` : `Apply ${picked.size}`}
          </button>
          <button type="button" onClick={() => finish({ kind: "discarded" })}>
            Discard
          </button>
        </div>
      )}
      {state.kind === "busy" && <div className="sub" role="status">Applying…</div>}
      {state.kind === "failed" && <div className="ask-problem" role="alert">{state.error}</div>}
      {state.kind === "discarded" && <div className="sub">Discarded. Nothing changed.</div>}
      {state.kind === "done" && (
        <div className="sub" role="status">
          {state.result.applied ? `Applied ${plural(state.result.applied, "change")}. Undo in the top bar puts them all back.` : "Nothing needed changing."}
          {state.result.unchanged > 0 && ` ${plural(state.result.unchanged, "was", "were")} already that way.`}
          {reasons.length > 0 && (
            <ul>
              {reasons.map((x) => {
                const r = byId.get(x.id);
                return (
                  <li key={x.id}>
                    Left alone: {r ? `${showDate(r.date)} · ${money(r.amount)}` : "a transaction"}. {x.reason}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const where = (loc: string) => (loc === "cloud" ? "in the cloud" : "on your network");

/** With `onPlace`, a bold screen name is a link there, and `onPlace` hears that it was followed. */
function Inlines({ parts, onPlace }: { parts: Inline[]; onPlace?: () => void }) {
  return (
    <>
      {parts.map((p, i) => {
        if (!p.bold) return <Fragment key={i}>{p.text}</Fragment>;
        const place = onPlace && placeFor(p.text);
        return place ? (
          <strong key={i}>
            <a className="ask-place" {...linkProps(place, () => (go(place), onPlace()))}>
              {p.text}
            </a>
          </strong>
        ) : (
          <strong key={i}>{p.text}</strong>
        );
      })}
    </>
  );
}

/** Draws the few things an answer may contain; text is always text, never markup. */
// Table cells are left alone: their headings are about money ("Categories"), not screens.
function Markdown({ text, onPlace }: { text: string; onPlace: () => void }) {
  return (
    <>
      {parseMarkdown(text).map((b, i) =>
        b.kind === "p" ? (
          <p key={i}>
            <Inlines parts={b.inline} onPlace={onPlace} />
          </p>
        ) : b.kind === "table" ? (
          <div className="ask-table-wrap" key={i}>
            <table className="ask-table">
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j}>
                      <Inlines parts={c} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j}>
                    {r.map((c, k) => (
                      <td key={k}>
                        <Inlines parts={c} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : b.kind === "ul" ? (
          <ul key={i}>
            {b.items.map((it, j) => (
              <li key={j}>
                <Inlines parts={it} onPlace={onPlace} />
              </li>
            ))}
          </ul>
        ) : (
          <ol key={i}>
            {b.items.map((it, j) => (
              <li key={j}>
                <Inlines parts={it} onPlace={onPlace} />
              </li>
            ))}
          </ol>
        ),
      )}
    </>
  );
}

/**
 * The Ask Glen panel (docs/mockups/AskGlen.dc.html): a right-hand panel opened from the top bar. Glen shows in the
 * welcome and when something is wrong, not beside every answer. The conversation is kept for this tab in
 * askConversation.ts, so closing and reopening the panel picks it up again; New conversation starts over.
 */
export function AskGlen(p: {
  onClose: () => void;
  openTransaction: (t: Tx) => void;
  settings: () => void;
  /** What the report tiles under an answer are drawn from. */
  seq: number;
  accounts: Account[];
  closedAccounts: ClosedAccount[];
  categories: Category[];
  navigate: Navigate;
  /** Opens an account's suggestions, where the fixes Glen suggested wait. */
  reviewSuggestions: (accountId: string) => void;
  /** Left out until the person's tiles are known. */
  onPin?: (settings: ReportSettings, visual: TileVisual, report: ReportName) => void;
}) {
  const [feature, setFeature] = useState<AiFeature | null>(null);
  const [provider, setProvider] = useState<{ name: string; location: string } | null>(null);
  const { turns, busy } = useSyncExternalStore(subscribeConversation, getConversation);
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    api
      .ai()
      .then((s) => {
        if (!live) return;
        const f = s.features.find((x) => x.id === "ask") ?? null;
        setFeature(f);
        setProvider(s.providers.find((x) => x.id === f?.providerId) ?? null);
      })
      .catch(() => {});
    input.current?.focus();
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [turns, busy]);
  // Back from answering: the box is enabled again, so the cursor goes back into it.
  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);
  useEffect(() => {
    // Closing never stops a question in progress (Cancel does), so Escape always closes.
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && p.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p]);

  // On a phone the panel covers the page a link opens, so it gets out of the way. The conversation is kept.
  const phone = useMedia(PHONE);
  const followed = () => {
    if (phone) p.onClose();
  };

  const ready = !!feature?.enabled && !!feature.providerId && !!feature.model;
  const warn = ready && feature?.rating.rating === "not_recommended" ? feature.rating : null;

  const ask = (question: string) => {
    if (!question.trim() || busy) return;
    setText("");
    void askQuestion(question, (step) => (step.type === "tool" && step.name ? `Looking up ${TOOL_LABEL[step.name] ?? step.name}…` : "Thinking…"));
  };

  const noModel = feature && !ready;
  const lastProblem = [...turns].reverse().find((t) => t.role === "problem") as Extract<Turn, { role: "problem" }> | undefined;

  return (
    <aside className="ask-panel" role="complementary" aria-label="Ask Glen">
      <header className="ask-head">
        {/* During a conversation Glen sits in the header: puzzled after a problem, else with his books. The welcome and
            no-model states show him large instead, so there is never more than one. Hidden when the window is short. */}
        {turns.length > 0 && (
          <img
            className="ask-head-glen"
            src={lastProblem && turns.at(-1) === lastProblem ? "/glen-puzzled.svg" : "/glen-books.svg"}
            alt=""
            width={36}
            height={45}
          />
        )}
        <b>Ask Glen</b>
        <span className="grow" />
        {turns.length > 0 && (
          <button onClick={() => (clearConversation(), input.current?.focus())} title="Clear this conversation and start a new one">
            New conversation
          </button>
        )}
        <button onClick={p.onClose} aria-label="Close Ask Glen">
          Close
        </button>
      </header>

      <div className="ask-body" aria-live="polite">
        {turns.length === 0 && noModel && (
          <div className="ask-center">
            <img src="/glen-puzzled.svg" alt="Glen the gator, puzzled" width={96} height={120} />
            <h2>I need a model to think with</h2>
            <p className="sub">
              {feature?.providerId && feature.model
                ? "Ask Glen is switched off. Switch it on in Settings, then AI."
                : "Connect a model in Settings → AI, then switch Ask Glen on. A model running at home keeps everything on your network."}
            </p>
            <button className="primary" onClick={() => (p.settings(), p.onClose())}>
              Open Settings → AI
            </button>
          </div>
        )}
        {turns.length === 0 && ready && (
          <div className="ask-center">
            <img src="/glen-books.svg" alt="Glen the gator, with his books" width={96} height={120} />
            <h2>What would you like to know?</h2>
            <p className="sub">I look things up in your own transactions and show where each number came from. Ask me to tidy things up too: I show what I&apos;d change, and you pick what to apply.</p>
            <div className="ask-examples">
              {EXAMPLES.map((e) => (
                <button key={e} onClick={() => ask(e)}>
                  {e}
                </button>
              ))}
            </div>
            <p className="sub">Glen is using {feature!.model} {where(provider?.location ?? "network")}.</p>
          </div>
        )}
        {warn && <div className="ask-warn" role="note"><b>Not recommended.</b> {warn.why} Check any number that matters.</div>}

        {turns.map((t, i) =>
          t.role === "user" ? (
            <div key={i} className="ask-me">
              {t.content}
            </div>
          ) : t.role === "glen" ? (
            <div key={i} className="ask-glen">
              <Markdown text={t.content} onPlace={followed} />
              {t.answer.reports?.map((r, j) => (
                <div key={j} className="ask-report">
                  <AnswerTile answer={r} seq={p.seq} accounts={p.accounts} closedAccounts={p.closedAccounts} categories={p.categories} navigate={p.navigate} onPin={p.onPin} onOpen={followed} />
                </div>
              ))}
              {t.answer.fixes?.map((f) => {
                // As many as wait now, not as when Glen answered: once they're applied or dismissed the button goes.
                const account = p.accounts.find((a) => a.id === f.accountId);
                return account?.suggestions ? (
                  <button key={f.accountId} type="button" className="ask-review" onClick={() => (followed(), p.reviewSuggestions(account.id))}>
                    Review {suggestionWord(account.suggestions)} in {accountLabel(account).name}
                  </button>
                ) : null;
              })}
              {t.answer.changes && t.answer.changes.rows.length > 0 && (
                <ChangesPreview summary={t.answer.changes.summary} rows={t.answer.changes.rows} outcome={t.outcome} onOutcome={(o) => setPreviewOutcome(t, o)} />
              )}
              {t.cited.length > 0 && (
                <div className="ask-cited">
                  <div className="ask-label">Transactions cited</div>
                  {t.cited.map((c) => (
                    <button key={c.id} className="ask-chip" onClick={() => p.openTransaction(c)} title="Open its details">
                      {checkPayee(c.payee, c.bank_description) ?? c.payee ?? c.bank_description ?? "Transaction"} · {showDate(c.date)} · {money(c.amount)}
                    </button>
                  ))}
                </div>
              )}
              <details className="ask-looked">
                <summary>What Glen looked at</summary>
                <div className="sub">
                  {t.answer.tools.length ? `Tools that ran: ${t.answer.tools.map((x) => x.name).join(", ")}.` : "No tools ran; this answer didn't look anything up."}
                  <br />
                  {(() => {
                    const classes = [...new Set(t.answer.tools.flatMap((x) => x.dataClasses))];
                    return classes.length ? `Sent to ${t.answer.model}: ${classes.join(", ")}.` : `Only your question went to ${t.answer.model}.`;
                  })()}
                  <br />
                  Never sent: account numbers, bank links, your name.
                </div>
              </details>
              <div className="sub">
                Glen is using {t.answer.model} {where(t.answer.location)}.
              </div>
            </div>
          ) : (
            <div key={i} className="ask-problem" role="alert">
              {t.content}
              {(t.code === "ask_off" || t.code === "no_model" || t.code === "consent_required") && (
                <button onClick={() => (p.settings(), p.onClose())}>Open Settings → AI</button>
              )}
            </div>
          ),
        )}
        {busy && (
          <div className="ask-glen" role="status">
            <span className="ask-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>{" "}
            <span className="sub">{busy}</span>
          </div>
        )}
        <div ref={end} />
      </div>

      <form
        className="ask-foot"
        onSubmit={(e) => {
          e.preventDefault();
          ask(text);
        }}
      >
        <textarea
          ref={input}
          rows={1}
          value={text}
          placeholder={turns.length ? "Ask a follow-up…" : "Ask about your money…"}
          aria-label="Your question"
          disabled={!!busy || !!noModel}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              ask(text);
            }
          }}
        />
        {busy ? (
          <button type="button" onClick={cancelQuestion}>
            Cancel
          </button>
        ) : (
          <button className="primary" type="submit" disabled={!text.trim() || !!noModel}>
            Ask
          </button>
        )}
      </form>
    </aside>
  );
}
