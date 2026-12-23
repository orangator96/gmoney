import { HouseholdSwitcher, HouseholdsCard } from "./Households.tsx";
import { ApiTokensSettings } from "./ApiTokensSettings.tsx";
import { SignInSettings } from "./SignInSettings.tsx";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type RetailPreview, ApiError, api, onRefused, type Household, cursorOf, type ClosedAccount, type MigrationInfo, type MigrationIssue, money, subscribe, type ImportPreview, type Review, type State, type Tx, type TxList, type TxQuery, type InvestmentNews } from "./api.ts";
import { NewRowsContext, TransactionsView, type Batch } from "./transactions/index.ts";
import { showDate, showMoment } from "./dates.ts";
import { Categories } from "./Categories.tsx";
import { AiSettings } from "./AISettings.tsx";
import { ImportDialog, ImportSettings, ImportWorking, describeImport, historyBatch, type ImportResult } from "./ImportDialog.tsx";
import { OrdersView } from "./orders/OrdersView.tsx";
import { RetailImportDialog } from "./RetailImportDialog.tsx";
import { YnabImport } from "./YnabImport.tsx";
import { ImportCategoriesSettings } from "./ImportCategories.tsx";
import { accountLabel } from "./accountLabel.ts";
import { Sidebar, placeRoute, type Place } from "./Sidebar.tsx";
import { formatRoute, linkProps, useRoute, type Route, type SettingsSection } from "./route.ts";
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
import { PeopleSettings } from "./PeopleSettings.tsx";
import { ResetBanner } from "./ResetBanner.tsx";
import { AddAccountDialog } from "./AddAccountDialog.tsx";
import { AccountDetailsDialog } from "./AccountDetailsDialog.tsx";
import { Today } from "./Today.tsx";
import { importedText, needsFile } from "./freshness.ts";
import { NO_FILTERS, buildQuery, type ColumnFilters } from "./Filters.tsx";
import { BackupsSettings } from "./Backups.tsx";
import { DownloadsSettings } from "./Downloads.tsx";
import { clearStacks, labelFor, newActionId, putRedo, putUndo, recordAction, sendUndoable, setHousehold, takeRedo, takeUndo, type UndoEntry } from "./undo.ts";
import { PASTED_TABLE_NAME, csvFromClipboard } from "./pasteTable.ts";

/** The loaded rows and the query they answer, so bulk actions act on the list the user is looking at. */
type TxListState = { rows: Tx[]; total: number; approvable: number; query: TxQuery | null };

/** Settings in sections, one at a time: one long page of everything had become hard to find your way around. */
const SETTINGS_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "banks", label: "Banks and files" },
  { id: "categories", label: "Categories" },
  { id: "ai", label: "AI" },
  { id: "access", label: "Sign-in and tokens" },
  { id: "households", label: "Households" },
  // Only for whoever runs the server.
  { id: "people", label: "People" },
  // Downloads are for everyone; backups for whoever runs the server and a household's owner.
  { id: "backups", label: "Backups and data" },
  { id: "help", label: "Troubleshooting" },
];

