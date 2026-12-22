# Search and infinite scroll on the Transactions screen

## Goal

The Transactions screen stops at 1000 rows today (`apps/web/src/api.ts` asks for `limit=1000`) and selection only
covers loaded rows. After this, the user can scroll through every transaction (pages of 200 fetched as they scroll,
only the visible rows rendered), search payee, bank description, memo and amount on the server with the number of
matches shown, and "Select all N matching" to approve or categorize the whole search result, each row still going
through its own version check.

## Affected files

Change:
- `packages/core/src/types.ts`: `TransactionQuery`, `TransactionPage`, `SelectionRow` types.
- `packages/core/src/ledger.ts`: `listTransactions` built on the shared WHERE builder (order gains `t.id`);
  new `pageTransactions`, `resolveSelection`; `APPROVABLE` SQL next to `TO_REVIEW`.
- `packages/core/src/migrations.ts`: migration 8 (index only).
- `packages/core/src/index.ts`: export the new module and types.
- `apps/server/src/app.ts`: `GET /api/transactions` (new response shape), `POST /api/transactions/resolve`,
  `POST /api/commands/batch`.
- `apps/web/src/api.ts`: `transactions(query, page)`, `resolveSelection`, `commandBatch`; types.
- `apps/web/src/App.tsx`: paging state, search state, refetch of the loaded window on live updates, no reloads
  while a bulk run is going.
- `apps/web/src/Transactions.tsx`: search box, match total, virtualized body, J/K paging, selection model, bulk
  actions through resolve + batch.
- `apps/web/src/styles.css` (or wherever the register styles live): search box, total, "loading more" row.
- `apps/web/package.json`: add `@tanstack/react-virtual`.

Add:
- `packages/core/src/txquery.ts`: `transactionWhere(query)`, `parseAmountSearch(text)`, cursor encode/decode.
- `packages/core/test/txquery.test.ts`, `apps/server/test/transactions.test.ts`.

## Schema and API changes

**Migration 8** (index only, so no debug-bundle `RULES` change, nothing new for export or backup):
`CREATE INDEX idx_tx_order ON transactions(date, created_at, id);` Keyset pages over all accounts read it
backwards instead of sorting the table for every page of 200.

**Query shape** (`packages/core/src/types.ts`), the one thing the filters item extends (it will add `from`, `to`,
`accountIds`, `minAmount`, `maxAmount` here and in `transactionWhere` only):
```ts
interface TransactionQuery { show?: TransactionList; accountId?: string; search?: string; includeDeleted?: boolean }
```
`transactionWhere(query): { sql: string; params: unknown[] }` is the only place the WHERE clause is built; list,
page, count and resolve all use it.

**Order and cursor.** `ORDER BY t.date DESC, t.created_at DESC, t.id DESC` everywhere (the `id` tiebreak makes
the order total). A cursor is base64url of `JSON.stringify([date, created_at, id])` of the last row returned; the
next page adds `(t.date, t.created_at, t.id) < (?, ?, ?)`. A cursor that doesn't decode is a 400.

**Search** (`search`, trimmed; empty means none):
- Text: split on whitespace; every word must appear (AND) in at least one of payee name (`p.name`),
  `t.bank_description`, `t.memo`, or any split's memo (`EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id
  AND s.memo LIKE ?)`). `LIKE '%word%' ESCAPE '\'` with `%`, `_` and `\` escaped: case-insensitive for ASCII;
  accented and non-Latin letters match case-sensitively (SQLite's LIKE), noted, not fixed here.
- Amount: when the whole text parses as money by the same rule as the web's `parseMoney` (strip `$`, `,`, spaces;
  `−` reads as `-`; optional leading `+` or `-`; at most two decimals), it also matches amounts, OR'd with the text
  match on the raw text (so "7" still finds "7-Eleven"):
  - With decimals: exact cents. "12.5" and "12.50" both mean 1250.
  - Without decimals: the whole-dollar range. "12" means 1200 through 1299.
  - No sign: either direction (`t.amount BETWEEN lo AND hi OR t.amount BETWEEN -hi AND -lo`). Leading `-`: outflows
    only. Leading `+`: inflows only. Written as ranges, not `ABS()`, so `idx_tx_amount` stays usable.
  - Splits are matched by the transaction's total, not split amounts.

**Ledger** (`packages/core/src/ledger.ts`):
- `listTransactions(query & { limit? })` keeps returning an array (CLI and tests use it), now through
  `transactionWhere` and the new order.
- `pageTransactions(query, page: { cursor?: string; limit?: number; through?: string }): TransactionPage` where
  `TransactionPage = { rows: TransactionView[]; total: number; approvable: number; next: string | null }`.
  `limit` defaults to 200, max 500. `through` (a cursor) instead returns every row from the top down to and
  including that key, capped at 5000 (`next` set when truncated). `total` is `COUNT(*)` of the query; `approvable`
  is the count of the query AND `APPROVABLE`.
