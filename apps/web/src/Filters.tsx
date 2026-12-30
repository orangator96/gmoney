import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { categoryLabel, parseMoney, type Account, type Category, type FacetOption, type TxList, type TxQuery, type Sort } from "./api.ts";
import { BAD_DATE, localToday, parseDay, showDate, presetRange, type DatePreset } from "./dates.ts";
import { DateField } from "./DateField.tsx";

/** What the column filters are set to. Presets stay presets here and become dates each time a query is built. */
export interface ColumnFilters {
  date: { preset?: DatePreset; from?: string; to?: string } | null;
  payees: { id: string; name: string }[];
  categoryIds: string[];
  accountIds: string[];
  amount: { dir?: "in" | "out"; min?: number; max?: number } | null;
  /** Waiting for the user, or not: the To review rule, on any tab. */
  status: "review" | "approved" | null;
  /** The rows behind a report's number, set by opening it there; the chip takes it off. */
  report?: Pick<TxQuery, "counted" | "exactCategory"> | null;
}
export const NO_FILTERS: ColumnFilters = { date: null, payees: [], categoryIds: [], accountIds: [], amount: null, status: null };

export const filtersOn = (f: ColumnFilters) => !!f.date || f.payees.length > 0 || f.categoryIds.length > 0 || f.accountIds.length > 0 || !!f.amount || !!f.status || !!f.report;

/** The date range a filter means today. */
export function dateRange(d: NonNullable<ColumnFilters["date"]>, today = localToday()): { dateFrom?: string; dateTo?: string } {
  if (d.preset) return presetRange(d.preset, today);
  return { dateFrom: d.from || undefined, dateTo: d.to || undefined };
}

/** A date filter as its chip says it. */
export function dateText(d: NonNullable<ColumnFilters["date"]>): string {
  const r = dateRange(d);
  return r.dateFrom && r.dateTo ? `${showDate(r.dateFrom)} – ${showDate(r.dateTo)}` : r.dateFrom ? `Since ${showDate(r.dateFrom)}` : r.dateTo ? `Through ${showDate(r.dateTo)}` : "";
}

/** The filters as query fields (presets resolved against the local date now). */
export function filtersToQuery(f: ColumnFilters, today = localToday()): Partial<TxQuery> {
  const q: Partial<TxQuery> = {};
  if (f.date) Object.assign(q, dateRange(f.date, today));
  if (f.payees.length) q.payeeIds = f.payees.map((p) => p.id);
  if (f.categoryIds.length) q.categoryIds = f.categoryIds;
  if (f.accountIds.length) q.accountIds = f.accountIds;
  if (f.amount?.dir) q.amountDirection = f.amount.dir;
  if (f.amount?.min !== undefined) q.amountMin = f.amount.min;
  if (f.amount?.max !== undefined) q.amountMax = f.amount.max;
  if (f.status) q.status = f.status;
  if (f.report) Object.assign(q, f.report);
  return q;
}

export const buildQuery = (tab: TxList, accountId: string | undefined, search: string, f: ColumnFilters, sort?: Sort | null): TxQuery => ({
  show: tab,
  accountId,
  search: search || undefined,
  ...filtersToQuery(f),
  ...(sort ? { sort: sort.column, sortDir: sort.dir } : {}),
});

const dollarsText = (cents: number) => "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });

