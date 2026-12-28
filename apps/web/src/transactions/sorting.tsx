// The list's sort order: what a click on a heading does, the heading itself, and the ways it shows where the heading
// can't (a column that's hidden, a phone).
import type { Sort, SortColumn } from "../api.ts";
import { cn } from "../ui/cn.ts";

const NAMES: Record<SortColumn, string> = { date: "Date", payee: "Payee", category: "Category", account: "Account", amount: "Amount" };
/** Where a first click starts: latest and largest first, names from A. */
const first = (column: SortColumn): Sort["dir"] => (column === "date" || column === "amount" ? "desc" : "asc");

/** The order after a click on a column: its own, then reversed, then back to newest first (null). */
export function nextSort(column: SortColumn, sort: Sort | null): Sort | null {
  if (column === "date") return !sort || (sort.column === "date" && sort.dir === "desc") ? { column, dir: "asc" } : null;
  if (sort?.column !== column) return { column, dir: first(column) };
  return sort.dir === first(column) ? { column, dir: sort.dir === "asc" ? "desc" : "asc" } : null;
}

export const ariaSort = (column: SortColumn, sort: Sort | null) => {
  const dir = sort ? (sort.column === column ? sort.dir : null) : column === "date" ? "desc" : null;
  return dir ? (dir === "asc" ? "ascending" : "descending") : undefined;
};

/** A column's name as the button that sorts by it. */
export function SortButton(p: { column: SortColumn; sort: Sort | null; disabled: boolean; onSort: (sort: Sort | null) => void }) {
  const dir = ariaSort(p.column, p.sort);
  return (
    <button
      type="button"
      className={cn("tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-inherit tw:[font:inherit] tw:[letter-spacing:inherit] tw:enabled:hover:underline", p.sort?.column === p.column && "tw:text-foreground")}
      title={`Sort by ${NAMES[p.column].toLowerCase()}`}
      aria-label={`Sort by ${NAMES[p.column].toLowerCase()}`}
      disabled={p.disabled}
      onClick={() => p.onSort(nextSort(p.column, p.sort))}
    >
      {NAMES[p.column]}
      {p.sort?.column === p.column && <span aria-hidden="true"> {dir === "ascending" ? "↑" : "↓"}</span>}
    </button>
  );
}

/** Says what the list is sorted by where no heading does, and takes it off. */
export function SortChip(p: { sort: Sort; disabled: boolean; onSort: (sort: Sort | null) => void }) {
  return (
    <div className="filter-chips">
      <span className="filter-chip">
        Sorted by {NAMES[p.sort.column].toLowerCase()}
        <button type="button" aria-label="Back to newest first" disabled={p.disabled} onClick={() => p.onSort(null)}>
          ✕
        </button>
      </span>
    </div>
  );
}

const CHOICES: [label: string, sort: Sort | null][] = [
  ["Newest first", null],
  ["Oldest first", { column: "date", dir: "asc" }],
  ["Payee, A to Z", { column: "payee", dir: "asc" }],
  ["Payee, Z to A", { column: "payee", dir: "desc" }],
  ["Category, A to Z", { column: "category", dir: "asc" }],
  ["Category, Z to A", { column: "category", dir: "desc" }],
  ["Account, A to Z", { column: "account", dir: "asc" }],
  ["Account, Z to A", { column: "account", dir: "desc" }],
  ["Amount, high to low", { column: "amount", dir: "desc" }],
  ["Amount, low to high", { column: "amount", dir: "asc" }],
];

/** The same orders as one list to choose from, for the phone's filter dialog. */
export function SortSelect(p: { sort: Sort | null; accounts: boolean; onSort: (sort: Sort | null) => void }) {
  const choices = CHOICES.filter(([, s]) => p.accounts || s?.column !== "account");
  const at = choices.findIndex(([, s]) => s?.column === p.sort?.column && s?.dir === p.sort?.dir);
  return (
    <label className="tw:flex tw:min-h-12 tw:items-center tw:justify-between tw:gap-2 tw:border-b tw:border-border tw:text-sm tw:font-semibold">
      Sort by
      <select value={Math.max(0, at)} onChange={(e) => p.onSort(choices[Number(e.target.value)][1])}>
        {choices.map(([label], i) => (
          <option key={label} value={i}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