- `APPROVABLE` = waiting for approval and not blocked, the SQL twin of the web's `needsApprove && !blocked`:
  `((t.approved = 0 OR t.changed_by_bank = 1 OR t.needs_review = 'pending_disappeared')
  AND COALESCE(t.needs_review, '') NOT IN ('split_mismatch', 'reconciled_changed'))`.
- `resolveSelection(query, except: string[]): SelectionRow[]`, in list order, with
  `SelectionRow = { id, version, approved, changed_by_bank, needs_review, is_starting_balance, transfer_peer_id,
  category_id, category_source, has_splits, in_suggestion }` (booleans as booleans; `in_suggestion` = the row is
  `transaction_id` of an open match suggestion, matching the web's `suggestionFor`). Max 20,000 rows; more is a
  `CommandError` ("That's more than 20,000 transactions; narrow the search first").

**HTTP** (`apps/server/src/app.ts`):
- `GET /api/transactions?show=&accountId=&q=&cursor=&limit=&through=` returns `TransactionPage` (was a bare
  array; the web app is the only HTTP caller). `show` validation as today.
- `POST /api/transactions/resolve` body `{ query: TransactionQuery, except?: string[], expected?: number }` returns
  `{ rows: SelectionRow[] }`. `query` is allow-listed (`accountId`, `show`, `search`; an unknown `show` or a
  non-text field is 400; `includeDeleted` is never taken). When `expected` is given and differs from the query's own
  count (`total`, before `except` is subtracted), it answers 409 `{ code: "selection_changed", count }` and changes
  nothing: rows arrived or left since the user saw the total. The rows returned exclude `except`, including ids
  outside the loaded window; the web app never prunes `except` and sends `expected = total`.
  POST because `except` can be long; it reads only.
- `POST /api/commands/batch` body `{ commands: Command[] }` (1 to 500) runs each through `ledger.execute(cmd,
  "user")` separately, in order, and returns `{ seq, results: ({ ok: true; result } | { ok: false; status: 409 |
  400; code?; error })[] }`. A 409 or `CommandError` on one row is reported in its slot and the rest continue; any
  other error stops and is thrown (500). Each command keeps its own version check and event; nothing new in the
  ledger core.

## Web behaviour

- **Search box** in the header as in the mockup (label with the magnifier, placeholder "Search payee, amount,
  memo"), debounced 250 ms, kept across tabs and accounts until cleared; `/` focuses it, Escape in it clears it.
  Next to it: "1,234 transactions", or "12 matching" while searching.
- **Paging.** First page of 200 on load; the next page is fetched when the rendered range comes within 50 rows of
  the end of the loaded rows, one request at a time; a "Loading more…" row while it's in flight. A change of search,
  tab or account starts over from the top and clears the selection and cursor.
- **Virtualization** with `@tanstack/react-virtual` (`useWindowVirtualizer`, `measureElement` so comfortable
  rows, inline suggestions, the split editor and an open picker keep their real heights; overscan 10). Spacer `<tr>`s
  above and below keep the table's columns and sticky header. `Row` becomes `React.memo` with stable callbacks so J/K
  re-renders two rows. Dependency: run `npm view @tanstack/react-virtual version` and pin the current release
  (headless, MIT, no dependencies); keep `minimumReleaseAge`. Chosen over hand-rolled windowing because rows have
  variable heights; `content-visibility` alone would still render every row in React.
- **J/K** move by index over loaded rows and `scrollToIndex(i, { align: "auto" })`. J on the last loaded row when
  `next` exists fetches the page and moves into it when it lands (a second J while loading does nothing).
- **Tabs.** Badges stay the tab totals without the search (`/transactions/counts`, as today). "Approve all · N"
  on To review uses `approvable` from the page (whole search result, not just loaded rows) and runs as a
  query selection of the current tab and search with no exceptions.
- **Selection** is either `{ kind: "ids", ids }` (rows checked by hand or with the header box, loaded rows only)
  or `{ kind: "matching", except }` (the whole current query). The header checkbox checks every loaded row; when
  that's all loaded rows and `total` is larger, the bulk bar offers "Select all N matching". In matching mode rows
  show checked unless in `except`; X or a click adds to or removes from `except`; the count is `total − except.size`;
  Escape or Clear empties it.
- **Bulk approve / categorize.** The rule helpers (`needsApprove`, `blocked`, `canCategorize`, `pickable`) take a
  `SelectionRow`-shaped value; a loaded `Tx` maps to it (`has_splits = splits.length > 0`, `in_suggestion =
  suggestionFor.has(id)`). Ids mode uses the loaded rows' versions; matching mode first calls resolve with
  `expected = total − except.size`. Then the client sends `POST /api/commands/batch` in chunks of 500: approve
  commands; or categorize commands, then approve commands with the versions categorize returned, for rows that
  need approval. The bulk bar shows progress ("Approving 1,000 of 2,140…"). The toast counts done, conflicts
  ("3 changed since and were skipped") and rows left for a decision (today's `skippedNote`).
- **Live updates.** On a newer seq (SSE), refetch the loaded window in one request: `through` = cursor of the last
  loaded row, plus counts and review. Rows changed elsewhere are replaced, rows that left the query disappear, new
  rows inside the window appear in place; scroll position, cursor (kept if the row is still there, else the next row
  by index) and selection stay. While a bulk run is going, SSE-triggered reloads are held and one reload runs at the
  end. If the window would exceed 5000 rows (`next` came back), start over from the top.
- **Empty states.** Glen dozing ("All caught up") only on an empty To review with no search; with a search and no
  matches, a plain row: "Nothing matches “…”."

## Edge cases

- Same date and same `created_at` (one import batch): the `id` tiebreak keeps pages from skipping or repeating
  rows; a test pages 1,200 such rows.
- A row changes between pages (approved elsewhere, moves out of To review): keyset paging never repeats or skips
  rows that stay in the query; the live refetch removes the one that left.
- Search text with `%`, `_` or `\`: escaped, matched literally.
- "-0", "0", "$", "1,2,3": "0"/"-0" match 0.00–0.99 by the whole-dollar rule; "$" alone is not a number (text
  match only); "1,2,3" strips to 123.
- Rows arrive (a sync) between "Select all N matching" and the click: resolve returns 409 `selection_changed`;
  the app reloads and says "The matching transactions changed (now M). Check and try again." Nothing is changed.
- A row changes between resolve and its command: that command 409s in its batch slot; counted and skipped, the
  rest go on.
- Rows on a page later deleted (undo import): they leave the window on the live refetch; a hand-picked check on
  them is dropped as today.
- More than 20,000 matching: resolve refuses with a message; nothing runs.
- A very deep scroll (over 5000 loaded) followed by a live change: start over from the top (rare; stated in the
  code).
- Transfers shown as "Transfer to Savings" are found by their stored payee or bank description, not that label.

## Acceptance criteria

1. `pageTransactions` over 1,200 rows sharing one date and `created_at` returns every row once across pages of
   200, in `date, created_at, id` descending order, `next` null on the last page. (core test)
2. Search: words AND across payee, bank description, memo and split memo, case-insensitive for ASCII; `%` and `_`
   literal. (core test)
3. Amount search: "12.5" = "12.50" = 1250 either sign; "-12.50" outflows only; "+12.50" inflows only; "12" matches
   12.00–12.99; "7" also finds "7-Eleven" by text. (core test on `parseAmountSearch` and the query)
4. `total` and `approvable` count the whole query, not the page; `approvable` agrees with the web's
   `needsApprove && !blocked` on a fixture covering each `needs_review` value. (core test)
5. `resolveSelection` returns the query minus `except` with current versions; `expected` (compared with the query total, before `except`) mismatch gives 409
   `selection_changed`; over 20,000 refuses. (core + server tests)
6. `POST /api/commands/batch` runs every command, reports a stale-version row as `{ ok: false, status: 409 }`
   and still applies the rest, each with its own event. (server test)
7. `GET /api/transactions` returns `{ rows, total, approvable, next }`; bad cursor 400; `through` returns the
   window. (server test)
8. Existing `listTransactions` callers and tests pass unchanged. (`pnpm test`)
9. Migration 8 applies on an existing database; the debug bundle still builds. (migrate and bundle tests)
10. Manual, with 3,000+ rows (`pnpm mock` history or a big CSV): scroll to the bottom of All without a stall;
    hold J through a page boundary; the DOM holds roughly the visible rows plus overscan.
11. Manual: search "coffee" on All, "Select all N matching", uncheck two, Set category: N − 2 rows change, a toast
    reports it, the list refreshes once.
12. Manual: on To review with 1,500 waiting, "Approve all · N" approves all of them (not 1000), with progress.
13. Manual: approve a row in another tab while scrolled deep: the row updates in place, scroll stays.
14. `pnpm typecheck` clean; `pnpm eval` unchanged (no matching or sync change; CI runs it).

## Out of scope

- Per-column filters (dates, account, amount range, card): the next backlog item, on `TransactionQuery`.
- Searching category or account names, accent or Unicode case folding, full-text index (FTS5).
- Shift-click ranges, saved searches, search in the URL.
- Bulk actions beyond approve and categorize (bulk payee, memo, delete).
- A mockup change: the match total and "Select all N matching" follow the bulk bar already built; the filters item
  updates `docs/mockups/Transactions.dc.html` for its controls.
- CLI search flag.
