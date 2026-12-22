# Manual accounts, hand-entered transactions, and the cleared marker

## Goal

People can keep an account by hand. "Add account" in the sidebar creates one with a type, on budget or tracking
only, and a starting balance. "+ Add transaction" (or N) opens a blank row at the top of the table, typed in
YNAB-style, for any account. Rows entered by hand can have their date and amount edited in place and can be deleted.
A cleared column shows each row as uncleared, cleared, pending or reconciled, and a click clears or unclears a row.

Mockups: `docs/mockups/TransactionsAdd.dc.html` (the add row, an edited hand-entered row, the cleared markers) and
`docs/mockups/Transactions.dc.html` (the cleared column). Add account has no mockup; it follows ImportDialog's
modal.

## Affected files

Change:
- `packages/core/src/types.ts`: these commands and fields:
  - `createAccount` gains `startingBalance?` and `startingDate?`;
  - `addTransaction` gains `cleared?`;
  - new commands `setCleared`, `editManualTransaction` and `deleteManualTransaction`;
  - `TransactionQuery.ids?`;
  - new history kinds `cleared_set`, `manual_edited` and `deleted`.
- `packages/core/src/commands.ts`: the commands above, validation, `"cash"` in `ACCOUNT_TYPES`, the on-budget default
  by type, and the starting balance row.
- `packages/core/src/importer.ts`:
  - export `startingBalanceCategory(db, account)`, so the importer and `createAccount` share today's Ready to Assign
    rule;
  - the cleared-on-match change under Edge cases. **This touches sync: `pnpm eval` must stay at zero errors at
    `--every 1/2/3/5`.**
- `packages/core/src/ledger.ts`: `decorate` adds `hand_entered` (`manual` and no imported records). New
  `listPayees()`: id, name, row count, and the category of the payee's most recent categorized row (not split, not a
  transfer, not deleted, not a starting balance). The "Starting Balance" payee is left out.
- `packages/core/src/txquery.ts`: `ids` filter (`t.id IN (...)`, at most 50).
- `packages/core/src/history.ts`: map the three new event types.
- `apps/server/src/app.ts`: `GET /api/payees`, and a repeated `id` parameter in `queryFromParams`.
- `apps/web/src/api.ts`: add `cleared`, `manual` and `hand_entered` to `Tx`; `api.payees()`; `ids` in `TxQuery`; the
  new history kinds.
- `apps/web/src/AccountsNav.tsx`, `Sidebar.tsx`: an "Add" link in the Accounts heading, always shown, and an
  `onAddAccount` prop. The `cash` type goes in `ACCOUNT_TYPE_LABELS` and the Cash group.
- `apps/web/src/App.tsx`: Add account dialog state; "Add an account by hand" on the welcome screen; open the new
  account after it's created.
- `apps/web/src/Transactions.tsx`: the + button in the keys row, the N and E keys, the add row, in-place date and
  amount editing, and the cleared column (`cols` + 1 in both places).
- `apps/web/src/TransactionDetail.tsx`: Delete for hand-entered rows; history text for the new kinds.
- `apps/web/src/ImportDialog.tsx`: the `cash` type.
- `apps/web/src/styles.css`.

Add:
- `apps/web/src/AddAccountDialog.tsx`.
- `apps/web/src/AddRow.tsx`: the add row and its narrow-screen form. Both share one field state hook.
- `packages/core/test/manual.test.ts`.

**No migration.** Every column already exists (`accounts.on_budget` and `starting_balance_from`;
`transactions.cleared`, `manual`, `deleted` and `is_starting_balance`) and has a `RULES` entry. The new events carry
only `updateRow`'s usual `undo`/`after` data with keys the bundle already scrubs (`date`, `amount` matches
`AMOUNT_KEY`, and `cleared` and `deleted` are in `SAFE_KEYS`). A test builds a debug bundle containing all three
events.

## Commands and routes

Everything goes through `POST /api/commands`.

**`createAccount`** `{ name, accountType?, last4?, onBudget?, startingBalance?, startingDate? }`
- Types: `checking, savings, credit, cash, investment, loan, other`. `cash` is new and needs no migration (the type
  is stored as text).
