# Tasks: search and infinite scroll on Transactions

Spec: `spec.md` in this folder. Files the implementer needs: `packages/core/src/{ledger,types,migrations,index}.ts`,
`apps/server/src/app.ts`, `apps/web/src/{api,App,Transactions}.tsx|ts`, the register styles, and the tests named below.

## Core
- [x] Migration 8 in `packages/core/src/migrations.ts`: `CREATE INDEX idx_tx_order ON transactions(date, created_at, id);` with a one-line comment.
- [x] Types in `packages/core/src/types.ts`: `TransactionQuery`, `TransactionPage`, `SelectionRow`.
- [x] `packages/core/src/txquery.ts`: `parseAmountSearch(text)` (sign, exact cents vs whole-dollar range), LIKE escaping, `transactionWhere(query)`, `encodeCursor` / `decodeCursor` (bad input throws `CommandError`). Export from `index.ts`.
- [x] `ledger.ts`: `APPROVABLE` constant; `listTransactions` through `transactionWhere`, order `date, created_at, id` DESC, still returns an array.
- [x] `ledger.ts`: `pageTransactions(query, { cursor, limit, through })` with `total`, `approvable`, `next`; limit default 200, max 500; `through` cap 5000.
- [x] `ledger.ts`: `resolveSelection(query, except)` returning `SelectionRow[]`, 20,000 cap.

## Server
- [x] `GET /api/transactions`: parse `show`, `accountId`, `q`, `cursor`, `limit`, `through` into a query and page; return `TransactionPage`.
- [x] `POST /api/transactions/resolve`: `{ query, except, expected }`; 409 `selection_changed` with `count` on mismatch.
- [x] `POST /api/commands/batch`: 1–500 commands, each via `ledger.execute`, per-slot results for 409 and `CommandError`, `seq` at the end.

## Web
- [x] `api.ts`: `transactions(query, page)` returning `TransactionPage`, `resolveSelection`, `commandBatch`; `TxQuery`, `TxPage`, `SelectionRow` types.
- [x] `App.tsx`: hold `search`, loaded rows, `total`, `approvable`, `next`; `loadMore()` (one in flight); reset on search, tab or account change; live refetch of the window with `through`, falling back to the top when `next` comes back; hold SSE reloads during a bulk run.
- [x] `Transactions.tsx`: search box and match total per the mockup header; `/` focuses, Escape clears; empty-state wording with a search.
- [x] Add `@tanstack/react-virtual` (run `npm view @tanstack/react-virtual version` first, pin it; keep minimumReleaseAge). Virtualize `tbody` with `useWindowVirtualizer`, `measureElement`, spacer rows; `Row` as `React.memo` with stable callbacks; "Loading more…" row; load more within 50 rows of the end.
- [x] J/K by index with `scrollToIndex`; J at the last loaded row loads the next page and moves into it.
- [x] Selection model `ids | matching(except)`; header checkbox; "Select all N matching" in the bulk bar; count `total − except.size`; X and clicks toggle `except` in matching mode.
- [x] Rule helpers take a `SelectionRow`-shaped value; `Tx` → `SelectionRow` mapper.
- [x] Bulk approve, bulk categorize (categorize then approve with returned versions) and "Approve all · N" (from `approvable`) through resolve + `commandBatch` in chunks of 500, with progress in the bulk bar and a toast counting done, conflicts and skipped; `selection_changed` message.
- [x] Styles for the search box, total and "Loading more…" row in the brand palette.

## Tests
- [x] `packages/core/test/txquery.test.ts`: acceptance 1–5 (paging with identical dates, text and amount search, escaping, totals, `APPROVABLE` vs the web rules per `needs_review` value, resolve with except and cap).
- [x] `apps/server/test/transactions.test.ts`: acceptance 5–7 (page shape, bad cursor, `through`, resolve 409, batch with one stale row).
- [x] Existing core, fileimport and migrate tests still pass (acceptance 8–9).

## Docs and checks
- [x] README: mention search, scrolling everything and "Select all N matching" where the Transactions screen is described (commands-only blocks).
- [x] CLAUDE.md: nothing new unless the Transactions description there lists the 1000-row behaviour; tick the item in `BACKLOG.md`.
- [x] `docs/DESIGN.md` API row: paged reads with a cursor and `POST /api/commands/batch` (each command keeps its own version check).
- [x] `pnpm typecheck`, targeted `vitest` for core and server; leave the full suite and `pnpm eval` to CI and read its result.
- [ ] Manual checks 10–13 from the spec with 3,000+ rows. (Not run here: no browser; left for the reviewer or owner.)
