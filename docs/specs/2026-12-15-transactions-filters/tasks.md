# Tasks: column filters on the Transactions screen

Spec: `docs/specs/2026-12-15-transactions-filters/spec.md`. Branch `feature/transactions-filters`.

## Core
- [x] `packages/core/src/types.ts`: add `dateFrom`, `dateTo`, `payeeIds`, `categoryIds`, `accountIds`,
      `amountDirection`, `amountMin`, `amountMax` to `TransactionQuery`; add `FacetColumn` and `FacetOption`.
- [x] `packages/core/src/txquery.ts`: date, payee, account and category clauses in `transactionWhere` (category:
      own id OR any split's id, OR `UNCATEGORIZED` for `"uncategorized"`, OR a linked transfer whose peer is in the account for each
      `"transfer:<accountId>"`).
- [x] `packages/core/src/txquery.ts`: amount clauses as ranges (in / out / either, magnitude bounds, zero excluded
      by a direction).
- [x] `packages/core/src/txquery.ts`: `normalizeTransactionQuery(raw)` with the validation listed in the spec,
      throwing `CommandError(…, "bad_query")`; never takes `includeDeleted`.
- [x] `packages/core/src/ledger.ts`: `transactionFacets(query, column)` (own column's filter removed; account and
      payee `GROUP BY`; category over own category UNION ALL split categories with `COUNT(DISTINCT id)`, plus the
      uncategorized count; one transfer:<accountId> count per peer account; payee capped at 2,000 by count).
- [x] `packages/core/src/index.ts`: export `normalizeTransactionQuery`, `FacetColumn`, `FacetOption`.

## Server
- [x] `apps/server/src/app.ts`: helper that reads `show, accountId, q, from, to, dir, min, max` and repeated
      `payee`, `category`, `account` into a raw object and runs `normalizeTransactionQuery`; use it in
      `GET /api/transactions`.
- [x] `POST /api/transactions/resolve`: replace the hand-written allow-list with `normalizeTransactionQuery(body.query)`;
      the `expected` check keeps using `pageTransactions(query, { limit: 1 }).total`.
- [x] `GET /api/transactions/facets?column=…` returning `{ options }`; unknown column 400.

## Web
- [x] `apps/web/src/dates.ts`: `localToday()` and `presetRange(preset, today)` for this-month, last-month,
      last-90, this-year.
- [x] `apps/web/src/api.ts`: `TxQuery` fields; one `txQueryParams(query)` used by `transactions` and new
      `facets(column, query)`; `resolveSelection` sends the query object as is.
- [x] `apps/web/src/App.tsx`: `filters` state beside `search`; `queryNow` resolves presets into `dateFrom`/`dateTo`;
      reload on filter change; clear the account filter when a sidebar account opens; pass filters and setters down.
- [x] `apps/web/src/Filters.tsx`: `DateFilter`, `OptionsFilter` (find box, checkboxes, counts from facets, Clear,
      Apply), `AmountFilter`, `FilterChips` (chips, × per chip, Clear filters, "N matching · Select all N").
- [x] `apps/web/src/Transactions.tsx`: funnel buttons in the Date, Payee, Category, Account (all-accounts only) and
      Amount headers; one popover at a time; disabled during a bulk run; selection and cursor reset on filter change;
      key handler skips targets inside `[role="dialog"]`; "matching" wording and empty state with Clear filters;
      Glen only with no search and no filters.
- [x] `apps/web/src/styles.css`: funnel (off / on), popover, chip row, in the brand colors of the mockup.

## Tests
- [x] `packages/core/test/txfilters.test.ts`: acceptance criteria 1–5.
- [x] `apps/server/test/transactions.test.ts`: criteria 6–8.
- [x] `apps/web/test/dates.test.ts`: criterion 9 (pure function, fixed "today").

## Docs
- [x] README: the Transactions paragraph (around "search covers payee…") mentions column filters, chips, and that
      select-all and approve-all cover them.
- [x] CLAUDE.md: nothing in "Not built yet" changes; no edit unless a built-feature line mentions search.
- [ ] `BACKLOG.md`: tick the item.
- [x] `docs/DESIGN.md`: no design change (no edit).

## Checks
- [x] `pnpm typecheck`.
- [x] `pnpm vitest run packages/core/test/txfilters.test.ts packages/core/test/txquery.test.ts apps/server/test/transactions.test.ts apps/web/test/dates.test.ts`.
- [ ] Manual checks 10–13 with `pnpm dev` (mock bank history for volume).
- [ ] Leave the full suite and `pnpm eval` at `--every 1/2/3/5` to CI; read the `test` check run.
