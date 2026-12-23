// Settings → Payees (boards Payees, PayeesMerge, PayeesPhone): every payee by name, what it's made of, and merging,
// renaming and hiding. The server sends them all at once, so searching, filtering and counting happen here. It looks
// and filters like the Transactions register, from the same parts in ../table and ../Filters.tsx.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCanEdit } from "../access.ts";
import { ApiError, api, num, type LookalikePair, type PayeeInfo } from "../api.ts";
import { showDate } from "../dates.ts";
import { Dialog } from "../Dialog.tsx";
import { Chips, DateFilter, FunnelButton, OptionsFilter, Popover, dateRange, dateText, type Chip, type ColumnFilters } from "../Filters.tsx";
import { MID, PHONE, WIDE, useMedia } from "../layout.ts";
import { PhoneBarContext } from "../phoneBar.ts";
import { TH } from "../table/cells.ts";
import { FilterDialog } from "../table/FilterDialog.tsx";
import { notForTable } from "../table/keys.ts";
import { RowHeight, useRowHeight } from "../table/RowHeight.tsx";
import { PhoneSearch, SearchBox } from "../table/Search.tsx";
import { Shortcuts, type ShortcutList, type ShortcutsHandle } from "../table/Shortcuts.tsx";
import { useRowWindow } from "../table/useRowWindow.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { Tabs } from "../ui/tabs.tsx";
import { MergeDialog } from "./MergeDialog.tsx";
import { PayeeDetails } from "./PayeeDetails.tsx";
import { payeeNamed } from "./PayeeOptions.tsx";
import { merge, problem, send, type Notify } from "./write.ts";

const SHORTCUTS: ShortcutList = [
  [["↑", "↓"], "Move", false],
  [["Enter"], "Details", false],
  [["X"], "Select", true],
  [["Esc"], "Close, clear", false],
  [["/"], "Search", false],
  [["?"], "Shortcuts", false],
];

type Tab = "all" | "lookalikes" | "hidden";
type Column = "payee" | "n" | "last";
const TITLES: Record<Column, string> = { payee: "Payee", n: "Transactions", last: "Last used" };
const COLUMNS: Column[] = ["payee", "n", "last"];

interface Filters {
  payee: { id: string; label: string }[];
  n: { min?: number; max?: number } | null;
  last: ColumnFilters["date"];
}
const NONE: Filters = { payee: [], n: null, last: null };
const isOn = (f: Filters, c: Column) => (c === "payee" ? f.payee.length > 0 : !!f[c]);

interface Line {
  id: string;
  payee: PayeeInfo;
  /** On Look-alikes: the question under the row. */
  pair?: LookalikePair;
}

function passes(x: PayeeInfo, f: Filters): boolean {
  if (f.payee.length && !f.payee.some((p) => p.id === x.id)) return false;
  if (f.n && ((f.n.min !== undefined && x.n < f.n.min) || (f.n.max !== undefined && x.n > f.n.max))) return false;
  if (f.last) {
    const { dateFrom, dateTo } = dateRange(f.last);
    if (!x.lastUsed || (dateFrom && x.lastUsed < dateFrom) || (dateTo && x.lastUsed > dateTo)) return false;
  }
  return true;
}

/** The bank descriptions that say more than the name does. */
const extra = (x: PayeeInfo) => x.descriptions.filter((d) => d.toLowerCase() !== x.name.toLowerCase());

