import { TRACKING_BY_DEFAULT } from "./AddAccountDialog.tsx";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, money, parseMoney, type Account, type AccountDetail } from "./api.ts";
import { sendUndoable } from "./undo.ts";
import { ACCOUNT_TYPE_LABELS } from "./AccountsNav.tsx";
import { BAD_DATE, localToday, parseDay, relativeDay, showDate } from "./dates.ts";
import { DateField } from "./DateField.tsx";

const TYPES = ["checking", "savings", "credit", "cash", "investment", "loan", "other"] as const;

/** The kinds of each type, as the server accepts them (ACCOUNT_SUBTYPES in packages/core/src/commands.ts). */
export const SUBTYPES: Record<string, [string, string][]> = {
  checking: [],
  savings: [["savings", "Savings"], ["money_market", "Money market"], ["cd", "Certificate of deposit (CD)"], ["hsa_cash", "HSA (cash)"]],
  credit: [["credit_card", "Credit card"], ["line_of_credit", "Line of credit"]],
  cash: [],
  investment: [
    ["brokerage", "Brokerage (taxable)"],
    ["401k", "401(k)"],
    ["roth_401k", "Roth 401(k)"],
    ["403b", "403(b)"],
    ["457b", "457(b)"],
    ["traditional_ira", "Traditional IRA"],
    ["roth_ira", "Roth IRA"],
    ["sep_ira", "SEP IRA"],
    ["simple_ira", "SIMPLE IRA"],
    ["hsa", "HSA (invested)"],
    ["529", "529 education savings"],
    ["ugma_utma", "UGMA/UTMA custodial (taxable)"],
    ["custodial_ira", "Custodial IRA (for a minor)"],
    ["trump_account", "Trump Account (child's IRA)"],
    ["daf", "Donor-advised fund"],
    ["pension", "Pension"],
    ["other", "Other"],
  ],
  loan: [["mortgage", "Mortgage"], ["heloc", "Home equity line (HELOC)"], ["auto", "Auto loan"], ["student", "Student loan"], ["personal", "Personal loan"], ["other", "Other"]],
  other: [["property", "Property"], ["vehicle", "Vehicle"], ["other_asset", "Other asset"], ["other_liability", "Other liability"]],
};

/** Which terms make sense for a type. Deposit accounts earn (APY); cards and loans charge (APR). */
const HAS_RATE = new Set(["checking", "savings", "credit", "investment", "loan", "other"]);
const CHARGES = new Set(["credit", "loan"]);

/** 24990 (thousandths of a percent) as "24.99". */
const rateText = (r: number | null | undefined) => (r == null ? "" : String(r / 1000));
const centsText = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2));

type Form = {
  name: string;
  type: string;
  subtype: string;
  institution: string;
  last4: string;
  onBudget: boolean;
  openedOn: string;
  creditLimit: string;
  interestRate: string;
  paymentDueDay: string;
  notes: string;
};

const formOf = (a: Account): Form => ({
  name: a.name,
  type: a.type in ACCOUNT_TYPE_LABELS ? a.type : "other",
  subtype: a.subtype ?? "",
  institution: a.institution ?? "",
  last4: a.last4 ?? "",
  onBudget: a.on_budget !== 0,
  openedOn: a.opened_on ? showDate(a.opened_on) : "",
  creditLimit: centsText(a.credit_limit),
  interestRate: rateText(a.interest_rate),
  paymentDueDay: a.payment_due_day == null ? "" : String(a.payment_due_day),
  notes: a.notes ?? "",
});

/** A typed day that may be left empty and can't be later than today: YYYY-MM-DD, "" for empty, or what's wrong. */
function typedPastDay(text: string): string | { error: string } {
  if (!text.trim()) return "";
  const day = parseDay(text);
  if (!day) return { error: BAD_DATE };
  return day > localToday() ? { error: "That date is in the future." } : day;
}

/**
 * An account's details: what it is (name, type and kind, bank, last four digits, on budget or tracking only), its
 * terms (credit limit, interest rate, payment due day), when it opened, notes, and how it's kept up to date. Saves
 * the changed fields as one updateAccount, so one Undo puts them all back. Closing hides it from the sidebar;
 * Settings → Closed accounts reopens it. Deleting removes it and all its transactions (deleteAccount), after the
 * user types its name; Undo right after brings it all back.
 */
