import type { Ref, RefObject } from "react";
import { useCanEdit } from "../access.ts";
import { money, num, type Account, type TxList } from "../api.ts";
import { showDate } from "../dates.ts";
import { SUBTYPES } from "../AccountDetailsDialog.tsx";
import { Button } from "../ui/button.tsx";
import { Kbd } from "../ui/kbd.tsx";
import { Tabs, type TabItem } from "../ui/tabs.tsx";
import { Shortcuts, type ShortcutsHandle } from "./Shortcuts.tsx";

const TABS: TabItem<TxList>[] = [
  { key: "review", label: "To review" },
  { key: "all", label: "All" },
  { key: "uncategorized", label: "Uncategorized" },
  { key: "transfers", label: "Transfers" },
];

/** The screen's title and count, an account's page's balance line, the search box and the add button. */
export function Header(p: {
  /** The bar holds the title, search and Add; what's left here is an account's page's own lines. */
  phone: boolean;
  account?: Account;
  onAccountDetails?: (id: string) => void;
  searchBox: RefObject<HTMLInputElement | null>;
  text: string;
  setText: (text: string) => void;
  onSearch: (text: string) => void;
  total: number;
  /** A search or a column filter is on. */
  matching: boolean;
  onAdd: () => void;
}) {
  const canEdit = useCanEdit();
  const details = canEdit && p.account && p.onAccountDetails && (
    <Button variant="link" onClick={() => p.onAccountDetails!(p.account!.id)} title="Bank, kind, last four digits, terms, notes; close the account">
      Account details
    </Button>
  );
  const balance = p.account && (
    <p className="tw:m-0 tw:mt-1 tw:text-xs tw:text-muted-foreground">
      {accountIdentity(p.account)}
      {money(p.account.balance)} including pending · bank reports {p.account.bank_balance == null ? "no balance" : money(p.account.bank_balance)}
      {p.account.bank_balance_date ? ` as of ${showDate(p.account.bank_balance_date)}` : ""}
    </p>
  );
  if (p.phone)
    return p.account ? (
      <header>
        {balance}
        {details}
      </header>
    ) : null;
  return (
    <header className="tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-3">
      <div className="tw:min-w-0">
        <div className="tw:flex tw:items-baseline tw:gap-3">
          <h1 className="tw:m-0 tw:text-xl tw:font-bold">{p.account?.name ?? "Transactions"}</h1>
          <span className="tw:text-sm tw:whitespace-nowrap tw:text-muted-foreground tw:tabular-nums" aria-live="polite">
            {num(p.total)}
            {p.matching && " matching"}
          </span>
          {details}
        </div>
        {balance}
      </div>
      <div className="tw:ml-auto tw:flex tw:max-w-full tw:min-w-0 tw:items-center tw:gap-3">
        <label className="tw:flex tw:h-8 tw:w-72 tw:min-w-0 tw:items-center tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:px-3 tw:text-muted-foreground tw:focus-within:border-primary tw:pointer-coarse:h-11">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="tw:flex-none">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            ref={p.searchBox}
            aria-label="Search transactions"
            placeholder="Search"
            className="tw:w-full tw:min-w-0 tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground tw:outline-none"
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
          <Kbd aria-hidden="true">/</Kbd>
        </label>
        {canEdit && (
          <Button variant="primary" size="control" aria-label="Add transaction" title="Add a transaction by hand (N)" onClick={p.onAdd}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Add
            <Kbd aria-hidden="true" className="tw:border-primary-foreground/40 tw:bg-transparent tw:text-primary-foreground">
              N
            </Kbd>
          </Button>
        )}
      </div>
    </header>
  );
}

/** The tabs, and the list's own tools at the right: the review actions, row height, the keyboard shortcuts. */
export function TabsRow(p: {
  /** The tabs alone, scrolling sideways; the review actions, row height and shortcuts are for a desktop. */
  phone: boolean;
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
  shortcuts: Ref<ShortcutsHandle>;
  /** Downloads the rows the list shows; absent while it shows none. */
  onDownload?: () => void;
  /** A tracking account's own list, where nothing is ever uncategorized. */
  tracking: boolean;
}) {
  const canEdit = useCanEdit();
  const items = TABS.filter((tab) => !(p.tracking && tab.key === "uncategorized")).map((tab) => ({
    ...tab,
    count: tab.key === "review" ? p.counts?.review : tab.key === "uncategorized" ? p.counts?.uncategorized : undefined,
  }));
  const density = (compact: boolean, label: string, title: string, lines: string) => (
    <Button
      variant="icon"
      size="control"
      aria-label={label}
      aria-pressed={p.compact === compact}
      title={title}
      className="tw:aria-pressed:bg-sidebar-accent tw:aria-pressed:text-sidebar-accent-foreground"
      onClick={() => p.onDensity(compact)}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={lines} />
      </svg>
    </Button>
  );
  if (p.phone) return <Tabs label="Which transactions" items={items} value={p.tab} onChange={p.onTab} className="tw:flex-none" />;
  return (
    <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
      <Tabs label="Which transactions" items={items} value={p.tab} onChange={p.onTab} />
      <div className="tw:ml-auto tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        {canEdit && p.tab === "review" && p.checkedCount === 0 && (
          <>
            {p.duplicateRows > 1 && (
              <Button variant="ghost" size="control" disabled={p.busy} onClick={p.onSelectDuplicates} title="Check every row asking “Same as …?”; uncheck any that aren't, then Merge">
                Select duplicates {num(p.duplicateRows)}
              </Button>
            )}
            {p.approvable > 0 && (
              <Button variant="outline" size="control" disabled={p.busy} onClick={p.onApproveAll} title="Approve every row that needs no decision first">
                Approve all {num(p.approvable)}
              </Button>
            )}
          </>
        )}
        {p.onDownload && (
          <Button variant="icon" size="control" aria-label="Download these transactions (CSV)" title="Download these transactions (CSV)" onClick={p.onDownload}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
            </svg>
          </Button>
        )}
        <div className="tw:flex tw:gap-1" role="group" aria-label="Row height">
          {density(false, "Comfortable", "Comfortable: the bank's description under each payee", "M4 5h16v5H4zM4 14h16v5H4z")}
          {density(true, "Compact", "Compact: one line per row; the bank's description shows on hover", "M4 6h16M4 12h16M4 18h16")}
        </div>
        <Shortcuts ref={p.shortcuts} />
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
