# Column filters on the Transactions screen

## Goal

Each column header on the Transactions screen gets a funnel button with its own filter: Date (presets or a range),
Payee, Category and Account (pick several, each option with its count within the other filters), Amount (money in or
out, at least, at most). The filters in use show as chips above the table. They are applied on the server alongside
search and the tab, so paging, the match total, "Approve all · N" and "Select all N matching" cover them too. Follows
the approved mockup `docs/mockups/Transactions.dc.html` and builds on `docs/specs/2026-12-15-transactions-search/`.

## Affected files

Change:
- `packages/core/src/types.ts`: new `TransactionQuery` fields; `FacetColumn`, `FacetOption`.
- `packages/core/src/txquery.ts`: the new clauses in `transactionWhere`; new `normalizeTransactionQuery(raw)`
  (the one allow-list and validator for HTTP input).
- `packages/core/src/ledger.ts`: new `transactionFacets(query, column)`.
- `packages/core/src/index.ts`: export the new function and types.
- `apps/server/src/app.ts`: `GET /api/transactions` and `POST /api/transactions/resolve` read the query through
  `normalizeTransactionQuery`; new `GET /api/transactions/facets`.
- `apps/web/src/api.ts`: `TxQuery` fields, query-string encoding shared by `transactions` and `facets`, `facets()`.
- `apps/web/src/App.tsx`: filter state next to search; `queryNow` resolves it; reload on change.
- `apps/web/src/Transactions.tsx`: funnel buttons in the `<th>`s, chip row, empty state, selection reset, key
  handling while a popover is open.
- `apps/web/src/styles.css`: funnel button (on/off), popover, chips.

Add:
- `apps/web/src/Filters.tsx`: `DateFilter`, `OptionsFilter` (category, account, payee), `AmountFilter`, `FilterChips`.
- `apps/web/src/dates.ts`: `presetRange(preset, today)` and `localToday()`, pure.
- `packages/core/test/txfilters.test.ts`, `apps/web/test/dates.test.ts`; extend `apps/server/test/transactions.test.ts`.

## Schema and API changes

**No migration, no index, no `RULES` change.** Date ranges read `idx_tx_order` (leading `date`), several accounts
`idx_tx_account_date`, amount ranges `idx_tx_amount`. Category and payee filters scan within the other conditions;
fine at a household's scale. Revisit only if a measured page goes slow.

