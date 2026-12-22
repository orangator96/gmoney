# Import history from YNAB

## Goal

Someone leaving YNAB drops in one file and keeps their years: payees, categories, splits, memos and transfers. Rows already in
gmoney are matched, not doubled; older rows go in ahead of them, approved; and an account's total stays what the bank says.

Mockup: `docs/mockups/YnabImport.dc.html`. No migration.

**Build order.** After `docs/specs/2026-12-22-core-import-loop`, whose files this uses, and agreed with it. Then core, file
reading, screen, each its own pull request (`tasks.md`).

## The file

YNAB's web app exports a plan as two text files, checked against
[its help page](https://support.ynab.com/en_us/how-to-export-plan-data-Sy_CouWA9) on December 22, 2026: the plan and the register. Only
the register is read. They are CSV, or TSV for a currency with a decimal comma. The columns:

```
"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"
"Everyday Checking","","08/14/2024","Corner Bakery","Everyday: Dining Out","Everyday","Dining Out","",$6.40,$0.00,"Cleared"
"Everyday Checking","","08/15/2024","Big Box Store","Everyday: Groceries","Everyday","Groceries","Split (1/2) snacks",$30.00,$0.00,"Cleared"
"Everyday Checking","","08/15/2024","Big Box Store","Pets: Food","Pets","Food","Split (2/2) ",$12.00,$0.00,"Cleared"
"Everyday Checking","","08/16/2024","Transfer : Rainy Day Savings","","","","",$50.00,$0.00,"Reconciled"
```

YNAB documents neither the columns nor what a row looks like. They come from the published parser `parse-ynab-export` and its samples
(2019 to 2022) and from a current converter's notes. **So these are assumptions until a real export has been read**, and the parser must
report a file that breaks one, never guess:

| Assumed | If it doesn't hold |
| --- | --- |
| Column names as above, in any order. Flag and Cleared may be missing | A missing Account, Date, Payee, Outflow, Inflow or `Category Group/Category` means this isn't a YNAB register: the ordinary CSV import takes it |
| A split is consecutive lines, same account and date, memos `Split (1/n)` to `Split (n/n)` | The lines come in as separate transactions, with a note saying how many |
| A transfer has a line in each account, payee `Transfer : <other account>` | The side found alone stays an unlinked transfer |
| The opening balance has the payee `Starting Balance` | No opening balance is set |
| Hidden categories sit in the group `Hidden Categories` | They come in as ordinary categories |

Dates follow the plan's setting and amounts carry its currency symbol. `dateFormatsFor`, `parseAmount` and `detectDecimal` already read
both. The amount is inflow minus outflow. Years of dates leave one format; if two still fit, the preview asks.

## Decisions

1. **The user's own past choices, not guesses.** A YNAB category was chosen by this person and they press Import, so older rows arrive
   approved with `category_source = 'user'`. Everything that comes in by itself still waits in To review.
2. **The user's choices in gmoney win.** On a matched row, YNAB only fills what the user hasn't set there.
3. **The bank wins on what happened.** Once gmoney has an account's bank history, YNAB can't add to it by default. A leftover (a hand-entered
   row the bank never had, a balance adjustment) is counted, can be looked at, and is left out unless the user chooses **Add to review**.
   An imported row can't be deleted, so adding them unasked would leave the account wrong for good. Leaving out loses nothing: the
   same file can be imported again with the other answer.
4. **Its own matching, in one pass.** The importer decides row by row and asks when unsure, which for years of overlap would mean thousands of
   questions, because YNAB has payee names, not bank text. With both full lists in hand, pairs can be settled together. The importer isn't
   changed, so the scorecard can't move.
5. **A transfer inside a split is taken apart** when the row is older than gmoney's history: the transfer part becomes its own row, linked to
   its other side, and the rest stays together. gmoney's splits can't hold a transfer. The imported record keeps the lines as they were.
6. **A transfer with a category keeps the category.** YNAB allows that only between a budget and a tracking account (a mortgage payment). Linking
   would clear it and drop years of payments from spending. Both sides are set to `transfer_state = 'declined'` and stay unlinked.
7. **Nothing is learned from the transfers.** Rows are written under the actor `sync`, with the person in `started_by`, like every import. Under a person,
   `transfer.linked` would start linking other open suggestions by itself.

## Core: `packages/core/src/history-import.ts`

Two `Ledger` methods: `planHistory(input)`, which writes nothing, and `importHistory(input)`, which makes the same plan and writes it in one
transaction and one import batch. Types go in `types.ts`.

```ts
interface HistoryInput {
  origin: string;                       // "ynab"
  label?: string; startedBy?: string;   // as in ImportOptions
  leftovers: "leave" | "review";
  accounts: HistoryAccount[];
}
interface HistoryAccount {
  accountId: string | null;             // null: an account not made yet (planHistory only)
  startingBalance?: { date: string; amount: number };
  rows: HistoryRow[];
}
interface HistoryRow {
  date: string; amount: number; payee: string; memo: string | null;
  cleared: "uncleared" | "cleared" | "reconciled";
  category?: { text: string; id: string | null };        // the source's words, and the gmoney category
  splits?: { amount: number; memo: string | null; category?: { text: string; id: string | null }; transferTo?: number | null }[];
  transferTo?: number | null;           // index in accounts; null: an account that isn't being imported
  raw: unknown;
}
interface HistoryPlan {
  accounts: { older: number; matched: number; known: number; leftovers: { date: string; payee: string; amount: number }[] }[];
}
interface HistoryResult extends HistoryPlan { batchId: string; added: number }
```

Bad input (an unknown account or category, splits that don't add up, an amount that isn't whole cents) throws `CommandError` before anything is
written. It may import `importer.ts` for `fingerprintFor`, but never `ledger.ts` or `commands.ts` at runtime, and `importer.ts` never imports it.

### Sorting the rows, per account

Source: `file:<origin>:<accountId>`. **Known**: rows whose fingerprint this source already has. The description in a fingerprint is the
payee as written, and the occurrence number is counted over the whole file, in file order. Known rows are never touched again, so a later export can't undo
the user's edits.

The rest is matched against the account's gmoney rows, leaving out deleted, pending and starting balance rows and any row whose record from
this source is known from this file. A pair always has the same signed amount, to the cent.

1. **Alike:** at most 10 days apart and a similarity of 0.5 or more between the YNAB payee and the row's description or payee (`similarity`). Closest date first, then
   the higher similarity, then the older row. Each row is used once. Transfer rows skip this step.
2. **By count:** for what's left, group rows of one amount where each is within 3 days of a row from the other list. If a group has as many rows
   on both sides, pair them in date order.
3. Anything still unpaired is **older** when it's dated before the account's first bank or hand-entered row, and a **leftover** otherwise. Rows that
   only have records from this source don't count as that first row, so an account that lives only in YNAB has no leftovers and a newer export simply adds to it.

### Writing

**Older rows**: a transaction with the YNAB payee (`ensurePayee`), category or splits, memo and cleared state; `bank_description` null; `approved = 1`;
`manual = 0`; `user_touched = 0`. A row with no category stays uncategorized and approved. Tracking-only accounts get no category or splits. Event
`transaction.history_added`.

**Leftovers**, when asked for: the same with `approved = 0`, plus an open `duplicate` suggestion when an unpaired row of the same amount is within 3 days.

**Matched rows**: one `updateRow`, event `transaction.history_matched`, holding only the fields that change.

| Field | Taken from YNAB when |
| --- | --- |
| Payee | the user hasn't named it (`payeeSetByUser`) and it isn't a transfer |
| Category or splits | the row has no splits, no linked transfer, isn't tracking only, and is unapproved or has no category; never over `category_source = 'user'`. A split holding a transfer is left out |
| Memo | the row has none |
| Approved | it has a category, splits or a linked transfer after this, no `needs_review` and no open suggestion |

Date, amount, bank description and cleared never change. Open proposals about a row that changed are settled (`settleProposals`).

**Records**: every added or matched row gets an `imported_records` row (`external_id` null, `match_kind` `new` or `history`, `raw` as
`{ account, lines }`, `source_category` and `category_key = origin`).

**Transfers**, after all accounts: pair each row's `transferTo` with a row there that points back, the opposite amount, closest date within 7 days,
each used once. Link the two transactions with `linkTransfer`, unless one is already linked, has splits or has a category the user set. An open transfer
suggestion for exactly that pair is accepted; any other open suggestion on either row means no link. An older row whose other account isn't being imported gets
`transfer_state = 'awaiting'`: it isn't spending, and since it's approved it isn't in To review.

**Starting balances**, last, once per account:
- The account has one: YNAB's is ignored. Call `recomputeStartingBalance`, which takes the older rows out of it, so the total doesn't move.
- It has none and YNAB has one: insert it with `is_starting_balance = 1`, `startingBalanceCategory`, approved, reconciled, event
  `transaction.starting_balance`, dated the day before the first YNAB row. Its amount is YNAB's minus the posted gmoney rows dated before that first row. Set
  `starting_balance_from` to the first YNAB row's date with `updateRow`.

**Learning the names.** For each cleaned bank description (`descriptionKey`) with at least two matched rows that all got the same YNAB payee and no alias yet,
write the alias directly (`insertRow` into `payee_aliases`, `{ pk: "key" }`). Then call `reguessWaiting` once. Never use `setPayeeOn` here: it marks
each row as edited and guesses again every time. No look-alike payee questions.

### Undo

`undoBatch` puts it all back. Three things in it need fixing first, each with a test:
- It assumes every table's key is `id`. Use the event's `pk`, or an alias makes the undo fail.
- It skips a row that is `user_touched`, even one the user edited *before* the import. For a `transaction.history_matched` event, skip only when a person
  changed the row after the batch. When a row is skipped, its splits from the batch stay too.
- `ensureStartingBalance` counts a deleted starting balance as one. After an undo, a bank connected later must still be able to set it.

New accounts and categories are made by ordinary commands before the batch, so they stay, empty, after an undo.

## File import: `packages/fileimport`

- `src/ynab.ts`: `parseYnab(text)` returns null when the header isn't a register, otherwise accounts, rows, categories with counts, the date formats that fit and notes. Pure.
  The plan file (`Month` and `Category Group/Category` headers) throws "This is YNAB's plan. Drop in the file that ends in “Register” instead." A
  zip (`PK` at the start) throws "Unzip this file first, then drop in the one that ends in “Register”." A line with an unreadable date or amount is left out and
  counted, as is a line of zero.
- `src/ynab-service.ts`: preview and commit, called by `FileImports` when `parseYnab` recognizes the file. No SQL of its own. `Preview` gains `ynab?: YnabPreview`, with
  `statements` empty, `format` `"ynab"` and `ready` always false, so the dialog always opens unless every row is known (then `ready` is true and the notice says nothing is new).

```ts
interface YnabPreview {
  range: { start: string; end: string }; dateOptions: DateFormat[]; dateFormat: DateFormat;
  accounts: { name: string; accountId: string | null; type: string; onBudget: boolean; closed: boolean;
              skip: boolean; older: number; matched: number; leftovers: number }[];
  leftovers: { account: number; date: string; payee: string; amount: number }[];
  categories: { text: string; count: number; categoryId: string | null; create: { parent: string | null; name: string; hidden: boolean } | null }[];
}
// Choices.ynab
{ dateFormat?: DateFormat; leftovers?: "leave" | "review";
  accounts?: Record<string, { accountId?: string | "new"; type?: string; skip?: boolean }>;   // by YNAB name
  categories?: Record<string, string | null> }                                             // by source text; null: no category
```

- **Which account:** the one an earlier import used (the account name in its records' `raw`, read through a new `Ledger.historyAccounts(origin)`); else the open account
  with the same name; else the one with the most rows of equal amount within 3 days, when that is at least 10 rows and half of the YNAB rows since that account's
  history starts; else a new one. An account is offered once. Two YNAB accounts sent to the same one is refused.
- **New accounts:** type from `guessAccountType`, else checking. Tracking only when the type is investment or loan and no row has a category. Closed when the YNAB
  balance is zero and its last row is more than a year older than the file's last.
- **Categories:** only those that rows use. An earlier answer first (`import_category_maps`, key `ynab`); then the same group and name; then one category with
  that name, ignoring case; else a new one under its group, which is made too if needed. `Inflow: Ready to Assign` and the older `Inflow: To be Budgeted` are
  the category with the role. `Hidden Categories` become hidden, top-level categories. Names over `MAX_NAME` are cut.
- **Commit:** `createAccount` (then `updateAccount` for closed), `createCategory`, `setImportCategories` (key and label `ynab` / "YNAB", mode `map`), then
  `importHistory`. No `import_profiles` row, or the app would remind them to download from YNAB again.
- **Debug bundle and scrubbing:** `raw`'s new shape and the new event keys need rules. `gmoney scrub` must give an account the same made-up name in the Account column and
  after `Transfer : `, and keep `Split (1/2)`, `Starting Balance` and the Inflow categories readable.

## Server and web

The routes don't change. `apps/web/src/YnabImport.tsx` is the dialog on the board, opened by `App.tsx` when a preview has `ynab`. It uses the
components in `src/ui` (`docs/agents/ui.md`) and the category picker the import dialog already has, plus "No category".

- **Loading:** changing an account or type asks for a new preview; the numbers stay, dimmed, until it arrives. **Error:** in words above the buttons, with everything
  chosen still there. **Importing:** both buttons off, and the spinner line the file import has.
- With no leftovers their line isn't shown. A choice of date format appears beside the date range only when two fit.
- **After:** the notice with Undo, which calls `undoBatch`. The import also appears under Recent imports.
- History lines: "Imported from YNAB" and "Matched with YNAB", with the fields that changed.
- Phone: one card per account and the button in a bar at the bottom.
- Members with view only can't import, as today.

## Edge cases, each with a test

| Case | Expected |
| --- | --- |
| Same file twice; then a newer export | Nothing new; then only the new rows |
| A payee renamed in YNAB between exports | Matches its earlier row; no second copy |
| Two equal amounts on one day, both in both lists | Two pairs, no leftovers |
| Two at the bank, one in YNAB, neither name alike | No pair; one leftover |
| YNAB dated 2 days before the bank's first row, the bank's copy 1 day after it | Matched, not added as older |
| Bank account with a starting balance | Total unchanged to the cent |
| gmoney rows older than YNAB's first, no starting balance | The total is YNAB's opening balance plus every row since it |
| Matched row the user categorized, named or approved | Those fields unchanged |
| Card payment, both sides older; one side matched, one older | Linked, no category, not counted as spending |
| Paycheck split with a part sent to savings | Two rows that add up to the original, one linked |
| Mortgage payment with a category, to a tracking account | Category kept, not linked |
| Pending row of the same amount | Not matched |
| Undo, with one row edited after the import | Everything back except that row |

## Acceptance criteria

1. The table above, plus a test over a made-up ten-year history: with leftovers left out, every account that had a starting balance keeps its total, every new account
   ends at YNAB's total, and older + matched + known + leftovers equals the rows read, for every account.
2. Undoing that import leaves every account total, category, payee, memo and approval as before, and a second import then gives the same result as the first.
3. 20,000 rows import in under a minute on a laptop: rows, payees and records are read once per account, never per row.
4. `pnpm typecheck` and `pnpm test` pass; the scorecard is clean and its tables are the same as `main` at `--every 1`, `2`, `3` and `5`.
5. **Before the file reading is merged**, a real export has been read on its owner's own computer and the assumptions above confirmed or corrected. Only a scrubbed copy
   (`pnpm gmoney scrub`), checked by its owner, may become a fixture; otherwise the fixture is made up in the same shape.
6. The dialog matches the board at 1440, 1024 and 390px, light and dark, and works by keyboard.

## Out of scope

- Budgeted amounts and targets (the plan file), which wait for the budget engine. Flags stay in the raw record only.
- YNAB's API, YNAB 4 files, photos and scheduled transactions.
- Other apps. `importHistory` knows nothing about YNAB, so Actual, Monarch or Quicken need only a reader.
- Bank files older than the YNAB history imported *afterwards* go through the ordinary importer and may ask about duplicates. The README says to connect banks and import bank
  files first.
