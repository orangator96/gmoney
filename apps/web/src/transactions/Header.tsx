import type { RefObject } from "react";
import { useCanEdit } from "../access.ts";
import { money, num, type Account, type TxList } from "../api.ts";
import { showDate } from "../dates.ts";
import { SUBTYPES } from "../AccountDetailsDialog.tsx";

const TABS: { key: TxList; label: string }[] = [
  { key: "review", label: "To review" },
  { key: "all", label: "All" },
  { key: "uncategorized", label: "Uncategorized" },
  { key: "transfers", label: "Transfers" },
];

/** The screen's title, an account's page's balance line, and the search box. */
export function Header(p: {
  account?: Account;
  onAccountDetails?: (id: string) => void;
  searchBox: RefObject<HTMLInputElement | null>;
  text: string;
  setText: (text: string) => void;
  onSearch: (text: string) => void;
  total: number;
  /** A search or a column filter is on. */
  matching: boolean;
}) {
  const canEdit = useCanEdit();
  return (
    <header className="page">
      <div>
        <div className="page-title">
          <h1>{p.account?.name ?? "Transactions"}</h1>
          {canEdit && p.account && p.onAccountDetails && (
            <button className="link" onClick={() => p.onAccountDetails!(p.account!.id)} title="Bank, kind, last four digits, terms, notes; close the account">
              Account details
            </button>
          )}
        </div>
        {p.account && (
          <p className="sub">
            {accountIdentity(p.account)}
            {money(p.account.balance)} including pending · bank reports {p.account.bank_balance == null ? "no balance" : money(p.account.bank_balance)}
            {p.account.bank_balance_date ? ` as of ${showDate(p.account.bank_balance_date)}` : ""}
          </p>
        )}
      </div>
      <div className="search-wrap">
        <label className="search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            ref={p.searchBox}
            aria-label="Search transactions"
            placeholder="Search payee, amount, memo"
            value={p.text}
            onChange={(e) => p.setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                p.setText("");
                p.onSearch("");
                e.currentTarget.blur();
                e.stopPropagation();
              }
            }}
          />
        </label>
        <span className="match-total" aria-live="polite">
          {num(p.total)} {p.matching ? "matching" : p.total === 1 ? "transaction" : "transactions"}
        </span>
      </div>
    </header>
  );
}

/** The tabs, the review shortcuts, row height, and the add button with the keys. */
export function TabsRow(p: {
  tab: TxList;
  onTab: (t: TxList) => void;
  counts: { review: number; uncategorized: number } | null;
  checkedCount: number;
  /** Loaded rows asking "Same as …?". */
  duplicateRows: number;
  onSelectDuplicates: () => void;
  approvable: number;
  onApproveAll: () => void;
  busy: boolean;
  compact: boolean;
  onDensity: (compact: boolean) => void;
  onAdd: () => void;
  /** A tracking account's own list, where nothing is ever uncategorized. */
  tracking: boolean;
}) {
  const canEdit = useCanEdit();
  return (
    <div className="tabs-row">
      <div className="tabs" role="tablist" aria-label="Which transactions">
        {TABS.filter((tab) => !(p.tracking && tab.key === "uncategorized")).map((tab) => {
          const n = tab.key === "review" ? p.counts?.review : tab.key === "uncategorized" ? p.counts?.uncategorized : undefined;
          return (
            <button
              key={tab.key}
              role="tab"
              aria-selected={p.tab === tab.key}
              onClick={() => p.onTab(tab.key)}
            >
              {tab.label}
              {n ? <span className="n"> · {n}</span> : null}
            </button>
          );
        })}
      </div>
      {canEdit && p.tab === "review" && p.checkedCount === 0 && (p.duplicateRows > 1 || p.approvable > 0) && (
        <span className="approve-all review-actions">
          {p.duplicateRows > 1 && (
            <button className="small" disabled={p.busy} onClick={p.onSelectDuplicates} title="Check every row asking “Same as …?”; uncheck any that aren't, then Merge">
              Select duplicates · {num(p.duplicateRows)}
            </button>
          )}
          {p.approvable > 0 && (
            <button className="small" disabled={p.busy} onClick={p.onApproveAll} title="Approve every row that needs no decision first">
              Approve all · {num(p.approvable)}
            </button>
          )}
        </span>
      )}
      <div className="density" role="group" aria-label="Row height">
        <button className="small" aria-pressed={!p.compact} onClick={() => p.onDensity(false)} title="Bank description and notes under each row">
          Comfortable
        </button>
        <button className="small" aria-pressed={p.compact} onClick={() => p.onDensity(true)} title="One line per row; the bank description shows on hover">
          Compact
        </button>
      </div>
      <div className="keys" aria-label="Keyboard shortcuts">
        {canEdit && <button type="button" className="add-button" onClick={p.onAdd} title="Add a transaction by hand (N)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add transaction <kbd>N</kbd>
        </button>}
        <span><kbd>J</kbd> <kbd>K</kbd> move</span>
        {canEdit && <span><kbd>C</kbd> category</span>}
        {canEdit && <span><kbd>A</kbd> approve</span>}
        {canEdit && <span><kbd>Enter</kbd> pick and approve</span>}
        {canEdit && <span><kbd>S</kbd> split</span>}
        {canEdit && <span><kbd>X</kbd> select</span>}
        <span><kbd>D</kbd> details</span>
        {canEdit && <span><kbd>E</kbd> edit</span>}
        <span><kbd>/</kbd> search</span>
      </div>
    </div>
  );
}

/** "Summit Bank · Roth IRA · ending 1234 · " ahead of an account page's balance, from whatever the account has. */
function accountIdentity(a: Account): string {
  const kind = a.subtype ? SUBTYPES[a.type]?.find(([v]) => v === a.subtype)?.[1] : undefined;
  const parts = [a.institution, kind && kind !== "Other" ? kind : null, a.last4 ? `ending ${a.last4}` : null].filter(Boolean);
  return parts.length ? `${parts.join(" · ")} · ` : "";
}
