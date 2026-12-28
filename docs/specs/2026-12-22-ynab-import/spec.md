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
(2019 to 2022) and from a current converter's notes. The parser must
report a file that breaks one, never guess. A real export read on December 23, 2026 (comma separated, month first) bore them all out,
except that it had no hidden categories and no transfer inside a split, so those two are still assumptions:

| Assumed | If it doesn't hold |
| --- | --- |
| Column names as above, in any order. Flag and Cleared may be missing | A missing Account, Date, Payee, Outflow, Inflow or `Category Group/Category` means this isn't a YNAB register: the ordinary CSV import takes it |
| A split is consecutive lines, same account and date, memos `Split (1/n)` to `Split (n/n)` | The lines come in as separate transactions, with a note saying how many |
| A transfer has a line in each account, payee `Transfer : <other account>` | The side found alone stays an unlinked transfer |
| The opening balance has the payee `Starting Balance` | No opening balance is set |
| Hidden categories sit in the group `Hidden Categories` | They come in as ordinary categories |

Dates follow the plan's setting and amounts carry its currency symbol. `dateFormatsFor`, `parseAmount` and `ynabDecimal` (`detectDecimal` with the currency sign taken off first) already read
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
   questions, because YNAB has payee names, not bank text. With both full lists in hand, pairs can be settled together. How the importer matches doesn't change; it gains a
   few guards (below), and the scorecard's tables must stay the same.
5. **A transfer inside a split is taken apart** when the row is older than gmoney's history: the transfer part becomes its own row, linked to
   its other side, and the rest stays together. gmoney's splits can't hold a transfer. The imported record keeps the lines as they were.
