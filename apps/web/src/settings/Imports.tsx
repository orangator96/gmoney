/**
 * Settings → Banks and files → Imports: the last imports as a data table that works like the Transactions register,
 * from the same parts (../table, ../Filters.tsx). The server sends only the last 20, so search and filters work here.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useCanEdit } from "../access.ts";
import { api } from "../api.ts";
import { localToday, showDate, showMoment } from "../dates.ts";
import { Chips, DateFilter, FunnelButton, OptionsFilter, dateRange, dateText, type Chip, type ColumnFilters } from "../Filters.tsx";
import { Icon } from "../Icons.tsx";
import { MID, PHONE, useMedia } from "../layout.ts";
import { TH } from "../table/cells.ts";
import { FilterDialog } from "../table/FilterDialog.tsx";
import { notForTable } from "../table/keys.ts";
import { RowHeight, useRowHeight } from "../table/RowHeight.tsx";
import { SearchBox } from "../table/Search.tsx";
import { Shortcuts, type ShortcutList, type ShortcutsHandle } from "../table/Shortcuts.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Block, Row, RowName, Tag } from "./Block.tsx";
import { COUNTS, countOf, fromText, phoneLine, type Batch } from "./imports.ts";

const SHORTCUTS: ShortcutList = [
  [["/"], "Search", false],
  [["?"], "Shortcuts", false],
];

type Column = "when" | "from";
interface Filters {
  when: ColumnFilters["date"];
  from: string[];
}
const NONE: Filters = { when: null, from: [] };

/** The day an import ran, where the person is. */
const dayOf = (b: Batch) => localToday(new Date(b.started_at));

function passes(b: Batch, f: Filters, except?: Column): boolean {
  if (except !== "when" && f.when) {
    const { dateFrom, dateTo } = dateRange(f.when);
    const day = dayOf(b);
    if ((dateFrom && day < dateFrom) || (dateTo && day > dateTo)) return false;
  }
  return except === "from" || !f.from.length || f.from.includes(fromText(b));
}

const found = (b: Batch, text: string) => !text || [showMoment(b.started_at), showDate(dayOf(b)), phoneLine(b)].some((s) => s.toLowerCase().includes(text));