**`TransactionQuery`** (core; the web's `TxQuery` mirrors it):
```ts
interface TransactionQuery {
  show?: TransactionList; accountId?: string; search?: string; includeDeleted?: boolean; // as today
  dateFrom?: string;          // YYYY-MM-DD, inclusive
  dateTo?: string;            // YYYY-MM-DD, inclusive
  payeeIds?: string[];
  categoryIds?: string[];     // category ids, the literal "uncategorized", and "transfer:<accountId>" (a linked
                              // transfer whose other side is in that account, as the column shows "⇄ Transfer with …")
  accountIds?: string[];      // the Account column's filter; ANDed with the sidebar's accountId
  amountDirection?: "in" | "out"; // absent = either
  amountMin?: number;         // integer cents, a magnitude (>= 0)
  amountMax?: number;         // integer cents, a magnitude (>= 0)
}
```
Columns AND together and with tab and search; options within one column OR. An empty array means no filter.

**`transactionWhere`** additions:
- Dates: `t.date >= ?`, `t.date <= ?`.
- Payees: `t.payee_id IN (…)`.
- Accounts: `t.account_id IN (…)`.
- Categories: `(t.category_id IN (…) OR EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id AND
  s.category_id IN (…)))`, ORed with `UNCATEGORIZED` when `"uncategorized"` is listed. A split row matches when any
  of its splits has a chosen category; it is listed once, at its full amount. Guessed categories count (the row
  shows that category). Each `"transfer:<accountId>"` adds `OR (t.transfer_peer_id IS NOT NULL AND EXISTS (SELECT 1
  FROM transactions o WHERE o.id = t.transfer_peer_id AND o.account_id = ?))`, so the filter matches what the
  Category column shows (Dec 2026: the other account stands in for a category). A transfer still
  awaiting its other side shows no category and matches "uncategorized" only if `UNCATEGORIZED` says so. Starting
  balances get no option (not useful), so any category filter hides them.
- Amount, as ranges so `idx_tx_amount` stays usable (`lo = amountMin ?? 0`, `hi = amountMax ?? MAX_SAFE_INTEGER`):
  `in` → `t.amount BETWEEN max(lo,1) AND hi`; `out` → `t.amount BETWEEN -hi AND -max(lo,1)`; either →
  `(t.amount BETWEEN lo AND hi OR t.amount BETWEEN -hi AND -lo)`. Split rows by their total, as in search.
  Only added when a direction or a bound is set.

**`normalizeTransactionQuery(raw: Record<string, unknown>): TransactionQuery`** (txquery.ts). Takes only the
fields above minus `includeDeleted` (never taken from outside); ignores unknown keys; throws `CommandError(…,
"bad_query")` (400 through `onError`) on: `show` not one of the four; a non-text `accountId`/`search`; a date that
isn't a real `YYYY-MM-DD`; `dateFrom > dateTo`; an id list that isn't text, or longer than 500; `amountDirection`
not `in`/`out`; an amount that isn't a non-negative safe integer (a digit string is accepted, for query strings);
`amountMin > amountMax`. Empty strings and empty arrays become absent. Unknown ids are not an error; they match
nothing.

**Ledger** `transactionFacets(query, column: "category" | "account" | "payee"): FacetOption[]` with
`FacetOption = { id: string; name?: string; n: number }`. Counts rows of the query with that column's own filter
removed (so the popover shows what checking another option would add), everything else kept (tab, sidebar account,
search, the other columns). One grouped query per call:
- account: `GROUP BY t.account_id`.
- payee: `GROUP BY t.payee_id` with `p.name`, rows without a payee left out, ordered by `n DESC, name`, at most 2,000.
- category: `COUNT(DISTINCT id)` per category over the matching rows' own `category_id` UNION ALL their splits'
  categories (a split row counts once under each of its categories, so counts can sum past the total), plus one
  `{ id: "uncategorized", n }` from `COUNT(*)` of the query AND `UNCATEGORIZED`, plus one `{ id: "transfer:<accountId>", n }`
  per other-side account of the matching linked transfers (`GROUP BY` the peer's `account_id`).
Options with no rows are omitted; the web shows them with 0.

**HTTP** (`apps/server/src/app.ts`), one query-string encoding for both GETs:
`show, accountId, q, from, to, dir (in|out), min, max` (cents), and repeated `payee=`, `category=`, `account=`
(`c.req.queries`). The server builds a raw object from them and calls `normalizeTransactionQuery`.
- `GET /api/transactions?…&cursor=&limit=&through=` as today plus the new parameters.
- `POST /api/transactions/resolve` body `{ query, except?, expected? }`: `query` goes through the same
  `normalizeTransactionQuery` (replaces the hand-written allow-list), so the 409 `selection_changed` count check
  and the resolved rows use the filters too.
- New `GET /api/transactions/facets?column=category|account|payee&…` returns `{ options: FacetOption[] }`; an
  unknown column is 400.

## Web behaviour

- **Funnel buttons** in the Date, Payee, Category, Account (only when no sidebar account is open, as the column) and
  Amount headers, as in the mockup: outline when off, filled green with "(on)" in the label and `aria-pressed` when
  on. One popover open at a time, a `role="dialog"` anchored under its header; Escape or a click outside closes
  without applying; Apply applies; Clear empties that column's choice (applied on Apply).
- **Date**: presets This month, Last month, Last 90 days, This year, or From / To date inputs. Presets are resolved on
  the client from the user's local date (`localToday()` from local getters, never `toISOString`), each time the query
  is built, so a page left open over midnight or a month end stays right: This month = 1st through last day; Last
  month likewise; Last 90 days = today − 89 with no end; This year = Jan 1 through Dec 31. The server only ever sees
  `dateFrom`/`dateTo`.
- **Category / Account / Payee** (`OptionsFilter`): a "Find a …" box (filters the list on the client), checkboxes
  with counts from `/transactions/facets`, fetched when the popover opens. Category lists "Uncategorized" first, then
  every non-hidden category as `Group › Name` in the categories' order, then "Transfer with <account>" for each
  account in the facet (only those with rows, plus checked ones); its chip reads "Transfer with <account>"; Account lists open accounts; Payee lists the
  facet's payees by count. Options not in the facet show 0; checked options always stay listed.
- **Amount**: Either / Money in / Money out, At least, At most (read with `parseMoney`, magnitudes, so "-20" and
  "20" mean the same); At least above At most disables Apply with a short note.
- **Chips** ("Filtered by", `role="group" aria-label="Filters in use"`) under the header, only when a filter is on:
  `Date: Dec 1 – Dec 15` (or `Since Sep 17`, `Through …`), `Payee: A, B`, `Category: Dining Out, Coffee` (three
  names, then "+N more"), `Account: …`, `Amount: Money out, $20 – $100`. Each chip's × removes that filter; "Clear
  filters" removes all. At the end: "N matching · Select all N" (same action as the bulk bar's link).
- **State.** Filters live in App state next to search (`filters`), not in the URL or local storage: kept across tabs
  until cleared, lost on a page reload (the same as search today). Opening an account in the sidebar clears the
  Account column filter (its column disappears); the other filters stay. Search and filters combine (AND).
- **Changes** to any filter start the list over from the top and clear the selection and cursor, like a new search;
  the list key already includes the whole query, so live refetches stay correct. The match total reads "N matching"
  whenever search or a filter is on. Funnel buttons are disabled while a bulk run is going.
- **Tab badges** (`/transactions/counts`) stay the tab totals without search or filters. "Approve all · N" uses the
  page's `approvable`, so it covers the filters.
- **Keys.** J/K/C/A/X and the other row shortcuts don't fire while focus is inside a filter popover (the key handler
  skips targets inside `[role="dialog"]`); Enter in the popover applies.
- **Empty.** Glen dozing on To review only with no search and no filters. Otherwise a plain row: "Nothing matches
  these filters." with a "Clear filters" link (or the search wording when only search is on).

## Edge cases

- Split row with one chosen and one other category: listed once at its total; counted under both categories in the
  popover. Stated in the popover note ("Counts are within the other filters").
- "Uncategorized" plus a category: either matches (OR within the column).
- A filter on a payee or category later merged or removed: the id matches nothing; its chip shows "(removed)"
  when the name can't be found; clearing fixes it.
- Sidebar account plus a stale `accountIds` from an old request: both apply (AND); the web clears the column filter
  on account change so this doesn't happen in normal use.
- Rows arrive (sync) between "Select all N matching" and the action: resolve gets the same normalized query, so the
  count check fires as today (409, nothing changed).
- More than 500 ids in a column, bad dates, reversed ranges, negative or fractional cents: 400 `bad_query`, nothing
  runs. The web never sends these.
- Zero-amount rows: shown with no direction and no lower bound above 0; excluded by Money in and Money out.
- Time zones: dates are bank dates (`YYYY-MM-DD`, no time); presets use the browser's local calendar day.
- Payee facet over 2,000 payees: the top 2,000 by count; the find box narrows that list (noted, not expected).

## Acceptance criteria

1. `transactionWhere` with each new field returns the right rows on a fixture: date bounds inclusive; several
   payees, accounts and categories OR within a column and AND across columns and with search and tab. (core test)
2. Category filter matches a split row by any split's category, once; "uncategorized" matches exactly the
   Uncategorized tab's rows; "transfer:<id>" matches exactly the linked transfers whose other side is in account <id>, and can be combined with a
   category (OR); starting balances never match. (core test)
3. Amount: `out` with min 2000 / max 10000 matches −20.00 to −100.00 only; `in` excludes 0 and outflows; either
   with no bounds is no filter; split rows by total. (core test)
4. `normalizeTransactionQuery` drops `includeDeleted` and unknown keys, accepts digit strings for amounts, and throws
   `bad_query` for each invalid input listed above. (core test)
5. `transactionFacets` ignores its own column's filter and keeps the others: with a category filter on, the category
   facet still counts every category in the other filters; split rows count under each split category; the
   uncategorized count equals the query count AND `UNCATEGORIZED`. (core test)
6. `GET /api/transactions` with repeated `category=`/`account=` and `from`/`to`/`dir`/`min`/`max` returns the
   filtered page with `total` and `approvable` over the filters; a bad value is 400. (server test)
7. `POST /api/transactions/resolve` with a filtered query returns only matching rows, and `expected` is checked
   against the filtered count (409 when a matching row is added). (server test)
8. `GET /api/transactions/facets?column=category&…` returns counts as in 5; unknown column 400. (server test)
9. `presetRange` gives the right ranges for each preset on Jan 1, Feb 29, Dec 31 and a mid-month day, using local
   dates. (web unit test in `apps/web/test/dates.test.ts`)
10. Manual: on All, set Date "This month", Category two options, Account one: chips read as in the mockup; the total
    matches the rows; scroll pages in only filtered rows; × on one chip widens the list; Clear filters empties it.
11. Manual: open the Category popover with an Account filter on: counts change when the Account filter changes and
    don't change when categories are checked before Apply.
12. Manual: with filters on, "Select all N matching" then Set category changes exactly N rows; on To review, "Approve
    all · N" approves only the filtered rows.
13. Manual: open an account in the sidebar: the Account funnel and chip go away, other chips stay; J/K don't move rows
    while typing in a popover's find box or with a checkbox focused.
14. `pnpm typecheck` clean; existing tests pass; `pnpm eval` unchanged (no matching or sync change; CI runs it).

## Out of scope

- Card or person filter: waits for "Cards on one account" (a later backlog item adds the column).
- Filters or search in the URL, saved filters, filters remembered across reloads.
- A "no payee" option, filtering by status, cleared state, memo or bank description as columns.
- A "Starting balance" option in the category filter (not useful).
- Tab badge counts under filters; CLI flags for filters.
- Mockup changes: the approved board already shows these controls.
