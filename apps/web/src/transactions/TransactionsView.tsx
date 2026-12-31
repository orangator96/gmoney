import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, num, saveDownload, txQueryParams, type Account, type Category, type PayeeInfo, type Review, type ReviewProposal, type Sort, type Suggestion, type Tx, type TxList, type TxQuery, type SelectionRow } from "../api.ts";
import { Icon } from "../Icons.tsx";
import { FilterChips, buildQuery, filtersOn, type ColumnFilters } from "../Filters.tsx";
import { keepInPlace } from "../keepInPlace.ts";
import { MID, PHONE, PINNABLE, WIDE, useMedia } from "../layout.ts";
import { PhoneBarContext } from "../phoneBar.ts";
import { Button } from "../ui/button.tsx";
import { Modal } from "../ui/modal.tsx";
import { makeNewCategory, type NewCategory } from "../categoryPaths.ts";
import { AddForm, AddRow } from "./AddRow.tsx";
import { SortChip, SortSelect } from "./sorting.tsx";
import { NO_SELECTION, useBulkActions, type Selection } from "./bulk.ts";
import { BulkBar } from "./BulkBar.tsx";
import { DeleteDialog } from "./DeleteDialog.tsx";
import { MergeDialog } from "./MergeDialog.tsx";
import { MoveDialog } from "./MoveDialog.tsx";
import { Header, TabsRow } from "./Header.tsx";
import { PhoneFilters } from "./PhoneHead.tsx";
import { PhoneSearch } from "../table/Search.tsx";
import { useRowHeight } from "../table/RowHeight.tsx";
import { PhoneList, PhoneRow } from "./PhoneList.tsx";
import { Row, type RowHandlers } from "./Row.tsx";
import type { ShortcutsHandle } from "../table/Shortcuts.tsx";
import { approval, blocked, canCategorize, canUnapprove, needsApprove, payeeName, pickable, ruleRow } from "./rowState.ts";
import { splitGuess } from "./StoreOrder.tsx";
import { FindTransfer } from "./FindTransfer.tsx";
import { RuleIdeas } from "./RuleIdeas.tsx";
import { useCanEdit } from "../access.ts";
import { TransactionDetail } from "./TransactionDetail.tsx";
import type { FilterColumn } from "./ColumnFilter.tsx";
import { TransactionList, type TableLayout } from "./TransactionList.tsx";
import { useRowWindow } from "../table/useRowWindow.ts";
import { notForTable } from "../table/keys.ts";
import { transferDone } from "./transfers.ts";
import type { Batch, Run } from "./types.ts";

/** Fetch the next page when the rendered rows come this close to the end of what's loaded. */
const LOAD_AHEAD = 50;
const PIN_KEY = "gmoney.detailsPinned";

/**
 * The Transactions screen (docs/mockups/Transactions.dc.html): every account's transactions in one table, with
 * To review (everything not yet approved, plus anything that needs a decision), All and Uncategorized. Keyboard
 * first: J/K move, C category, A or Enter approve, Tab complete then next row, S split, X select, / search. Choosing a
 * category never approves.
 * With an account given it shows just that account. The list is paged: only what has been scrolled to is loaded, and
 * only the rows near the viewport are rendered. Search, select all and the bulk actions work on the whole list.
 */