export function AccountDetailsDialog(p: {
  accountId: string;
  onClose: () => void;
  onSaved: (text: string, actionId?: string) => void;
  onDeleted: (text: string, actionId?: string) => void;
}) {
  const [detail, setDetail] = useState<AccountDetail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  // Until the user picks one, the budget choice follows the type.
  const [budgetPicked, setBudgetPicked] = useState(false);
  // The closing day as typed, or null while the account isn't being closed.
  const [closing, setClosing] = useState<string | null>(null);
  /** The name typed to confirm a delete; null while not deleting. */
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    const d = await api.accountDetail(p.accountId);
    setDetail(d);
    setForm(formOf(d.account));
    setBudgetPicked(false);
  };
  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.accountId]);
  useEffect(() => {
    if (form && document.activeElement === document.body) nameRef.current?.focus();
  }, [form != null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && p.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, p]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const setType = (type: string) => {
    const a = detail!.account;
    const byType = type === formOf(a).type ? a.on_budget !== 0 : !TRACKING_BY_DEFAULT.has(type);
    setForm((f) => (f ? { ...f, type, onBudget: budgetPicked ? f.onBudget : byType } : f));
  };
  const pickBudget = (onBudget: boolean) => {
    setBudgetPicked(true);
    set("onBudget", onBudget);
  };

  /** The fields that differ from what's stored, as the command wants them; a string when one can't be read. */
  const changes = (f: Form, a: Account): Record<string, unknown> | string => {
    const c: Record<string, unknown> = {};
    const was = formOf(a);
    if (!f.name.trim()) return "Give the account a name.";
    if (f.name.trim() !== a.name) c.name = f.name.trim();
    if (f.type !== was.type) c.accountType = f.type;
    const subtypeOk = SUBTYPES[f.type].some(([v]) => v === f.subtype);
    const subtype = subtypeOk ? f.subtype : "";
    if (subtype !== (a.subtype ?? "")) c.subtype = subtype || null;
    if (f.institution.trim() !== was.institution) c.institution = f.institution.trim() || null;
    const digits = f.last4.replace(/\D/g, "");
    if (digits && digits.length < 4) return "Enter the last four digits of the account number.";
    if (digits.slice(-4) !== was.last4) c.last4 = digits ? digits.slice(-4) : null;
    if (f.onBudget !== was.onBudget) c.onBudget = f.onBudget;
    if (f.openedOn.trim() !== was.openedOn) {
      const opened = typedPastDay(f.openedOn);
      if (typeof opened === "object") return opened.error;
      c.openedOn = opened || null;
    }
    if (f.creditLimit.trim() !== was.creditLimit) {
      if (!f.creditLimit.trim()) c.creditLimit = null;
      else {
        const cents = parseMoney(f.creditLimit);
        if (cents == null || cents < 0) return "Enter the credit limit as a number like 5,000.00.";
        if (cents !== a.credit_limit) c.creditLimit = cents;
      }
    }
    if (f.interestRate.trim() !== was.interestRate) {
      const t = f.interestRate.replace(/[%\s]/g, "");
      if (!t) c.interestRate = null;
      else {
        if (!/^\d+(\.\d{1,3})?$/.test(t) || Number(t) > 100) return "Enter the interest rate as a percentage like 24.99.";
        const r = Math.round(Number(t) * 1000);
        if (r !== a.interest_rate) c.interestRate = r;
      }
    }
    if (f.paymentDueDay !== was.paymentDueDay) c.paymentDueDay = f.paymentDueDay ? Number(f.paymentDueDay) : null;
    if (f.notes.trim() !== was.notes.trim()) c.notes = f.notes.trim() || null;
    return c;
  };

  const send = async (patch: Record<string, unknown>, done: string) => {
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      const r = await sendUndoable({ type: "updateAccount", id: detail.account.id, version: detail.account.version, ...patch }, done);
      p.onSaved(done, r.undoable ? r.actionId : undefined);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setError("This account changed since you opened it (maybe a sync or another device). Showing the latest; make your change again.");
        await load().catch(() => {});
      } else setError((e as Error).message);
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!detail || deleting == null) return;
    const name = detail.account.name;
    setError(null);
    setBusy(true);
    try {
      const r = await sendUndoable({ type: "deleteAccount", id: detail.account.id, version: detail.account.version, confirm: deleting }, `Deleted ${name}`);
      p.onDeleted(`Deleted ${name}`, r.undoable ? r.actionId : undefined);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setError("This account changed since you opened it (maybe a sync or another device). Showing the latest; check it before deleting.");
        await load().catch(() => {});
      } else setError((e as Error).message);
      setBusy(false);
    }
  };

  const save = () => {
    if (!detail || !form) return;
    const c = changes(form, detail.account);
    if (typeof c === "string") return setError(c);
    if (!Object.keys(c).length) return p.onClose();
    send(c, `Saved ${form.name.trim()}`);
  };

  if (!detail || !form) {
    return (
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
        <div className="modal account-details" role="dialog" aria-label="Account details">
          <p className={error ? "error-text" : "sub"}>{error ?? "Loading…"}</p>
        </div>
      </div>
    );
  }

  const a = detail.account;
  const kinds = SUBTYPES[form.type] ?? [];
  const charges = CHARGES.has(form.type);
  const synced = detail.connections.length > 0;
  const confirmed = deleting != null && sameName(deleting, a.name);
  const count = detail.transactions === 1 ? "its 1 transaction" : detail.transactions ? `all ${detail.transactions.toLocaleString()} of its transactions` : null;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && p.onClose()}>
      <div className="modal account-details" role="dialog" aria-label={`${a.name} details`}>
        <header>
          <h1>{a.name}</h1>
          <p className="sub">
            {money(detail.balance)} · {detail.transactions === 1 ? "1 transaction" : `${detail.transactions.toLocaleString()} transactions`}
            {detail.firstDate ? ` since ${showDate(detail.firstDate)}` : ""}
          </p>
        </header>
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label htmlFor="ad-name">Name</label>
          <input id="ad-name" ref={nameRef} value={form.name} maxLength={80} onChange={(e) => set("name", e.target.value)} />
          <label htmlFor="ad-type">Type</label>
          <div className="pair">
            <select id="ad-type" value={form.type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {ACCOUNT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
            {kinds.length > 0 && (
              <select aria-label="Kind" value={kinds.some(([v]) => v === form.subtype) ? form.subtype : ""} onChange={(e) => set("subtype", e.target.value)}>
                <option value="">Kind…</option>
                {kinds.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            )}
          </div>
          <label htmlFor="ad-bank">Bank</label>
          <input id="ad-bank" value={form.institution} maxLength={80} onChange={(e) => set("institution", e.target.value)} placeholder="Who holds the account" />
          <label htmlFor="ad-last4">Last four digits</label>
          <input id="ad-last4" className="short" inputMode="numeric" value={form.last4} maxLength={4} onChange={(e) => set("last4", e.target.value.replace(/\D/g, ""))} placeholder="1234" />
          <span className="label">Counts toward</span>
          <div className="seg" role="radiogroup" aria-label="Budget">
            <button type="button" role="radio" aria-checked={form.onBudget} className={form.onBudget ? "on" : ""} onClick={() => pickBudget(true)}>
              On budget
            </button>
            <button type="button" role="radio" aria-checked={!form.onBudget} className={!form.onBudget ? "on" : ""} onClick={() => pickBudget(false)}>
              Tracking only (net worth)
            </button>
          </div>
          <label htmlFor="ad-opened">Opened</label>
          <DateField id="ad-opened" className="short" value={form.openedOn} max={localToday()} onText={(v) => { set("openedOn", v); setError(null); }} onBad={() => setError(BAD_DATE)} />

          {(form.type === "credit" || HAS_RATE.has(form.type)) && <h2 className="section">Terms</h2>}
          {form.type === "credit" && (
            <>
              <label htmlFor="ad-limit">Credit limit</label>
              <input id="ad-limit" className="short" inputMode="decimal" value={form.creditLimit} onChange={(e) => set("creditLimit", e.target.value)} placeholder="0.00" />
            </>
          )}
          {HAS_RATE.has(form.type) && (
            <>
              <label htmlFor="ad-rate">{charges ? "Interest rate (APR)" : "Interest rate (APY)"}</label>
              <span className="with-unit">
                <input id="ad-rate" className="short" inputMode="decimal" value={form.interestRate} onChange={(e) => set("interestRate", e.target.value)} placeholder="0.00" />
                <span className="sub">%</span>
              </span>
            </>
          )}
          {charges && (
            <>
              <label htmlFor="ad-due">Payment due</label>
              <select id="ad-due" className="short" value={form.paymentDueDay} onChange={(e) => set("paymentDueDay", e.target.value)}>
                <option value="">Not set</option>
                {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((d) => (
                  <option key={d} value={d}>
                    {ordinal(Number(d))} of the month
                  </option>
                ))}
              </select>
            </>
          )}

          <label htmlFor="ad-notes" className="top">
            Notes
          </label>
          <textarea id="ad-notes" rows={3} maxLength={2000} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Autopay, who to call, anything worth remembering" />
        </form>

        <section className="kept">
          <h2 className="section">Kept up to date by</h2>
          {detail.connections.map((c) => (
            <p key={c.id}>
              <b>{c.name}</b>
              {c.external_name && c.external_name !== a.name ? <span className="sub"> · the bank calls it {c.external_name}</span> : null}
              <br />
              <span className={c.last_error ? "error-text" : "sub"}>
                {c.last_error ? `Last sync failed: ${c.last_error}` : c.last_sync_at ? `Last synced ${relativeDay(c.last_sync_at)}` : "Not synced yet"}
              </span>
            </p>
          ))}
          {detail.files.map((f) => (
            <p key={f.id}>
              <b>{f.format.toUpperCase()} files</b>
              {f.institution ? <span className="sub"> from {f.institution}</span> : null}
              <br />
              <span className="sub">{f.last_import_at ? `Last imported ${relativeDay(f.last_import_at)}${f.last_through ? `, through ${showDate(f.last_through)}` : ""}` : "Not imported yet"}</span>
            </p>
          ))}
          {!synced && !detail.files.length && <p className="sub">You, by hand. You can still import files or connect a bank to it later.</p>}
        </section>

        {closing != null && (
          <div className="closing" role="group" aria-label="Close this account">
            <p>
              Closing hides {a.name} from the sidebar and keeps all its history. You can reopen it from Settings.
              {detail.balance !== 0 && <b> Its balance is still {money(detail.balance)}.</b>}
              {synced && " If the bank still reports it, new transactions keep arriving."}
            </p>
            <label>
              Closed on <DateField aria-label="Closed on" value={closing} min={parseDay(form.openedOn) ?? undefined} max={localToday()} onText={(v) => { setClosing(v); setError(null); }} onBad={() => setError(BAD_DATE)} />
            </label>
          </div>
        )}

        {deleting != null && (
          <div className="closing deleting" role="group" aria-label="Delete this account">
            <p>
              <b>This deletes {a.name}{count ? <> and {count}</> : null} from gmoney.</b> Budgets and reports will no longer count them,
              and a transfer to another account goes back to waiting for a match. Undo in the top bar brings it all back right after;
              otherwise it's gone. {!a.closed && "To keep the history, close the account instead."}
            </p>
            {synced && (
              <p>
                <b>Still linked to {detail.connections.map((c) => c.name).join(" and ")}.</b> If the bank keeps sharing it, the next sync adds it
                back as a new account with its recent transactions. Stop sharing it in SimpleFIN Bridge first.
              </p>
            )}
            <label>
              <span>
                Type <b>{a.name}</b> to confirm
              </span>
              <input
                autoFocus
                value={deleting}
                onChange={(e) => setDeleting(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && confirmed && !busy && remove()}
                aria-label={`Type ${a.name} to confirm`}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
        )}

        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <footer>
          {deleting != null ? (
            <button className="danger" onClick={remove} disabled={busy || !confirmed}>
              Delete {a.name}
            </button>
          ) : closing == null ? (
            <>
              {!a.closed && (
                <button className="link danger" onClick={() => setClosing(showDate(localToday()))} disabled={busy}>
                  Close account…
                </button>
              )}
              <button className="link danger" onClick={() => setDeleting("")} disabled={busy}>
                Delete account…
              </button>
            </>
          ) : (
            <button
              className="danger"
              onClick={() => {
                // Edits made before choosing Close are saved with it, not dropped.
                const c = changes(form, a);
                if (typeof c === "string") return setError(c);
                const closedOn = typedPastDay(closing);
                if (typeof closedOn === "object") return setError(closedOn.error);
                send({ ...c, closed: true, closedOn: closedOn || null }, `Closed ${a.name}`);
              }}
              disabled={busy}
            >
              Close {a.name}
            </button>
          )}
          <span className="grow" />
          <button onClick={deleting != null ? () => setDeleting(null) : closing == null ? p.onClose : () => setClosing(null)} disabled={busy}>
            Cancel
          </button>
          {closing == null && deleting == null && (
            <button className="primary" onClick={save} disabled={busy}>
              Save
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

/** The server's rule for the typed confirmation: case and spacing don't matter. */
const sameName = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

function ordinal(n: number) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}
