// The list of imported store orders (boards AmazonOrders, AmazonOrdersCompact, AmazonOrdersMore). It looks
// and filters like the Transactions register, from the same parts in ../table and ../Filters.tsx. The server sends
// every order at once, so searching, filtering and counting happen here.
// A row opens the order (OrderDetails.tsx). Its one change is answering a closest match (ClosestMatch.tsx).
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCanEdit } from "../access.ts";
import { api, money, num, type OrderListing } from "../api.ts";
import { showDate } from "../dates.ts";
import { AmountFilter, ChoiceFilter, Chips, DateFilter, FunnelButton, OptionsFilter, dateRange, dateText, type Chip, type ColumnFilters } from "../Filters.tsx";
import { Icon } from "../Icons.tsx";
import { MID, WIDE, PHONE, PINNABLE, useMedia } from "../layout.ts";
import { OpenLink, OrderLink } from "../OrderLink.tsx";
import { Charge } from "./Charge.tsx";
import { ClosestMatch } from "./ClosestMatch.tsx";
import { OrderDetails } from "./OrderDetails.tsx";
import { orderLabel, storeName } from "./stores.ts";
import type { Run } from "../transactions/index.ts";
import { PhoneBarContext } from "../phoneBar.ts";
import { TH } from "../table/cells.ts";
import { FilterDialog } from "../table/FilterDialog.tsx";
import { notForTable } from "../table/keys.ts";
import { RowHeight, useRowHeight } from "../table/RowHeight.tsx";
import { PhoneSearch, SearchBox } from "../table/Search.tsx";
import { Shortcuts, type ShortcutList, type ShortcutsHandle } from "../table/Shortcuts.tsx";
import { useRowWindow } from "../table/useRowWindow.ts";
import { Button } from "../ui/button.tsx";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { Tabs } from "../ui/tabs.tsx";

const SHORTCUTS: ShortcutList = [
  [["/"], "Search", false],
  [["?"], "Shortcuts", false],
];

type Column = "date" | "store" | "order" | "items" | "total" | "charge";
const TITLES: Record<Column, string> = { date: "Date", store: "Store", order: "Order", items: "Items", total: "Total", charge: "Card charge" };

interface OrderFilters {
  date: ColumnFilters["date"];
  store: string[];
  /** By `orderLabel` */
  order: string[];
  items: string[];
  total: ColumnFilters["amount"];
  charge: "matched" | "none" | null;
}
const NONE: OrderFilters = { date: null, store: [], order: [], items: [], total: null, charge: null };
const isOn = (f: OrderFilters, c: Column) => (c === "store" || c === "order" || c === "items" ? f[c].length > 0 : !!f[c]);

const itemNames = (o: OrderListing) => o.items.map((i) => i.name);
const moreItems = (n: number) => `+${n} more ${n === 1 ? "item" : "items"}`;

/** Whether an order gets past every filter, leaving out the one being picked from (for its counts). */
function passes(o: OrderListing, f: OrderFilters, except?: Column): boolean {
  if (except !== "date" && f.date) {
    const { dateFrom, dateTo } = dateRange(f.date);
    if ((dateFrom && o.date < dateFrom) || (dateTo && o.date > dateTo)) return false;
  }
  if (except !== "store" && f.store.length && !f.store.includes(storeName(o.retailer))) return false;
  if (except !== "order" && f.order.length && !f.order.includes(orderLabel(o))) return false;
  if (except !== "items" && f.items.length && !itemNames(o).some((n) => f.items.includes(n))) return false;
  if (except !== "total" && f.total) {
    const { min, max } = f.total;
    if (o.total === null || (min !== undefined && o.total < min) || (max !== undefined && o.total > max)) return false;
  }
  if (except !== "charge" && f.charge && (f.charge === "matched") !== (o.charges.length > 0 || o.paidByGiftCard)) return false;
  return true;
}

