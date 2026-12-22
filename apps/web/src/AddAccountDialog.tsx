import { useEffect, useRef, useState } from "react";
import { parseMoney } from "./api.ts";
import { sendUndoable } from "./undo.ts";
import { ACCOUNT_TYPE_LABELS } from "./AccountsNav.tsx";
import { BAD_DATE, localToday, parseDay, showDate } from "./dates.ts";
import { DateField } from "./DateField.tsx";

const TYPES = ["checking", "savings", "credit", "cash", "investment", "loan", "other"] as const;
/** Tracking only (net worth, not the budget) is the default for these. */
export const TRACKING_BY_DEFAULT = new Set(["investment", "loan"]);
const OWED = new Set(["credit", "loan"]);

/**
 * Add an account kept by hand: a name, a type, on budget or tracking only, and a starting balance (what you owe, for a
 * card or loan). Follows ImportDialog's modal. `onAdded` gets the new account's id.
 */
export function AddAccountDialog(p: { onClose: () => void; onAdded: (id: string, name: string, actionId?: string) => void }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>("checking");
  const [budgetChoice, setBudgetChoice] = useState<boolean | null>(null);
  const [balance, setBalance] = useState("");
  const [day, setDay] = useState(() => showDate(localToday()));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && p.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, p]);

  const owed = OWED.has(type);
  const onBudget = budgetChoice ?? !TRACKING_BY_DEFAULT.has(type);
  const cents = balance.trim() === "" ? 0 : parseMoney(balance);

  const submit = async () => {
    setError(null);
    if (!name.trim()) return setError("Give the account a name.");
    if (cents == null) return setError(owed ? "Enter the amount owed as a number like 1,250.00." : "Enter the balance as a number like 1,250.00.");
    if (owed && balance.trim().startsWith("-")) return setError("Enter the amount owed without a minus sign.");
    const date = parseDay(day);
    if (cents && !date) return setError(BAD_DATE);
    setBusy(true);
    try {
      const r = await sendUndoable({
        type: "createAccount",
        name: name.trim(),
        accountType: type,
        onBudget,
        ...(cents ? { startingBalance: owed ? -Math.abs(cents) : cents, startingDate: date } : {}),
      }, `Added ${name.trim()}`);
      p.onAdded(r.result.id, r.result.name, r.undoable ? r.actionId : undefined);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && p.onClose()}>
      <div className="modal add-account" role="dialog" aria-label="Add an account">
        <header>
          <div>
            <h1>Add an account</h1>
            <p className="sub">For an account you keep by hand. You can still import files or connect a bank to it later.</p>
          </div>
        </header>
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label htmlFor="aa-name">Name</label>
          <input id="aa-name" ref={nameRef} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Wallet cash" />
          <label htmlFor="aa-type">Type</label>
          <select id="aa-type" value={type} onChange={(e) => setType(e.target.value as (typeof TYPES)[number])}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {ACCOUNT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <span className="label">Counts toward</span>
          <div className="seg" role="radiogroup" aria-label="Budget">
            <button type="button" role="radio" aria-checked={onBudget} className={onBudget ? "on" : ""} onClick={() => setBudgetChoice(true)}>
              On budget
            </button>
            <button type="button" role="radio" aria-checked={!onBudget} className={!onBudget ? "on" : ""} onClick={() => setBudgetChoice(false)}>
              Tracking only (net worth)
            </button>
          </div>
          <label htmlFor="aa-balance">{owed ? "Amount owed" : "Starting balance"}</label>
          <input id="aa-balance" inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" />
          {cents !== 0 && cents != null && (
            <>
              <label htmlFor="aa-day">Balance at the end of</label>
              <DateField id="aa-day" value={day} onText={(v) => { setDay(v); setError(null); }} onBad={() => setError(BAD_DATE)} />
            </>
          )}
        </form>
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button onClick={p.onClose} disabled={busy}>
            Cancel
          </button>
          <button className="primary" onClick={submit} disabled={busy}>
            Add account
          </button>
        </footer>
      </div>
    </div>
  );
}