export function Imports({ seq, notify, reload }: { seq: number; notify: (t: string, k?: "error") => void; reload: () => Promise<void> }) {
  const canEdit = useCanEdit();
  const phone = useMedia(PHONE);
  const narrow = !useMedia(MID);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [text, setText] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filters, setFilters] = useState(NONE);
  const [open, setOpen] = useState<Column | null>(null);
  const [compact, setCompact] = useRowHeight();
  const searchBox = useRef<HTMLInputElement>(null);
  // Opened by the button or the / key: the box takes the cursor once it's there.
  useEffect(() => {
    if (searchOpen) searchBox.current?.focus();
  }, [searchOpen]);
  const shortcuts = useRef<ShortcutsHandle>(null);

  useEffect(() => {
    api.batches().then(setBatches).catch(() => {});
  }, [seq]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (notForTable(e) || document.querySelector(".modal-backdrop")) return;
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

  const search = text.trim().toLowerCase();
  const searched = useMemo(() => batches.filter((b) => found(b, search)), [batches, search]);
  const rows = useMemo(() => searched.filter((b) => passes(b, filters)), [searched, filters]);
  if (!batches.length) return null;

  const undo = async (id: string) => {
    try {
      const r = await api.undoBatch(id);
      notify(`Import undone (${r.result.kept} edited transaction(s) kept)`);
    } catch (e) {
      notify((e as Error).message, "error");
    }
    reload();
  };
  const undoButton = (b: Batch) =>
    b.undone ? (
      <Tag plain className={phone ? undefined : "tw:align-middle"}>
        Undone
      </Tag>
    ) : (
      canEdit && (
        <Button variant="outline" size={phone ? "control" : "inline"} className={phone ? "tw:h-11" : undefined} onClick={() => undo(b.id)}>
          Undo
        </Button>
      )
    );

  const filterOf = (column: Column, close: () => void): ReactNode => {
    const set = (patch: Partial<Filters>) => {
      close();
      setFilters((f) => ({ ...f, ...patch }));
    };
    if (column === "when") return <DateFilter value={filters.when} onApply={(when) => set({ when })} onClose={close} />;
    return (
      <OptionsFilter
        noun="source"
        load={async () => {
          const n = new Map<string, number>();
          for (const b of searched.filter((x) => passes(x, filters, "from"))) n.set(fromText(b), (n.get(fromText(b)) ?? 0) + 1);
          return [...n].map(([id, count]) => ({ id, n: count }));
        }}
        selected={filters.from.map((v) => ({ id: v, label: v }))}
        items={() => [...new Set(batches.map(fromText))].sort().map((v) => ({ id: v, label: v }))}
        onApply={(picked) => set({ from: picked.map((i) => i.id) })}
        onClose={close}
      />
    );
  };

  const chips: Chip[] = [
    ...(filters.when ? [{ key: "when", label: `When: ${dateText(filters.when)}`, remove: () => setFilters((f) => ({ ...f, when: null })) }] : []),
    ...(filters.from.length ? [{ key: "from", label: `From: ${filters.from.join(", ")}`, remove: () => setFilters((f) => ({ ...f, from: [] })) }] : []),
  ];

  const boxOpen = searchOpen || !!search;
  const searchField = <SearchBox label="Search imports" searchBox={searchBox} text={text} setText={setText} onSearch={setText} />;
  const actions = phone ? (
    <>
      <Button
        variant="icon"
        size="icon"
        className="tw:size-11"
        aria-label="Search"
        aria-expanded={boxOpen}
        onClick={() => {
          setSearchOpen(!boxOpen);
          if (boxOpen) setText("");
        }}
      >
        <Icon name="search" size={20} />
      </Button>
      <FilterDialog
        any={chips.length > 0}
        columns={(["when", "from"] as const).map((c) => ({ key: c, title: c === "when" ? "When" : "From", on: c === "when" ? !!filters.when : filters.from.length > 0, render: (close) => filterOf(c, close) }))}
      />
    </>
  ) : (
    <>
      {searchField}
      <RowHeight compact={compact} onDensity={setCompact} comfortableTitle="Comfortable rows" compactTitle="Compact rows" />
      <Shortcuts ref={shortcuts} list={SHORTCUTS} />
    </>
  );

  const td = cn("tw:border-t tw:border-b-0 tw:border-border tw:px-2 tw:align-middle tw:tabular-nums", compact ? "tw:h-8 tw:py-0" : "tw:h-[45px] tw:py-1");
  const th = (column: Column, title: string, className?: string, width?: number) => (
    <th className={cn(TH, className)} style={{ width }}>
      {title}
      <FunnelButton label={title.toLowerCase()} on={column === "when" ? !!filters.when : filters.from.length > 0} open={open === column} onClick={() => setOpen(open === column ? null : column)} />
      {open === column && filterOf(column, () => setOpen(null))}
    </th>
  );

  return (
    <Block title="Imports" actions={actions} flush>
      {phone && boxOpen && searchField}
      <Chips chips={chips} total={rows.length} onClear={() => setFilters(NONE)} />
      {phone ? (
        <div className="tw:rounded-2xl tw:border tw:border-border tw:bg-card">
          {rows.map((b) => (
            <Row key={b.id} className={cn("tw:min-h-16 tw:flex-nowrap", !!b.undone && "tw:text-muted-foreground")}>
              <RowName name={showMoment(b.started_at)} sub={phoneLine(b)} />
              {!b.undone && undoButton(b)}
            </Row>
          ))}
        </div>
      ) : (
        <table className={cn("register tw:w-full tw:table-fixed tw:border-separate tw:border-spacing-0 tw:rounded-2xl tw:border tw:border-border tw:bg-card", compact && "compact")}>
          <thead>
            <tr>
              {th("when", "When", "tw:pl-4", narrow ? 164 : 176)}
              {th("from", "From")}
              {COUNTS.map((c) => (
                <th key={c.key} className={cn(TH, "tw:text-right")} style={{ width: narrow ? 70 : 82 }}>
                  {c.title}
                </th>
              ))}
              <th className={TH} style={{ width: 80 }}>
                <span className="sr-only">Undo</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id} className={b.undone ? "tw:text-muted-foreground" : undefined}>
                <td className={cn(td, "tw:pl-4 tw:whitespace-nowrap")}>{showMoment(b.started_at)}</td>
                <td className={cn(td, "tw:truncate")} title={fromText(b)}>
                  {fromText(b)}
                </td>
                {COUNTS.map((c) => {
                  const n = countOf(b, c);
                  return (
                    <td key={c.key} className={cn(td, "tw:text-right", n === 0 && "tw:text-muted-foreground")}>
                      {n}
                    </td>
                  );
                })}
                <td className={td}>
                  <div className="tw:flex tw:justify-end">{undoButton(b)}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!rows.length && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Nothing matches</p>}
    </Block>
  );
}