/** The browser tab's title. An account goes by its sidebar name, without the bank and digits. */
function pageTitle(view: Route, state: State | null) {
  const account = view.kind === "transactions" ? state?.accounts.find((a) => a.id === view.accountId) : undefined;
  const page =
    view.kind === "today" ? "Today"
    : view.kind === "settings" ? `${SETTINGS_SECTIONS.find((t) => t.id === view.section)!.label} · Settings`
    : view.kind === "orders" ? "Store orders"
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
  const [filters, setFilters] = useState<ColumnFilters>(NO_FILTERS);
  const [list, setListState] = useState<TxListState>({ rows: [], total: 0, approvable: 0, query: null });
  const [loadingMore, setLoadingMore] = useState(false);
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
  const listRef = useRef(list);
  const listKey = useRef("");
  const generation = useRef(0);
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
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), undo ? 8000 : 4000);
  }, []);

  const queryNow = (): TxQuery | null => {
    const v = viewRef.current;
    return v.kind === "transactions" ? buildQuery(v.tab, v.accountId, searchRef.current, filtersRef.current) : null;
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
    const last = listRef.current.rows[listRef.current.rows.length - 1];
    const win = !reset && !!last && key === listKey.current;
    const lists = query
      ? Promise.all([api.transactions(query, win ? { through: cursorOf(last) } : {}), api.review(), api.transactionCounts(query.accountId)])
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
      throw e;
    }
    setGate(null);
    seqRef.current = s.seq;
    setState(s);
    if (query && lists) {
      const [page0, r, c] = await lists;
      // More than 5000 rows loaded (the server stops there): start over from the top. Rare.
      const page = win && (page0.next || (page0.rows.length === 0 && page0.total > 0)) ? await api.transactions(query) : page0;
      if (myGen !== generation.current) return;
      listKey.current = key;
      setList({ rows: page.rows, total: page.total, approvable: page.approvable, query });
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
    if (!last || !query || l.rows.length >= l.total) return "failed";
    loadingRef.current = true;
    setLoadingMore(true);
    const myGen = generation.current;
    try {
      const page = await api.transactions(query, { cursor: cursorOf(last) });
      if (myGen !== generation.current) return "failed"; // the list was refreshed or restarted meanwhile
      const now = listRef.current; // append to the list as it is now, never to the snapshot from before the request
      const known = new Set(now.rows.map((t) => t.id));
      setList({ rows: [...now.rows, ...page.rows.filter((t) => !known.has(t.id))], total: page.total, approvable: page.approvable, query: now.query });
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
    reload(true).catch((e) => notify(e.message, "error"));
  }, [view, search, filters, reload, notify]);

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
  useEffect(() => {
    if (state && view.kind === "transactions" && view.accountId && !state.accounts.some((a) => a.id === view.accountId)) navigate({ kind: "transactions", tab: "all" }, { replace: true });
    // A tracking account's own list has no Uncategorized tab.
    if (state && view.kind === "transactions" && view.tab === "uncategorized" && state.accounts.some((a) => a.id === view.accountId && a.on_budget === 0)) navigate({ ...view, tab: "all" }, { replace: true });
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
    async (cmd: Record<string, unknown>, done?: Done) => {
      try {
        const r = await api.command(cmd, newActionId());
        await reload();
        const text = done ? (typeof done === "function" ? done(r.result) : done) : undefined;
        // A rename's toast says what followed, which reads wrong after "Undid:".
        if (r.undoable) recordAction({ actionId: r.actionId, label: cmd.type === "setPayee" ? labelFor(cmd) : (text ?? labelFor(cmd)) });
        if (text) notify(text, "info", r.undoable ? r.actionId : undefined);
        return r.result;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          notify("That changed since you loaded it (maybe a sync or another device). Showing the latest; try again.", "error");
          await reload();
        } else notify((e as Error).message, "error");
      }
    },
    [reload, notify],
  );

  /** Several commands in a row (pick a category and approve, approve a selection), then one refresh. */
  const batch: Batch = useCallback(
    async (work, done) => {
      // One user motion, one action: everything the work sends can be undone together.
      const actionId = newActionId();
      let undoable = false;
      let label = "Changed";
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
        if (undoable) recordAction({ actionId, label: (typeof done === "function" ? undefined : done) ?? label });
        if (e instanceof ApiError && e.status === 409) notify("That changed since you loaded it (maybe a sync or another device). Showing the latest; try again.", "error");
        else notify((e as Error).message, "error");
      } finally {
        await reload();
      }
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
        putRedo({ actionId: r.actionId, label: entry.label });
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
    async (token: string) => {
      const r = await api.commitOrders(token);
      const n = r.added + r.updated;
      const review = r.toReview ? ` · ${r.toReview} ${r.toReview === 1 ? "charge" : "charges"} to review` : "";
      const batch = r.batchId;
      const text = n ? `Imported ${n} ${n === 1 ? "order" : "orders"}${review}` : batch ? `Order details imported${review}` : "Nothing new in these orders";
      notify(text, "done", batch ? () => undoImport(batch) : undefined);
      await reload();
    },
    [notify, reload, undoImport],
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
      setWorking({ name: file.name, size: file.size, step: "reading" });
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
  }, [notify, reload, importOrders, notifyImport]);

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
      if (!canEditRef.current || importing || document.querySelector(".modal-backdrop")) return;
      const data = e.clipboardData;
      if (!data) return;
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
  }, [addFiles, importing, notify]);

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

  const place = view.kind === "today" ? "today" : view.kind === "settings" ? "settings" : view.kind === "orders" ? "transactions" : view.accountId ? { account: view.accountId } : "transactions";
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
    go: fromMenu((pl: Place) => navigate(placeRoute(pl))),
    pickFile: fromMenu(pickFile),
    onAddAccount: fromMenu(() => setAddingAccount(true)),
    onAccountDetails: fromMenu(setAccountDetails),
    run,
  } as const;
  const bar = {
    sources: state.sources,
    redo: () => redo(),
    reload,
    notify,
    openSignIn,
    askOpen,
    viewOnly: canEdit ? undefined : open?.name,
    onAsk: fromMenu(() => setAskOpen((o) => !o)),
  };
  const barName = view.kind === "today" ? "Today" : view.kind === "settings" ? "Settings" : view.kind === "orders" ? "Store orders" : (state.accounts.find((a) => a.id === view.accountId)?.name ?? "Transactions");
  const hidden = (
    <input ref={picker} type="file" hidden multiple accept=".ofx,.qfx,.qbo,.csv,.tsv,.txt,.zip,text/csv,application/zip" onChange={(e) => {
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
          back={view.kind === "orders" ? () => navigate({ kind: "transactions", tab: "review" }) : undefined}
          open={menuOpen}
          setOpen={setMenuOpen}
          undo={() => undo()}
          viewOnly={bar.viewOnly}
          titleSlot={setBarTitle}
          actionsSlot={setBarActions}
          menu={<Sidebar {...sidebar} menu={{ onClose: () => setMenuOpen(false), extra: <MenuTools {...bar} /> }} />}
        />
      ) : (
        <TopBar {...bar} undo={() => undo()} />
      )}
      <ResetBanner page={formatRoute(view)} />
      {askOpen && (
        <AskGlen
          onClose={() => setAskOpen(false)}
          settings={() => navigate({ kind: "settings", section: "ai" })}
          openTransaction={openTransaction}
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
            list={list}
            loadingMore={loadingMore}
            loadMore={loadMore}
            search={search}
            onSearch={setSearch}
            filters={filters}
            onFilters={setFilters}
            accounts={state.accounts}
            notify={notify}
            reload={reload}
            hold={hold}
            review={review}
            counts={counts}
            tab={view.tab}
            onTab={(tab) => navigate({ ...view, tab })}
            account={state.accounts.find((a) => a.id === view.accountId)}
            categories={state.categories}
            run={run}
            batch={batch}
            onAccountDetails={setAccountDetails}
            closedAccounts={state.closedAccounts}
            openTx={openTx}
            onOpened={() => setOpenTx(null)}
          />
        )}
        {view.kind === "orders" && (
          <OrdersView
            tab={view.tab}
            onTab={(tab) => navigate({ kind: "orders", tab })}
            seq={state.seq}
            pickFile={pickFile}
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
          />
        )}
        {view.kind === "settings" && <Connections state={state} notify={notify} reload={reload} pickFile={pickFile} section={view.section} setSection={(section, replace) => navigate({ kind: "settings", section }, { replace })} onAccountDetails={setAccountDetails} />}
      </main>
      </NewRowsContext.Provider>
      </div>

      {working && <ImportWorking name={working.name} size={working.size} step={working.step} />}
      {dragging && (
        <div className="drop-overlay">
          <div>Drop to import</div>
          <p>QFX, OFX, QBO or CSV files from any bank</p>
        </div>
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
      {orders && (
        <RetailImportDialog
          preview={orders}
          onClose={() => {
            setOrders(null);
            nextFile();
          }}
          onList={() => {
            setOrders(null);
            navigate({ kind: "orders", tab: "all" });
            nextFile();
          }}
          onImport={async () => {
            await importOrders(orders.token);
            setOrders(null);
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

function Connections({ state, notify, reload, pickFile, section, setSection, onAccountDetails }: { state: State; notify: (t: string, k?: Notice) => void; reload: () => Promise<void>; pickFile: () => void; section: SettingsSection; setSection: (s: SettingsSection, replace?: boolean) => void; onAccountDetails: (id: string) => void }) {
  const [settings, setSettings] = useState<{ id: string; name: string } | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [batches, setBatches] = useState<any[]>([]);
  const [simDay, setSimDay] = useState("");
  const [addingSource, setAddingSource] = useState(false);
  const serverOwner = !!useContext(UserContext)?.serverOwner;
  const canEdit = useCanEdit();
  const owner = useIsOwner();
  // Some sections aren't for everyone; anyone else at such an address goes to Settings.
  const allowed = (id: SettingsSection) => (id === "people" ? serverOwner : true);
  useEffect(() => {
    if (!allowed(section)) setSection("banks", true);
  }, [section, serverOwner, owner]);
  useEffect(() => {
    api.batches().then(setBatches).catch(() => {});
  }, [state.seq]);

  const describeOrders = (s: any) => (s ? `Amazon orders: ${s.orders.added} new, ${s.orders.updated} updated` : "");
  const describe = (s: any) => (s ? `${s.created} new, ${s.autoMatched} matched, ${s.updatedByBank} updated${s.transferSuggestions ? `, ${s.transferSuggestions} transfer(s) to review` : ""}${s.pendingRemoved ? `, ${s.pendingRemoved} pending dropped` : ""}` : "");

  return (
    <section>
      <header className="page settings-head">
        <h1>Settings</h1>
      </header>
      <nav className="tabs settings-tabs" aria-label="Settings sections">
        {SETTINGS_SECTIONS.filter((t) => allowed(t.id)).map((t) => (
          <a key={t.id} aria-current={section === t.id ? "page" : undefined} {...linkProps({ kind: "settings", section: t.id }, () => setSection(t.id))}>
            {t.label}
          </a>
        ))}
      </nav>
      {section === "banks" && (
        <>
          <h2>Bank connections</h2>
          {state.sources.map((s) => (
            <div key={s.id} className="card">
              <div className="row">
                {s.last_error && <img src="/glen-puzzled.svg" alt="Glen the gator looking puzzled" width={56} className="glen-inline" />}
                <div className="grow">
                  <b>{s.name}</b>
                  <div className="sub">
                    {s.last_error ? <span className="warn">Last sync failed: {s.last_error}</span> : s.last_sync_at ? `Last synced ${showMoment(String(s.last_sync_at))}` : "Not synced yet"}
                  </div>
                  <div className="sub">
                    Add, fix or remove the banks it shares in{" "}
                    <a href="https://beta-bridge.simplefin.org/my-account" target="_blank" rel="noopener noreferrer">
                      your SimpleFIN account
                    </a>
                    .
                  </div>
                </div>
                {canEdit && <div className="buttons">
                  <input className="small" placeholder="Simulated day (testing)" value={simDay} onChange={(e) => setSimDay(e.target.value)} title="Only for testing against the mock server: sync as if today were this date (YYYY-MM-DD)" />
                  <button
                    className="primary"
                    disabled={busy === s.id}
                    onClick={async () => {
                      setBusy(s.id);
                      try {
                        const r = await api.sync(s.id, simDay ? { today: simDay } : {});
                        notify(`Synced: ${describe(r.summary)}`, "done");
                      } catch (e) {
                        notify((e as Error).message, "trouble");
                      } finally {
                        setBusy(null);
                        reload();
                      }
                    }}
                  >
                    {busy === s.id ? "Syncing…" : "Sync now"}
                  </button>
                </div>}
              </div>
            </div>
          ))}

          {!owner ? (
            state.sources.length === 0 && <p className="sub">Only an owner of this household can connect a bank.</p>
          ) : state.sources.length > 0 && !addingSource ? (
            <div className="card compact">
              <span className="grow sub">Another SimpleFIN Bridge account, or a second login?</span>
              <button className="link" onClick={() => setAddingSource(true)}>
                Add a SimpleFIN connection
              </button>
            </div>
          ) : (
          <div className={`card${state.sources.length === 0 && state.fileAccounts.length === 0 ? " with-glen" : ""}`}>
            {state.sources.length === 0 && state.fileAccounts.length === 0 && <img className="glen-side" src="/glen-wave.svg" alt="Glen the gator holding up a gold coin" width={104} />}
            <b>Connect SimpleFIN</b>
            <p className="sub">Create a setup token in SimpleFIN Bridge and paste it here. It's exchanged once for a private access link, which is stored encrypted on this server.</p>
            <div className="row">
              <input className="grow" placeholder="Setup token" value={token} onChange={(e) => setToken(e.target.value)} />
              <button
                className="primary"
                disabled={!token || busy === "connect"}
                onClick={async () => {
                  setBusy("connect");
                  try {
                    const r = await api.connect(token.trim());
                    setToken("");
                    setAddingSource(false);
                    notify(`Connected. First sync: ${describe(r.firstSync?.summary)}`, "done");
                  } catch (e) {
                    notify((e as Error).message, "trouble");
                  } finally {
                    setBusy(null);
                    reload();
                  }
                }}
              >
                {busy === "connect" ? "Connecting…" : "Connect"}
              </button>
            </div>
          </div>
          )}

          <h2>Files from your bank</h2>
          <p className="hint">For banks that can't connect safely: download transactions from the bank's site and drop the file anywhere in gmoney. QFX, OFX and QBO files work best; CSV works too. Overlapping files are fine: nothing is imported twice.</p>
          {state.fileAccounts.map((f) => {
            const stale = needsFile(f);
            return (
              <div key={f.account_id} className="card compact">
                <div className="grow">
                  <b>{f.account_name}</b>
                  <div className={`sub ${stale ? "warn" : ""}`}>{importedText(f)}{f.last_import_at && f.last_through ? `, through ${showDate(f.last_through)}` : ""}{f.synced ? " · also syncs through SimpleFIN" : ""}</div>
                </div>
                {f.download_url && (
                  <a className="button-link" href={f.download_url} target="_blank" rel="noreferrer noopener">
                    Download page ↗
                  </a>
                )}
                {canEdit && (
                  <button className="link" onClick={() => setSettings({ id: f.account_id, name: f.account_name })}>
                    Settings
                  </button>
                )}
              </div>
            );
          })}
          {canEdit && (
            <div className="card compact">
              <span className="grow sub">Drop a file anywhere, or</span>
              <button className="primary" onClick={pickFile}>
                Choose a file
              </button>
            </div>
          )}
          {settings && <ImportSettings accountId={settings.id} accountName={settings.name} notify={notify} onClose={() => { setSettings(null); reload(); }} />}

          <fieldset className="plain" disabled={!canEdit}>
            <ImportCategoriesSettings seq={state.seq} categories={state.categories} notify={notify} reload={reload} />

            <ClosedAccountsCard closed={state.closedAccounts ?? []} notify={notify} reload={reload} onDetails={onAccountDetails} />
          </fieldset>
        </>
      )}

      {section === "categories" && (
        <Categories seq={state.seq} notify={notify} reload={reload} />
      )}

      {section === "ai" && <AiSettings notify={notify} showGlen={!state.sources.some((s) => s.last_error) && state.sources.length + state.fileAccounts.length > 0} />}
      {section === "access" && (
        <>
          <SignInSettings notify={notify} />
          <ApiTokensSettings notify={notify} />
        </>
      )}

      {section === "households" && <HouseholdsCard notify={notify} />}
      {section === "people" && serverOwner && <PeopleSettings notify={notify} />}
      {section === "backups" && (
        <div className="tw:flex tw:flex-col tw:gap-8">
          {(serverOwner || owner) && <BackupsSettings notify={notify} />}
          <DownloadsSettings notify={notify} accounts={[...state.accounts, ...(state.closedAccounts ?? [])]} />
        </div>
      )}
      {section === "help" && (owner ? <DebugBundleCard notify={notify} /> : <p className="sub">Only an owner of this household can make a debug bundle.</p>)}

      {section === "banks" && batches.length > 0 && (
        <>
          <h2>Recent imports</h2>
          <table className="register">
            <thead>
              <tr>
                <th>When</th>
                <th>Result</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id} className={b.undone ? "muted" : ""}>
                  <td className="d">{showMoment(String(b.started_at))}</td>
                  <td>
                    {b.undone ? "Undone" : String(b.source).startsWith("retail:") ? describeOrders(b.summary) : describe(b.summary)}
                    {String(b.source).startsWith("file:") && <span className="sub"> · file</span>}
                  </td>
                  <td className="actions">
                    {!b.undone && canEdit && (
                      <button
                        className="link"
                        onClick={async () => {
                          try {
                            const r = await api.undoBatch(b.id);
                            notify(`Import undone (${r.result.kept} edited transaction(s) kept)`);
                          } catch (e) {
                            notify((e as Error).message, "error");
                          }
                          reload();
                        }}
                      >
                        Undo
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function download(href: string, fileName: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  a.click();
}

/** A scrubbed copy of the database for reproducing a problem, without sharing anyone's real money. */
function DebugBundleCard({ notify }: { notify: (t: string, k?: Notice) => void }) {
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(false);
  const [made, setMade] = useState<Awaited<ReturnType<typeof api.debugBundle>> | null>(null);
  return (
    <>
      <h2>Troubleshooting</h2>
      <div className="card">
        <b>Debug bundle</b>
        <p className="sub">
          A copy of your data with everything personal scrubbed out: names, descriptions and memos become made-up words, account numbers and bank ids are replaced, amounts are scaled and dates moved by amounts that aren't recorded anywhere, and bank credentials are left out. What links to what, how things matched and what you decided in review all stay, so a problem can be reproduced and fixed.
        </p>
        <div className="row">
          <label className="sub grow">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep exact amounts (only when a problem depends on the cents)
          </label>
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const bundle = await api.debugBundle(keep);
                setMade(bundle);
                // Saved at once, even if the screen was left while it was being made.
                download(bundle.download, bundle.fileName);
              } catch (e) {
                notify((e as Error).message, "trouble");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Making…" : "Make a debug bundle"}
          </button>
        </div>
        {made && (
          <div className="bundle-made">
            <ul className="sub">
              {made.report.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <div className="row">
              <span className="grow sub">
                Downloaded {made.fileName} · {(made.bytes / 1024).toFixed(0)} KB
              </span>
              <a className="button-link" href={made.download} download={made.fileName}>
                Download again
              </a>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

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

/** Closed accounts, hidden from the sidebar, with Reopen and Details (where Delete is). Shown only when there are some. */
function ClosedAccountsCard(p: { closed: ClosedAccount[]; notify: (t: string, k?: Notice, undo?: string) => void; reload: () => Promise<void>; onDetails: (id: string) => void }) {
  const closed = p.closed;
  if (!closed.length) return null;
  return (
    <>
      <h2>Closed accounts</h2>
      <p className="hint">Hidden from the sidebar, with all their history kept. Their transactions still show in Transactions and in search.</p>
      {closed.map((a) => (
        <div key={a.id} className="card compact">
          <div className="grow">
            <b>{a.name}</b>
            <div className="sub">
              {[a.institution, a.closed_on ? `Closed ${showDate(a.closed_on)}` : "Closed", a.balance !== 0 ? `balance ${money(a.balance)}` : null].filter(Boolean).join(" · ")}
            </div>
          </div>
          <button
            onClick={async () => {
              try {
                const r = await sendUndoable({ type: "updateAccount", id: a.id, version: a.version, closed: false }, `Reopened ${a.name}`);
                await p.reload();
                p.notify(`Reopened ${a.name}`, "done", r.undoable ? r.actionId : undefined);
              } catch (e) {
                p.notify((e as Error).message, "error");
              }
            }}
          >
            Reopen
          </button>
          <button className="link" onClick={() => p.onDetails(a.id)}>
            Details
          </button>
        </div>
      ))}
    </>
  );
}
