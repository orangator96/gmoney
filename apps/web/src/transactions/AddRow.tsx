import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { parseMoney, shortCategoryLabel, type Account, type Category, type PayeeInfo, type Tx } from "../api.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import { api } from "../api.ts";
import { newActionId, recordAction, sendUndoable } from "../undo.ts";
import { makeNewCategory, newCategoryLabel, type NewCategory } from "../categoryPaths.ts";
import { BAD_DATE, showDate, localToday, parseDay } from "../dates.ts";
import { DateField } from "../DateField.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Kbd } from "../ui/kbd.tsx";
import { Modal } from "../ui/modal.tsx";
import { Icon } from "../Icons.tsx";
import { CONTROL, EMPTY, GUESS, SETTLED } from "./CategoryCell.tsx";
import { BankMark } from "./ClearedMark.tsx";
import { SourceMark } from "./SourceMark.tsx";

const NEW = "\u0000new";

/** A new row's typed amount: plain (or with a -) is money out, a leading + is money in. `cents` is null when unreadable. */
function typedAmount(text: string): { cents: number | null; moneyIn: boolean; signed: boolean } {
  const s = text.replace(/[$,\s]/g, "");
  const sign = /^[+\-−]/.exec(s)?.[0] ?? "";
  const rest = s.slice(sign.length);
  return { cents: /^[+\-−]/.test(rest) ? null : parseMoney(rest), moneyIn: sign === "+", signed: sign !== "" };
}
const LAST_ACCOUNT_KEY = "gmoney.add.account";

/** Which account a new row goes to: the page's account, else the last one used here, else the first on-budget one. */
function defaultAccount(accounts: Account[], account?: Account): string {
  if (account) return account.id;
  try {
    const last = localStorage.getItem(LAST_ACCOUNT_KEY);
    if (last && accounts.some((a) => a.id === last)) return last;
  } catch {
    /* private mode */
  }
  return (accounts.find((a) => a.on_budget !== 0) ?? accounts[0])?.id ?? "";
}

export interface AddFieldsInput {
  accounts: Account[];
  account?: Account;
  categories: Category[];
  payees: PayeeInfo[];
  /** A saved row, so the list can keep it in view. */
  onSaved: (t: Tx) => void;
  /** The row or form should close (cancel, or Save). */
  onClose: () => void;
}

/**
 * The fields of one new transaction, shared by the add row and the small-screen form: typed text for the date and
 * amount, a payee that suggests known ones, a category that follows the payee's default (Ready to Assign for money into a cash account) until picked by hand, and a
 * cleared marker. `save(false)` keeps the account and date for the next row (Enter); `save(true)` closes (Save).
 */