- A missing `onBudget` defaults by type: tracking only for investment and loan, on budget for the rest. File import
  already passes `onBudget`, and SimpleFIN accounts don't use this command, so neither changes.
- `startingBalance` is integer cents, with money owed negative. The form asks credit cards and loans for
  "Amount owed" and sends its negative.
- When `startingBalance` is nonzero, the command inserts the starting balance row as `ensureStartingBalance` does:
  - "Starting Balance" payee, `is_starting_balance`, approved, reconciled, `category_source: "system"`, the category
    from `startingBalanceCategory`;
  - event `transaction.starting_balance` with data `{ accountId, amount }`;
  - dated `startingDate`, with `starting_balance_from` set to the next day. The balance is "at the end of that day",
    the importer's coverage rule.
- A zero or missing balance adds no row.
- Validation:
  - a name of 1–80 characters after trimming;
  - a known type;
  - whole cents with an absolute value of at most 10^11;
  - a real calendar date (default: today's UTC date; the web sends the local date).

**`addTransaction`** `{ accountId, date, amount, payee, categoryId?, memo?, cleared? }`
- Validates a real date, a nonzero whole amount within the bound, a payee of 1–100 characters, a memo of at most 500
  characters (trimmed; empty becomes null), the category, and `cleared` (`"cleared"` or `"uncleared"`, default
  uncleared).
- The row is still `manual`, `approved` (the user typed it) and `user_touched`.

**`setCleared`** `{ id, version, cleared: "cleared" | "uncleared" }`
- Version check (409), then event `transaction.cleared_set`.
- Refused (400): reconciled ("Reconciled transactions are locked."), pending ("Still pending at the bank; it clears
  when it posts."), starting balance, a bad value. A missing or deleted row is `not_found`.
- The same value returns the row and writes no event.

**`editManualTransaction`** `{ id, version, date?, amount? }`
- Only for a hand-entered row (`manual = 1` and no `imported_records`). Otherwise 400: "This came from your bank, so
  the bank owns its date and amount."
- Refused (400): reconciled; an amount change on a linked transfer ("Unlink the transfer first"); an amount change on
  a split row whose parts no longer add up ("Change the split first"); a bad date or amount.
- Version check (409), then event `transaction.manual_edited` with only the changed fields. Nothing changed means no
  event.

**`deleteManualTransaction`** `{ id, version }`
- The same hand-entered rule; refused when reconciled.
- Version check (409), then `{ deleted: 1 }` with event `transaction.manual_deleted`, then `retireLinks` (frees a
  transfer's other side and closes open suggestions; it's already in `commands.ts`).

**History** (`history.ts`):
- `cleared_set` reads "You marked it cleared" or "You marked it uncleared".
- `manual_edited { changes: [{ field: "date" | "amount", before, after }] }` reads "You changed the amount from …
  to …".
- `deleted` reads "You deleted it".

**`GET /api/payees`**: `[{ id, name, n, lastCategoryId }]`, sorted by n descending. It feeds the add row's payee
suggestions and the category guess.

**`GET /api/transactions?id=<id>`**: the `ids` filter, ANDed with the rest of the query. It tells the client whether
a saved row matches the current tab, search and filters.

**Field ownership** (goes in DESIGN.md): on a hand-entered row with no bank record, the user owns date and amount.
Once a bank row matches it, the bank owns them again (locked). `cleared` is set by the bank when a row posts or
matches; the user can change it until it's reconciled.

## The screens

**Add account** (modal, `.modal-backdrop` and `.modal`, `role="dialog"`)
- Name.
- Type: Checking, Savings, Credit card, Cash, Investment, Loan, Other.
- On budget or Tracking only (net worth): follows the type's default until touched.
- Starting balance, or "Amount owed" for credit cards and loans (a minus sign is refused there).
- "Balance at the end of": a date, default `localToday()`, shown when the balance isn't 0.
- "Add account". It closes, opens the new account, and toasts "Added <name>".
- Errors show inline. Escape and the backdrop close it.

**Add row** (as drawn in TransactionsAdd)
- Opening it: a green "+ Add transaction" button with an N hint, first in the `.keys` row above the table (and
  "N add" among the hints), or the N key when no field or dialog has focus.
- Where it lives: in its own `<tbody className="adding">` above the virtualized `<tbody>`, so virtualization and
  infinite scroll are untouched. It's pinned (shown before the rows), with a green left bar.
- Cells in table order:
  - Status shows "+";
  - Date: today, local time;
  - Payee: a listbox of suggestions from `/api/payees` filtered by the typed text, each with "· <Category> last
    time", plus "New payee “…”";
  - Category: when a known payee is picked and the category is untouched, it's prefilled with `lastCategoryId` and
    marked "· from the payee"; click or C opens `CategoryPicker`, and a pick only sets the field and moves to Memo;
  - Memo, under the category;
  - Account: a select, shown only in the all-accounts view. On an account page there's no Account column, so the
    row goes to that account. In all accounts it preselects the last account used (localStorage), else the first
    on-budget account;
  - Amount with an Out/In toggle (default Out; a positive number, stored negative for Out);
  - the cleared marker (toggles locally and is sent as `cleared`).
- Under the row, a line of hints (Tab next field, Enter save and add another, Esc cancel) and Cancel and Save
  buttons.
- Keys: Tab moves between fields. Enter saves, then opens a fresh blank row that keeps the account and date. Esc
  cancels. Saving shows errors inline in the row's hint line.
- While the row is open, the row-level shortcuts (J/K/A/C/S/X/D/E) are off. N while it's open focuses its Payee.
- Saved rows stay visible as normal rows in the `adding` tbody until the user moves on (closes the add row, or
  changes tab, search or filters). The list reloads as usual, and a pinned row also found in the loaded rows is shown
  only once.
- On moving on, the client asks `GET /api/transactions?<current query>&id=…&limit=1` for each saved row (at most the
  last 50). For any that don't match: a toast "Added <payee>, but the current filters hide it" (or "Added 3
  transactions the current filters hide").
- Under 640px wide, the + opens a small form (a modal with the same fields stacked, same keys and buttons) instead of
  a row.

**Editing a hand-entered row**
- Where `hand_entered` is true, the date and the amount show a dashed underline. Under the payee it says "Entered by
  hand".
- A click on either, or E on the cursor row (date first; Tab goes to amount), turns them into inputs. The amount is
  signed text through `parseMoney`. Enter or blur saves through `editManualTransaction`, and Esc reverts.
- Bank rows: nothing to click, and E does nothing.
- E is new and clashes with none of J/K/C/A/S/X/D/N/Enter or `/`.

**Deleting**: the details panel of a hand-entered row has "Delete transaction". It asks for confirmation inline ("Delete
<payee>, <amount>? It stays in the history.") and then sends `deleteManualTransaction`. The panel closes and a
toast says "Deleted <payee>". There's no undo: toasts have no actions today, and the confirmation stands in.

**Cleared column** (as drawn)
- A narrow column right of Amount, left of the details button. The header is a check-in-circle icon with title and
  aria-label "Cleared", and no filter.
- Markers (18px):
  - uncleared: a hollow ring, 2px `#8a958f`;
  - cleared: filled `#2f7d55` with a white check;
  - pending: a dashed ring, `#b9ae93`;
  - reconciled: a lock, stroke `#4c5a54`.
- Uncleared and cleared are buttons (`stopPropagation`, titles "Uncleared: click to mark cleared" and "Cleared: click
  to mark uncleared") that send `setCleared`.
- Pending and reconciled are `role="img"` spans with titles ("Pending at the bank", "Reconciled"). A click does
  nothing.
- No shortcut for it.

## Edge cases

- **Zero starting balance**: no row. A later bank link adds one from the bank's balance, as today.
- **Nonzero starting balance, then linked to a bank**: the importer keeps the existing row. Older bank rows (before
  `starting_balance_from`) are moved out of it by `adjustStartingBalance`, so nothing counts twice.
  Rows typed by hand are never part of it (the balance is as of when it was entered): neither
  `adjustStartingBalance` (bank updates to a matched manual row) nor `recomputeStartingBalance` counts them.
- **Manual meets bank**: the importer already auto-matches manual rows with no records (`findCandidates`, kind
  `manual`, exact amount). The user's payee, category and memo stay. The row stops being `hand_entered`, so its date
  and amount lock and Delete goes away. Undoing that import removes the record, and the row is hand-entered again.
- **Cleared on match**: a posted bank row matched to a manual row leaves it uncleared today. Fix: in branch C, for a
  `manual` candidate with a posted row and an uncleared transaction, add `cleared: "cleared"` to the bank update, and
  apply it even when it's the only change. `acceptSuggestion` already does this.
- **Editing races a sync** that just matched the row: the version check gives 409. After the reload the row is
  locked.
- **Deleting one side of a linked transfer**: the other side goes back to waiting (`retireLinks`).
- **Stale versions**: 409 on every new command, through `run`'s existing conflict handling.
- **Reconciled rows**: edit, delete and clear are all refused. The UI shows the lock and no edit affordances.
- **Future dates**: allowed. Overpaid card at creation: enter 0, then add an In row. Duplicate account names:
  allowed.
- **The add row when the list is empty or on the To review tab**: the row still shows. A saved row (approved) is
  hidden from To review, so it gets the toast after moving on.

## Acceptance criteria

Core (`packages/core/test/manual.test.ts`, unless noted):
1. Checking with `startingBalance: 250000` on 2026-12-01 gets one reconciled, approved row in Ready to Assign, and
   `starting_balance_from` is 2026-12-02.
2. A credit card's starting balance row has no category. A loan without `onBudget` is tracking only; cash is on
   budget.
3. A balance of 0 adds no row.
4. `createAccount` validation refuses a blank name, an unknown type, a fractional balance and `2026-02-30`.
5. `addTransaction` validation refuses a bad date, a 0 or fractional amount, a blank payee and a memo over 500
   characters. A valid row is manual, approved and uncleared, or cleared when asked.
6. `setCleared` toggles and bumps the version, writes history, and refuses reconciled, pending and starting balance
   rows. Through `POST /api/commands` (`apps/server/test/transactions.test.ts`): a stale version gives 409, a
   reconciled row gives 400.
7. `editManualTransaction` changes the date and amount of a hand-entered row and writes `manual_edited` history. It
   refuses a bank-matched row, a reconciled row, an amount on a linked transfer, and a stale version (409).
8. `deleteManualTransaction` hides the row and frees a transfer peer. It refuses bank-matched and reconciled rows.
   History shows "deleted" (with `includeDeleted`).
9. A manual row later matched by a posted bank row is cleared, no longer `hand_entered`, and keeps the user's fields.
10. A manual card with −50000 at the end of 2026-12-01, then an import with rows on 11-20 and 12-05, totals −50000
    plus the 12-05 row.
11. `listPayees` returns each payee's most recent category. The `ids` filter combines with `show: "review"`.
12. A debug bundle builds from a ledger holding all three new events (`packages/fileimport/test/bundle.test.ts`).
13. `pnpm eval` has zero errors at every interval (CI).

Web, checked by hand with `pnpm dev` at 1440px and at 400px:
- **Add account**: with and without a balance, for checking and for a card (labelled Amount owed). It lands in the
  right group.
- **The add row**: open it with + and with N, in all accounts (Account select) and on an account page (no select).
  - Picking a payee prefills its last category.
  - Enter saves and keeps the account and date. Esc cancels.
  - Saving on To review shows the "hidden" toast after moving on.
  - Scrolling still loads more.
- **Narrow screens**: the + opens the small form.
- **Editing**: E or a click edits the date and amount on a hand-entered row; a bank row can't be edited.
- **Deleting**: Delete in the panel asks first.
- **Cleared column**: all four markers show; a click toggles; a reconciled click does nothing.
- **Row click**: a plain click on a row still only moves the cursor.

## Out of scope

- Entering a transfer by hand.
- Changing on budget or tracking only after creation, and closing accounts.
- The reconcile flow UI (the Reconcile mockup).
- Bulk clear and a clearing shortcut.
- A filter on the cleared column.
- Undo actions in toasts.
- Scheduled or recurring transactions.