/** A funnel in a column header: outline when off, filled when on. */
export function FunnelButton(p: { label: string; on: boolean; open: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-funnel
      className={`funnel ${p.on ? "on" : ""}`}
      aria-label={`Filter by ${p.label}${p.on ? " (on)" : ""}`}
      aria-pressed={p.on}
      aria-expanded={p.open}
      aria-haspopup="dialog"
      disabled={p.disabled}
      onClick={p.onClick}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill={p.on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M3 5h18l-7 8v6l-4 2v-8z" />
      </svg>
    </button>
  );
}

/** The popover frame: closes on Escape or a click outside (without applying), applies on Enter. */
export function Popover(p: { title: string; align?: "left" | "right"; /** For what doesn't fit a filter's width. */
  wide?: boolean; onClose: () => void; /** Left out where a choice takes at once: no Apply. */
  onApply?: () => void; canApply: boolean;
  /** What opened it, where the clicks left to it are its own trigger's alone and not any column funnel's. */
  anchor?: RefObject<HTMLElement | null>;
  /** Left out where there is nothing to clear. */
  onClear?: () => void;
  /** What the button for `onClear` says. */
  clearLabel?: string; note?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(p.onClose);
  close.current = p.onClose;
  const anchor = useRef(p.anchor);
  anchor.current = p.anchor;
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || ref.current?.contains(t) || (anchor.current ? anchor.current.current?.contains(t) : t.closest("[data-funnel]"))) return;
      close.current();
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, []);
  useEffect(() => {
    // Focus goes into the popover, and back to whatever opened it (its funnel) when it closes.
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("input:not([type=checkbox]), button.opt, input[type=checkbox]")?.focus();
    return () => {
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || ref.current?.contains(document.activeElement))) opener.focus();
    };
  }, []);
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault(); // so a dialog around it stays open
      e.stopPropagation();
      p.onClose();
    } else if (e.key === "Enter" && !(e.target as HTMLElement).closest("button")) {
      e.preventDefault();
      e.stopPropagation(); // a popover around this one isn't applied by it
      if (p.canApply) p.onApply?.();
    }
  };
  return (
    <div ref={ref} role="dialog" aria-label={p.title} className={`popover ${p.align === "right" ? "right" : ""}${p.wide ? " wide" : ""}`} onKeyDown={key}>
      {p.children}
      {p.onApply && (
        <div className="pop-actions">
          {p.onClear && (
            <button type="button" className="link" onClick={p.onClear}>
              {p.clearLabel ?? "Clear"}
            </button>
          )}
          <span className="grow" />
          <button type="button" className="primary" disabled={!p.canApply} onClick={p.onApply}>
            Apply
          </button>
        </div>
      )}
      {p.note && <span className="pop-note">{p.note}</span>}
    </div>
  );
}

const PRESETS: { key: DatePreset; label: string }[] = [
  { key: "this-month", label: "This month" },
  { key: "last-month", label: "Last month" },
  { key: "last-90", label: "Last 90 days" },
  { key: "year-to-date", label: "Year to date" },
  { key: "this-year", label: "This year" },
];

export function DateFilter(p: { value: ColumnFilters["date"]; onApply: (v: ColumnFilters["date"]) => void; onClose: () => void }) {
  const [preset, setPreset] = useState(p.value?.preset);
  const [from, setFrom] = useState(() => (p.value?.from ? showDate(p.value.from) : ""));
  const [to, setTo] = useState(() => (p.value?.to ? showDate(p.value.to) : ""));
  const [bad, setBad] = useState(false);
  const day = { from: parseDay(from) ?? undefined, to: parseDay(to) ?? undefined };
  const unread = !!(from.trim() && !day.from) || !!(to.trim() && !day.to);
  const reversed = !!day.from && !!day.to && day.from > day.to;
  const apply = () => p.onApply(preset ? { preset } : day.from || day.to ? day : null);
  const typed = (set: (text: string) => void) => (text: string) => {
    setPreset(undefined);
    setBad(false);
    set(text);
  };
  const clear = () => {
    setPreset(undefined);
    setFrom("");
    setTo("");
  };
  const note = reversed ? "The start date is after the end date." : bad && unread ? BAD_DATE : undefined;
  return (
    <Popover title="Filter by date" onClose={p.onClose} onApply={apply} canApply={!reversed && !unread} onClear={clear} note={note}>
      <div className="presets" role="group" aria-label="Quick ranges">
        {PRESETS.map((pr) => (
          <button key={pr.key} type="button" className="opt" aria-pressed={preset === pr.key} onClick={() => { clear(); setPreset(preset === pr.key ? undefined : pr.key); }}>
            {pr.label}
          </button>
        ))}
        {/* Every date, which is no date filter. */}
        <button type="button" className="opt" aria-pressed={!preset && !from.trim() && !to.trim()} onClick={clear}>
          All
        </button>
      </div>
      <label className="field">
        From
        <DateField value={from} onText={typed(setFrom)} onBad={() => setBad(true)} />
      </label>
      <label className="field">
        To
        <DateField value={to} onText={typed(setTo)} onBad={() => setBad(true)} />
      </label>
    </Popover>
  );
}