export function useAddFields(p: AddFieldsInput) {
  const [dateText, setDateText] = useState(() => showDate(localToday()));
  const [payee, setPayeeText] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [catTouched, setCatTouched] = useState(false);
  // A category made in the picker: created when the row is saved, as one action with it.
  const [newCat, setNewCat] = useState<NewCategory | null>(null);
  const [memo, setMemo] = useState("");
  const [accountId, setAccountId] = useState(() => defaultAccount(p.accounts, p.account));
  const [amountText, setAmountText] = useState("");
  const typed = typedAmount(amountText);
  const [cleared, setCleared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const payeeRef = useRef<HTMLInputElement>(null);
  const memoRef = useRef<HTMLInputElement>(null);

  const exact = useMemo(() => {
    const name = payee.trim().toLowerCase();
    return name ? p.payees.find((x) => x.name.toLowerCase() === name) : undefined;
  }, [payee, p.payees]);
  // Like on import: money into an on-budget checking, savings or cash account is Ready to Assign; otherwise the payee's default.
  const acct = p.accounts.find((a) => a.id === accountId);
  const income = typed.moneyIn && !!acct && acct.on_budget !== 0 && ["checking", "savings", "cash"].includes(acct.type);
  // A tracking account takes no category: no field, and none sent.
  const tracking = acct?.on_budget === 0;
  const readyToAssign = p.categories.find((c) => c.role === "ready_to_assign")?.id ?? null;
  const guess = catTouched ? null : income && readyToAssign ? readyToAssign : exact?.defaultCategoryId ?? null;
  const category = tracking || newCat ? null : catTouched ? categoryId : guess;
  const fromPayee = !tracking && !catTouched && !!guess;
  const categoryName = (id: string | null) => {
    if (id === NEW) return newCat ? `${newCategoryLabel(newCat)} (new)` : null;
    const c = p.categories.find((x) => x.id === id);
    return c ? shortCategoryLabel(c) : null;
  };

  const setPayee = (v: string) => {
    setPayeeText(v);
    setError(null);
  };
  const pickCategory = (id: string | null, create?: NewCategory) => {
    setNewCat(create ?? null);
    setCategoryId(id);
    setCatTouched(true);
  };

  const save = async (close: boolean) => {
    if (busy) return;
    const name = payee.trim();
    if (!name) return setError("Enter a payee.");
    if (name.length > 100) return setError("Keep payee names to 100 characters.");
    const date = parseDay(dateText);
    if (!date) return setError(BAD_DATE);
    setDateText(showDate(date));
    const { cents, moneyIn } = typed;
    if (!cents) return setError("Enter an amount like 24.00, or +24.00 for money in.");
    if (!accountId) return setError("Pick an account.");
    setBusy(true);
    setError(null);
    try {
      const add = (categoryId: string | null) => ({
        type: "addTransaction",
        accountId,
        date,
        amount: moneyIn ? cents : -cents,
        payee: name,
        categoryId,
        ...(memo.trim() ? { memo: memo.trim() } : {}),
        cleared: cleared ? "cleared" : "uncleared",
      });
      let r;
      if (newCat && !tracking) {
        // The new category and the row that uses it are one action, so one undo takes both back.
        const actionId = newActionId();
        const madeId = await makeNewCategory(newCat, async (cmd) => (await api.command(cmd, actionId)).result.id);
        // From here the category exists: keep it picked and on the undo stack even if the row fails to save.
        setCategoryId(madeId);
        setNewCat(null);
        try {
          r = await api.command(add(madeId), actionId);
        } finally {
          recordAction({ actionId, label: `Added ${name}` });
        }
      } else r = await sendUndoable(add(category), `Added ${name}`);
      try {
        localStorage.setItem(LAST_ACCOUNT_KEY, accountId);
      } catch {
        /* private mode */
      }
      p.onSaved(r.result as Tx);
      if (close) return p.onClose();
      // A fresh blank row that keeps the account and date.
      setPayeeText("");
      setCategoryId(null);
      setNewCat(null);
      setCatTouched(false);
      setMemo("");
      setAmountText("");
      setCleared(false);
      window.setTimeout(() => payeeRef.current?.focus(), 0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return {
    dateText, setDateText: (v: string) => { setDateText(v); setError(null); },
    badDate: () => setError(BAD_DATE),
    payee, setPayee,
    memo, setMemo,
    accountId, setAccountId,
    moneyIn: typed.moneyIn, signed: typed.signed,
    amountText, setAmountText: (v: string) => { setAmountText(v); setError(null); },
    cleared, setCleared,
    tracking, category, newCat, fromPayee, categoryName, pickCategory,
    error, busy, save,
    payeeRef, memoRef,
    accounts: p.accounts, categories: p.categories, payees: p.payees,
  };
}
type Fields = ReturnType<typeof useAddFields>;

/** The payee box with its suggestions: known payees (with the category they had last time) and "New payee". */
function PayeeBox({ f, listId }: { f: Fields; listId: string }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const text = f.payee.trim();
  const matches = useMemo(() => {
    const t = text.toLowerCase();
    if (!t) return [];
    return f.payees
      .filter((x) => x.name.toLowerCase().includes(t))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(t)) - Number(a.name.toLowerCase().startsWith(t)) || b.n - a.n)
      .slice(0, 6);
  }, [text, f.payees]);
  const isNew = !!text && !matches.some((m) => m.name.toLowerCase() === text.toLowerCase());
  const count = matches.length + (isNew ? 1 : 0);
  const shown = open && count > 0;
  useEffect(() => setHi(-1), [f.payee]);
  const choose = (i: number) => {
    if (i < matches.length) f.setPayee(matches[i].name);
    setOpen(false);
  };
  return (
    <div className="payee-box">
      <input
        ref={f.payeeRef}
        aria-label="Payee"
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        value={f.payee}
        placeholder="Payee"
        maxLength={100}
        onChange={(e) => {
          f.setPayee(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && shown) {
            // The suggestions close first; the next Escape closes the row.
            setOpen(false);
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (e.key === "ArrowDown" && count) setHi((hi + 1) % count);
          else if (e.key === "ArrowUp" && count) setHi((hi - 1 + count) % count);
          else if (e.key === "Enter" && shown && hi >= 0) {
            choose(hi);
            f.memoRef.current?.focus();
          } else if (e.key === "Tab" && !e.shiftKey && shown && hi >= 0) choose(hi);
          else return;
          if (e.key === "Enter" || e.key.startsWith("Arrow")) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      />
      {shown && (
        <div className="payee-list" role="listbox" id={listId} aria-label="Payees">
          {matches.map((m, i) => (
            <div
              key={m.id}
              role="option"
              aria-selected={i === hi}
              className={i === hi ? "hi" : ""}
              onMouseEnter={() => setHi(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(i);
              }}
            >
              {m.name}
              {m.defaultCategoryId && f.categoryName(m.defaultCategoryId) && <span className="muted"> · {f.categoryName(m.defaultCategoryId)!.split(" › ").pop()} last time</span>}
            </div>
          ))}
          {isNew && (
            <div
              role="option"
              aria-selected={hi === matches.length}
              className={hi === matches.length ? "hi" : ""}
              onMouseEnter={() => setHi(matches.length)}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(matches.length);
              }}
            >
              New payee “{text}”
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The category button (click or C opens the picker), marked as a guess when it came from the payee. */
function CategoryBox({ f }: { f: Fields }) {
  const [picking, setPicking] = useState(false);
  const name = f.newCat ? f.categoryName(NEW) : f.categoryName(f.category);
  if (f.tracking) return null;
  return (
    <div className="add-cat">
      <div className="cat-wrap">
        <button
          type="button"
          data-picker-toggle
          data-add-category
          className={cn(CONTROL, "tw:h-8 tw:bg-card", f.fromPayee ? GUESS : name ? cn("tw:border-input", SETTLED) : EMPTY)}
          aria-label="Category"
          title={f.category ? `${f.categories.find((c) => c.id === f.category)?.path.join(" › ") ?? ""}. Choose a category (C)` : "Choose a category (C)"}
          onClick={() => setPicking(!picking)}
          onKeyDown={(e) => {
            if (e.key.toLowerCase() === "c" && !e.metaKey && !e.ctrlKey && !e.altKey) {
              e.preventDefault();
              setPicking(true);
            }
          }}
        >
          {f.fromPayee && <SourceMark source="history" label="From the payee" />}
          <span className="tw:truncate">{name ?? "Uncategorized"}</span>
        </button>
        {picking && (
          <CategoryPicker
            categories={f.categories}
            current={f.newCat ? f.newCat.parentId : f.category}
            onPick={(id, _opts, create) => {
              f.pickCategory(id, create);
              setPicking(false);
              window.setTimeout(() => f.memoRef.current?.focus(), 0);
            }}
            onClose={() => setPicking(false)}
            onSkip={() => {
              setPicking(false);
              window.setTimeout(() => f.memoRef.current?.focus(), 0);
            }}
          />
        )}
      </div>
    </div>
  );
}

function MemoBox({ f }: { f: Fields }) {
  return <input ref={f.memoRef} aria-label="Memo" placeholder="Memo" maxLength={500} value={f.memo} onChange={(e) => f.setMemo(e.target.value)} />;
}

/**
 * The amount, with which way the money goes shown as it's typed. The sign before the number is also a button that flips
 * it, since a phone's number pad has no + key.
 */
function AmountBox({ f }: { f: Fields }) {
  const way = f.moneyIn ? "in" : "out";
  const flip = () => {
    const bare = f.amountText.replace(/[+\-−]/g, "");
    f.setAmountText(f.moneyIn ? bare : `+${bare}`);
  };
  const label = f.moneyIn ? "Money in: switch to money out" : "Money out: switch to money in";
  return (
    <div className="add-amount">
      {/* A sign that was typed is already there to read; the button stays, out of sight, so nothing shifts. */}
      <button type="button" tabIndex={-1} className={cn("sign", way, f.signed && "typed")} aria-label={label} title={`${label} (or type +)`} onMouseDown={(e) => e.preventDefault()} onClick={flip}>
        {f.moneyIn ? "+" : "−"}
      </button>
      <input className={way} aria-label="Amount" title="Money out. Start with + for money in" inputMode="decimal" placeholder="0.00" value={f.amountText} onChange={(e) => f.setAmountText(e.target.value)} />
    </div>
  );
}

function ClearedToggle({ f, labeled }: { f: Fields; labeled?: boolean }) {
  const title = f.cleared ? "Cleared: click to mark uncleared" : "Uncleared: click to mark cleared";
  return (
    <button type="button" className="cleared-btn" aria-pressed={f.cleared} aria-label={title} title={title} onClick={() => f.setCleared(!f.cleared)}>
      <BankMark state={f.cleared ? "cleared" : "uncleared"} labeled={labeled} />
    </button>
  );
}

/** Enter saves and adds another, Escape closes the suggestions or picker first, then the row. Not inside the picker. */
function rowKeys(f: Fields, onClose: () => void) {
  return (e: ReactKeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest(".picker")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Enter" && target.closest("input, select")) {
      e.preventDefault();
      f.save(false);
    }
  };
}

/**
 * Tab goes through the add row as it reads: along the first line, with Memo straight after the category although it sits
 * on the second, then the buttons. Past either end the browser carries on.
 */
function tabThrough(e: ReactKeyboardEvent, lines: HTMLElement[], memo: HTMLInputElement | null) {
  if (e.key !== "Tab" || (e.target as HTMLElement).closest(".picker")) return;
  const [first, second] = lines.map((line) => [...line.querySelectorAll<HTMLElement>("input, select, button")].filter((el) => el.getAttribute("tabindex") !== "-1" && !el.hasAttribute("disabled") && !el.closest(".picker")));
  const buttons = second.filter((el) => el !== memo);
  const category = first.findIndex((el) => el.hasAttribute("data-add-category"));
  const at = category >= 0 ? category : first.findIndex((el) => el.getAttribute("aria-label") === "Payee");
  const order = [...first.slice(0, at + 1), ...(memo ? [memo] : []), ...first.slice(at + 1), ...buttons];
  const next = order[order.indexOf(e.target as HTMLElement) + (e.shiftKey ? -1 : 1)];
  if (!order.includes(e.target as HTMLElement) || !next) return;
  e.preventDefault();
  next.focus();
}

/** The add row: a pinned, blank row at the top of the table, with Memo on a second line (docs/mockups/TransactionsNewAdd). */
export function AddRow(p: AddFieldsInput & { cols: number; showAccount: boolean; focusTick: number }) {
  const f = useAddFields(p);
  const rowRef = useRef<HTMLTableRowElement>(null);
  const footRef = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    f.payeeRef.current?.focus();
  }, [p.focusTick]); // eslint-disable-line react-hooks/exhaustive-deps
  // Braces matter: Chrome 150 returns a Promise from scrollIntoView, and React would call it as the clean-up.
  useEffect(() => {
    rowRef.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const keys = rowKeys(f, p.onClose);
  const onKey = (e: ReactKeyboardEvent) => {
    tabThrough(e, [rowRef.current!, footRef.current!], f.memoRef.current);
    keys(e);
  };
  // Memo sits under payee and category. With no Account column the buttons need the category's room too.
  const memoSpan = p.showAccount ? 2 : 1;
  return (
    <>
      <tr ref={rowRef} className="add-row" onKeyDown={onKey}>
        <td className="pick-col" />
        <td className="status">
          <span className="sr-only">New, entered by hand</span>
        </td>
        <td className="d">
          <DateField aria-label="Date" value={f.dateText} onText={f.setDateText} onBad={f.badDate} />
        </td>
        <td className="payee">
          <PayeeBox f={f} listId="add-payees" />
        </td>
        <td className="cat-cell">
          <CategoryBox f={f} />
        </td>
        {p.showAccount && (
          <td className="acct">
            <select aria-label="Account" value={f.accountId} onChange={(e) => f.setAccountId(e.target.value)}>
              {p.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </td>
        )}
        <td className="r">
          <AmountBox f={f} />
        </td>
        <td className="clr">
          <ClearedToggle f={f} />
        </td>
        <td className="info-col" />
      </tr>
      <tr ref={footRef} className="add-foot" onKeyDown={onKey}>
        <td colSpan={3} />
        <td colSpan={memoSpan}>
          <MemoBox f={f} />
        </td>
        <td colSpan={p.cols - 3 - memoSpan}>
          <div className="tw:flex tw:flex-wrap tw:items-center tw:justify-end tw:gap-2">
            {f.error && (
              <span className="error-text" role="alert">
                {f.error}
              </span>
            )}
            <Button variant="ghost" size="control" aria-label="Cancel" onClick={p.onClose}>
              Cancel
              <Kbd aria-hidden="true">Esc</Kbd>
            </Button>
            <Button variant="outline" size="control" aria-label="Save, add another" disabled={f.busy} onClick={() => f.save(false)}>
              Save, add another
              <Kbd aria-hidden="true">↵</Kbd>
            </Button>
            <Button variant="primary" size="control" disabled={f.busy} onClick={() => f.save(true)}>
              Save
            </Button>
          </div>
        </td>
      </tr>
    </>
  );
}

/** Where the row has no room: the same fields, stacked in a form. On a phone it fills the screen. */
export function AddForm(p: AddFieldsInput & { showAccount: boolean; full: boolean }) {
  const f = useAddFields(p);
  useEffect(() => {
    f.payeeRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal label="Add transaction" className={p.full ? "phone-full" : undefined} onClose={p.onClose} onKeyDown={rowKeys(f, p.onClose)}>
      <div className="modal add-form">
        <header>
          <Button variant="icon" size="icon" className="tw:size-11" aria-label="Cancel" title="Cancel (Esc)" onClick={p.onClose}>
            <Icon name="close" size={20} />
          </Button>
          <h1>Add transaction</h1>
        </header>
        <div className="stack">
          <div className="field">
            <span className="label">Amount</span>
            <AmountBox f={f} />
          </div>
          <label>
            Payee
            <PayeeBox f={f} listId="add-form-payees" />
          </label>
          {!f.tracking && (
            <div className="field">
              <span className="label">Category</span>
              <CategoryBox f={f} />
            </div>
          )}
          <label>
            Date
            <DateField aria-label="Date" value={f.dateText} onText={f.setDateText} onBad={f.badDate} />
          </label>
          {p.showAccount && (
            <label>
              Account
              <select aria-label="Account" value={f.accountId} onChange={(e) => f.setAccountId(e.target.value)}>
                {p.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Memo
            <MemoBox f={f} />
          </label>
          <div className="field inline">
            <span className="label">Bank</span>
            <ClearedToggle f={f} labeled />
          </div>
          {f.error && (
            <p className="error-text" role="alert">
              {f.error}
            </p>
          )}
        </div>
        <footer>
          <Button variant="outline" size="control" className="tw:h-11 tw:flex-1" disabled={f.busy} onClick={() => f.save(false)}>
            Save, add another
          </Button>
          <Button variant="primary" size="control" className="tw:h-11 tw:flex-1" disabled={f.busy} onClick={() => f.save(true)}>
            Save
          </Button>
        </footer>
      </div>
    </Modal>
  );
}