export function PayeesView(p: {
  /** The ledger's last event: a change to it asks for the payees again. */
  seq: number;
  notify: Notify;
  reload: () => Promise<void>;
  /** The payee whose details are open, which the address names. */
  selected?: string;
  onSelect: (id: string | undefined) => void;
  onTransactions: (payee: { id: string; name: string }) => void;
}) {
  const canEdit = useCanEdit();
  const phone = useMedia(PHONE);
  const mid = useMedia(MID);
  const wide = useMedia(WIDE);
  const bar = useContext(PhoneBarContext);
  const [data, setData] = useState<{ payees: PayeeInfo[]; pairs: LookalikePair[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [text, setText] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filters, setFilters] = useState(NONE);
  const [open, setOpen] = useState<Column | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<string | null>(null);
  const [merging, setMerging] = useState<string[] | null>(null);
  const [clash, setClash] = useState<{ payee: PayeeInfo; into: PayeeInfo; answer: (merged: boolean) => void } | null>(null);
  const [compact, setCompact] = useRowHeight();
  const searchBox = useRef<HTMLInputElement>(null);
  const shortcuts = useRef<ShortcutsHandle>(null);

  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++latest.current;
    try {
      const [payees, pairs] = await Promise.all([api.payees(), api.payeeLookalikes()]);
      if (n !== latest.current) return;
      setData({ payees, pairs });
      setFailed(null);
    } catch (e) {
      if (n === latest.current) setFailed((e as Error).message);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [p.seq, refresh]);

  const payees = data?.payees ?? [];
  const byId = useMemo(() => new Map((data?.payees ?? []).map((x) => [x.id, x])), [data]);
  const lines = useMemo(() => {
    const all: Record<Tab, Line[]> = { all: [], lookalikes: [], hidden: [] };
    for (const x of data?.payees ?? []) all[x.hidden ? "hidden" : "all"].push({ id: x.id, payee: x });
    for (const pair of data?.pairs ?? []) {
      const payee = byId.get(pair.from.id);
      if (payee) all.lookalikes.push({ id: `${pair.from.id}:${pair.into.id}`, payee, pair });
    }
    for (const list of Object.values(all)) list.sort((a, b) => a.payee.name.localeCompare(b.payee.name));
    return all;
  }, [data, byId]);
  const search = text.trim().toLowerCase();
  const rows = useMemo(
    () => lines[tab].filter(({ payee }) => passes(payee, filters) && (!search || [payee.name, ...payee.descriptions].some((s) => s.toLowerCase().includes(search)))),
    [lines, tab, filters, search],
  );
  const window_ = useRowWindow<HTMLTableSectionElement & HTMLDivElement>(rows, phone ? 64 : compact ? 32 : 45);
  const checks = canEdit && !phone;
  // Only what is shown can be acted on: a row a filter or another tab hides is not.
  const picked = useMemo(() => [...new Map(rows.filter((r) => checked.has(r.payee.id)).map((r) => [r.payee.id, r.payee])).values()], [rows, checked]);
  const details = p.selected ? byId.get(p.selected) : undefined;

  // An address that names a payee (a link from a transaction, Back, a reload) shows its row. A row picked here doesn't move.
  const shownId = useRef<string | undefined>(undefined);
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  useEffect(() => {
    if (!data || p.selected === shownId.current) return;
    shownId.current = p.selected;
    const x = p.selected ? byId.get(p.selected) : undefined;
    if (!x) return;
    setTab(x.hidden ? "hidden" : "all");
    setText("");
    setFilters(NONE);
    setCursor(x.id);
    setScrollTo(x.id);
  }, [data, p.selected, byId]);
  useEffect(() => {
    if (!scrollTo) return;
    const i = rows.findIndex((r) => r.id === scrollTo);
    if (i < 0) return;
    window_.virt.scrollToIndex(i, { align: "center" });
    setScrollTo(null);
  }, [scrollTo, rows, window_.virt]);

  const show = (id: string | undefined) => {
    shownId.current = id;
    p.onSelect(id);
  };
  const openDetails = (line: Line) => {
    setCursor(line.id);
    show(line.payee.id);
  };

  /** A write, then the page and the app brought up to date whether it worked or not. */
  const act = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      p.notify(problem(e), "error");
    }
    await Promise.all([refresh(), p.reload().catch(() => {})]);
  };
  const mergeInto = (from: PayeeInfo[], into: PayeeInfo) =>
    act(async () => {
      await merge(p.notify, from, into);
      setChecked(new Set());
      if (p.selected && from.some((x) => x.id === p.selected)) show(into.id);
    });
  const hide = (list: PayeeInfo[], hidden: boolean) =>
    act(async () => {
      await send(p.notify, { type: "setPayeesHidden", payees: list.map((x) => ({ id: x.id, version: x.version })), hidden }, `${hidden ? "Hid" : "Showed"} ${list.length === 1 ? list[0].name : `${num(list.length)} payees`}`);
      setChecked(new Set());
    });
  const apart = (pair: LookalikePair) => act(() => send(p.notify, { type: "keepPayeesApart", id: pair.from.id, otherId: pair.into.id }, "Kept separate"));
  const mergePair = (pair: LookalikePair) => {
    const from = byId.get(pair.from.id);
    const into = byId.get(pair.into.id);
    if (from && into) mergeInto([from], into);
  };

  /** Rename, unless the name is another payee's: then ask about merging into it. */
  const rename = async (payee: PayeeInfo, name: string): Promise<boolean> => {
    const ask = (into: PayeeInfo) => new Promise<boolean>((answer) => setClash({ payee, into, answer }));
    const taken = payeeNamed(payees, name);
    if (taken && taken.id !== payee.id) return ask(taken);
    try {
      await send(p.notify, { type: "renamePayee", id: payee.id, version: payee.version, name }, `Renamed to ${name}`);
    } catch (e) {
      // A payee made since this list was fetched.
      const fresh = e instanceof ApiError && e.body?.code === "payee_exists" ? payeeNamed(await api.payees(), name) : undefined;
      if (fresh) return ask(fresh);
      p.notify(problem(e), "error");
      await refresh();
      return false;
    }
    await Promise.all([refresh(), p.reload().catch(() => {})]);
    return true;
  };
  // Hide, pressed from a half-typed name, comes while the rename is on its way: it waits, and takes the new version.
  const renaming = useRef<Promise<unknown>>(Promise.resolve());
  const hideOpen = async (id: string, hidden: boolean) => {
    await renaming.current;
    try {
      const now = (await api.payees()).find((x) => x.id === id);
      if (now) await hide([now], hidden);
    } catch (e) {
      p.notify(problem(e), "error");
    }
  };
  const answer = (merged: boolean) => {
    if (!clash) return;
    setClash(null);
    clash.answer(merged);
    if (merged) mergeInto([clash.payee], clash.into);
  };

  const toggle = (id: string) =>
    setChecked((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const allChecked = rows.length > 0 && rows.every((r) => checked.has(r.payee.id));

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (notForTable(e)) return;
      const i = rows.findIndex((r) => r.id === cursor);
      const move = (to: number) => {
        const r = rows[Math.max(0, Math.min(rows.length - 1, to))];
        if (!r) return;
        setCursor(r.id);
        if (details) show(r.payee.id);
        window_.virt.scrollToIndex(rows.indexOf(r));
      };
      if (e.key === "?") shortcuts.current?.toggle();
      else if (e.key === "/") {
        setSearchOpen(true);
        searchBox.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "j") move(i + 1);
      else if (e.key === "ArrowUp" || e.key === "k") move(i < 0 ? 0 : i - 1);
      else if (e.key === "Enter" && i >= 0) openDetails(rows[i]);
      else if (e.key === "x" && checks && i >= 0) toggle(rows[i].payee.id);
      else if (e.key === "Escape" && !shortcuts.current?.isOpen()) {
        if (p.selected) show(undefined);
        else setChecked(new Set());
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  const filterOf = (column: Column, close: () => void): ReactNode => {
    const set = (patch: Partial<Filters>) => {
      close();
      setFilters((f) => ({ ...f, ...patch }));
    };
    if (column === "last") return <DateFilter value={filters.last} onApply={(last) => set({ last })} onClose={close} />;
    if (column === "n") return <CountFilter value={filters.n} onApply={(n) => set({ n })} onClose={close} />;
    return (
      <OptionsFilter
        noun="payee"
        load={async () => lines[tab].map(({ payee }) => ({ id: payee.id, n: payee.n }))}
        selected={filters.payee}
        items={(f) => f.map((o) => ({ id: o.id, label: byId.get(o.id)?.name ?? "" })).sort((a, b) => a.label.localeCompare(b.label))}
        onApply={(payee) => set({ payee })}
        onClose={close}
      />
    );
  };
  const chips: Chip[] = COLUMNS.filter((c) => isOn(filters, c)).map((c) => ({
    key: TITLES[c].toLowerCase(),
    label: `${TITLES[c]}: ${chipText(filters, c)}`,
    remove: () => setFilters((f) => ({ ...f, [c]: NONE[c] })),
  }));

  const question = (pair: LookalikePair) =>
    canEdit && (
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:text-sm" onClick={(e) => e.stopPropagation()}>
        <span className="tw:text-secondary-foreground">Same as {pair.into.name}?</span>
        <Button variant="primary" size="control" onClick={() => mergePair(pair)}>
          Merge
        </Button>
        <Button variant="outline" size="control" onClick={() => apart(pair)}>
          Keep separate
        </Button>
      </div>
    );

  const empty = !data ? (failed ? null : "Loading…") : rows.length ? null : lines[tab].length ? "Nothing matches" : tab === "all" ? "No payees yet" : tab === "lookalikes" ? "No look-alikes" : "Nothing hidden";
  const phoneSearch = { label: "Search payees", searchBox, open: searchOpen || !!search, setOpen: setSearchOpen, text, setText, onSearch: setText };
  const panel = !phone && !!details;
  const narrow = !mid || (panel && !wide);

  return (
    <div className="payees tw:grid tw:gap-4" style={panel ? { gridTemplateColumns: `minmax(0, 1fr) ${wide ? 480 : mid ? 360 : 280}px` } : undefined}>
      <div className="tw:flex tw:min-w-0 tw:flex-col tw:gap-4">
        {phone && bar.title && createPortal(<PhoneSearch into="title" {...phoneSearch} />, bar.title)}
        <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
          <Tabs
            label="Which payees"
            items={[
              { key: "all" as const, label: "All", count: lines.all.length, zero: true },
              { key: "lookalikes" as const, label: "Look-alikes", count: lines.lookalikes.length, zero: true },
              { key: "hidden" as const, label: "Hidden", count: lines.hidden.length, zero: true },
            ]}
            value={tab}
            onChange={(t) => {
              setTab(t);
              setChecked(new Set());
              setFilters(NONE);
            }}
          />
          <div className="tw:ml-auto tw:flex tw:min-w-0 tw:items-center tw:gap-2">
            {phone ? (
              <>
                <PhoneSearch into="actions" {...phoneSearch} />
                <FilterDialog any={chips.length > 0} columns={COLUMNS.map((c) => ({ key: c, title: TITLES[c], on: isOn(filters, c), render: (close) => filterOf(c, close) }))} />
              </>
            ) : (
              <>
                <SearchBox label="Search payees" searchBox={searchBox} text={text} setText={setText} onSearch={setText} />
                <RowHeight compact={compact} onDensity={setCompact} comfortableTitle="Comfortable: bank descriptions under each name" compactTitle="Compact: one line per payee" />
                <Shortcuts ref={shortcuts} list={SHORTCUTS} />
              </>
            )}
          </div>
        </div>
        <Chips chips={chips} total={rows.length} onClear={() => setFilters(NONE)} />
        {failed && (
          <p role="alert" className="tw:m-0 tw:text-destructive">
            {failed}
          </p>
        )}
        {phone ? (
          <div ref={window_.topRef} className="tw:-mx-4" style={{ paddingTop: window_.padTop, paddingBottom: window_.padBottom }}>
            {window_.items.map((v) => {
              const { id, payee, pair } = rows[v.index];
              const more = extra(payee);
              return (
                <div key={id} ref={window_.virt.measureElement} data-index={v.index} className="tw:flex tw:flex-col tw:gap-2 tw:border-b tw:border-border tw:bg-card tw:px-4 tw:py-2">
                  <button type="button" className="tw:m-0 tw:flex tw:min-h-12 tw:w-full tw:cursor-pointer tw:items-center tw:gap-3 tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm" onClick={() => openDetails(rows[v.index])}>
                    <span className="tw:min-w-0 tw:flex-1">
                      <span className="tw:block tw:truncate tw:font-medium">{payee.name}</span>
                      {more.length > 0 && <span className="tw:block tw:truncate tw:text-xs tw:text-muted-foreground">{more.join(" · ")}</span>}
                    </span>
                    <span className="tw:flex-none tw:text-right tw:tabular-nums">
                      <span className="tw:block">{num(payee.n)}</span>
                      <span className="tw:block tw:text-xs tw:text-muted-foreground">{payee.lastUsed && showDate(payee.lastUsed)}</span>
                    </span>
                  </button>
                  {pair && question(pair)}
                </div>
              );
            })}
          </div>
        ) : (
          <table className={cn("register tw:w-full tw:table-fixed tw:border-separate tw:border-spacing-0 tw:rounded-2xl tw:border tw:border-border tw:bg-card", compact && "compact")}>
            <thead>
              <tr>
                {checks && (
                  <th className={cn(TH, "tw:w-10 tw:pl-4")}>
                    <input
                      type="checkbox"
                      className="tw:m-0 tw:block tw:size-4 tw:accent-primary"
                      aria-label="Select all"
                      checked={allChecked}
                      onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map((r) => r.payee.id)))}
                    />
                  </th>
                )}
                {COLUMNS.map((c) => (
                  <th key={c} className={cn(TH, c === "payee" && !checks && "tw:pl-4", c !== "payee" && "tw:text-right", c === "last" && "tw:pr-4")} style={{ width: c === "payee" ? undefined : c === "n" ? (narrow ? 112 : 140) : narrow ? 112 : 140 }}>
                    {TITLES[c]}
                    <FunnelButton label={TITLES[c].toLowerCase()} on={isOn(filters, c)} open={open === c} onClick={() => setOpen(open === c ? null : c)} />
                    {open === c && filterOf(c, () => setOpen(null))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody ref={window_.topRef}>
              {window_.padTop > 0 && <tr aria-hidden="true" style={{ height: window_.padTop }} />}
              {window_.items.map((v) => {
                const line = rows[v.index];
                const { payee, pair } = line;
                const tone = cn(checked.has(payee.id) && "tw:bg-sidebar-accent", (cursor === line.id || details?.id === payee.id) && "tw:bg-sidebar-accent");
                const td = cn("tw:border-t tw:border-b-0 tw:border-border tw:px-2 tw:align-middle tw:text-sm", compact ? "tw:h-8 tw:py-0" : "tw:h-[45px] tw:py-1", tone);
                const more = extra(payee);
                return (
                  <tr key={line.id} ref={window_.virt.measureElement} data-index={v.index} aria-current={cursor === line.id ? "true" : undefined} className="tw:cursor-pointer" onClick={() => openDetails(line)}>
                    {checks && (
                      <td className={cn(td, "tw:pl-4", pair && "tw:align-top tw:pt-3")} onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" className="tw:m-0 tw:block tw:size-4 tw:accent-primary" aria-label={`Select ${payee.name}`} checked={checked.has(payee.id)} onChange={() => toggle(payee.id)} />
                      </td>
                    )}
                    <td className={cn(td, !checks && "tw:pl-4", pair && "tw:py-2")}>
                      <button type="button" className="tw:m-0 tw:block tw:max-w-full tw:cursor-pointer tw:truncate tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:font-medium" onClick={(e) => (e.stopPropagation(), openDetails(line))}>
                        {payee.name}
                      </button>
                      {!compact && more.length > 0 && <div className="tw:truncate tw:text-xs tw:text-muted-foreground">{more.join(" · ")}</div>}
                      {pair && <div className="tw:mt-2">{question(pair)}</div>}
                    </td>
                    <td className={cn(td, "tw:text-right tw:tabular-nums", pair && "tw:align-top tw:pt-3")}>{num(payee.n)}</td>
                    <td className={cn(td, "tw:pr-4 tw:text-right tw:text-muted-foreground tw:tabular-nums", pair && "tw:align-top tw:pt-3")}>{payee.lastUsed && showDate(payee.lastUsed)}</td>
                  </tr>
                );
              })}
              {window_.padBottom > 0 && <tr aria-hidden="true" style={{ height: window_.padBottom }} />}
            </tbody>
          </table>
        )}
        {empty && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">{empty}</p>}
        {checks && picked.length > 0 && (
          <div role="region" aria-label="Selected payees" className="tw:sticky tw:bottom-4 tw:flex tw:min-h-12 tw:flex-wrap tw:items-center tw:gap-2 tw:rounded-2xl tw:bg-foreground tw:py-2 tw:pr-2 tw:pl-4 tw:text-background tw:shadow-lg">
            <span className="tw:mr-2 tw:font-semibold">{num(picked.length)} selected</span>
            <Button variant="primary" size="control" className="tw:bg-card tw:text-foreground" onClick={() => setMerging(picked.map((x) => x.id))}>
              Merge…
            </Button>
            <Button variant="outline" size="control" className="tw:border-current tw:bg-transparent tw:text-inherit tw:enabled:hover:bg-transparent tw:enabled:hover:opacity-80" onClick={() => hide(picked, tab !== "hidden")}>
              {tab === "hidden" ? "Show" : "Hide"}
            </Button>
            <Button variant="ghost" size="control" className="tw:ml-auto tw:text-inherit tw:enabled:hover:bg-transparent tw:enabled:hover:underline" onClick={() => setChecked(new Set())}>
              Clear
            </Button>
          </div>
        )}
      </div>
      {details &&
        (() => {
          const card = (
            <PayeeDetails
              key={`${details.id}:${details.name}`}
              payee={details}
              phone={phone}
              canEdit={canEdit}
              onClose={() => show(undefined)}
              onRename={(name) => {
                const done = rename(details, name);
                renaming.current = done.catch(() => {});
                return done;
              }}
              onTransactions={() => p.onTransactions({ id: details.id, name: details.name })}
              onMerge={() => setMerging([details.id])}
              onHide={() => hideOpen(details.id, !details.hidden)}
            />
          );
          return phone ? (
            <Modal label="Payee details" className="phone-full" onClose={() => show(undefined)}>
              {card}
            </Modal>
          ) : (
            card
          );
        })()}
      {merging && (
        <MergeDialog
          payees={payees}
          chosen={merging}
          phone={phone}
          onClose={() => setMerging(null)}
          onMerge={async (from, into) => {
            await mergeInto(from, into);
            setMerging(null);
          }}
        />
      )}
      {clash && (
        <Dialog title={`Merge into ${clash.into.name}?`} onClose={() => answer(false)}>
          <p className="tw:m-0 tw:mb-4 tw:text-sm">
            {clash.into.name} already has {num(clash.into.n)} {clash.into.n === 1 ? "transaction" : "transactions"}.
          </p>
          <div className="tw:flex tw:justify-end tw:gap-2">
            <Button variant="ghost" size="control" onClick={() => answer(false)}>
              Cancel
            </Button>
            <Button variant="primary" size="control" onClick={() => answer(true)}>
              Merge
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** A range of how many transactions. */
function CountFilter(p: { value: Filters["n"]; onApply: (v: Filters["n"]) => void; onClose: () => void }) {
  const [min, setMin] = useState(p.value?.min?.toString() ?? "");
  const [max, setMax] = useState(p.value?.max?.toString() ?? "");
  const read = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : s.trim() ? null : undefined);
  const lo = read(min);
  const hi = read(max);
  const ok = lo !== null && hi !== null && !(lo !== undefined && hi !== undefined && lo > hi);
  return (
    <Popover
      title="Filter by transactions"
      align="right"
      onClose={p.onClose}
      canApply={ok}
      onApply={() => ok && p.onApply(lo === undefined && hi === undefined ? null : { min: lo, max: hi })}
      onClear={() => (setMin(""), setMax(""))}
    >
      <label className="field">
        At least
        <input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} />
      </label>
      <label className="field">
        At most
        <input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} />
      </label>
    </Popover>
  );
}

function chipText(f: Filters, c: Column): string {
  if (c === "payee") return f.payee.length > 3 ? `${f.payee.slice(0, 3).map((x) => x.label).join(", ")} +${f.payee.length - 3} more` : f.payee.map((x) => x.label).join(", ");
  if (c === "last") return dateText(f.last!);
  const { min, max } = f.n!;
  if (min !== undefined && min === max) return num(min);
  return [min !== undefined ? `at least ${num(min)}` : "", max !== undefined ? `at most ${num(max)}` : ""].filter(Boolean).join(", ");
}