export interface OptionItem {
  id: string;
  label: string;
}

/** Pick several of a column's values, each with how many rows it would show (from the facets, within the other filters). */
export function OptionsFilter(p: {
  noun: string;
  /** The values there are, each with how many rows it would show. Asked for once, when the list opens. */
  load: () => Promise<FacetOption[]>;
  selected: OptionItem[];
  /** Everything that can be picked, in display order; the facet adds counts (and, for payees, the list itself). */
  items: (facets: FacetOption[]) => OptionItem[];
  align?: "left" | "right";
  onApply: (items: OptionItem[]) => void;
  onClose: () => void;
}) {
  const [facets, setFacets] = useState<FacetOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [checked, setChecked] = useState<Map<string, string>>(() => new Map(p.selected.map((s) => [s.id, s.label])));
  const [find, setFind] = useState("");
  const load = useRef(p.load);
  useEffect(() => {
    let live = true;
    load
      .current()
      .then((options) => live && setFacets(options))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  const counts = useMemo(() => new Map((facets ?? []).map((o) => [o.id, o.n])), [facets]);
  const list = useMemo(() => {
    const base = p.items(facets ?? []);
    const known = new Set(base.map((i) => i.id));
    // Checked options always stay listed, even when nothing matches them now.
    const extra = [...checked].filter(([id]) => !known.has(id)).map(([id, label]) => ({ id, label }));
    return [...base, ...extra];
  }, [facets, checked]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = list.filter((i) => i.label.toLowerCase().includes(find.trim().toLowerCase()));
  const toggle = (i: OptionItem) =>
    setChecked((m) => {
      const n = new Map(m);
      if (n.has(i.id)) n.delete(i.id);
      else n.set(i.id, i.label);
      return n;
    });
  const id = useId();
  const findLabel = `Find ${/^[aeiou]/.test(p.noun) ? "an" : "a"} ${p.noun}`;
  return (
    <Popover
      title={`Filter by ${p.noun}`}
      align={p.align}
      onClose={p.onClose}
      onApply={() => p.onApply([...checked].map(([cid, label]) => ({ id: cid, label })))}
      canApply
      onClear={() => setChecked(new Map())}
      note="Counts are within the other filters."
    >
      <label className="find">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input aria-label={findLabel} placeholder={findLabel} value={find} onChange={(e) => setFind(e.target.value)} />
      </label>
      <div className="options" role="group" aria-label={`${p.noun} options`}>
        {failed && <span className="pop-note">Couldn't load the counts.</span>}
        {!failed && !facets && <span className="pop-note">Loading…</span>}
        {shown.map((i) => (
          <label key={i.id} className="option" htmlFor={`${id}-${i.id}`}>
            <input id={`${id}-${i.id}`} type="checkbox" checked={checked.has(i.id)} onChange={() => toggle(i)} />
            <span className="grow">{i.label}</span>
            <span className="count">{facets ? (counts.get(i.id) ?? 0) : ""}</span>
          </label>
        ))}
        {facets && shown.length === 0 && <span className="pop-note">Nothing called that.</span>}
      </div>
    </Popover>
  );
}

const centsText = (c?: number) => (c === undefined ? "" : (c / 100).toFixed(2).replace(/\.00$/, ""));
/** A typed amount as a magnitude in cents: undefined when blank, null when it isn't a number. */
const magnitude = (text: string): number | undefined | null => {
  if (!text.trim()) return undefined;
  const c = parseMoney(text);
  return c === null ? null : Math.abs(c);
};

const STATUSES: { key: "review" | "approved"; label: string }[] = [
  { key: "review", label: "To review" },
  { key: "approved", label: "Approved" },
];

/** One of a few values, or none. */
export function ChoiceFilter<K extends string>(p: { noun: string; choices: { key: K; label: string }[]; value: K | null; onApply: (v: K | null) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(p.value);
  return (
    <Popover title={`Filter by ${p.noun}`} onClose={p.onClose} onApply={() => p.onApply(draft)} canApply onClear={() => setDraft(null)}>
      <div className="presets" role="group" aria-label={p.noun[0].toUpperCase() + p.noun.slice(1)}>
        {p.choices.map((c) => (
          <button key={c.key} type="button" className="opt" aria-pressed={draft === c.key} onClick={() => setDraft(draft === c.key ? null : c.key)}>
            {c.label}
          </button>
        ))}
      </div>
    </Popover>
  );
}

/** To review (not approved yet, or waiting on a decision) or Approved, on any tab: "Transfers to review" in two clicks. */
export function StatusFilter(p: { value: ColumnFilters["status"]; onApply: (v: ColumnFilters["status"]) => void; onClose: () => void }) {
  return <ChoiceFilter noun="status" choices={STATUSES} {...p} />;
}

export function AmountFilter(p: { value: ColumnFilters["amount"]; onApply: (v: ColumnFilters["amount"]) => void; onClose: () => void; /** Left out where every amount goes the same way. */ direction?: boolean }) {
  const [dir, setDir] = useState<"in" | "out" | undefined>(p.value?.dir);
  // The same figure at both ends is one amount, shown in its own box.
  const one = p.value?.min !== undefined && p.value.min === p.value.max ? p.value.min : undefined;
  const [exact, setExact] = useState(centsText(one));
  const [min, setMin] = useState(one === undefined ? centsText(p.value?.min) : "");
  const [max, setMax] = useState(one === undefined ? centsText(p.value?.max) : "");
  const only = magnitude(exact);
  const lo = only === undefined ? magnitude(min) : only;
  const hi = only === undefined ? magnitude(max) : only;
  const range = (set: (v: string) => void) => (v: string) => {
    setExact("");
    set(v);
  };
  const invalid = lo === null || hi === null;
  const reversed = typeof lo === "number" && typeof hi === "number" && lo > hi;
  const note = invalid ? "Enter an amount like 20 or 20.50." : reversed ? "At least is above at most." : undefined;
  const apply = () => {
    const v = { dir, min: lo ?? undefined, max: hi ?? undefined };
    p.onApply(v.dir || v.min !== undefined || v.max !== undefined ? v : null);
  };
  const name = useId();
  return (
    <Popover
      title="Filter by amount"
      align="right"
      onClose={p.onClose}
      onApply={apply}
      canApply={!invalid && !reversed}
      onClear={() => {
        setDir(undefined);
        setExact("");
        setMin("");
        setMax("");
      }}
      note={note}
    >
      {p.direction !== false && <div className="presets" role="radiogroup" aria-label="Direction">
        {([[undefined, "Either"], ["in", "Money in"], ["out", "Money out"]] as const).map(([v, label]) => (
          <label key={label} className="radio">
            <input type="radio" name={name} checked={dir === v} onChange={() => setDir(v)} />
            {label}
          </label>
        ))}
      </div>}
      <label className="field">
        Exactly
        <input
          inputMode="decimal"
          placeholder="Any amount"
          value={exact}
          onChange={(e) => {
            setExact(e.target.value);
            setMin("");
            setMax("");
          }}
        />
      </label>
      <label className="field">
        At least
        <input inputMode="decimal" placeholder="$0" value={min} onChange={(e) => range(setMin)(e.target.value)} />
      </label>
      <label className="field">
        At most
        <input inputMode="decimal" placeholder="No limit" value={max} onChange={(e) => range(setMax)(e.target.value)} />
      </label>
    </Popover>
  );
}

/** "Filtered by" chips under the page header, with × per chip, Clear filters and the match total. */
export function FilterChips(p: {
  filters: ColumnFilters;
  categories: Category[];
  accounts: Account[];
  closedAccounts?: { id: string; name: string }[];
  /** Null while the list is on its way: there is nothing to count yet. */
  total: number | null;
  /** The Account column is hidden when an account is open in the sidebar. */
  showAccount: boolean;
  disabled?: boolean;
  onChange: (f: ColumnFilters) => void;
  /** Left out where rows can't be selected. */
  onSelectAll?: () => void;
}) {
  const f = p.filters;
  const accountName = (id: string) => p.accounts.find((a) => a.id === id)?.name ?? p.closedAccounts?.find((a) => a.id === id)?.name ?? "(removed)";
  const categoryName = (id: string) => {
    if (id === "uncategorized") return "Uncategorized";
    if (id.startsWith("transfer:")) return `Transfer with ${accountName(id.slice(9))}`;
    const c = p.categories.find((c) => c.id === id);
    return c ? (c.leaf ? categoryLabel(c) : `${categoryLabel(c)} and below`) : "(removed)";
  };
  const names = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(", ")} +${list.length - 3} more` : list.join(", "));
  const chips: Chip[] = [];
  if (f.report) chips.push({ key: "report", label: "In this report", remove: () => p.onChange({ ...f, report: null }) });
  if (f.date) {
    const text = dateText(f.date);
    if (text) chips.push({ key: "date", label: `Date: ${text}`, remove: () => p.onChange({ ...f, date: null }) });
  }
  if (f.payees.length) chips.push({ key: "payee", label: `Payee: ${names(f.payees.map((x) => x.name))}`, remove: () => p.onChange({ ...f, payees: [] }) });
  if (f.categoryIds.length) chips.push({ key: "category", label: `Category: ${names(f.categoryIds.map(categoryName))}`, remove: () => p.onChange({ ...f, categoryIds: [] }) });
  if (p.showAccount && f.accountIds.length) chips.push({ key: "account", label: `Account: ${names(f.accountIds.map(accountName))}`, remove: () => p.onChange({ ...f, accountIds: [] }) });
  if (f.status) chips.push({ key: "status", label: `Status: ${f.status === "review" ? "To review" : "Approved"}`, remove: () => p.onChange({ ...f, status: null }) });
  if (f.amount) {
    const parts: string[] = [];
    if (f.amount.dir) parts.push(f.amount.dir === "in" ? "Money in" : "Money out");
    const { min, max } = f.amount;
    if (min !== undefined && min === max) parts.push(dollarsText(min));
    else if (min !== undefined && max !== undefined) parts.push(`${dollarsText(min)} – ${dollarsText(max)}`);
    else if (min !== undefined) parts.push(`at least ${dollarsText(min)}`);
    else if (max !== undefined) parts.push(`at most ${dollarsText(max)}`);
    chips.push({ key: "amount", label: `Amount: ${parts.join(", ")}`, remove: () => p.onChange({ ...f, amount: null }) });
  }
  return (
    <Chips
      chips={chips}
      total={p.total}
      disabled={p.disabled}
      onClear={() => p.onChange({ ...NO_FILTERS, accountIds: p.showAccount ? [] : f.accountIds })}
      onSelectAll={p.onSelectAll}
    />
  );
}

export interface Chip {
  key: string;
  label: string;
  remove: () => void;
}

/** The "Filtered by" row itself, for any table. */
export function Chips({ chips, ...p }: { chips: Chip[]; total: number | null; disabled?: boolean; onClear: () => void; onSelectAll?: () => void }) {
  if (!chips.length) return null;
  const n = p.total?.toLocaleString("en-US");
  return (
    <div role="group" aria-label="Filters in use" className="filter-chips">
      <span>Filtered by</span>
      {chips.map((c) => (
        <span key={c.key} className="filter-chip">
          {c.label}
          <button type="button" aria-label={`Remove the ${c.key} filter`} disabled={p.disabled} onClick={c.remove}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </span>
      ))}
      <button type="button" className="link" disabled={p.disabled} onClick={p.onClear}>
        Clear filters
      </button>
      {p.total !== null && <span className="chips-total">
        {n} matching
        {p.onSelectAll && p.total > 0 && (
          <>
            {" · "}
            <button type="button" className="link strong" disabled={p.disabled} onClick={p.onSelectAll}>
              Select all {n}
            </button>
          </>
        )}
      </span>}
    </div>
  );
}
