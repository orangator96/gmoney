# core: accounts and balances

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- **Manual accounts.** An account can be kept entirely by hand: created with a type, on budget or tracking only (the
  default follows the type: investments and loans are tracking only, everything else on budget) and an optional
  starting balance (what is owed, for cards and loans). The balance becomes the account's starting balance row,
  dated the day it was struck and covering that whole day (`starting_balance_from` is the next day), by the same
  Ready to Assign rule as an imported account's, so linking a bank later never counts anything twice. The balance is
  as of when it was entered: a row typed by hand always counts on its own, even when dated that same day, and a bank
  row that later matches it never moves the starting balance. (A bank that dates such a row before the starting date
  can count it twice; the user fixes that by hand. Chosen as what people do with a new account.)

## Rules and traps

**The bank's balances** (`bank-balances.ts`)
- `bank_balances` keeps one row for every time a bank or file reported a balance; `accounts.bank_balance` is only the
  latest. It is the bank's record, so it is written directly and never edited: `bankBalances` (which readers use) skips
  reports by an undone batch, and `restoreBankBalances` puts the account's own figure back when a batch is undone.
  `lastReportedBalance(source, accountId)` is the newest day one source reported, which tells a sync how far back to read.
  Deleting an account deletes its rows through `deleteRow`.

**Moving rows to another account** (`move.ts`, `docs/specs/2026-12-23-move-transactions`)
- `moveTransactions` takes `{ id, version }` rows and moves all of them or none. `previewMove` is the same code rolled
  back, so a screen offers only the rows it says would move. `ownRefusal` is the list of reasons a row stays.
- A move changes `transactions.account_id` and refiles the row's file records (account, source and fingerprint, never
  what the file sent). So a row's account can differ from what older events say: ask `accountAt` (`as-of.ts`).
- "Counted in the starting balance" means it existed, posted and not hidden, **in this account** when the balance was
  worked out, and was dated no later than the balance reached (`starting-balance.ts`, "The starting balance" in this file).
- **A move is never redone,** and no action is redone on a row that is in another account than when it first ran. A redo
  replays writes without a command's checks. `checkRedo`, `checkUndoMove` and `checkTransfers` (`undo.ts`) refuse before
  or instead of writing; the starting balances of both accounts are recomputed after an undone move (`commands.ts`).
  Only a different amount is written then (`amountOnly`): a date moved for a row typed since would make the undo of an
  older action find the balance changed. So the balance can stay dated after that row until the next full recompute.
- Any undo also refuses to leave a record on a row of another account (`checkRecords`), and closes a transfer question
  it left between two rows of one account.
- A closed account is refused as the source too, not only as the destination: the move couldn't be undone.
- A row moved earlier counts as worked on (`user_touched`), so a second identical row moved alone is refused; moved
  together they both go.
- `movedOutTo` and `recordWasMoved` answer for `fileimport`: a remembered file asks for its account again after a move,
  and "apply again" leaves moved records as they are.
- `acceptSuggestion` refuses a duplicate question between two accounts (never a transfer question).

**Tracking-only accounts** (`accounts.on_budget = 0`)

- The stored category stays on `TransactionView`; whoever shows a row leaves it out when `tracking` is true. `to_review` is
  `TO_REVIEW` for that row.
- A bank update doesn't re-guess their category. Clearing one (`categorize` with null) also removes a split and its
  `split_mismatch`, the only way out for such a row.
- No category is guessed for them, the category commands refuse one (clearing is allowed), and switching to on budget
  guesses the waiting rows in the same action.
- `ensureSourceAccount` and `createAccount` share `onBudgetByDefault`: investments and loans start tracking only.

**The starting balance** (`starting-balance.ts`)
- It is the bank's balance minus what that balance already counts. `starting_balance_from` is the day it covers from: rows
  posted before it are inside it. It is the earlier of the balance's date and the start of what that import covers (its
  window, else its oldest posted row); older rows already there don't move it.
- Rows dated after the balance aren't in it. It counts rows up to `through`, the later of the balance's date and the date
  of the newest transaction this import's posted rows are on (which a purchase-day match can leave later than the row
  itself; where coverage starts is still read from the rows), and keeps `through` in its event. `openingAmount`, `inStartingBalance` and
  `countedInStartingBalance` all read it; an event without it has no limit.
- When undoing a history takes its opening balance, one is made from the bank's: `through` then comes from the posted rows
  of the source that last reported that balance (`lastReporterPosted`).
- **The counting date.** The date a row shows and the date that says whether the opening balance already holds it are
  separate. Coverage is judged by the second (`POSTED` in `starting-balance.ts`, the one place for the rule): the row's
  date, or a later posted date of one of its records that is a connected bank's, or a file's that has reported this
  account's balance, or a date the row itself had (moved from it to an earlier one, or brought by a merged row). So a date
  the person declined from a connected bank still counts (**Keep old date** changes what the row shows, and the total can
  differ from before the bank restated it), and a later date from a file without a balance never does. A record with a
  later date than its row works the balance out again, except on a reconciled row.
- A bank change to a row dated before the coverage, or moved there, works the balance out again (`staleBalance`) rather
  than adjusting it by the difference in amounts.
- Working it out reads every row of the account, so many removals at once run inside `startingBalancesOnce`, which works
  each account out once at the end. The amount comes from the rows and events as they stand, not from the amount before,
  so the cents are the same.

## Why it's built this way

| Choice | Why |
|---|---|
| "New in your investment accounts" means new to gmoney since the person's previous visit, where a visit ends after 4 hours away; visits are kept per person and household in `users.db` | Nothing to dismiss or review, a reload doesn't clear the card, and each person in a shared household sees their own news. Judging by the bank's date would miss rows that arrive late. |
| Tracking-only rows are left out of categories, review and totals by reading the account's setting, and nothing is written to them | No migration, rows already waiting leave the queue as soon as the account is switched, nothing they held becomes approved history, and switching back restores it all. A routine review of dividends and fees teaches nothing and hides what does need a decision. |
| Only typed rows and rows from a file can move to another account, and a file row's record moves with it | A synced row is the bank's word on whose it is; moving one would leave both accounts off for good. A file's ids are only unique within its account, so a record left behind could make the old account's own file overwrite the moved row or skip one of its own. |