6. **A transfer with a category keeps the category.** YNAB allows that only between a budget and a tracking account (a mortgage payment). Linking
   would clear it and drop years of payments from spending. Both sides are set to `transfer_state = 'declined'` and stay unlinked. If either is already
   linked in gmoney or has an open transfer suggestion, that stands: neither side's state changes.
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
  accounts: { older: number; matched: number; known: number; changed: number; leftovers: { date: string; payee: string; amount: number }[] }[];
}
interface HistoryResult extends HistoryPlan { batchId: string; added: number; unpairedTransfers: number; summary: ImportSummary }
```

Bad input (an unknown account or category, splits that don't add up, an amount that isn't whole cents) throws `CommandError` before anything is
written. It may import `importer.ts` for `fingerprintFor`, but never `ledger.ts` or `commands.ts` at runtime, and `importer.ts` never imports it.

### Sorting the rows, per account

A record's source is `history:<origin>:<accountId>`. The prefix `history:` is how the rest of the core tells such a record from a bank's.
**Known**: rows whose fingerprint this source already has. It is `<origin>:` followed by `fingerprintFor` with the payee as the description, so it can never equal a
bank row's. The occurrence number is counted over the whole file, in file order. Known rows are never touched again, so a later export can't undo
the user's edits.

The rest is matched against the account's gmoney rows, leaving out deleted, pending and starting balance rows and any row whose record from
this source is known from this file. A pair always has the same signed amount, to the cent.

1. **Alike:** at most 10 days apart and a similarity of 0.5 or more between the YNAB payee and the row's description or payee (`similarity`, both sides through `descriptionKey` first). Closest date first, then
   the higher similarity, then the older row. Each row is used once. Transfer rows skip this step.
2. **By count:** for what's left, group rows of one amount where each is within 3 days of a row from the other list. If a group has as many rows
   on both sides, pair them in date order. The names may share nothing ("AMZN MKTP" and a store's full name), and that is accepted: both lists claim to be
   everything in that account in those days, and only the user's own fields can come out wrong, never money.
3. **Changed since an earlier export:** a row still unpaired, when an earlier record of this source that isn't in this file is within 10 days with the same sign and an alike payee.
   If the earlier row has no bank record, the new one is always added, unapproved, with an open `duplicate` suggestion to it. If it has one, the bank already settled the
   amount, so the new row is a leftover like any other, and counted only as one. Each earlier record is used once.
   A row deleted in YNAB, with nothing in its place, stays as it is.
4. Anything else is **older** or a **leftover**. Older means dated before the account's boundary and on a day no bank or file import covered
   (an import covers its first record's day to its last; two a week or less apart count as one stretch, since downloads overlap; an undone import covers
   none, also where the undo kept rows: the boundary doesn't reach back to an earlier file, whose days gmoney knows). The boundary:
   - the account has a starting balance that no history import made (the batch in its `created_batch_id`, if any, isn't a `history:` one): `starting_balance_from`, and nothing else. It can be earlier than the first bank row, and only rows before it are taken out of the balance;
   - otherwise: its first row with a bank record (one whose source isn't `history:`);
   - neither: no boundary, everything is older unless a day was covered. So an account that lives only in YNAB has no leftovers, and a newer export simply adds to it.

### Writing

**Older rows**: a transaction with the YNAB payee (`ensurePayee`; null when blank), category or splits, memo and cleared state; `bank_description` null; `approved = 1`;
`manual = 0`; `user_touched = 0`. A row with no category stays uncategorized and approved. Tracking-only accounts get no category or splits. Event
`transaction.history_added`.

**Leftovers**, when asked for: the same with `approved = 0` (1 in a tracking-only account, where nothing waits for approval), plus an open `duplicate` suggestion when an unpaired row of the same amount is within 3 days.

**Matched rows**: `updateRow`, event `transaction.history_matched`, holding only the fields that change. Approval is decided last, after the transfers, in a second
update of the same type.

| Field | Taken from YNAB when |
| --- | --- |
| Payee | the user hasn't named it (`payeeSetByUser`) and it isn't a transfer |
| Category or splits | the row has no splits, no linked transfer, isn't tracking only, and is unapproved or has no category; never over `category_source = 'user'`. A split holding a transfer is left out |
| Memo | the row has none |
| Approved | it has a category, splits or a linked transfer by then, no `needs_review` and no open suggestion |

Date, amount, bank description and cleared never change. Open proposals about a row that changed are settled (`settleProposals`).

A matched row is approved only when what it holds is the user's: a category they chose, splits or a transfer. A guess
gmoney already had doesn't approve it. A row waiting for its other side that takes a category stops waiting
(`declined`), as choosing one by hand does.

**Records**: every added or matched row gets an `imported_records` row (`external_id` null, `match_kind` `new` or `history`, `raw` as
`{ account, lines }`, `source_category` and `category_key = origin`). When a split is taken apart, every part gets a record with its own amount and the *original* row's
fingerprint, so the row is known next time. It counts once in `older`; `added` counts transactions.

**Transfers**, after all accounts: pair each row's `transferTo` with a row there that points back, the opposite amount, closest date within 7 days,
each used once. Link the two transactions with `linkTransfer`, unless one is already linked, has splits or has a category the user set. An open transfer
suggestion for exactly that pair is accepted; any other open suggestion on either row means no link. A transfer whose other side isn't
found, for any reason (the account is skipped, a leftover left out, a matched split), keeps `transfer_state = 'none'` with `transfer_like = 1`: it pairs by itself if the other
side arrives later. Until then it counts as uncategorized, as an unlinked transfer does today, so the result says how many there are. Not `awaiting`: every sync would look at each of them again.

A transfer with a category is set to `declined` whether or not its other side is found, so nothing links it later and
drops the category. A side imported earlier that is still unlinked and that nobody has decided about can be linked to a
side the new import writes, so skipping an account and importing it later still pairs them.

**Starting balances**, last, once per account:
- One that no history import made: YNAB's is ignored. Call `recomputeStartingBalance`, which takes the older rows out of it, so the total doesn't move.
- None, and YNAB has one: insert it with `is_starting_balance = 1`, `startingBalanceCategory`, approved, reconciled, event `transaction.starting_balance` with
  `{ accountId, amount }`, where `amount` is YNAB's opening balance as written. Set `starting_balance_from` to the first YNAB row's date (the opening balance's own, when there
  are no others) with `updateRow`. Then set the row's amount and date by the rule below.
- One an earlier history import made: apply the rule below again.

**The rule for an opening balance from YNAB**, a new function in `starting-balance.ts`: its amount is the one in its event, minus every posted, undeleted row in the account dated before
`starting_balance_from` that has no `history:` record and wasn't typed by hand (`manual = 0`, or a side `markTransfer` added, as in today's recompute). YNAB lists what it knows, so a row it doesn't list from before it began must be inside its opening balance. Its date is the day before the account's
oldest row. Hand-typed rows count on their own, as they do beside a bank's starting balance, so adding, editing or deleting one never moves the opening balance. The rule only looks at the rows as they are, so it's always safe to apply again. `recomputeStartingBalance` and `adjustStartingBalance` both hand over to it for
such a balance (its `created_batch_id` is a `history:` batch), and none of their own arithmetic or early returns run, `countedCopies` included. `starting_balance_from` never moves.

**Learning the names.** For each cleaned bank description (`descriptionKey`) with at least two matched rows that all got the same YNAB payee and no alias yet,
write the alias directly (`insertRow` into `payee_aliases`, `{ pk: "key" }`). Then call `reguessWaiting` once. Never use `setPayeeOn` here: it marks
each row as edited and guesses again every time. No look-alike payee questions.

### Guards in existing code

Each comes with a test that fails first.

- `applyBankUpdate` names and categorizes a row again when its description changes, unless `user_touched`. A row with a live `history:` record must be left alone the
  same way: those are the user's choices, and the first bank copy of a YNAB row always changes its description. `user_touched` itself stays 0, or the import couldn't be undone.
- "Entered by hand" means `manual = 1` and no record from a *bank*. `requireHandEntered`, `hand_entered` in `decorate` and the `manual` case in `findCandidates` ignore `history:`
  records, so a matched hand-entered row can still be edited or deleted, and the bank's copy still matches and clears it.
- `acceptSuggestion` for a duplicate copies the dropped row's date, amount, description and pending onto the kept one. When the dropped row has only `history:` records and the kept
  one has a bank record, it moves the records and changes none of those, nor cleared. When it's the other way round, today's copying is right, with the split check below.
  When neither has one, it copies as today, with the split check `applyBankUpdate` has: splits that no longer add up set `split_mismatch` and `approved = 0`.
- `recomputeStartingBalance` and `adjustStartingBalance` hand over to the rule above for an opening balance from YNAB.
- `reguessWaiting` may guess a category for a row with a `history:` record, but never changes its payee.
- `unmatch` refuses a `history:` record, and its check that a row keeps another record counts bank records only. Otherwise YNAB's copy would become a second row.
- `ensureStartingBalance` ignores a deleted starting balance, so a bank connected after an undo can set one. Rows that only have a `history:` record never set `starting_balance_from`: it says what the bank has covered.

### Undo

Also kept: an added row that a record from a later import is on; the other pieces of a split taken apart, when one of
them is kept; and an opening balance worked out from the bank after the import gets the removed rows' money back.
Undoing a bank import drops the `history:` records of the rows it removes, so the history can bring them back.

History imports are best undone newest first: undoing an earlier one keeps the rows a later one matched, and nothing
then removes those.

An order's undecided suggestion on a matched row is withdrawn when the history sets the row's category or approves it:
an import accepts no match and teaches no product.

A split taken apart counts as one row when it is seen again: matched whole, and when its amount changed, asked about
piece by piece (a leftover when the pieces no longer correspond).

`undoBatch` assumes every table's key is `id`. Use the event's `pk`, or an alias makes the undo fail. For a `history:` batch it also decides differently which rows to keep; other
imports undo as today.

- **Kept:** a row that a person changed *after* the batch (an event by a person with a later `seq`; `user_touched` alone doesn't count, since it may be older), an added row that a
  record from another source is on (the bank has it too, and the next sync wouldn't bring it back), and the other side of a kept row the batch linked.
- A kept row keeps everything the batch gave it: fields, splits, link and imported record. Without the record the starting balance would stop counting it.
- Every other row goes back, through all of the batch's events on it, whatever `user_touched` says.
- An alias changed since is kept.
- Afterwards the starting balances are recomputed. An account that lost the batch's starting balance and has a bank balance gets one from that (`ensureStartingBalance`), under no batch, so it isn't taken for YNAB's.

New accounts and categories are made by ordinary commands before the batch, so they stay, empty, after an undo.

### The batch

One batch covers every account: `import_batches.source` is `history:<origin>`. Its stored summary is an `ImportSummary`, so Recent imports reads it unchanged: `received`, `created` (added),
`autoMatched` (matched), `unchanged` (known), `duplicateSuggestions`, `transfersAutoLinked` (linked), `notes`, and 0 for the rest.

## File import: `packages/fileimport`

- `src/ynab.ts`: `parseYnab(text)` returns null when the header isn't a register, otherwise accounts, rows, categories with counts, the date formats that fit and notes. Pure.
  The plan file (`Month` and `Category Group/Category` headers) throws "This is YNAB's plan. Drop in the file that ends in “Register” instead." A
  zip is read through: `FileImports.stage` keeps only its `…Register.csv` or `.tsv` entry, and one without it says it has no register. A line with an unreadable date or amount is left out and
  counted, as is a transaction of zero (a zero part inside a split is dropped after the split is put together).
- `src/ynab-service.ts`: preview and commit, called by `FileImports` when `parseYnab` recognizes the file. No SQL of its own. `Preview` gains `ynab?: YnabPreview`, with
  `statements` empty, `format` `"ynab"` and `ready` always false, so the dialog always opens unless every row is known (then `ready` is true and the notice says nothing is new). Leftovers that were left out aren't known, so
  the dialog opens again for them, on purpose.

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

- **Which account:** the one an earlier import used (the account name in its records' `raw`, read through a new `Ledger.historyAccounts(origin)`); else the account
  with the same name, open or closed (after an undo, a closed one it made is still there); else the one with the most rows of equal amount within 3 days, when that is at least 10 rows and half of the YNAB rows since that account's
  history starts; else a new one. An account is offered once. Two YNAB accounts sent to the same one is refused.
- **New accounts:** type from `guessAccountType`, else checking. Tracking only when the type is investment or loan and no row has a category. Closed when the YNAB
  balance is zero and its last row is more than a year older than the file's last.
- **Categories:** only those that rows use. An earlier answer first (`import_category_maps`, key `ynab`); then the same group and name; then one category with
  that name, ignoring case; else a new one under its group, which is made too if needed. `Inflow: Ready to Assign` and the older `Inflow: To be Budgeted` are
  the category with the role. `Hidden Categories` become hidden, top-level categories. Names over `MAX_NAME` are cut; one that then equals a sibling uses that sibling.
- **Commit** (not wrapped in one transaction, or the history batch couldn't be undone): `createAccount` (then `updateAccount` for closed), `createCategory`, `setImportCategories` (key and label `ynab` / "YNAB", mode `map`), then
  `importHistory`. It returns `{ fileName, results: [], history: { batchId, added, matched, known, changed, leftOut, unpairedTransfers } }`, from which the web writes its notice. No `import_profiles` row, or the app would remind them to download from YNAB again.
- **Debug bundle and scrubbing:** `raw`'s new shape and the new event keys need rules. `gmoney scrub` must give an account the same made-up name in the Account column and
  after `Transfer : `, and keep `Split (1/2)`, `Starting Balance` and the Inflow categories readable.

Built a little past this: the core gained `listAccounts({ closed: true })`, `importCategoryMap` and the `MAX_NAME` export, so the
service reads nothing with SQL of its own. `gmoney import` on a register prints nothing to import and points to the app.

## Server and web

The routes don't change; the commit's answer gains `history`. `apps/web/src/YnabImport.tsx` is the dialog on the board, opened by `App.tsx` when a preview has `ynab`. It uses the
components in `src/ui` (`docs/agents/ui.md`) and the category picker the import dialog already has, whose empty choice reads "Uncategorized".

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
| Account only in YNAB, with an opening balance: same file twice, then a newer export | Nothing new; then only the new rows; the total is YNAB's each time |
| The newer export also has a row before the first one | Added; the total is YNAB's |
| YNAB from 11/20 opening at 1,000; a bank brings a −100 row on 11/12; a newer export has a row on 09/15; then anything recomputes | The bank's row never moves the total, YNAB's 09/15 row does, and the recompute changes nothing |
| Split whose amount changed in YNAB, merged into the earlier one | `split_mismatch`, not approved |
| Bank rows but no starting balance, YNAB opening at 1,000 with its first row on 11/20 (say 0.01, which adds to the totals): two bank rows of −100 on 11/25 and one YNAB −100 on 11/26, no names alike, added to review, then merged into one of them | 700 before the merge, 800 after; the opening balance stays 1,000 |
| A hand-typed row from before YNAB's first is added, edited, deleted, undone | The total moves by that row only, and a recompute after each step changes no amount |
| Bank changes the amount of an added row | The total moves by the difference; a recompute changes nothing |
| Leftover added to review, then merged into a bank row | The bank row's date, amount, description and total unchanged |
| Amount changed in YNAB on a row the bank has | A leftover; total and bank fields unchanged |
| A payee renamed in YNAB between exports | Matches its earlier row; no second copy |
| Two equal amounts on one day, both in both lists | Two pairs, no leftovers |
| Two at the bank, one in YNAB, neither name alike | No pair; one leftover |
| YNAB dated 2 days before the bank's first row, the bank's copy 1 day after it | Matched, not added as older |
| Bank account with a starting balance | Total unchanged to the cent |
| gmoney rows older than YNAB's first, no starting balance | Bank rows: the total is YNAB's opening balance plus every row since it. Hand-typed ones count on top |
| Coverage starts 10/01, first bank row 10/10, YNAB row 10/05 | A leftover; total unchanged |
| One early hand-entered row, no starting balance | It isn't the boundary |
| Amount changed in YNAB between exports, on a row the bank doesn't have | One new row with a duplicate suggestion |
| Export imported again with a taken-apart split | Nothing new |
| Bank copy arrives for an added row | Payee, category and approval unchanged |
| Matched hand-entered row, then the bank's copy | Editable until then; then matched and cleared |
| Undo after a bank copy matched an added row | Row kept, total still the bank's |
| Undo with one side of a linked pair edited | Both sides kept, still linked |
| Matched row the user categorized, named or approved | Those fields unchanged |
| Card payment, both sides older; one side matched, one older | Linked, no category, not counted as spending |
| Paycheck split with a part sent to savings | Two rows that add up to the original, one linked |
| Mortgage payment with a category, to a tracking account | Category kept, not linked |
| Pending row of the same amount | Not matched |
| Undo, with one row edited after the import | Everything back except that row; totals still the bank's |

## Acceptance criteria

1. The table above, plus a test over a made-up ten-year history: with leftovers left out, every account that had a starting balance keeps its total, every new account
   ends at YNAB's total, and older + matched + known + changed + leftovers equals the rows read, for every account.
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
