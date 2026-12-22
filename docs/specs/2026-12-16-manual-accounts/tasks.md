# Tasks: manual accounts

Core (`packages/core`)
- [x] `types.ts`:
      - `createAccount`: `startingBalance?`, `startingDate?`;
      - `addTransaction`: `cleared?`;
      - new commands `setCleared`, `editManualTransaction`, `deleteManualTransaction`;
      - `TransactionQuery.ids?`;
      - history kinds `cleared_set`, `manual_edited`, `deleted`.
- [x] `commands.ts`: `"cash"` in `ACCOUNT_TYPES`. Shared helpers: `isDay`, `checkCents` (whole cents with an
      absolute value of at most 10^11), and `handEntered(t)` (`manual` and no `imported_records`).
- [x] `importer.ts`: export `startingBalanceCategory(db, account)` and use it in `ensureStartingBalance`.
- [x] `createAccount`:
      - on-budget default by type;
      - validation;
      - for a nonzero balance, the starting balance row and its `transaction.starting_balance` event;
      - `starting_balance_from` set to the starting date plus one day.
- [x] `addTransaction`: validation and the `cleared` option.
- [x] `setCleared`, with the refusals, the no-op case and the version check.
- [x] `editManualTransaction` (hand-entered only, not reconciled, transfer and split guards) and
      `deleteManualTransaction` (with `retireLinks`).
- [x] `ledger.ts`: `hand_entered` in `decorate` and the view type; `listPayees()` with `lastCategoryId`.
- [x] `txquery.ts`: the `ids` filter (at most 50).
- [x] `history.ts`: mappings for `transaction.cleared_set`, `transaction.manual_edited` and
      `transaction.manual_deleted`.
- [x] `importer.ts` (sync path): when branch C matches a `manual` candidate with a posted row and the transaction is
      uncleared, set it cleared, even when that's the only change.
- [x] `test/manual.test.ts`: acceptance criteria 1–11.

Server and fileimport
- [x] `apps/server/src/app.ts`: `GET /api/payees`; the repeated `id` parameter in `queryFromParams`.
- [x] `apps/server/test/transactions.test.ts`: `setCleared` returns 409 on a stale version and 400 on a reconciled
      row; `/api/payees`; the `id` filter.
- [x] `packages/fileimport/test/bundle.test.ts`: a bundle builds with all three new events.

Web (`apps/web`)
- [x] `api.ts`: `cleared`, `manual` and `hand_entered` on `Tx`; `payees()`; `ids` in `TxQuery`; the history kinds.
- [x] The `cash` type in `AccountsNav.tsx` (label and Cash group) and in `ImportDialog.tsx`.
- [x] `AddAccountDialog.tsx`, the "Add" link in `AccountsNav.tsx` and `Sidebar.tsx`, and in `App.tsx` the dialog
      state, opening the new account, and the welcome-screen button.
- [x] `Transactions.tsx`: the cleared column (header icon, the four markers, `setCleared`, `cols` + 1 in both
      places).
- [x] `AddRow.tsx`: the add row's fields, payee listbox with "New payee", category from the payee, Out/In toggle,
      cleared marker, Tab, Enter and Esc, and Save and Cancel.
- [x] `Transactions.tsx`:
      - the + button and "N add" hint in the `.keys` row, and the N key;
      - the `adding` tbody above the virtualized rows;
      - row shortcuts off while the add row is open.
- [x] Saved rows stay pinned until the user moves on, then the "hidden by the current filters" check and toast.
- [x] Under 640px, the small form instead of the row (same field state).
- [x] Editing in place on hand-entered rows: the dashed date and amount, a click or E, Enter or blur to save, Esc to
      revert; "Entered by hand" under the payee; "E edit" in the hints.
- [x] `TransactionDetail.tsx`: Delete with an inline confirmation for hand-entered rows; history text for the three
      new kinds.
- [x] `styles.css`: the add row, the markers (mockup colors) and the add account form.

Docs
- [x] `docs/DESIGN.md`:
      - field ownership: the user owns date and amount on hand-entered rows until a bank row matches; who sets
        `cleared`;
      - manual accounts and their starting balance rule;
      - the on-budget default by type.
- [x] `CLAUDE.md`: what's built (manual accounts, the add row with N, editing with E, deleting hand-entered rows,
      the cleared column).
- [x] `README.md`: keeping an account by hand.
- [x] `docs/mockups/README.md`: list `TransactionsAdd.dc.html` if it isn't there yet.
- [ ] `BACKLOG.md`: tick the item.

Checks
- [x] `pnpm typecheck`
- [x] `pnpm vitest run packages/core/test/manual.test.ts packages/core/test/startbalance.test.ts packages/core/test/accounts.test.ts apps/server/test/transactions.test.ts packages/fileimport/test/bundle.test.ts`
- [ ] The manual web checks in the spec, at 1440px and 400px.
- [ ] CI: the full suite and `pnpm eval` at `--every 1/2/3/5`, all with zero errors.
