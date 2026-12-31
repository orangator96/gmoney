import { Button } from "./ui/button.tsx";
import { HouseholdSwitcher } from "./Households.tsx";
import { SettingsPage } from "./settings/SettingsPage.tsx";
import { SETTINGS_SECTIONS } from "./settings/sections.ts";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type RetailPreview, ApiError, api, onRefused, type Household, type Sort, type ClosedAccount, type MigrationInfo, type MigrationIssue, money, subscribe, type ImportPreview, type Review, type State, type Tx, type TxList, type TxPage, type TxQuery, type InvestmentNews, seenHousehold } from "./api.ts";
import { NewRowsContext, TransactionsView, type Batch } from "./transactions/index.ts";
import { showDate, showMoment } from "./dates.ts";
import { ImportDialog, ImportWorking, describeImport, historyBatch, type ImportResult } from "./ImportDialog.tsx";
import { OrdersView } from "./orders/OrdersView.tsx";
import { RetailImportDialog } from "./RetailImportDialog.tsx";
import { YnabImport } from "./YnabImport.tsx";
import { accountLabel } from "./accountLabel.ts";
import { Sidebar, placeRoute, type Place } from "./Sidebar.tsx";
import { canGoBack, formatRoute, linkProps, useRoute, type Route, type SettingsSection } from "./route.ts";
import { AskGlen } from "./AskGlen.tsx";
import { RoleContext, useCanEdit, useIsOwner } from "./access.ts";
import { setConversationHousehold } from "./askConversation.ts";
import { MenuTools, TopBar } from "./TopBar.tsx";
import { PhoneBar } from "./PhoneBar.tsx";
import { createPortal } from "react-dom";
import { PhoneBarContext } from "./phoneBar.ts";
import { useTopModal } from "./ui/modal.tsx";
import { PHONE, useMedia } from "./layout.ts";
import { HttpBanner } from "./SecureFirst.tsx";
import { SIGNED_IN_EVENT, UserContext } from "./auth.ts";
import { ResetBanner } from "./ResetBanner.tsx";
import { AddAccountDialog } from "./AddAccountDialog.tsx";
import { AccountDetailsDialog } from "./AccountDetailsDialog.tsx";
import { ReconcilePanel } from "./ReconcilePanel.tsx";
import { Today } from "./Today.tsx";
import { SuggestionsPage } from "./SuggestionsPage.tsx";
import { SuggestionsLine } from "./SuggestionsLine.tsx";
import { suggestionWord } from "./suggestions.ts";
import { BudgetPage } from "./budget/BudgetPage.tsx";
import { InAndOut, type ReportList } from "./reports/InAndOut.tsx";
import { MoneyFlow } from "./reports/MoneyFlow.tsx";
import { WhatChanged } from "./reports/WhatChanged.tsx";
import { YearInReview } from "./reports/YearInReview.tsx";
import { REPORTS } from "./reports/registry.ts";
import { Tiles } from "./reports/Tiles.tsx";
import { useSavedReports } from "./reports/useSavedReports.ts";
import { importedText, needsFile } from "./freshness.ts";
import { NO_FILTERS, buildQuery, type ColumnFilters } from "./Filters.tsx";
import { clearRedo, clearStacks, labelFor, newActionId, putRedo, putUndo, recordAction, sendUndoable, setHousehold, takeRedo, takeUndo, type UndoEntry } from "./undo.ts";
import { PASTED_TABLE_NAME, csvFromClipboard } from "./pasteTable.ts";
import { PASTED_ORDERS_NAME, pasteCsv, readAmazonPage, type AmazonPage, type PasteResult } from "./orders/amazonPage.ts";
import { pdfText } from "./orders/pdfText.ts";
import { COSTCO_PROBLEMS, costcoCsv, PASTED_COSTCO_NAME, readCostcoPage, type CostcoCopy, type CostcoProblem } from "./orders/costcoPage.ts";
import { PASTED_SAMS_NAME, readSamsPage, SAMS_PROBLEMS, samsCsv, type SamsCopy, type SamsProblem } from "./orders/samsPage.ts";
import { OrderImportDialog } from "./orders/OrderImportDialog.tsx";

/** Whether a query asked for this account and tab. */
const sameList = (q: TxQuery, v: { accountId?: string; tab: TxList }) => q.accountId === v.accountId && q.show === v.tab;

/** The loaded rows and the query they answer, so bulk actions act on the list the user is looking at. */
type TxListState = { rows: Tx[]; total: number; approvable: number; query: TxQuery | null; end?: string | null };

/** A screenshot or a saved receipt picture: nothing reads them, so say what to copy instead. */
const isPicture = (file: File) => file.type.startsWith("image/");
const NO_PICTURES = "gmoney can't read pictures. For a receipt, copy the order's page with its items open.";
/** By its first bytes too: a PDF under another name must not be uploaded either. */
const isPdf = async (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name) || (await file.slice(0, 5).text()) === "%PDF-";
const NOT_A_RECEIPT = "The only PDF gmoney reads is a Costco warehouse receipt.";

/** A page by the name its screen or section goes by; Transactions and an account are named by `pageTitle`. */
function pageName(view: Route) {
  return view.kind === "today" ? "Today"
    : view.kind === "settings" ? SETTINGS_SECTIONS.find((t) => t.id === view.section)!.label
    : view.kind === "orders" ? "Store orders"
    : view.kind === "budget" ? "Budget"
    : view.kind === "suggestions" ? "Suggestions"
    : view.kind === "report" ? (view.report === "year" ? "Year in review" : REPORTS[view.report ?? "in-and-out"].name)
    : "Transactions";
}

/** The browser tab's title. An account goes by its sidebar name, without the bank and digits. */
function pageTitle(view: Route, state: State | null) {
  const account = view.kind === "transactions" ? state?.accounts.find((a) => a.id === view.accountId) : undefined;
  const page =
    view.kind === "settings" ? `${pageName(view)} · Settings`
    : view.kind !== "transactions" ? pageName(view)
    : !view.accountId ? "Transactions"
    : account && accountLabel(account).name;
  return page ? `${page} · gmoney` : "gmoney";
}