/** A typed amount, read as the register's search reads one: "$1,234" finds any cents, "-60.42" only money out. */
function amountSearch(text: string): ((cents: number, signed: boolean) => boolean) | null {
  const m = /^([+-]?)(\d*)(?:\.(\d{0,2}))?$/.exec(text.replace(/[$,\s]/g, "").replace(/−/g, "-"));
  if (!m || (!m[2] && !m[3])) return null;
  const [, sign, whole, dec] = m;
  const lo = Number(whole || "0") * 100 + Number((dec || "").padEnd(2, "0"));
  const hi = dec ? lo : lo + 99;
  // An order's total has no direction, so a sign only narrows charges.
  return (cents, signed) => Math.abs(cents) >= lo && Math.abs(cents) <= hi && (!sign || !signed || (sign === "-") === cents < 0);
}

function found(o: OrderListing, text: string): boolean {
  if (!text || [orderLabel(o), ...itemNames(o)].some((s) => s.toLowerCase().includes(text))) return true;
  const amount = amountSearch(text);
  return !!amount && ((o.total !== null && amount(o.total, false)) || o.charges.some((c) => amount(c.amount, true)));
}

export function OrdersView(p: {
  tab: "all" | "prices" | "unmatched";
  onTab: (tab: "all" | "prices" | "unmatched") => void;
  /** The ledger's last event: a change to it asks for the orders again. */
  seq: number;
  pickFile: () => void;
  openCharge: (transactionId: string) => void;
  run: Run;
}) {
  const canEdit = useCanEdit();
  const phone = useMedia(PHONE);
  const section = useRef<HTMLElement>(null);
  /** The screen's own width, which the sidebar takes from the window's; 0 until it has been laid out. */
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = section.current;
    if (!el) return;
    const measure = () => setRoom(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // The details dock only where the list keeps room for its columns beside them; else they lie over it.
  const docked = useMedia(PINNABLE) && (!room || room >= DOCK_FROM);
  /** The order whose details are open */
  const [selected, setSelected] = useState<string | null>(null);
  // Beside the list, the details take room the list's columns had.
  const beside = docked && selected !== null;
  const narrow = !useMedia(MID) || beside;
  const bar = useContext(PhoneBarContext);
  const [orders, setOrders] = useState<OrderListing[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filters, setFilters] = useState(NONE);
  const [open, setOpen] = useState<Column | null>(null);
  const [compact, setCompact] = useRowHeight();
  const tight = !useMedia(WIDE) || beside;
  // The items are the flexible column, so the others give up room first. Under 1280px no row has room for the
  // account's name, and a compact one none for the order number either: its link goes beside the items. Under 1400px
  // a compact row still leaves the name out.
  const base = narrow ? NARROW : WIDTHS;
  const widths = compact ? { ...base, order: tight ? 184 : WIDTHS.order, charge: tight ? 250 : 360 } : base;
  const digitsOnly = !phone && (narrow || (compact && tight));
  const orderColumn = compact && !phone && !narrow;
  /** Orders whose every item is shown, on a phone */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  /** Bumped when a command failed, to ask for the orders again (a success moves `seq`). */
  const [again, setAgain] = useState(0);
  const refetch = () => setAgain((n) => n + 1);
  const searchBox = useRef<HTMLInputElement>(null);
  const shortcuts = useRef<ShortcutsHandle>(null);

  useEffect(() => {
    let live = true;
    api.orders().then(
      (list) => live && (setOrders(list), setFailed(null)),
      (e) => live && setFailed((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [p.seq, again]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (notForTable(e)) return;
      if (e.key === "?") shortcuts.current?.toggle();
      else if (e.key === "/") {
        setSearchOpen(true);
        searchBox.current?.focus();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const shown = orders?.find((o) => o.id === selected);
  const openCharge = (id: string) => {
    setSelected(null);
    p.openCharge(id);
  };
  const details = shown && <OrderDetails key={shown.id} order={shown} seq={p.seq} open={openCharge} run={p.run} onFailed={refetch} canEdit={canEdit} onClose={() => setSelected(null)} />;
  /** A click anywhere on a row that isn't on one of its own buttons or links */
  const openRow = (id: string) => (e: MouseEvent) => {
    if (!(e.target as Element).closest("button, a")) setSelected(id);
  };

  const all = useMemo(() => (orders ?? []).filter((o) => o.status !== "cancelled"), [orders]);
  const unmatched = useMemo(() => all.filter((o) => !o.charges.length && !o.paidByGiftCard), [all]);
  // Copying a page is a computer job, so nothing about it is offered on a phone.
  const unpriced = useMemo(() => (phone ? [] : all.filter((o) => o.needsPrices)), [all, phone]);
  const tab = p.tab === "prices" && !unpriced.length ? "all" : p.tab;
  // The Store column says something only once there are two.
  const twoStores = new Set(all.map((o) => o.retailer)).size > 1;
  /** Amazon's list of payments may match one of these: an order a few days old that nothing has matched or listed. */
  const listWouldHelp = !phone && unmatched.some((o) => o.retailer === "amazon" && !o.hasEntries && o.date < daysAgo(5));
  const search = text.trim().toLowerCase();
  const searched = useMemo(() => (tab === "all" ? all : tab === "prices" ? unpriced : unmatched).filter((o) => found(o, search)), [tab, all, unpriced, unmatched, search]);
  const rows = useMemo(() => searched.filter((o) => passes(o, filters)), [searched, filters]);
  const window_ = useRowWindow<HTMLTableSectionElement & HTMLDivElement>(rows, phone ? 100 : compact ? 32 : 45);
  const matching = !!search || rows.length !== searched.length;

  /** A column's values with how many orders have each, within the search and the other filters. */
  const counts = (column: "store" | "order" | "items") => async () => {
    const n = new Map<string, number>();
    for (const o of searched.filter((x) => passes(x, filters, column)))
      for (const v of new Set(column === "store" ? [storeName(o.retailer)] : column === "order" ? [orderLabel(o)] : itemNames(o))) n.set(v, (n.get(v) ?? 0) + 1);
    return [...n].map(([id, count]) => ({ id, n: count }));
  };

  const filterOf = (column: Column, close: () => void): ReactNode => {
    const set = (patch: Partial<OrderFilters>) => {
      close();
      setFilters((f) => ({ ...f, ...patch }));
    };
    switch (column) {
      case "date":
        return <DateFilter value={filters.date} onApply={(date) => set({ date })} onClose={close} />;
      case "total":
        return <AmountFilter value={filters.total} direction={false} onApply={(total) => set({ total })} onClose={close} />;
      case "charge":
        return <ChoiceFilter noun="card charge" choices={[{ key: "matched" as const, label: "Matched" }, { key: "none" as const, label: "No match" }]} value={filters.charge} onApply={(charge) => set({ charge })} onClose={close} />;
      default:
        return (
          <OptionsFilter
            noun={column === "items" ? "item" : column}
            load={counts(column)}
            selected={filters[column].map((v) => ({ id: v, label: v }))}
            items={(f) => f.map((o) => ({ id: o.id, label: o.id }))}
            onApply={(picked) => set({ [column]: picked.map((i) => i.id) })}
            onClose={close}
          />
        );
    }
  };

  const chips: Chip[] = (Object.keys(TITLES) as Column[])
    .filter((c) => isOn(filters, c))
    .map((c) => ({ key: TITLES[c].toLowerCase(), label: `${TITLES[c]}: ${chipText(filters, c)}`, remove: () => setFilters((f) => ({ ...f, [c]: NONE[c] })) }));

  const columns: Column[] = ["date", ...(twoStores ? (["store"] as const) : []), ...(orderColumn ? (["order"] as const) : []), "items", "total", "charge"];
  const phoneSearch = { label: "Search orders", searchBox, open: searchOpen || !!search, setOpen: setSearchOpen, text, setText, onSearch: setText };
  const count = (
    <span className="tw:text-sm tw:whitespace-nowrap tw:text-muted-foreground tw:tabular-nums" aria-live="polite">
      {orders && num(rows.length)}
      {orders && matching && " matching"}
    </span>
  );

  return (
    <section ref={section} className="orders tw:flex tw:items-start tw:gap-4">
      <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col tw:gap-4">
      {phone && bar.title && createPortal(<PhoneSearch into="title" {...phoneSearch} />, bar.title)}
      {phone &&
        bar.actions &&
        createPortal(
          <>
            <PhoneSearch into="actions" {...phoneSearch} />
            <FilterDialog any={chips.length > 0} columns={columns.map((c) => ({ key: c, title: TITLES[c], on: isOn(filters, c), render: (close) => filterOf(c, close) }))} />
            {canEdit && (
              <Button variant="icon" size="icon" className="tw:size-11 tw:text-primary" aria-label="Import" onClick={p.pickFile}>
                <Icon name="import" size={20} />
              </Button>
            )}
          </>,
          bar.actions,
        )}
      {!phone && (
        <header className="tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-3">
          <div className="tw:flex tw:items-baseline tw:gap-3">
            <h1 className="tw:m-0 tw:text-xl tw:font-bold">Store orders</h1>
            {count}
          </div>
          <div className="tw:ml-auto tw:flex tw:max-w-full tw:min-w-0 tw:items-center tw:gap-3">
            <SearchBox label="Search orders" searchBox={searchBox} text={text} setText={setText} onSearch={setText} />
            {canEdit && (
              <Button variant="primary" size="control" onClick={p.pickFile}>
                <Icon name="import" size={14} />
                Import
              </Button>
            )}
          </div>
        </header>
      )}
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        <Tabs
          label="Which orders"
          items={[
            { key: "all" as const, label: "All" },
            ...(unpriced.length ? [{ key: "prices" as const, label: "Needs prices", count: unpriced.length }] : []),
            { key: "unmatched" as const, label: "No match", count: unmatched.length },
          ]}
          value={tab}
          onChange={p.onTab}
        />
        {!phone && (
          <div className="tw:ml-auto tw:flex tw:items-center tw:gap-2">
            <RowHeight compact={compact} onDensity={setCompact} comfortableTitle="Comfortable: the order number under its items" compactTitle="Compact: one line per order" />
            <Shortcuts ref={shortcuts} list={SHORTCUTS} />
          </div>
        )}
      </div>
      {tab === "prices" && <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Open an order, copy its page and paste it here.</p>}
      {tab === "unmatched" && listWouldHelp && canEdit && (
        <p className="tw:m-0 tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:text-sm tw:text-muted-foreground">
          Amazon's Transactions page may match more of these.
          <OpenLink url="https://www.amazon.com/cpe/yourpayments/transactions" label="Open Amazon's Transactions page" />
        </p>
      )}
      <Chips chips={chips} total={rows.length} onClear={() => setFilters(NONE)} />
      {failed && <p role="alert" className="tw:m-0 tw:text-destructive">{failed}</p>}
      {phone ? (
        <div ref={window_.topRef} className="tw:-mx-4" style={{ paddingTop: window_.padTop, paddingBottom: window_.padBottom }}>
          {window_.items.map((v) => {
            const o = rows[v.index];
            return (
              <div key={o.id} ref={window_.virt.measureElement} data-index={v.index} onClick={openRow(o.id)} className="tw:flex tw:flex-col tw:gap-1 tw:border-b tw:border-border tw:bg-card tw:px-4 tw:py-2 tw:text-sm">
                <div className="tw:flex tw:gap-2">
                  <button type="button" className={cn(NAME, "tw:flex-1 tw:line-clamp-2 tw:break-words")} onClick={() => setSelected(o.id)}>
                    {itemNames(o)[0]}
                  </button>
                  <span className="tw:tabular-nums">{o.total !== null && money(o.total)}</span>
                </div>
                {o.items.length > 1 && (
                  <>
                    {expanded.has(o.id) &&
                      itemNames(o)
                        .slice(1)
                        .map((name, i) => (
                          <span key={i} className="tw:line-clamp-2 tw:break-words">
                            {name}
                          </span>
                        ))}
                    <button
                      type="button"
                      aria-expanded={expanded.has(o.id)}
                      className="tw:m-0 tw:flex tw:min-h-11 tw:cursor-pointer tw:items-center tw:self-start tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:font-semibold tw:text-primary"
                      onClick={() => setExpanded((open) => (open.has(o.id) ? new Set([...open].filter((id) => id !== o.id)) : new Set([...open, o.id])))}
                    >
                      {expanded.has(o.id) ? "Show less" : moreItems(o.items.length - 1)}
                    </button>
                  </>
                )}
                <div className="tw:flex tw:justify-between tw:gap-2">
                  <span className="tw:text-xs tw:text-muted-foreground tw:tabular-nums">
                    {showDate(o.date)}
                    {twoStores && ` · ${storeName(o.retailer)}`}
                  </span>
                  {!o.receipt && <OrderLink url={o.url} orderRef={o.orderRef} />}
                </div>
                {[...o.charges].reverse().map((c) => (
                  <Charge key={c.transactionId} charge={c} open={p.openCharge} stacked className="tw:min-h-11" />
                ))}
                {o.closest.map((m) => (
                  <ClosestMatch key={m.chargeId} match={m} open={p.openCharge} run={p.run} onFailed={refetch} canEdit={canEdit} boxed />
                ))}
                {!o.charges.length && !o.closest.length && <span className="tw:text-muted-foreground">{o.paidByGiftCard ? "Gift card" : "No match"}</span>}
              </div>
            );
          })}
        </div>
      ) : (
        <table className={cn("register tw:w-full tw:table-fixed tw:border-separate tw:border-spacing-0 tw:rounded-2xl tw:border tw:border-border tw:bg-card", compact && "compact")}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c} className={cn(TH, c === "date" && "tw:pl-4", c === "total" && "tw:text-right", c === "charge" && !narrow && "tw:pl-6")} style={{ width: widths[c] }}>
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
              const o = rows[v.index];
              const td = cn("tw:border-t tw:border-b-0 tw:border-border tw:px-2 tw:align-middle tw:text-sm", compact ? "tw:h-8 tw:py-0" : "tw:h-[45px] tw:py-1");
              return (
                <tr key={o.id} ref={window_.virt.measureElement} data-index={v.index} onClick={openRow(o.id)} aria-selected={o.id === selected} className={cn("tw:cursor-pointer", o.id === selected && "tw:bg-sidebar-accent")}>
                  <td className={cn(td, "tw:pl-4 tw:text-muted-foreground tw:tabular-nums")}>{showDate(o.date)}</td>
                  {twoStores && <td className={cn(td, "tw:truncate")}>{storeName(o.retailer)}</td>}
                  {orderColumn && (
                    <td className={td}>
                      <OrderLink url={o.url} orderRef={orderLabel(o)} className={tight ? undefined : "tw:text-sm"} />
                    </td>
                  )}
                  <td className={cn(td, "tw:overflow-hidden")}>
                    {/* With no Order column, a store with no order page has nowhere else to say the number. */}
                    <div className="tw:flex tw:gap-2 tw:overflow-hidden" title={[...(compact && !orderColumn && !o.receipt && !o.url ? [`Order ${o.orderRef}`] : []), ...itemNames(o)].join("\n")}>
                      <button type="button" className={cn(NAME, "tw:truncate")} onClick={() => setSelected(o.id)}>
                        {itemNames(o)[0]}
                      </button>
                      {o.items.length > 1 && <span className="tw:whitespace-nowrap tw:text-muted-foreground">{moreItems(o.items.length - 1)}</span>}
                      {compact && !orderColumn && !o.receipt && o.url && <OrderLink url={o.url} orderRef={o.orderRef} iconOnly className="tw:ml-auto tw:flex-none" />}
                    </div>
                    {!compact && !o.receipt && <OrderLink url={o.url} orderRef={o.orderRef} />}
                  </td>
                  <td className={cn(td, "tw:text-right tw:tabular-nums")}>{o.total !== null && money(o.total)}</td>
                  <td className={cn(td, !narrow && "tw:pl-6", o.closest.length > 0 && "tw:py-1.5")}>
                    {!o.charges.length ? (
                      !o.closest.length && <span className="tw:text-muted-foreground">{o.paidByGiftCard ? "Gift card" : "No match"}</span>
                    ) : compact ? (
                      <span className="tw:flex tw:items-center tw:gap-2">
                        <Charge charge={o.charges[o.charges.length - 1]} open={p.openCharge} digitsOnly={digitsOnly} />
                        {o.charges.length > 1 && (
                          <span className="tw:text-xs tw:text-muted-foreground" title={o.charges.slice(0, -1).map((c) => `${showDate(c.date)} ${money(c.amount)}`).join("\n")}>
                            +{o.charges.length - 1}
                          </span>
                        )}
                      </span>
                    ) : (
                      [...o.charges].reverse().map((c) => <Charge key={c.transactionId} charge={c} open={p.openCharge} digitsOnly={digitsOnly} />)
                    )}
                    {o.closest.map((m) => (
                      <ClosestMatch key={m.chargeId} match={m} open={p.openCharge} digitsOnly={digitsOnly} run={p.run} onFailed={refetch} canEdit={canEdit} />
                    ))}
                  </td>
                </tr>
              );
            })}
            {window_.padBottom > 0 && <tr aria-hidden="true" style={{ height: window_.padBottom }} />}
          </tbody>
        </table>
      )}
      {!orders && !failed && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>}
      {orders && !rows.length && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">{all.length ? "Nothing matches" : "No orders yet"}</p>}
      </div>
      {details && docked && (
        <Card role="complementary" aria-label="Order" className="tw:sticky tw:top-4 tw:max-h-[calc(100dvh-32px)] tw:w-[360px] tw:flex-none tw:gap-3 tw:overflow-y-auto tw:p-4 tw:text-sm">
          {details}
        </Card>
      )}
      {details && !docked && (
        <Modal label="Order" className="side-panel" onClose={() => setSelected(null)}>
          <div className="side-panel-box tw:flex tw:flex-col tw:gap-3 tw:p-4 tw:text-sm">{details}</div>
        </Modal>
      )}
    </section>
  );
}

/** A row's first item: looks like text, and is the keyboard's way into the order. */
const NAME = "tw:m-0 tw:min-w-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:text-foreground";

/** The day `n` days before today, as YYYY-MM-DD. */
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const WIDTHS: Record<Column, number | undefined> = { date: 128, store: 92, order: 224, items: undefined, total: 110, charge: 400 };
/** The screen's width from which the details' 360px leave the list its narrow columns and some 200px of items. */
const DOCK_FROM = 1100;

/** Under 1280px wide, or with the details beside the list. */
const NARROW: typeof WIDTHS = { date: 100, store: 96, order: 184, items: undefined, total: 80, charge: 240 };

function chipText(f: OrderFilters, c: Column): string {
  if (c === "store" || c === "order" || c === "items") return f[c].length > 3 ? `${f[c].slice(0, 3).join(", ")} +${f[c].length - 3} more` : f[c].join(", ");
  if (c === "charge") return f.charge === "matched" ? "Matched" : "No match";
  if (c === "date") return dateText(f.date!);
  const { min, max } = f.total!;
  if (min !== undefined && min === max) return money(min);
  return [min !== undefined ? `at least ${money(min)}` : "", max !== undefined ? `at most ${money(max)}` : ""].filter(Boolean).join(", ");
}