export function TransactionsView(p: {
  list: { rows: Tx[]; total: number; approvable: number; query: TxQuery | null };
  loadingMore: boolean;
  /** This account's or tab's list hasn't arrived, so `list` is empty. */
  loading: boolean;
  /** It couldn't be loaded. */
  failed: boolean;
  onRetry: () => void;
  loadMore: () => Promise<"ok" | "busy" | "failed">;
  search: string;
  onSearch: (text: string) => void;
  filters: ColumnFilters;
  onFilters: (f: ColumnFilters) => void;
  /** The list's order; null is newest first. */
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
  accounts: Account[];
  /** `undo`: an action id, to put an Undo button on the toast. */
  notify: (text: string, kind?: "info" | "error" | "done" | "trouble", undo?: string) => void;
  reload: () => Promise<void>;
  hold: (on: boolean) => void;
  review: Review | null;
  counts: { review: number; uncategorized: number } | null;
  tab: TxList;
  onTab: (t: TxList) => void;
  account?: Account;
  categories: Category[];
  run: Run;
  batch: Batch;
  /** For naming a closed account in filters and transfers. */
  closedAccounts?: { id: string; name: string }[];
  /** Open an account's details panel (the Details button on an account's page). */
  onAccountDetails?: (id: string) => void;
  onReconcile?: (id: string) => void;
  /** The way to what assistants suggested, shown above the list. */
  suggestions?: ReactNode;
  /** A transaction to show in the details panel (one Ask Glen cited); a new `n` asks again. */
  openTx?: { tx: Tx; n: number } | null;
  onOpened: () => void;
  /** Show a row on its account's page, with its details. */
  onGoTo: (t: Tx) => void;
}) {
  const canEdit = useCanEdit();
  const phone = useMedia(PHONE);
  const bar = useContext(PhoneBarContext);
  const serverRows = p.list.rows;
  const total = p.list.total;
  // Rows the user just approved or categorized here stay where they were, even once the list's filter no longer
  // matches them (To review, Status: To review, Uncategorized), so the rows below don't jump up. They go when the
  // user moves on: a new tab, search or filter, or leaving the screen.
  const [kept, setKept] = useState<Set<string>>(() => new Set());
  const keep = (ids: string[]) => setKept((k) => (ids.every((id) => k.has(id)) ? k : new Set([...k, ...ids])));
  const [keptFresh, setKeptFresh] = useState<Map<string, Tx | null>>(new Map());
  // What the server answered for a row approved or unapproved here, shown while the list still holds an older copy of
  // it: an approved row leaves To review, and is fetched by id only after that.
  const [answered, setAnswered] = useState<Map<string, { older: Set<number>; row: Tx }>>(() => new Map());
  const shownRef = useRef<Tx[]>([]);
  const rows = useMemo(() => {
    if (p.loading) return (shownRef.current = serverRows);
    const out = keepInPlace(serverRows, shownRef.current, kept, keptFresh, !!p.sort).map((t) => {
      const a = answered.get(t.id);
      return a?.older.has(t.version) ? a.row : t;
    });
    shownRef.current = out;
    return out;
  }, [serverRows, kept, keptFresh, answered, p.sort, p.loading]);
  // Kept rows the list no longer holds are fetched by id, so they show their new state (approved, categorized).
  useEffect(() => {
    const here = new Set(serverRows.map((t) => t.id));
    const missing = [...kept].filter((id) => !here.has(id));
    if (!missing.length) return;
    let live = true;
    api
      .transactions({ ids: missing }, { limit: missing.length })
      .then((r) => live && setKeptFresh(new Map(missing.map((id) => [id, r.rows.find((x) => x.id === id) ?? null]))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [serverRows, kept]);
  /** A list whose rows leave it once approved: here the cursor moves on by itself after an approve. */
  const reviewList = p.tab === "review" || p.filters.status === "review";
  const [cursor, setCursor] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>(NO_SELECTION);
  const [picking, setPicking] = useState<string | null>(null);
  // Rows whose approval (or its taking back) is on its way to the server: their check says so at once.
  const [saving, setSaving] = useState<Set<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const [splitting, setSplitting] = useState<string | null>(null);
  const [finding, setFinding] = useState<Tx | null>(null);
  // The details panel follows the cursor row; a click on a row only moves the cursor, D or the row's button opens it.
  const [detailOpen, setDetailOpen] = useState(false);
  const [bulkPicking, setBulkPicking] = useState(false);
  const [text, setText] = useState(p.search);
  const searchBox = useRef<HTMLInputElement>(null);
  // One line per row (bank description on hover, chips as dots), remembered on this browser.
  const [compact, density] = useRowHeight();
  const searching = p.search !== "";
  // On a phone the search box takes the title's place, only while it's asked for.
  const [searchOpen, setSearchOpen] = useState(searching);
  const filtered = filtersOn(p.filters);
  const [open, setOpen] = useState<FilterColumn | null>(null);
  const setFilter = (patch: Partial<ColumnFilters>) => {
    setOpen(null);
    p.onFilters({ ...p.filters, ...patch });
  };

  // ---- adding by hand: the add row, and the rows saved from it, kept in view until the user moves on
  const [adding, setAdding] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  const [payees, setPayees] = useState<PayeeInfo[]>([]);
  const [saved, setSaved] = useState<Tx[]>([]);
  const [fresh, setFresh] = useState<Map<string, Tx | null>>(new Map());
  const [editReq, setEditReq] = useState<{ id: string; n: number } | null>(null);
  const savedRef = useRef<Tx[]>([]);
  savedRef.current = saved;
  const savedQuery = useRef<TxQuery | null>(null);
  const wide = useMedia(WIDE);
  const mid = useMedia(MID);
  // Narrower than `wide` the panel floats over the list, unless it's pinned beside it. Remembered on this browser.
  const pinnable = useMedia(PINNABLE);
  const [pinned, setPinned] = useState(() => localStorage.getItem(PIN_KEY) === "1");
  const togglePin = () => {
    setPinned(!pinned);
    localStorage.setItem(PIN_KEY, pinned ? "0" : "1");
  };
  const loadPayees = () => {
    api.payees().then(setPayees).catch(() => {});
  };
  const shortcuts = useRef<ShortcutsHandle>(null);
  const openAdd = () => {
    // The add row needs the table's full width. Details opened while adding float over it instead (`docked`).
    setDetailOpen(false);
    setAdding(true);
    setFocusTick((n) => n + 1);
    loadPayees();
  };
  /** Moving on: saved rows the list's tab, search or filters hide get one note, then the pinned rows go. */
  const settle = async () => {
    const rowsSaved = savedRef.current;
    const was = savedQuery.current;
    setSaved([]);
    if (!rowsSaved.length || !was) return;
    const hidden: Tx[] = [];
    for (const t of rowsSaved) {
      try {
        const r = await api.transactions({ ...was, ids: [t.id] }, { limit: 1 });
        if (r.total === 0) hidden.push(t);
      } catch {
        /* a failed check just skips the note */
      }
    }
    if (hidden.length === 1) p.notify(`Added ${hidden[0].payee ?? "it"}, but the current filters hide it`);
    else if (hidden.length > 1) p.notify(`Added ${hidden.length} transactions the current filters hide`);
  };
  const closeAdd = () => {
    setAdding(false);
    settle();
  };
  const onSaved = (t: Tx) => {
    savedQuery.current = buildQuery(p.tab, p.account?.id, p.search, p.filters);
    // Keep the ref current now: Save calls onSaved and onClose in the same tick, and settle() reads the ref.
    const next = [t, ...savedRef.current.filter((x) => x.id !== t.id)].slice(0, 50);
    savedRef.current = next;
    setSaved(next);
    loadPayees();
    p.reload();
  };
  // Saved rows the loaded list doesn't hold (a filtered tab, an old date) are fetched by id so they stay current.
  useEffect(() => {
    const missing = saved.filter((s) => !rows.some((r) => r.id === s.id)).map((s) => s.id);
    if (!missing.length) return;
    let live = true;
    api
      .transactions({ ids: missing }, { limit: 50 })
      .then((r) => live && setFresh(new Map(missing.map((id) => [id, r.rows.find((x) => x.id === id) ?? null]))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [rows, saved]);
  const pinnedRows = useMemo(
    () => saved.filter((s) => !rows.some((r) => r.id === s.id)).map((s) => (fresh.has(s.id) ? fresh.get(s.id)! : s)).filter((t): t is Tx => !!t),
    [saved, rows, fresh],
  );
  useEffect(() => {
    if (editReq) setEditReq(null);
  }, [editReq]);

  // Search: typed text goes to the server after a short pause; Escape in the box clears it at once.
  useEffect(() => {
    const t = text.trim();
    if (t === p.search) return;
    const id = window.setTimeout(() => p.onSearch(t), 250);
    return () => window.clearTimeout(id);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  // Suggestions: the question shows on the newer row; the row it points at gets a note.
  const { suggestionFor, pointedAt } = useMemo(() => {
    const suggestionFor = new Map<string, Suggestion>();
    const pointedAt = new Map<string, Suggestion>();
    for (const s of p.review?.suggestions ?? []) {
      suggestionFor.set(s.transaction.id, s);
      pointedAt.set(s.other.id, s);
    }
    return { suggestionFor, pointedAt };
  }, [p.review]);
  // Glen's "same as …?" question per row: an open, current look-alike payee proposal on a row still waiting.
  const lookalikes = useMemo(() => {
    const m = new Map<string, ReviewProposal>();
    for (const pr of p.review?.proposals ?? []) if (pr.kind === "payee_merge" && pr.transactionId && !pr.stale && pr.otherPayee) m.set(pr.transactionId, pr);
    return m;
  }, [p.review]);
  // An assistant's open, current change per row, asked under it.
  const changes = useMemo(() => {
    const m = new Map<string, ReviewProposal>();
    for (const pr of p.review?.proposals ?? []) if (pr.kind === "change" && pr.transactionId && !pr.stale) m.set(pr.transactionId, pr);
    return m;
  }, [p.review]);
  // An assistant's open, current split proposal per row: shown in the category cell as the split, accepted by approving.
  const splitProposals = useMemo(() => {
    const m = new Map<string, ReviewProposal>();
    for (const pr of p.review?.proposals ?? []) if (pr.kind === "split" && pr.transactionId && !pr.stale && pr.parts) m.set(pr.transactionId, pr);
    return m;
  }, [p.review]);
  // Rows whose open category guess is a store order's, for the mark that says so.
  const orderGuesses = useMemo(() => new Set((p.review?.proposals ?? []).filter((pr) => pr.kind === "category" && pr.origin.kind === "order").map((pr) => pr.transactionId)), [p.review]);
  const ruleOf = (t: Tx) => ruleRow(t, suggestionFor.has(t.id));
  const pickableTx = (t: Tx) => pickable(ruleOf(t));

  // A new search, tab or filter starts the list over: clear the cursor and the selection.
  useEffect(() => {
    setCursor(null);
    setSel(NO_SELECTION);
    setPicking(null);
    setSplitting(null);
    setOpen(null);
    setKept(new Set());
    setKeptFresh(new Map());
    setAnswered(new Map());
    settle();
  }, [p.tab, p.search, p.filters, p.sort, p.account?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A transaction another screen asked to show (Ask Glen's cited rows): pinned at the top, with its details panel open.
  // It has to come after the effect above, which starts a list over: asking often changes the list too.
  useEffect(() => {
    const t = p.openTx?.tx;
    if (!t) return;
    setSaved((s) => (s.some((x) => x.id === t.id) ? s : [t, ...s]));
    setCursor(t.id);
    setDetailOpen(true);
    p.onOpened(); // once: coming back to this screen later must not open it again
  }, [p.openTx]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the cursor on a row that's still listed (else the row now at its place); drop checks for rows that left.
  const cursorAt = useRef(0);
  useEffect(() => {
    const i = cursor ? rows.findIndex((t) => t.id === cursor) : -1;
    if (i >= 0) cursorAt.current = i;
    else if (cursor && !savedRef.current.some((s) => s.id === cursor)) setCursor(rows[Math.min(cursorAt.current, rows.length - 1)]?.id ?? null);
    const here = new Set(rows.map((t) => t.id));
    setSel((s) => {
      // A whole-search selection keeps every exception, loaded or not: the server subtracts them from the query.
      if (s.kind !== "ids") return s;
      const kept = [...s.ids].filter((id) => here.has(id));
      if (kept.length === s.ids.size) return s;
      return { kind: "ids", ids: new Set(kept) };
    });
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  /** In a review list, approving the cursor row moves the cursor to the next row, as if the row had left. */
  const advanceFrom = (id: string) => {
    if (!reviewList || cursor !== id) return;
    const i = rows.findIndex((r) => r.id === id);
    if (i >= 0 && i < rows.length - 1) setCursor(rows[i + 1].id);
  };
  /** A change the server refused leaves the cursor on its row, so "try again" means that row. */
  const backTo = (id: string) => {
    setCursor(id);
    setPicking(null);
  };
  /** Run an approve or unapprove, marking its row until the answer is shown. A second press meanwhile does nothing. */
  const whileSaving = (t: Tx, work: () => Promise<any>) => {
    inFlight.current.add(t.id);
    setSaving(new Set(inFlight.current));
    return work().then((row: Tx | undefined) => {
      if (row) setAnswered((m) => new Map(m).set(t.id, { older: new Set([...(m.get(t.id)?.older ?? []), t.version]), row }));
      return row;
    }).finally(() => {
      inFlight.current.delete(t.id);
      setSaving(new Set(inFlight.current));
    });
  };
  const approveOne = (t: Tx) => {
    if (inFlight.current.has(t.id)) return Promise.resolve();
    const r = ruleOf(t);
    if (blocked(r)) return p.run({ type: "approve", id: t.id, version: t.version }); // the server says what to fix first
    if (!needsApprove(r)) return Promise.resolve();
    // An order's split with a part that has no category yet can't be approved: fill it in first.
    if (splitGuess(t, splitProposals.get(t.id))?.unfilled) {
      if (phone) setDetailOpen(false);
      setSplitting(t.id);
      return Promise.resolve();
    }
    keep([t.id]);
    const moved = reviewList && cursor === t.id;
    advanceFrom(t.id);
    // The cursor moves on at once. A refused approval brings it back, so "try again" means this row.
    return whileSaving(t, () => p.run(approval(r), undefined, `Couldn't approve ${payeeName(t)}`)).then((res) => {
      if (res === undefined && moved) setCursor(t.id);
    });
  };

  /** Take an approval back. The row stays where it is, waiting again. */
  const unapproveOne = (t: Tx) => {
    if (!canUnapprove(ruleOf(t)) || inFlight.current.has(t.id)) return;
    keep([t.id]);
    return whileSaving(t, () => p.run({ type: "unapprove", id: t.id, version: t.version }, undefined, `Couldn't unapprove ${payeeName(t)}`));
  };

  /** Set the category, without approving; `next` moves the cursor to the following row first. */
  const pick = async (t: Tx, categoryId: string | null, opts: { next?: boolean }, create?: NewCategory) => {
    setPicking(null);
    keep([t.id]);
    if (opts.next) {
      const i = rows.findIndex((r) => r.id === t.id);
      const nxt = rows[i + 1];
      setCursor(nxt?.id ?? t.id);
      if (nxt && pickableTx(nxt)) setPicking(nxt.id);
    }
    const ok = await p.batch(async (exec) => {
      // A new category and its use are one action, so one undo takes both back.
      if (create) categoryId = await makeNewCategory(create, async (cmd) => (await exec(cmd)).id);
      if (categoryId !== t.category_id || t.category_source !== "user") await exec({ type: "categorize", id: t.id, version: t.version, categoryId });
    });
    if (!ok) backTo(t.id);
  };

  /** The picker was left without a choice: close it, or (Tab) open the next row's. Nothing is changed. */
  const skip = (t: Tx, next: boolean) => {
    const nxt = next ? rows[rows.findIndex((r) => r.id === t.id) + 1] : undefined;
    if (nxt) setCursor(nxt.id);
    setPicking(nxt && pickableTx(nxt) ? nxt.id : null);
  };

  /** A transfer with another account, from the same picker: links its other side there, or adds it. */
  const transfer = async (t: Tx, accountId: string, opts: { next?: boolean }) => {
    setPicking(null);
    if (p.sort) keep([t.id]);
    if (opts.next) {
      const i = rows.findIndex((r) => r.id === t.id);
      const nxt = rows[i + 1];
      setCursor(nxt?.id ?? t.id);
      if (nxt && pickableTx(nxt)) setPicking(nxt.id);
    }
    let added = false;
    const ok = await p.batch(
      async (exec) => {
        added = !!(await exec({ type: "markTransfer", id: t.id, version: t.version, accountId })).added;
      },
      () => transferDone(t.amount, accountLabel(accountId), added),
    );
    if (!ok) backTo(t.id);
  };

  /** Show the other side of a linked transfer, on its account's page. */
  const otherSide = (t: Tx) => {
    if (!t.transfer_peer_id) return;
    api.transactionDetail(t.transfer_peer_id).then(
      (d) => p.onGoTo(d.transaction),
      (e) => p.notify((e as Error).message, "error"),
    );
  };

  // ---- selection
  const checkedCount = sel.kind === "ids" ? sel.ids.size : Math.max(0, total - sel.except.size);
  // A kept row the list's query no longer matches isn't part of a "select all matching", so it doesn't show checked.
  const serverIds = useMemo(() => new Set(serverRows.map((t) => t.id)), [serverRows]);
  const isChecked = (id: string) => (sel.kind === "ids" ? sel.ids.has(id) : serverIds.has(id) && !sel.except.has(id));
  const toggleCheck = (id: string) =>
    setSel((s) => {
      const set = new Set(s.kind === "ids" ? s.ids : s.except);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      return s.kind === "ids" ? { kind: "ids", ids: set } : { kind: "matching", except: set };
    });
  const allLoadedChecked = sel.kind === "matching" || (rows.length > 0 && sel.ids.size === rows.length);
  const offerAllMatching = sel.kind === "ids" && sel.ids.size === rows.length && total > serverRows.length;

  // ---- bulk actions: approve or categorize hand-picked rows, a whole search, or everything waiting
  const query: TxQuery = buildQuery(p.tab, p.account?.id, p.search, p.filters, p.sort);
  const { progress, remove, bulk, resolve, mergeChecked, checkedDuplicates, plan, planTransfers, linkPlanned, cancelPlan } = useBulkActions({
    rows,
    sel,
    setSel,
    // The query the shown list and its total came from: right after a new search or tab the screen can still be
    // showing the old list, and the count check must never pass against a different query's rows.
    query: p.list.query ?? query,
    total,
    review: p.review,
    suggestionFor,
    pointedAt,
    ruleOf,
    keep,
    onStart: () => setBulkPicking(false),
    notify: p.notify,
    reload: p.reload,
    hold: p.hold,
  });
  const [deleting, setDeleting] = useState<SelectionRow[] | null>(null);
  const deleteChecked = async () => {
    try {
      const resolved = await resolve(sel);
      if (resolved?.length) setDeleting(resolved);
    } catch (e) {
      p.notify((e as Error).message, "error");
    }
  };
  const [merging, setMerging] = useState<[Tx, Tx] | null>(null);
  /** The rows the Move dialog is open for. */
  const [moving, setMoving] = useState<{ ids: string[]; fromSelection: boolean } | null>(null);
  const moveChecked = async () => {
    try {
      const resolved = await resolve(sel);
      if (resolved?.length) setMoving({ ids: resolved.map((r) => r.id), fromSelection: true });
    } catch (e) {
      p.notify((e as Error).message, "error");
    }
  };
  /** Loaded rows asking "Same as …?": check them all, then uncheck any that aren't. */
  const loadedDuplicateRows = rows.filter((t) => suggestionFor.get(t.id)?.kind === "duplicate");
  const selectDuplicates = () => setSel({ kind: "ids", ids: new Set(loadedDuplicateRows.map((t) => t.id)) });
  const approveChecked = () => bulk(sel, { approve: true });
  const unapproveChecked = () => bulk(sel, { unapprove: true });
  const keepDateChecked = () => bulk(sel, { keepDate: true });
  // A whole list that isn't all loaded may hold some further down, so it always offers it; only those rows are changed.
  const dateChanged = (sel.kind === "matching" && total > rows.length) || rows.some((t) => t.date_before_bank && (sel.kind === "ids" ? sel.ids.has(t.id) : !sel.except.has(t.id)));
  // Known only for hand-checked rows: a whole list isn't loaded.
  const allApproved = sel.kind === "ids" && sel.ids.size > 0 && rows.filter((t) => sel.ids.has(t.id)).every((t) => canUnapprove(ruleOf(t)));
  // Two hand-checked rows of one account and amount may be one transaction that nobody was asked about.
  const pair = sel.kind === "ids" && sel.ids.size === 2 ? rows.filter((t) => sel.ids.has(t.id)) : [];
  const [one, two] = pair;
  const mergePair: [Tx, Tx] | null =
    one && two && one.account_id === two.account_id && one.amount === two.amount && !one.is_starting_balance && !two.is_starting_balance && !checkedDuplicates ? [one, two] : null;
  const approveAll = () => bulk({ kind: "matching", except: new Set() }, { approve: true });

  // ---- rows stay put while others change: handlers are stable and read the latest state through a ref
  const act = useRef<RowHandlers>(null!);
  act.current = {
    cursor: (id) => setCursor(id),
    check: toggleCheck,
    picking: (id, on) => setPicking(on ? id : null),
    split: (id) => setSplitting(splitting === id ? null : id),
    find: (t) => setFinding(t),
    details: (id) => {
      if (detailOpen && cursor === id) setDetailOpen(false);
      else {
        setCursor(id);
        setDetailOpen(true);
      }
    },
    pick,
    skip,
    transfer,
    otherSide,
    approve: approveOne,
    unapprove: unapproveOne,
  };
  const handlers = useMemo<RowHandlers>(
    () => ({
      cursor: (id) => act.current.cursor(id),
      check: (id) => act.current.check(id),
      picking: (id, on) => act.current.picking(id, on),
      split: (id) => act.current.split(id),
      find: (t) => act.current.find(t),
      details: (id) => act.current.details(id),
      pick: (t, id, o, create) => act.current.pick(t, id, o, create),
      skip: (t, next) => act.current.skip(t, next),
      transfer: (t, id, o) => act.current.transfer(t, id, o),
      approve: (t) => act.current.approve(t),
      unapprove: (t) => act.current.unapprove(t),
      otherSide: (t) => act.current.otherSide(t),
    }),
    [],
  );

  // ---- the window onto the list
  const rowWindow = useRowWindow<HTMLTableSectionElement & HTMLDivElement>(rows, phone ? 64 : compact ? 32 : 45);
  const { virt, items } = rowWindow;
  const lastShown = items.length ? items[items.length - 1].index : -1;
  const more = serverRows.length < total;
  useEffect(() => {
    if (more && !p.loadingMore && lastShown >= rows.length - LOAD_AHEAD) p.loadMore();
  }, [more, p.loadingMore, lastShown, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const i = cursor ? rows.findIndex((t) => t.id === cursor) : -1;
    if (i >= 0) virt.scrollToIndex(i, { align: "auto" });
  }, [cursor]); // eslint-disable-line react-hooks/exhaustive-deps

  // J on the last loaded row fetches the next page and moves into it when it lands.
  const wantNext = useRef(false);
  useEffect(() => {
    if (!wantNext.current) return;
    const i = rows.findIndex((t) => t.id === cursor);
    if (i >= 0 && i < rows.length - 1) {
      wantNext.current = false;
      setCursor(rows[i + 1].id);
    } else if (!p.loadingMore && !more) wantNext.current = false;
  }, [rows, p.loadingMore, more]); // eslint-disable-line react-hooks/exhaustive-deps

  // The phone's list has no checkboxes, so nothing stays checked when a window narrows to it.
  useEffect(() => {
    if (phone) setSel(NO_SELECTION);
  }, [phone]);

  // Keyboard, while no field has focus.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    // While the Move dialog is sending, its controls are off and focus falls to the page: still not the list's keys.
    if (notForTable(e) || moving) return;
    const i = rows.findIndex((t) => t.id === cursor);
    const t = rows[i] ?? pinnedRows.find((r) => r.id === cursor);
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    // View only: moving, searching and details still work; nothing that changes a row.
    if (!canEdit && ["n", "a", "u", "Enter", "c", "s", "x", "e"].includes(k)) return;
    // An open list of shortcuts closes itself on Escape, so nothing behind it should.
    if (k === "Escape" && shortcuts.current?.isOpen()) return;
    if (k === "?") shortcuts.current?.toggle();
    else if (k === "/") {
      setSearchOpen(true);
      searchBox.current?.focus();
    }
    else if (k === "n") {
      openAdd();
    } else if (adding) {
      // The add row is open: the row shortcuts are off; Escape closes it.
      if (k !== "Escape") return;
      closeAdd();
    } else if (k === "j" || k === "ArrowDown") {
      if (i === rows.length - 1 && more) {
        if (!wantNext.current) {
          wantNext.current = true;
          p.loadMore().then((r) => {
            if (r === "failed") wantNext.current = false;
          });
        }
      } else setCursor(rows[Math.min(rows.length - 1, i + 1)]?.id ?? null);
    } else if (k === "k" || k === "ArrowUp") setCursor(rows[Math.max(0, i - 1)]?.id ?? null);
    else if (k === "Escape") {
      // The panel closes first; the next Escape clears the selection.
      if (detailOpen) setDetailOpen(false);
      else {
        setSel(NO_SELECTION);
        setPicking(null);
      }
    } else if ((k === "a" || k === "Enter") && e.repeat) return; // a key held a moment too long approves nothing more
    else if (k === "a" && checkedCount) approveChecked();
    else if (!t) return;
    else if (k === "a" || k === "Enter") approveOne(t);
    else if (k === "u" && canUnapprove(ruleOf(t))) unapproveOne(t);
    else if (k === "c" && pickableTx(t)) setPicking(t.id);
    else if (k === "s" && canCategorize(ruleOf(t))) setSplitting(splitting === t.id ? null : t.id);
    else if (k === "x" && !phone) toggleCheck(t.id);
    else if (k === "d") setDetailOpen(!detailOpen);
    else if (k === "e" && t.hand_entered && t.cleared !== "reconciled") setEditReq({ id: t.id, n: (editReq?.n ?? 0) + 1 });
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // All done shows as soon as nothing is left to review, even with just-approved rows still kept in view.
  const reviewEmpty = !p.loading && p.tab === "review" && serverRows.length === 0 && !searching && !filtered && !adding && pinnedRows.length === 0;
  // Glen's rule ideas (proposals): current ones only. gmoney makes no rule ideas of its own: the payee's history
  // already guesses the category it was filed under before, and the user approves it there.
  const glenRules = useMemo(() => (p.tab === "review" ? (p.review?.proposals ?? []).filter((x) => x.kind === "rule" && !x.stale && x.pattern) : []), [p.tab, p.review]);
  const cursorRow = rows.find((t) => t.id === cursor) ?? pinnedRows.find((t) => t.id === cursor) ?? null;
  // The one place that decides whether the details panel sits beside the table or floats over it.
  const docked = (wide || (pinned && pinnable)) && detailOpen && !!cursorRow && !adding;
  // Pinned where there isn't really room, the table also gives up its Bank column.
  const layout: TableLayout = docked ? (wide ? "docked" : "pinned") : wide ? "full" : mid ? "mid" : "narrow";
  const bankColumn = layout !== "pinned";
  // The docked panel names the account, so the table drops that column, and the details button with it. `cols` counts
  // them, or a gap is left in their place; Row.tsx counts the same way.
  const accountColumn = !p.account && (layout === "full" || layout === "mid");
  const cols = 6 + (bankColumn ? 1 : 0) + (accountColumn ? 1 : 0) + (docked ? 0 : 1);
  // No row under the cursor (an empty list, a new search): nothing to show details for.
  useEffect(() => {
    if (detailOpen && !cursorRow) setDetailOpen(false);
  }, [detailOpen, cursorRow]);
  const accountLabel = (id: string) => p.accounts.find((a) => a.id === id)?.name ?? p.closedAccounts?.find((a) => a.id === id)?.name ?? "(removed)";
  // Sorted by what an edit changes, the edited row would move away while the work is still on it.
  const runHeld: Run = (command, done) => {
    if (p.sort && typeof command.id === "string") keep([command.id]);
    return p.run(command, done);
  };
  const runRef = useRef(runHeld);
  runRef.current = runHeld;
  const rowRun = useMemo<Run>(() => (command, done) => runRef.current(command, done), []);
  const detailsBatch: Batch = (work, done) => {
    if (p.sort && cursorRow) keep([cursorRow.id]);
    return p.batch(work, done);
  };
  // Held from the moment its split editor opens, however it was opened.
  useEffect(() => {
    if (p.sort && splitting) keep([splitting]);
  }, [splitting]); // eslint-disable-line react-hooks/exhaustive-deps
  const rowProps = (t: Tx) => ({
    t,
    categories: p.categories,
    accounts: p.accounts,
    suggestion: suggestionFor.get(t.id) ?? pointedAt.get(t.id),
    pointedAt: pointedAt.get(t.id),
    splitProposal: splitProposals.get(t.id),
    orderGuess: orderGuesses.has(t.id),
    lookalike: lookalikes.get(t.id),
    change: changes.get(t.id),
    picking: picking === t.id,
    splitting: splitting === t.id,
    saving: saving.has(t.id),
    h: handlers,
    run: rowRun,
    batch: p.batch,
  });
  const renderRow = (t: Tx) =>
    phone ? (
      <PhoneRow key={t.id} {...rowProps(t)} />
    ) : (
      <Row
        key={t.id}
        {...rowProps(t)}
        showAccount={accountColumn}
        showDetails={!docked}
        showBank={bankColumn}
        orderWords={layout === "full"}
        compact={compact}
        cursor={cursor === t.id}
        checked={isChecked(t.id)}
        detailing={detailOpen && cursor === t.id}
        editReq={editReq?.id === t.id ? editReq.n : 0}
        notify={p.notify}
      />
    );
  const details = detailOpen && cursorRow && (
    <TransactionDetail
      splitProposal={splitProposals.get(cursorRow.id)}
      orderGuess={orderGuesses.has(cursorRow.id)}
      t={cursorRow}
      full={phone}
      saving={saving.has(cursorRow.id)}
      categories={p.categories}
      accounts={p.accounts}
      run={rowRun}
      batch={detailsBatch}
      onDeleteBoth={async (others) => {
        const r = await remove([cursorRow], others);
        return !!r && !r.left.has(cursorRow.id);
      }}
      onClose={() => setDetailOpen(false)}
      onMove={() => setMoving({ ids: [cursorRow.id], fromSelection: false })}
      onApprove={() => approveOne(cursorRow)}
      onUnapprove={canUnapprove(ruleOf(cursorRow)) ? () => unapproveOne(cursorRow) : null}
      onSplit={
        canCategorize(ruleOf(cursorRow))
          ? () => {
              // The split editor is under the row, which the phone's full-screen details cover.
              if (phone) setDetailOpen(false);
              setSplitting(cursorRow.id);
            }
          : null
      }
      onGoto={(id) => setCursor(id)}
      onOtherSide={() => otherSide(cursorRow)}
      pin={!wide && pinnable ? { on: pinned, toggle: togglePin } : undefined}
      isLoaded={(id) => rows.some((r) => r.id === id)}
    />
  );
  const phoneSearch = { label: "Search transactions", searchBox, open: searchOpen || searching, setOpen: setSearchOpen, text, setText, onSearch: p.onSearch };
  const filterColumns: FilterColumn[] = [...(p.tab === "review" ? [] : ["status" as const]), "date", "payee", "category", ...(p.account ? [] : ["account" as const]), "amount"];
  const emptyProps = { tab: p.tab, onFilters: p.onFilters, filtered, searching, search: p.search, loading: p.loading, failed: p.failed, onRetry: p.onRetry };

  return (
    <section className="transactions tw:flex tw:flex-col tw:gap-4">
      {phone && bar.title && createPortal(<PhoneSearch into="title" {...phoneSearch} />, bar.title)}
      {phone &&
        bar.actions &&
        createPortal(
          <>
            <PhoneSearch into="actions" {...phoneSearch} />
            <PhoneFilters top={<SortSelect sort={p.sort} accounts={!p.account} onSort={p.onSort} />} columns={filterColumns} filters={p.filters} onFilters={p.onFilters} query={query} accounts={p.accounts} categories={p.categories} accountLabel={accountLabel} />
            {canEdit && (
              <Button variant="icon" size="icon" className="tw:size-11 tw:text-primary" aria-label="Add transaction" onClick={openAdd}>
                <Icon name="add" size={20} />
              </Button>
            )}
          </>,
          bar.actions,
        )}


      <Header
        phone={phone}
        account={p.account}
        onAccountDetails={p.onAccountDetails}
        onReconcile={p.onReconcile}
        searchBox={searchBox}
        text={text}
        setText={setText}
        onSearch={p.onSearch}
        total={total}
        loading={p.loading}
        matching={searching || filtered}
      />

      {p.suggestions}

      <TabsRow
        phone={phone}
        onAdd={openAdd}
        tracking={p.account?.on_budget === 0}
        tab={p.tab}
        onTab={p.onTab}
        counts={p.counts}
        checkedCount={checkedCount}
        duplicateRows={loadedDuplicateRows.length}
        onSelectDuplicates={selectDuplicates}
        approvable={p.list.approvable}
        onApproveAll={approveAll}
        busy={!!progress}
        compact={compact}
        onDensity={density}
        shortcuts={shortcuts}
        onDownload={total > 0 ? () => saveDownload(`/export/csv?${txQueryParams(p.list.query ?? query)}`).catch((e) => p.notify((e as Error).message, "trouble")) : undefined}
      />
      <FilterChips
        filters={p.filters}
        categories={p.categories}
        accounts={p.accounts}
        closedAccounts={p.closedAccounts}
        total={p.loading ? null : total}
        showAccount={!p.account}
        disabled={!!progress}
        onChange={p.onFilters}
        onSelectAll={canEdit && !phone ? () => setSel({ kind: "matching", except: new Set() }) : undefined}
      />

      {p.sort && (phone || (p.sort.column === "account" && !accountColumn)) && <SortChip sort={p.sort} disabled={!!progress} onSort={p.onSort} />}

      {phone && canEdit && p.tab === "review" && p.list.approvable > 0 && (
        <div className="tw:flex tw:justify-end">
          <Button variant="outline" size="control" disabled={!!progress} onClick={approveAll}>
            Approve all {num(p.list.approvable)}
          </Button>
        </div>
      )}

      {canEdit && <RuleIdeas ideas={glenRules} run={p.run} />}
      {finding && <FindTransfer t={finding} accounts={[...p.accounts, ...(p.closedAccounts ?? [])]} run={p.run} onClose={() => setFinding(null)} />}

      <div className={`tx-body ${docked ? "with-panel" : ""} ${layout === "pinned" ? "tight" : ""}`}>
      <div className="tx-main">
      {reviewEmpty ? (
        <div className="empty">
          <img src="/glen-doze.svg" alt="Glen the gator dozing over his ledger" width={180} />
          <p>All caught up. New transactions show up here as they arrive.</p>
        </div>
      ) : phone ? (
        <PhoneList {...emptyProps} rows={rows} window={rowWindow} pinned={pinnedRows} renderRow={renderRow} loadingMore={p.loadingMore} />
      ) : (
        <TransactionList
          rows={rows}
          window={rowWindow}
          compact={compact}
          layout={layout}
          cols={cols}
          accountColumn={accountColumn}
          tab={p.tab}
          filters={p.filters}
          onFilters={p.onFilters}
          setFilter={setFilter}
          sort={p.sort}
          onSort={p.onSort}
          open={open}
          setOpen={setOpen}
          query={query}
          accounts={p.accounts}
          categories={p.categories}
          accountLabel={accountLabel}
          disabled={!!progress}
          allChecked={allLoadedChecked}
          onCheckAll={() => setSel(allLoadedChecked ? NO_SELECTION : { kind: "ids", ids: new Set(rows.map((t) => t.id)) })}
          addRow={
            adding ? mid && <AddRow accounts={p.accounts} account={p.account} categories={p.categories} payees={payees} cols={cols} showAccount={accountColumn} focusTick={focusTick} onSaved={onSaved} onClose={closeAdd} /> : null
          }
          pinned={pinnedRows}
          renderRow={renderRow}
          loadingMore={p.loadingMore}
          filtered={filtered}
          searching={searching}
          search={p.search}
          loading={p.loading}
          failed={p.failed}
          onRetry={p.onRetry}
        />
      )}
      </div>
      {phone && details ? (
        <Modal label="Transaction details" className="phone-full" onClose={() => setDetailOpen(false)}>
          {details}
        </Modal>
      ) : (
        details
      )}
      </div>

      {adding && !mid && (
        <AddForm full={phone} accounts={p.accounts} account={p.account} categories={p.categories} payees={payees} showAccount={!p.account} onSaved={onSaved} onClose={closeAdd} />
      )}

      {moving && (
        <MoveDialog
          ids={moving.ids}
          rows={[...rows, ...(cursorRow ? [cursorRow] : [])]}
          accounts={p.accounts}
          closedAccounts={p.closedAccounts ?? []}
          full={phone}
          run={p.run}
          onClose={() => setMoving(null)}
          onMoved={() => moving.fromSelection && setSel(NO_SELECTION)}
        />
      )}

      {deleting && <DeleteDialog rows={deleting} row={deleting.length === 1 ? rows.find((t) => t.id === deleting[0]!.id) : undefined} onDelete={(others) => remove(deleting, others)} onClose={() => setDeleting(null)} />}

      {merging && <MergeDialog rows={merging} run={p.run} onClose={() => setMerging(null)} onMerged={() => setSel(NO_SELECTION)} />}

      {canEdit && !phone && checkedCount > 0 && (
        <BulkBar
          checkedCount={checkedCount}
          progress={progress}
          total={total}
          offerAllMatching={offerAllMatching}
          onSelectAll={() => setSel({ kind: "matching", except: new Set() })}
          duplicates={checkedDuplicates}
          onMerge={mergeChecked}
          onApprove={approveChecked}
          onUnapprove={allApproved ? unapproveChecked : undefined}
          onKeepDate={dateChanged ? keepDateChecked : undefined}
          categories={p.categories}
          picking={bulkPicking}
          setPicking={setBulkPicking}
          onCategory={(categoryId, create) => bulk(sel, { categoryId, create })}
          onMove={moveChecked}
          onTransfer={planTransfers}
          plan={plan}
          onLink={linkPlanned}
          onCancelLink={cancelPlan}
          onMergePair={mergePair ? () => setMerging(mergePair) : undefined}
          onDelete={deleteChecked}
          onClear={() => setSel(NO_SELECTION)}
        />
      )}
    </section>
  );
}