export function App({ joined }: { /** The household just joined by invite, said once. */ joined?: string }) {
  const [state, setState] = useState<State | null>(null);
  // The page shown, which the address names (route.ts).
  const [view, navigate] = useRoute();
  // The loaded part of the current list (pages of 200 fetched as the user scrolls), and the search that shapes it.
  const [search, setSearch] = useState("");
  // A search belongs to the list it was typed on: another account's starts without it. Coming back to the same list
  // from another page keeps it. Set while rendering, so the next list never mounts with the old text.
  const listAccount = view.kind === "transactions" ? (view.accountId ?? "") : undefined;
  const [searchedAccount, setSearchedAccount] = useState(listAccount);
  if (listAccount !== undefined && listAccount !== searchedAccount) {
    setSearchedAccount(listAccount);
    setSearch("");
  }
  const [filters, setFilters] = useState<ColumnFilters>(NO_FILTERS);
  /** The address of the page that filtered the list: getting back there takes its filters off. */
  const filteredFrom = useRef<string | null>(null);
  const [sort, setSort] = useState<Sort | null>(null);
  const [list, setListState] = useState<TxListState>({ rows: [], total: 0, approvable: 0, query: null });
  const [loadingMore, setLoadingMore] = useState(false);
  // The query whose list couldn't be loaded, so its screen offers to try again instead of loading for good.
  const [failed, setFailed] = useState<string | null>(null);
  // What Today says is new in investment accounts. Kept while the app is open, so the account's list can tag the rows.
  const [news, setNews] = useState<InvestmentNews[]>([]);
  const newRows = useMemo(() => new Set(news.flatMap((a) => a.transactionIds)), [news]);
  const [review, setReview] = useState<Review | null>(null);
  const [counts, setCounts] = useState<{ review: number; uncategorized: number } | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: Notice; undo?: string | (() => void) } | null>(null);
  const [live, setLive] = useState(false);
  const [gate, setGate] = useState<MigrationInfo | null>(null);
  const [addingAccount, setAddingAccount] = useState(false);
  const [accountDetails, setAccountDetails] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState<string | null>(null);
  // Ask Glen's panel, and a transaction one of its answers cited, to open on Transactions.
  const [askOpen, setAskOpen] = useState(false);
  const [openTx, setOpenTx] = useState<{ tx: Tx; n: number } | null>(null);
  // On a phone: the menu, and where a screen puts its own things in the bar.
  const phone = useMedia(PHONE);
  const [menuOpen, setMenuOpen] = useState(false);
  const [barTitle, setBarTitle] = useState<HTMLElement | null>(null);
  const [barActions, setBarActions] = useState<HTMLElement | null>(null);
  const topModal = useTopModal();
  // A menu left open when the window widens mustn't come back by itself when it narrows again.
  useEffect(() => {
    if (!phone) setMenuOpen(false);
  }, [phone]);
  const barSlots = useMemo(() => ({ title: barTitle, actions: barActions }), [barTitle, barActions]);
  const seqRef = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;
  const searchRef = useRef(search);
  searchRef.current = search;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const sortRef = useRef(sort);
  sortRef.current = sort;
  const listRef = useRef(list);
  const listKey = useRef("");
  const generation = useRef(0);
  const applied = useRef(0);
  const loadingRef = useRef(false);
  const held = useRef({ on: false, pending: false });
  const setList = useCallback((l: TxListState) => {
    listRef.current = l;
    setListState(l);
  }, []);

  /** A toast. With `undo` (an action id) it carries an Undo button and stays a little longer. */
  /** `undo`: an action id, or for what isn't an action (an import), how to take it back. */
  const notify = useCallback((text: string, kind: Notice = "info", undo?: string | (() => void)) => {
    setToast({ text, kind, undo });
    toastTimers.current.push(window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), undo || kind === "error" ? 8000 : 4000));
  }, []);
  // A toast's timer outliving the app sets state on nothing, which fails a test run that has already torn the page down.
  const toastTimers = useRef<number[]>([]);
  useEffect(() => () => toastTimers.current.forEach((t) => window.clearTimeout(t)), []);

  const queryNow = (): TxQuery | null => {
    const v = viewRef.current;
    return v.kind === "transactions" ? buildQuery(v.tab, v.accountId, searchRef.current, filtersRef.current, sortRef.current) : null;
  };

  /**
   * Bring the screen up to date. `reset` starts the list over from the top (a new tab, account or search);
   * otherwise the loaded window is refetched in one request, so changed rows update in place, rows that left the
   * list disappear, and the scroll position and selection stay. While a bulk run is going, reloads wait for its end.
   */
  const reload = useCallback(async (reset = false) => {
    if (held.current.on && !reset) {
      held.current.pending = true;
      return;
    }
    // The list, the review hints and the counts don't depend on the state: ask for all four at once.
    const query = queryNow();
    const key = query ? JSON.stringify(query) : "";
    const myGen = query ? ++generation.current : generation.current;
    if (query) setFailed(null);
    const last = listRef.current.rows[listRef.current.rows.length - 1];
    const through = listRef.current.end;
    const win = !reset && !!last && !!through && key === listKey.current;
    const lists = query
      ? Promise.all([api.transactions(query, win ? { through: through! } : {}), api.review(), api.transactionCounts(query.accountId)])
      : null;
    lists?.catch(() => {}); // a failure is reported below, or by the state request first
    let s: State;
    try {
      s = await api.state();
    } catch (e) {
      // This household's data needs a decision before it can be opened (the migration guard).
      if (e instanceof ApiError && e.body?.code === "migration_blocked") {
        setGate({ issues: e.body.issues, build: e.body.build });
        return;
      }
      if (query && myGen === generation.current) setFailed(key);
      throw e;
    }
    setGate(null);
    seqRef.current = s.seq;
    setState(s);
    if (query && lists) {
      let page: TxPage, r: Review, c: { review: number; uncategorized: number };
      try {
        const [page0, ...rest] = await lists;
        [r, c] = rest;
        // More than 5000 rows loaded (the server stops there): start over from the top. Rare.
        page = win && (page0.next || (page0.rows.length === 0 && page0.total > 0)) ? await api.transactions(query) : page0;
      } catch (e) {
        if (myGen === generation.current) setFailed(key);
        throw e;
      }
      // A newer request for the same list doesn't throw this answer away: on a slow server, changes arriving faster
      // than the answers would keep the list from ever appearing. An answer for another list, or older than the one
      // shown, is dropped.
      const now = queryNow();
      if (myGen <= applied.current || !now || JSON.stringify(now) !== key) return;
      applied.current = myGen;
      listKey.current = key;
      setList({ rows: page.rows, total: page.total, approvable: page.approvable, query, end: page.end });
      setReview(r);
      setCounts(c);
    }
  }, [setList]);

  /** The next page, when the user scrolls near the end of what's loaded. One request at a time. */
  const loadMore = useCallback(async (): Promise<"ok" | "busy" | "failed"> => {
    const l = listRef.current;
    const last = l.rows[l.rows.length - 1];
    const query = queryNow();
    if (loadingRef.current) return "busy"; // the page already on its way will do
    if (!last || !l.end || !query || JSON.stringify(query) !== listKey.current || l.rows.length >= l.total) return "failed";
    loadingRef.current = true;
    setLoadingMore(true);
    const myGen = generation.current;
    try {
      const page = await api.transactions(query, { cursor: l.end ?? undefined });
      // The list was refreshed or restarted meanwhile: the page no longer follows on from its last row.
      if (myGen !== generation.current || listRef.current.end !== l.end) return "failed";
      const now = listRef.current; // append to the list as it is now, never to the snapshot from before the request
      const known = new Set(now.rows.map((t) => t.id));
      setList({ rows: [...now.rows, ...page.rows.filter((t) => !known.has(t.id))], total: page.total, approvable: page.approvable, query: now.query, end: page.end ?? now.end });
      return "ok";
    } catch (e) {
      notify((e as Error).message, "error");
      return "failed";
    } finally {
      loadingRef.current = false;
      setLoadingMore(false);
    }
  }, [setList, notify]);

  /** A bulk run holds back live refreshes; at its end one refresh runs. */
  const hold = useCallback(
    (on: boolean) => {
      held.current.on = on;
      if (!on) {
        held.current.pending = false;
        reload().catch((e) => notify(e.message, "error"));
      }
    },
    [reload, notify],
  );

  const reports = useSavedReports(view.kind === "today", notify);
  // What the sidebar's Reports opens is the report as last looked at.
  const reportShown = view.kind === "report" ? view.settings : null;
  const { rememberLast } = reports;
  useEffect(() => {
    if (reportShown) rememberLast(reportShown);
  }, [reportShown, rememberLast]);

  // Looking at Today records a visit, so a tab left in the background doesn't ask.
  const todaySeq = view.kind === "today" ? state?.seq : undefined;
  useEffect(() => {
    if (todaySeq === undefined) return;
    const ask = () => {
      if (document.visibilityState === "visible") api.todayVisit().then((r) => setNews(r.accounts)).catch(() => {});
    };
    ask();
    // Also when a tab that was hidden, say through the night's sync, comes to the front.
    document.addEventListener("visibilitychange", ask);
    return () => document.removeEventListener("visibilitychange", ask);
  }, [todaySeq]);

  useEffect(() => {
    // Back on the list that was left (from a link to Settings, say), the loaded rows stay, so the place is kept.
    const query = queryNow();
    reload(!query || JSON.stringify(query) !== listKey.current).catch((e) => notify(e.message, "error"));
  }, [view, search, filters, sort, reload, notify]);

  useEffect(() => {
    if (joined) notify(`You've joined ${joined}.`, "done");
  }, [joined, notify]);

  // Signed in again over the open app (the session had ended): refresh what the screen shows.
  useEffect(() => {
    const again = () => reload(true).catch(() => {});
    window.addEventListener(SIGNED_IN_EVENT, again);
    return () => window.removeEventListener(SIGNED_IN_EVENT, again);
  }, [reload]);

  // An account that is gone (an undone add) can't stay open.
  // Back to the page that filtered the list, by the bar, the browser or a swipe, however many steps: drop its filters.
  useEffect(() => {
    if (filteredFrom.current !== formatRoute(view)) return;
    filteredFrom.current = null;
    setFilters(NO_FILTERS);
  }, [view]);
  useEffect(() => {
    if (state && view.kind === "transactions" && view.accountId && !state.accounts.some((a) => a.id === view.accountId)) navigate({ kind: "transactions", tab: "all" }, { replace: true });
    // A tracking account's own list has no Uncategorized tab.
    if (state && view.kind === "transactions" && view.tab === "uncategorized" && state.accounts.some((a) => a.id === view.accountId && a.on_budget === 0)) navigate({ ...view, tab: "all" }, { replace: true });
  }, [state, view, navigate]);

  useEffect(() => {
    if (state && view.kind === "suggestions" && view.accountId && !state.accounts.some((a) => a.id === view.accountId)) navigate({ kind: "suggestions" }, { replace: true });
  }, [state, view, navigate]);

  // The Account column goes away on an account's page, so its filter does too, however the page was reached.
  const accountPage = view.kind === "transactions" ? view.accountId : undefined;
  useEffect(() => {
    if (accountPage) setFilters((f) => (f.accountIds.length ? { ...f, accountIds: [] } : f));
  }, [accountPage]);

  // Each page has its own title, so bookmarks and the history list can be told apart.
  const title = pageTitle(view, state);
  useEffect(() => {
    document.title = title;
    return () => void (document.title = "gmoney");
  }, [title]);

  // Live updates: refetch when the server reports a newer sequence number.
  useEffect(() => {
    let timer: number | undefined;
    const off = subscribe(
      (seq) => {
        setLive(true);
        if (seq <= seqRef.current) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => reload().catch(() => {}), 250);
      },
      // The household was restored from a backup: sequence numbers started over, and undo would reverse what's gone.
      {
        seen: () => seqRef.current,
        then: () => {
          clearStacks();
          location.reload();
        },
      },
    );
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [reload]);

  /** Run a command; on a version conflict show the current data instead of overwriting it. */
  const run = useCallback(
    async (cmd: Record<string, unknown>, done?: Done, failed?: string) => {
      let r: Awaited<ReturnType<typeof api.command>>;
      try {
        r = await api.command(cmd, newActionId());
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          notify(`${failed ? `${failed}. ` : ""}That changed since you loaded it (maybe a sync or another device). Showing the latest; try again.`, "error");
          await reload();
          // A refusal for your role says the whole of it by itself.
        } else notify(failed && !(e instanceof ApiError && e.status === 403) ? `${failed}: ${(e as Error).message}` : (e as Error).message, "error");
        return;
      }
      // The change is saved from here on: nothing that fails now may say otherwise, or leave the caller waiting.
      try {
        let stale = "";
        try {
          await reload();
        } catch (e) {
          stale = (e as Error).message;
        }
        const text = done ? (typeof done === "function" ? done(r.result) : done) : undefined;
        // A rename's toast says what followed, which reads wrong after "Undid:".
        if (r.undoable) recordAction({ actionId: r.actionId, label: cmd.type === "setPayee" ? labelFor(cmd) : (text ?? labelFor(cmd)), ...(cmd.type === "moveTransactions" && { noRedo: true }) });
        if (stale) notify(stale, "error");
        else if (text) notify(text, "info", r.undoable ? r.actionId : undefined);
      } catch (e) {
        notify((e as Error).message, "error");
      }
      return r.result;
    },
    [reload, notify],
  );

  /** Several commands in a row (pick a category, approve, approve a selection), then one refresh. */
  const batch: Batch = useCallback(
    async (work, done) => {
      // One user motion, one action: everything the work sends can be undone together.
      const actionId = newActionId();
      let undoable = false;
      let label = "Changed";
      let ok = true;
      try {
        await work(async (cmd) => {
          const r = await api.command(cmd, actionId);
          undoable ||= r.undoable;
          if (label === "Changed") label = labelFor(cmd);
          return r.result;
        });
        const text = typeof done === "function" ? done() : done;
        if (undoable) recordAction({ actionId, label: text ?? label });
        if (text) notify(text, "info", undoable ? actionId : undefined);
      } catch (e) {
        ok = false;
        if (undoable) recordAction({ actionId, label: (typeof done === "function" ? undefined : done) ?? label });
        if (e instanceof ApiError && e.status === 409) notify("That changed since you loaded it (maybe a sync or another device). Showing the latest; try again.", "error");
        else notify((e as Error).message, "error");
      } finally {
        await reload();
      }
      return ok;
    },
    [reload, notify],
  );

  // ---- undo and redo: this tab's own stack (undo.ts); the server reverses the action by its id
  const [open, setOpenHousehold] = useState<Household>();
  const role = open?.role ?? "owner";
  const canEdit = role !== "view-only";
  const readHousehold = useCallback(() => {
    api
      .households()
      .then((h) => {
        // Switched in another tab, or removed from this one.
        seenHousehold(h.current);
        if (!h.current) return;
        setHousehold(h.current);
        setConversationHousehold(h.current);
        setOpenHousehold(h.households.find((x) => x.id === h.current));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    readHousehold();
    // The role can change while the app is open: after a refusal, and on coming back to the window.
    const off = onRefused(readHousehold);
    window.addEventListener("focus", readHousehold);
    return () => {
      off();
      window.removeEventListener("focus", readHousehold);
    };
  }, [readHousehold]);

  /** Why an undo or redo didn't happen, in words. Nothing was changed. */
  const undoProblem = (e: unknown) => {
    if (e instanceof ApiError && e.body?.code === "undo_conflict") {
      const n = Array.isArray(e.body.changed) ? e.body.changed.length : 1;
      return `Can't undo: ${n} ${n === 1 ? "transaction" : "transactions"} changed since (a sync or another tab). Nothing was changed.`;
    }
    if (e instanceof ApiError && e.body?.code === "already_undone") return "That was already undone.";
    return (e as Error).message;
  };

  const undoEntry = useCallback(
    async (entry: UndoEntry) => {
      try {
        const r = await api.undoAction(entry.actionId);
        if (entry.noRedo) clearRedo();
        else putRedo({ actionId: r.actionId, label: entry.label });
        notify(`Undid: ${entry.label}`);
      } catch (e) {
        notify(undoProblem(e), "error");
      } finally {
        await reload();
      }
    },
    [reload, notify],
  );
  const undo = useCallback(
    async (actionId?: string) => {
      if (held.current.on) return;
      const entry = takeUndo(actionId);
      if (!entry) return notify("Nothing to undo");
      await undoEntry(entry);
    },
    [undoEntry, notify],
  );
  const redo = useCallback(async () => {
    if (held.current.on) return;
    const entry = takeRedo();
    if (!entry) return notify("Nothing to redo");
    try {
      const r = await api.undoAction(entry.actionId);
      putUndo({ actionId: r.actionId, label: entry.label });
      notify(`Redid: ${entry.label}`);
    } catch (e) {
      notify(undoProblem(e), "error");
    } finally {
      await reload();
    }
  }, [reload, notify]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      const wantsRedo = (key === "z" && e.shiftKey) || (key === "y" && e.ctrlKey && !e.shiftKey);
      const wantsUndo = key === "z" && !e.shiftKey;
      if (!wantsUndo && !wantsRedo) return;
      // In a text field the browser's own undo of the typing is what's wanted.
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      if (!canEditRef.current) return;
      if (wantsRedo) redo();
      else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const canEditRef = useRef(true);
  // G opens Ask Glen when no field has focus (the Transactions screen's keys are / n j k a c s x d e).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "g" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || el.closest('input:not([type="checkbox"]):not([type="radio"]), select, textarea, [role="dialog"]'))) return;
      e.preventDefault();
      setAskOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- file import: drop a file anywhere, or pick one. Files gmoney already knows import straight away.
  const [importing, setImporting] = useState<ImportPreview | null>(null);
  // What the file import is doing right now, so a large file doesn't look like nothing happened.
  const [working, setWorking] = useState<{ name: string; size: number; step: "reading" | "importing" } | null>(null);
  const [dragging, setDragging] = useState(false);
  const queue = useRef<File[]>([]);
  const [orders, setOrders] = useState<RetailPreview | null>(null);
  /** The dialog of pages to copy, behind the Import button on Store orders. */
  const [choosingOrders, setChoosingOrders] = useState(false);
  const choosingRef = useRef(choosingOrders);
  choosingRef.current = choosingOrders;
  /** The pages pasted into the open preview, and whether one's prices didn't add up. */
  const pasted = useRef<AmazonPage[]>([]);
  const [pricesOff, setPricesOff] = useState(false);
  /** Pastes are taken one at a time: each adds to what the one before sent. */
  const pasting = useRef<Promise<unknown>>(Promise.resolve());
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const closeOrders = useCallback(() => {
    pasted.current = [];
    setPricesOff(false);
    setOrders(null);
    ordersRef.current = null;
  }, []);
  const picker = useRef<HTMLInputElement>(null);

  const undoImport = useCallback(
    async (batchId: string) => {
      try {
        await api.undoBatch(batchId);
        notify("Import undone", "done");
      } catch (e) {
        notify((e as Error).message, "error");
      }
      reload();
    },
    [notify, reload],
  );

  /** Import the previewed order files and say what came of it. */
  const importOrders = useCallback(
    async (token: string, say?: string) => {
      const r = await api.commitOrders(token);
      const n = r.added + r.updated;
      const review = r.toReview ? ` · ${r.toReview} ${r.toReview === 1 ? "charge" : "charges"} to review` : "";
      const batch = r.batchId;
      const text = n ? `Imported ${n} ${n === 1 ? "order" : "orders"}${review}` : batch ? `Order details imported${review}` : "Nothing new in these orders";
      notify(say ?? text, "done", batch ? () => undoImport(batch) : undefined);
      await reload();
    },
    [notify, reload, undoImport],
  );

  /**
   * A pasted Amazon page: one order's own page that only adds to an order already here is applied at once; anything
   * else goes into the preview, with every page pasted into it so far.
   */
  const takePage = useCallback(
    async (result: NonNullable<PasteResult>) => {
      if ("problem" in result) {
        return notify(result.problem === "plain" ? "Copy the page itself, not just its text, and paste it again." : "Couldn't read this page. Amazon may have changed it.", "trouble");
      }
      const open = ordersRef.current;
      const pages = [...(open ? pasted.current : []), result];
      const file = () => new File([pasteCsv(pages)], PASTED_ORDERS_NAME, { type: "text/csv" });
      // An upload kept too long is gone. If it only held pastes, the pages are all still here and it is made again; a
      // preview with the export's files in it is left as it is.
      const pastesOnly = open?.fileNames.every((n) => n === PASTED_ORDERS_NAME);
      const preview = await api.uploadOrders(file(), open?.token).catch((e) => (pastesOnly && e instanceof ApiError && e.body?.code === "not_found" ? api.uploadOrders(file()) : Promise.reject(e)));
      if (!preview) throw new Error("Couldn't read this page. Amazon may have changed it.");
      setChoosingOrders(false);
      const off = pages.some((p) => p.pricesOff);
      const news = preview.added + preview.updated + preview.payments;
      if (!open && !news && !preview.skipped.length && !preview.wholeFoods && !preview.cancelled) {
        return notify(off ? "These prices don't add up to the total, so they were left out" : "Nothing new in these orders", off ? "trouble" : "info");
      }
      if (!open && result.kind === "order" && !off && !preview.added && preview.updated) {
        const priced = preview.priced;
        return importOrders(preview.token, priced ? `Added prices to ${priced} ${priced === 1 ? "item" : "items"}` : undefined);
      }
      pasted.current = pages;
      setPricesOff(off);
      setOrders(preview);
      ordersRef.current = preview;
    },
    [notify, importOrders],
  );

  /**
   * A pasted Costco or Sam's Club copy is one purchase that its reader has checked, so it is imported at once, with Undo.
   */
  const takeReceipt = useCallback(
    async (file: File, store: string, what: string, unread: string) => {
      // Always an upload of its own: a preview of Amazon's pages that is open stays as it is.
      const preview = await api.uploadOrders(file);
      if (!preview) throw new Error(unread);
      const r = await api.commitOrders(preview.token);
      setChoosingOrders(false);
      const batch = r.batchId;
      const undo = batch ? () => undoImport(batch) : undefined;
      const review = r.toReview ? ` · ${r.toReview} ${r.toReview === 1 ? "charge" : "charges"} to review` : "";
      if (r.added) notify(`Added ${store} ${what} · ${r.items} ${r.items === 1 ? "item" : "items"}${review}`, "done", undo);
      else if (batch) notify(`Updated ${store} ${what}${review}`, "done", undo);
      else if (r.skipped.length) notify(r.skipped[0].reason, "trouble");
      else notify(`This ${what} is already here`, "info");
      await reload();
    },
    [notify, reload, undoImport],
  );

  const takeCostco = useCallback(
    async (copy: CostcoCopy | CostcoProblem) => {
      if ("problem" in copy) return notify(copy.problem, "trouble");
      await takeReceipt(new File([costcoCsv(copy)], PASTED_COSTCO_NAME, { type: "text/csv" }), "Costco", copy.order ? "order" : "receipt", COSTCO_PROBLEMS.receipt);
    },
    [notify, takeReceipt],
  );

  const takeSams = useCallback(
    async (copy: SamsCopy | SamsProblem) => {
      if ("problem" in copy) return notify(copy.problem, "trouble");
      await takeReceipt(new File([samsCsv(copy)], PASTED_SAMS_NAME, { type: "text/csv" }), "Sam's Club", "receipt", SAMS_PROBLEMS.sums);
    },
    [notify, takeReceipt],
  );

  // A history import's Undo takes back its whole batch.
  const notifyImport = useCallback(
    (r: ImportResult) => {
      const batch = historyBatch(r);
      notify(describeImport(r), "done", batch ? () => undoImport(batch) : undefined);
    },
    [notify, undoImport],
  );

  const nextFile = useCallback(async () => {
    const file = queue.current.shift();
    if (!file) return;
    try {
      if (isPicture(file)) throw new Error(NO_PICTURES);
      setWorking({ name: file.name, size: file.size, step: "reading" });
      // Read here, as a pasted receipt is: the PDF itself never goes to the server.
      if (await isPdf(file)) {
        const copy = readCostcoPage("", await pdfText(file));
        if (!copy || ("problem" in copy && copy.problem === COSTCO_PROBLEMS.plain)) throw new Error(NOT_A_RECEIPT);
        if ("problem" in copy) throw new Error(copy.problem);
        await takeCostco(copy);
        setWorking(null);
        return nextFile();
      }
      // A store's order files are told apart by what is in them. Ones dropped together make one import.
      let found: RetailPreview | null = /\.(zip|csv)$/i.test(file.name) && file.name !== PASTED_TABLE_NAME ? await api.uploadOrders(file) : null;
      if (found) {
        const others: File[] = [];
        for (let next = queue.current.shift(); next; next = queue.current.shift()) {
          // One that can't be read is named and left out; the rest still go on.
          try {
            const more: RetailPreview | null = /\.(zip|csv)$/i.test(next.name) ? await api.uploadOrders(next, found!.token) : null;
            if (more) found = more;
            else others.push(next);
          } catch (e) {
            notify(`${next.name}: ${(e as Error).message}`, "trouble");
          }
        }
        queue.current.push(...others);
        setWorking(null);
        // Nothing to ask about when no order is new or changed; a refund may still be.
        if (found.added + found.updated) return setOrders(found);
        await importOrders(found.token);
        return nextFile();
      }
      const preview = await api.uploadFile(file);
      if (preview.ready) {
        setWorking({ name: file.name, size: file.size, step: "importing" });
        const r = await api.commitImport(preview.token);
        setWorking(null);
        notifyImport(r);
        await reload();
        return nextFile();
      }
      setWorking(null);
      setImporting(preview);
    } catch (e) {
      setWorking(null);
      notify(`${file.name}: ${(e as Error).message}`, "trouble");
      return nextFile();
    }
  }, [notify, reload, importOrders, notifyImport, takeCostco]);

  const addFiles = useCallback(
    (files: FileList | File[] | null) => {
      if (!files?.length) return;
      if (!canEditRef.current) return notify("You can view this household, not change it.");
      const idle = queue.current.length === 0 && !importing && !orders;
      queue.current.push(...Array.from(files));
      if (idle) nextFile();
    },
    [importing, orders, nextFile],
  );

  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      // View only: no "Drop to import", but the drop is still caught, or the browser would open the file instead.
      setDragging(canEditRef.current);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      addFiles(e.dataTransfer!.files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [addFiles]);

  // ---- paste a table copied from a bank or brokerage site that has no export: it imports like a CSV file.
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (!canEditRef.current || importing) return;
      const data = e.clipboardData;
      if (!data) return;
      // A page can also be pasted into the two dialogs that wait for one; no other dialog takes a paste.
      const covered = !!document.querySelector(".modal-backdrop");
      if (covered && !ordersRef.current && !choosingRef.current) return;
      const html = data.getData("text/html");
      const plain = data.getData("text/plain");
      if (!plain.trim() && Array.from(data.files).some(isPicture)) {
        e.preventDefault();
        return notify(NO_PICTURES, "trouble");
      }
      const costco = readCostcoPage(html, plain);
      const sams = costco ? null : readSamsPage(html, plain);
      const page = costco || sams ? null : readAmazonPage(html, plain);
      if (costco || sams || page) {
        e.preventDefault();
        pasting.current = pasting.current.then(() => (costco ? takeCostco(costco) : sams ? takeSams(sams) : takePage(page!))).catch((err) => notify((err as Error).message, "trouble"));
        return;
      }
      if (covered) return;
      const csv = csvFromClipboard(data.getData("text/html"), data.getData("text/plain"));
      if (!csv) {
        if (data.getData("text/plain").trim()) notify("That doesn't look like a table. Copy the rows of a transaction table, with its column headings, and paste again.", "trouble");
        return;
      }
      e.preventDefault();
      addFiles([new File([csv], PASTED_TABLE_NAME, { type: "text/csv" })]);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [addFiles, importing, notify, takePage, takeCostco, takeSams]);

  canEditRef.current = canEdit;
  const pickFile = () => picker.current?.click();

  if (gate)
    return (
      <MigrationGate
        info={gate}
        owner={role === "owner"}
        onAccept={async (kind) => {
          try {
            await api.acceptMigration([kind]);
            await reload();
          } catch (e) {
            if (e instanceof ApiError && e.body?.code === "migration_blocked") setGate({ issues: e.body.issues, build: e.body.build });
            else notify((e as Error).message, "error");
          }
        }}
      />
    );
  if (!state) return <div className="splash"><img src="/loading.svg" alt="gmoney" /></div>;

  const openTransaction = (tx: Tx) => {
    // The row opens in the Transactions screen's details panel, pinned at the top of its account's page.
    navigate({ kind: "transactions", accountId: tx.account_id, tab: "all" });
    setSearch("");
    // In the same render as the move: the account page drops this filter, which would start its list over afterwards.
    setFilters((f) => (f.accountIds.length ? { ...f, accountIds: [] } : f));
    setOpenTx((o) => ({ tx, n: (o?.n ?? 0) + 1 }));
  };

  /** The list behind a report's number: All, filtered to the rows that make it. */
  const openReportList = (l: ReportList) => {
    setSearch("");
    setFilters({ ...NO_FILTERS, date: { from: l.from, to: l.to }, accountIds: l.accountIds, categoryIds: l.categoryIds ?? [], payees: l.payees ?? [], report: { counted: l.counted, exactCategory: l.exactCategory } });
    filteredFrom.current = formatRoute(view);
    navigate({ kind: "transactions", tab: "all" });
  };
  /**
   * The bar's Back: an app on a phone's Home Screen has no button of the browser's. Ask Glen covers a phone's page, so
   * there it closes first rather than change the page underneath unseen.
   */
  const back = canGoBack()
    ? () => {
        if (phone && askOpen) setAskOpen(false);
        else history.back();
      }
    : undefined;

  const place = view.kind === "today" ? "today" : view.kind === "settings" ? "settings" : view.kind === "orders" ? "orders" : view.kind === "report" ? "reports" : view.kind === "budget" ? "budget" : view.accountId ? { account: view.accountId } : "transactions";
  const openSuggestions = (accountId?: string) => navigate({ kind: "suggestions", accountId });
  /** The line above the Transactions list: one account's on its page. */
  const suggestionsAbove = () => {
    if (view.kind !== "transactions") return null;
    const n = view.accountId ? (state.accounts.find((a) => a.id === view.accountId)?.suggestions ?? 0) : (state.reviewCounts.assistant ?? 0);
    return n ? <SuggestionsLine words={suggestionWord(n)} to={{ kind: "suggestions", accountId: view.accountId }} onReview={() => openSuggestions(view.accountId)} /> : null;
  };
  const openSignIn = () => {
    setMenuOpen(false);
    navigate({ kind: "settings", section: "access" });
    window.setTimeout(() => document.getElementById("sign-in")?.scrollIntoView({ block: "start" }), 80);
  };
  /** Choosing anything in the phone's menu closes it first; on a wider window there is no menu to close. */
  const fromMenu = <A extends unknown[]>(act: (...args: A) => void) => (...args: A) => {
    setMenuOpen(false);
    act(...args);
  };
  const sidebar = {
    place,
    accounts: state.accounts,
    reviewCount: state.reviewCounts.toReview ?? 0,
    live,
    report: reports.last,
    go: fromMenu((pl: Place) => {
      navigate(placeRoute(pl, reports.last));
    }),
    pickFile: fromMenu(pickFile),
    onAddAccount: fromMenu(() => setAddingAccount(true)),
    onAccountDetails: fromMenu(setAccountDetails),
    run,
  } as const;
  const bar = {
    sources: state.sources,
    undo: () => undo(),
    redo: () => redo(),
    reload,
    notify,
    openSignIn,
    askOpen,
    viewOnly: canEdit ? undefined : open?.name,
    onAsk: fromMenu(() => setAskOpen((o) => !o)),
  };
  // The loaded list is another account's or tab's until this one's arrives: none of it may show under this one's name.
  const otherList = view.kind === "transactions" && !(list.query && sameList(list.query, view));
  const barName = view.kind === "today" ? "Today" : view.kind === "settings" ? "Settings" : view.kind === "orders" ? "Store orders" : view.kind === "report" ? "Reports" : view.kind === "budget" ? "Budget" : view.kind === "suggestions" ? "Suggestions" : (state.accounts.find((a) => a.id === view.accountId)?.name ?? "Transactions");
  const hidden = (
    <input ref={picker} type="file" hidden multiple accept=".ofx,.qfx,.qbo,.csv,.tsv,.txt,.zip,.pdf,text/csv,application/zip,application/pdf" onChange={(e) => {
        addFiles(e.target.files);
        e.target.value = "";
      }} />
  );

  const toastBox = toast && (
    <div className={`toast ${toast.kind}`}>
      <span>{toast.text}</span>
      {toast.undo && (
        <button
          className="toast-undo"
          onClick={() => {
            const id = toast.undo;
            setToast(null);
            if (typeof id === "function") id();
            else undo(id);
          }}
        >
          Undo
        </button>
      )}
    </div>
  
  );

  return (
    <RoleContext.Provider value={role}>
    <PhoneBarContext.Provider value={barSlots}>
    <div className={phone ? "shell phone" : "shell"}>
      {!phone && <Sidebar {...sidebar} />}
      {hidden}

      <div className="content">
      <HttpBanner />
      {phone ? (
        <PhoneBar
          title={barName}
          open={menuOpen}
          setOpen={setMenuOpen}
          undo={bar.undo}
          back={back}
          viewOnly={bar.viewOnly}
          titleSlot={setBarTitle}
          actionsSlot={setBarActions}
          menu={<Sidebar {...sidebar} menu={{ onClose: () => setMenuOpen(false), extra: <MenuTools {...bar} /> }} />}
        />
      ) : (
        <TopBar {...bar} back={back} />
      )}
      <ResetBanner page={formatRoute(view)} />
      {askOpen && (
        <AskGlen
          onClose={() => setAskOpen(false)}
          settings={() => navigate({ kind: "settings", section: "ai" })}
          openTransaction={openTransaction}
          reviewSuggestions={openSuggestions}
          seq={state.seq}
          accounts={state.accounts}
          closedAccounts={state.closedAccounts ?? []}
          categories={state.categories}
          navigate={navigate}
          onPin={reports.tiles && ((settings, visual, report) => reports.pin(report, settings, visual))}
        />
      )}
      <NewRowsContext.Provider value={newRows}>
      <main className={askOpen ? "ask-open" : undefined}>
        {(view.kind === "transactions" || view.kind === "today") && state.accounts.length === 0 && (
          <div className="welcome">
            <img src="/splash.svg" alt="gmoney: an alligator resting at the surface with a gold coin on its nose" />
            <h2>Keeping an eye on your money</h2>
            {canEdit && <p>Connect your bank through SimpleFIN and gmoney will start pulling in transactions. Or drop in a file you downloaded from your bank (QFX, OFX, QBO or CSV), or paste a transaction table copied from a site that has no download.</p>}
            {canEdit && (
              <div className="buttons center">
                {role === "owner" && <button className="primary" onClick={() => navigate({ kind: "settings", section: "banks" })}>Connect a bank</button>}
                <button onClick={pickFile}>Import a file</button>
                <button onClick={() => setAddingAccount(true)}>Add an account by hand</button>
              </div>
            )}
          </div>
        )}
        {view.kind === "transactions" && state.accounts.length > 0 && (
          <TransactionsView
            key={view.accountId ?? "all"}
            list={otherList ? { rows: [], total: 0, approvable: 0, query: null } : list}
            loading={otherList}
            failed={otherList && !!failed && sameList(JSON.parse(failed), view)}
            onRetry={() => reload(true).catch((e) => notify(e.message, "error"))}
            loadingMore={loadingMore}
            loadMore={loadMore}
            search={search}
            onSearch={setSearch}
            filters={filters}
            onFilters={setFilters}
            sort={sort}
            onSort={setSort}
            accounts={state.accounts}
            notify={notify}
            reload={reload}
            hold={hold}
            review={review}
            counts={otherList && list.query?.accountId !== view.accountId ? null : counts}
            tab={view.tab}
            onTab={(tab) => navigate({ ...view, tab })}
            account={state.accounts.find((a) => a.id === view.accountId)}
            categories={state.categories}
            run={run}
            batch={batch}
            onAccountDetails={setAccountDetails}
            onReconcile={setReconciling}
            suggestions={suggestionsAbove()}
            closedAccounts={state.closedAccounts}
            openTx={openTx}
            onOpened={() => setOpenTx(null)}
            onGoTo={openTransaction}
          />
        )}
        {view.kind === "orders" && (
          <OrdersView
            tab={view.tab}
            onTab={(tab) => navigate({ kind: "orders", tab })}
            seq={state.seq}
            run={run}
            pickFile={phone ? pickFile : () => setChoosingOrders(true)}
            openCharge={(id) => api.transactionDetail(id).then((d) => openTransaction(d.transaction), (e) => notify((e as Error).message, "trouble"))}
          />
        )}
        {view.kind === "today" && state.accounts.length > 0 && (
          <Today
            openBackups={() => navigate({ kind: "settings", section: "backups" })}
            state={state}
            news={news}
            review={() => navigate({ kind: "transactions", tab: "review" })}
            openAccount={(id) => {
              navigate({ kind: "transactions", accountId: id, tab: "all" });
            }}
            settings={() => navigate({ kind: "settings", section: "banks" })}
            pickFile={pickFile}
            hideGlen={askOpen}
            seq={state.seq}
            navigate={navigate}
            tiles={(budget) =>
              reports.failed ? (
                <div role="alert" className="tw:flex tw:flex-wrap tw:items-center tw:gap-3 tw:text-sm tw:text-destructive">
                  Couldn't load your report tiles. {reports.failed}
                  <Button variant="ghost" size="control" onClick={reports.retry}>
                    Try again
                  </Button>
                </div>
              ) : reports.tiles && (
                <Tiles
                  budget={budget}
                  tiles={reports.tiles}
                  seq={state.seq}
                  accounts={state.accounts}
                  closedAccounts={state.closedAccounts ?? []}
                  categories={state.categories}
                  navigate={navigate}
                  onChange={reports.change}
                  onRemove={reports.remove}
                />
              )
            }
          />
        )}
        {view.kind === "suggestions" && (
          <SuggestionsPage
            key={view.accountId ?? "all"}
            accountId={view.accountId}
            accounts={state.accounts}
            seq={state.seq}
            run={run}
            batch={batch}
          />
        )}
        {view.kind === "budget" && <BudgetPage seq={state.seq} run={run} navigate={navigate} openList={openReportList} categories={state.categories} cover={view.cover} onPin={reports.tiles && !reports.tiles.some((t) => t.report === "budget") ? reports.pinBudget : undefined} />}
        {view.kind === "report" && view.report === "money-flow" && (
          <MoneyFlow
            settings={view.settings}
            onSettings={(settings) => navigate({ kind: "report", report: "money-flow", settings }, { replace: true })}
            navigate={navigate}
            covered={askOpen || menuOpen}
            seq={state.seq}
            accounts={state.accounts}
            closedAccounts={state.closedAccounts ?? []}
            categories={state.categories}
            openList={openReportList}
            onPin={reports.tiles && (() => reports.pin("money-flow", view.settings))}
          />
        )}
        {view.kind === "report" && view.report === "year" && (
          <YearInReview
            settings={view.settings}
            year={view.year}
            navigate={navigate}
            covered={askOpen || menuOpen}
            seq={state.seq}
            accounts={state.accounts}
            closedAccounts={state.closedAccounts ?? []}
            openList={openReportList}
          />
        )}
        {view.kind === "report" && view.report === "what-changed" && (
          <WhatChanged
            settings={view.settings}
            inside={view.inside}
            onSettings={(settings) => navigate({ kind: "report", report: "what-changed", settings }, { replace: true })}
            navigate={navigate}
            seq={state.seq}
            accounts={state.accounts}
            closedAccounts={state.closedAccounts ?? []}
            openList={openReportList}
            onPin={reports.tiles && (() => reports.pin("what-changed", view.settings))}
          />
        )}
        {view.kind === "report" && !view.report && (
          <InAndOut
            settings={view.settings}
            onSettings={(settings) => navigate({ kind: "report", settings, view: view.view }, { replace: true })}
            view={view.view}
            navigate={navigate}
            covered={askOpen || menuOpen}
            seq={state.seq}
            accounts={state.accounts}
            closedAccounts={state.closedAccounts ?? []}
            categories={state.categories}
            openList={openReportList}
            onPin={reports.tiles && (() => reports.pin("in-and-out", view.settings))}
          />
        )}
        {view.kind === "settings" && <SettingsPage state={state} notify={notify} reload={reload} pickFile={pickFile} section={view.section} setSection={(section, replace) => navigate({ kind: "settings", section }, { replace })} onAccountDetails={setAccountDetails} id={view.id} selectPayee={(id) => navigate({ kind: "settings", section: "payees", id }, { replace: true })} payeeTransactions={(payee) => {
          setSearch("");
          setFilters({ ...NO_FILTERS, payees: [payee] });
          filteredFrom.current = formatRoute(view);
          navigate({ kind: "transactions", tab: "all" });
        }} />}
      </main>
      </NewRowsContext.Provider>
      </div>

      {working && <ImportWorking name={working.name} size={working.size} step={working.step} />}
      {dragging && (
        <div className="drop-overlay">
          <div>Drop to import</div>
          <p>QFX, OFX, QBO or CSV files from any bank, or a Costco receipt PDF</p>
        </div>
      )}
      {state.accounts.some((a) => a.id === reconciling) && (
        <ReconcilePanel
          account={state.accounts.find((a) => a.id === reconciling)!}
          categories={state.categories}
          run={run}
          batch={batch}
          review={() => {
            const id = reconciling!;
            setReconciling(null);
            openSuggestions(id);
          }}
          open={(id) => {
            setReconciling(null);
            api.transactionDetail(id).then((d) => openTransaction(d.transaction), (e) => notify((e as Error).message, "trouble"));
          }}
          onClose={() => setReconciling(null)}
        />
      )}
      {accountDetails && (
        <AccountDetailsDialog
          accountId={accountDetails}
          onClose={() => setAccountDetails(null)}
          onSaved={async (text, actionId) => {
            setAccountDetails(null);
            await reload();
            notify(text, "done", actionId);
          }}
          onDeleted={async (text, actionId) => {
            setAccountDetails(null);
            setFilters((f) => (f.accountIds.length ? { ...f, accountIds: f.accountIds.filter((x) => x !== accountDetails) } : f));
            await reload();
            notify(text, "done", actionId);
          }}
        />
      )}
      {addingAccount && (
        <AddAccountDialog
          onClose={() => setAddingAccount(false)}
          onAdded={async (id, name, actionId) => {
            setAddingAccount(false);
            await reload();
            navigate({ kind: "transactions", accountId: id, tab: "all" });
            notify(`Added ${name}`, "done", actionId);
          }}
        />
      )}
      {choosingOrders && !orders && (
        <OrderImportDialog
          onClose={() => setChoosingOrders(false)}
          pickFile={() => {
            setChoosingOrders(false);
            pickFile();
          }}
        />
      )}
      {orders && (
        <RetailImportDialog
          preview={orders}
          pricesOff={pricesOff}
          onClose={() => {
            closeOrders();
            nextFile();
          }}
          onList={() => {
            closeOrders();
            navigate({ kind: "orders", tab: "all" });
            nextFile();
          }}
          onImport={async () => {
            await importOrders(orders.token);
            closeOrders();
          }}
        />
      )}
      {importing?.ynab && (
        <YnabImport
          preview={importing}
          accounts={[...state.accounts, ...(state.closedAccounts ?? [])]}
          categories={state.categories}
          onClose={() => {
            setImporting(null);
            nextFile();
          }}
          onDone={async (r) => {
            setImporting(null);
            notifyImport(r);
            await reload();
            nextFile();
          }}
        />
      )}
      {importing && !importing.ynab && (
        <ImportDialog
          preview={importing}
          accounts={state.accounts}
          categories={state.categories}
          onClose={() => {
            setImporting(null);
            nextFile();
          }}
          onDone={async (r) => {
            setImporting(null);
            notifyImport(r);
            await reload();
            nextFile();
          }}
        />
      )}

      {/* Inside the dialog on top, if there is one: outside it the toast couldn't be clicked. */}
      {toastBox && (topModal ? createPortal(toastBox, topModal) : toastBox)}
    </div>
    </PhoneBarContext.Provider>
    </RoleContext.Provider>
  );
}

/** The message after a command: fixed, or built from the command's result. */
type Done = string | ((result: any) => string);
type Run = (cmd: Record<string, unknown>, done?: Done) => Promise<any>;

// ---------------------------------------------------------------- connections

/** "done": a sync or connection that worked; "trouble": one that failed (shown in red, like errors). */
type Notice = "info" | "error" | "done" | "trouble";

/** Shown instead of the app when opening this household's data needs a decision (see packages/core/src/migrate.ts). */
function MigrationGate({ info, owner, onAccept }: { info: MigrationInfo; owner: boolean; onAccept: (kind: MigrationIssue["kind"]) => void }) {
  const action = {
    unreleased: { label: "Upgrade this data with the development build", note: "A copy of the data is saved next to it first, replacing any earlier copy." },
    newer: { label: "Open it with this version anyway", note: "Not recommended: this version may misread or damage what the other build wrote." },
    diverged: { label: "Open it with this version anyway", note: "Not recommended: the data may not match what this version expects." },
  } as const;
  return (
    <div className="splash">
      <div className="card" style={{ maxWidth: 520, margin: 24 }}>
        <div className="q">Is this the build you meant to run?</div>
        <p className="explain">
          Running the {info.build.channel} build {info.build.commit}.
        </p>
        <HouseholdSwitcher />
        {!owner && <p>This household needs an owner to open it after an upgrade.</p>}
        {owner && info.issues.map((i) => (
          <div key={i.kind} style={{ marginBottom: 14 }}>
            <p>{i.message}</p>
            <p className="explain">{action[i.kind].note}</p>
            <div className="buttons">
              <button onClick={() => onAccept(i.kind)}>{action[i.kind].label}</button>
            </div>
          </div>
        ))}
        <p className="explain">Nothing has been changed. To back out, stop this container and start the image you meant to run.</p>
      </div>
    </div>
  );
}
