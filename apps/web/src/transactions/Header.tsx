import type { Ref, RefObject } from "react";
import { useCanEdit } from "../access.ts";
import { money, num, type Account, type TxList } from "../api.ts";
import { fixWord } from "../fixWords.ts";
import { SourceMark } from "./SourceMark.tsx";
import { showDate } from "../dates.ts";
import { SUBTYPES } from "../AccountDetailsDialog.tsx";
import { Button } from "../ui/button.tsx";
import { Kbd } from "../ui/kbd.tsx";
import { RowHeight } from "../table/RowHeight.tsx";
import { SearchBox } from "../table/Search.tsx";
import { Tabs, type TabItem } from "../ui/tabs.tsx";
import { Shortcuts, type ShortcutList, type ShortcutsHandle } from "../table/Shortcuts.tsx";

const TABS: TabItem<TxList>[] = [
  { key: "review", label: "To review" },
  { key: "all", label: "All" },
  { key: "uncategorized", label: "Uncategorized" },
  { key: "transfers", label: "Transfers" },
];

const SHORTCUTS: ShortcutList = [
  [["J", "K"], "Move", false],
  [["N"], "Add a transaction", true],
  [["C"], "Category", true],
  [["A", "Enter"], "Approve", true],
  [["U"], "Unapprove", true],
  [["S"], "Split", true],
  [["X"], "Select", true],
  [["D"], "Details", false],
  [["E"], "Edit", true],
  [["/"], "Search", false],
  [["?"], "Shortcuts", false],
];

/** The screen's title and count, an account's page's balance line, and the search box. */
export function Header(p: {
  /** The bar holds the title, search and Add; what's left here is an account's page's own lines. */
  phone: boolean;
  account?: Account;
  onAccountDetails?: (id: string) => void;
  onReconcile?: (id: string) => void;
  searchBox: RefObject<HTMLInputElement | null>;
  text: string;
  setText: (text: string) => void;
  onSearch: (text: string) => void;
  total: number;
  loading: boolean;
  /** A search or a column filter is on. */
  matching: boolean;
}) {
  const canEdit = useCanEdit();
  // Someone who can only view gets the panel just for the fixes waiting in it, which they can read.
  const reconcile = p.account && p.onReconcile && (canEdit ? p.account.type !== "investment" || !!p.account.fixes : !!p.account.fixes) && (
    <Button variant="link" onClick={() => p.onReconcile!(p.account!.id)} title={p.account.bank_check ? "Check this account against the bank's balance" : "Check this account against a paper or PDF statement"}>
      {p.account.type === "investment" && !p.account.bank_check ? "Check a statement" : "Reconcile"}
      {!!p.account.fixes && (
        <span className="tw:flex tw:items-center tw:gap-1">
          <SourceMark source="model" label={`${fixWord(p.account.fixes)} suggested`} />
          {num(p.account.fixes)}
        </span>
      )}
    </Button>
  );
  const edit = canEdit && p.account && p.onAccountDetails && (
    <Button variant="link" onClick={() => p.onAccountDetails!(p.account!.id)} title="Bank, kind, last four digits, terms, notes; close the account">
      Account details
    </Button>
  );
  const details = (reconcile || edit) && (
    <>
      {reconcile}
      {edit}
    </>
  );
  // Posted is what the bank's figure can be held against, so pending is shown apart.
  const pending = p.account ? p.account.balance - p.account.posted_balance : 0;
  const balance = p.account && (
    <p className="tw:m-0 tw:mt-1 tw:text-xs tw:text-muted-foreground">
      {accountIdentity(p.account)}
      {money(p.account.posted_balance)} posted{pending !== 0 && ` · ${money(pending)} pending`} · bank reports {p.account.bank_balance == null ? "no balance" : money(p.account.bank_balance)}
      {p.account.bank_balance_date ? ` as of ${showDate(p.account.bank_balance_date)}` : ""}
    </p>
  );
  if (p.phone)
    return p.account ? (
      <header>
        {/* The bar's title cuts a long name off, so the whole of it is here. */}
        <p className="tw:m-0 tw:text-sm tw:font-semibold tw:break-words">{p.account.name}</p>
        {balance}
        {details && <div className="tw:flex tw:gap-4">{details}</div>}
      </header>
    ) : null;
  return (
    <header className="tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-3">
      <div className="tw:min-w-0">
        <div className="tw:flex tw:items-baseline tw:gap-3">
          <h1 className="tw:m-0 tw:text-xl tw:font-bold">{p.account?.name ?? "Transactions"}</h1>
          <span className="tw:text-sm tw:whitespace-nowrap tw:text-muted-foreground tw:tabular-nums" aria-live="polite">
            {!p.loading && num(p.total)}
            {!p.loading && p.matching && " matching"}
          </span>
          {details}
        </div>
        {balance}
      </div>
      <div className="tw:ml-auto tw:flex tw:max-w-full tw:min-w-0 tw:items-center tw:gap-3">
        <SearchBox label="Search transactions" searchBox={p.searchBox} text={p.text} setText={p.setText} onSearch={p.onSearch} />
      </div>
    </header>
  );
}

/** The tabs, and the list's own tools at the right: the review actions, row height, the keyboard shortcuts, and Add. */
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
  onAdd: () => void;
}) {
  const canEdit = useCanEdit();
  const items = TABS.filter((tab) => !(p.tracking && tab.key === "uncategorized")).map((tab) => ({
    ...tab,
    count: tab.key === "review" ? p.counts?.review : tab.key === "uncategorized" ? p.counts?.uncategorized : undefined,
  }));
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
        <RowHeight compact={p.compact} onDensity={p.onDensity} comfortableTitle="Comfortable: the bank's description under each payee" compactTitle="Compact: one line per row; the bank's description shows on hover" />
        <Shortcuts ref={p.shortcuts} list={SHORTCUTS} />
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
    </div>
  );
}

/** "Summit Bank · Roth IRA · ending 1234 · " ahead of an account page's balance, from whatever the account has. */
function accountIdentity(a: Account): string {
  const kind = a.subtype ? SUBTYPES[a.type]?.find(([v]) => v === a.subtype)?.[1] : undefined;
  const parts = [a.institution, kind && kind !== "Other" ? kind : null, a.last4 ? `ending ${a.last4}` : null].filter(Boolean);
  return parts.length ? `${parts.join(" · ")} · ` : "";
}
