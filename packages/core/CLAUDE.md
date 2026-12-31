# packages/core: the ledger

Owns the ledger, import matching, categories, undo, history, households, users and migrations. Depends on nothing else in
the repo.

This file holds the interface and the traps any change here can hit. **Before working on an area, read its design file** (how it
works and its own traps); [DESIGN.md](DESIGN.md) is the overview.

| Changing | Read |
|---|---|
| `importer.ts`, `match.ts`, `merge.ts`, `delete.ts`, rows arriving from a source | [design/matching.md](design/matching.md), [design/import-undo.md](design/import-undo.md) |
| `transfers.ts`, `transfer-*.ts` | [design/transfers.md](design/transfers.md) |
| `payee*.ts`, `score.ts`, `set-payee.ts`, `lookalike.ts` | [design/payees.md](design/payees.md) |
| `categories.ts`, `categorize.ts`, `similar.ts`, `training.ts`, `category-schemes.ts`, `import-categories.ts`, `import-hints.ts`, `compare-guesses.ts`, `rows-for-model.ts` | [design/categories.md](design/categories.md) |
| `categorize.ts` naming a payee (`bankPayee`) | [design/payees.md](design/payees.md) |
| `proposals.ts`, `changes.ts`, `bulk-edit.ts`, `assistant-suggestions.ts`, assistants' writes | [design/suggestions.md](design/suggestions.md) |
| `undo.ts` | [design/history-and-undo.md](design/history-and-undo.md), [design/accounts.md](design/accounts.md), [design/import-undo.md](design/import-undo.md), [design/retail-orders.md](design/retail-orders.md) |
| `history.ts`, events | [design/history-and-undo.md](design/history-and-undo.md) |
| `import-undo.ts`, `row-holds.ts` | [design/import-undo.md](design/import-undo.md) |
| `history-import.ts`, `history-records.ts` | [design/history-import.md](design/history-import.md), [design/import-undo.md](design/import-undo.md) |
| Accounts, `balances.ts`, `bank-balances.ts`, `move.ts`, `as-of.ts`, tracking-only | [design/accounts.md](design/accounts.md) |
| `starting-balance.ts` | [design/accounts.md](design/accounts.md), [design/import-undo.md](design/import-undo.md), [design/history-import.md](design/history-import.md) |
| `reconcile.ts`, `duplicates.ts`, `fixes.ts` | [design/reconciling.md](design/reconciling.md) |
| `report*.ts`, `summary.ts`, `investment-activity.ts`, `activity-kind.ts` | [design/reports.md](design/reports.md) |
| `txquery.ts` | [design/reports.md](design/reports.md), [design/transfers.md](design/transfers.md), [design/accounts.md](design/accounts.md) |
| `budget*.ts`, envelopes | [design/budgeting.md](design/budgeting.md) |
| `retail-*.ts` | [design/retail-orders.md](design/retail-orders.md) |
| `households.ts`, `users*.ts`, `providers.ts`, `passwords.ts`, `secrets.ts` | [design/households.md](design/households.md) |
| `backups.ts`, `export.ts`, or a column holding a credential, link or permission to share | [design/backups.md](design/backups.md) |
| `db.ts`, `build.ts`, `migrate.ts`, `migrations.ts`, any schema change | [design/migrations.md](design/migrations.md) |

For `commands.ts` and `ledger.ts`, read the design of the area whose command or read you're changing. `ai.ts`, `config.ts` and
`types.ts` have none.

**Most changes here need an Opus design and review.** Sonnet works freely only in the read helpers and, with an Opus review,
in categories (`docs/agents/modules.md`).

## Interface

Public entry: `src/index.ts` and `src/config.ts`. Changing what they export, a command's shape or an event's data is an
interface change.

- **Commands** (`ledger.execute(command, actor, actionId)`) are how a user or an assistant changes a household's data. Bad input
  throws `CommandError`, a stale version `ConflictError` (HTTP 409). A new kind of user change is a new command.
- **Not commands,** and already there: imports and syncs (`importBatch`, `importRetailOrders`, `createDataSource`, `ensureSourceAccount`,
  `recordSyncResult` for a sync that brought data, told whether it brought all it asked for, which `lastSyncComplete`
  reads back from the event log, and `recordSyncFailure` for one that brought none); `reapplyRecords`, which rereads imported rows' bank fields after an import setting is corrected; the import settings
  themselves, which `packages/fileimport` saves with the row writers; `reguessPayees`, which refreshes guesses; and the AI call log and test
  results (`ai.ts`).
- **Comparing guessers** (`compare-guesses.ts`, `compareGuesses`): what each way would pick for one row now, and which one
  its category came from. It changes nothing. The row never counts as its own evidence, so history leaves it out and the
  similar model is built without it (never cached). The model's line says `no_guess` for a row the job asked about
  (`ai_asked`) and `not_asked` otherwise.
- **For a model that labels order items** (`items-for-model.ts`): `itemsForModel`, `itemExamples` and `recordItemGuesses`,
  which keeps each answer as a `retail_item.guessed` event and redoes the waiting suggestions. An answer comes after what
  the person taught and their rules.
- **For a model that guesses categories** (`rows-for-model.ts`): `rowsForModel` (waiting rows a suggestion would be taken
  for, by the same checks as `proposeOne` in `takesCategorySuggestion`, without pending and hand-entered ones),
  `categoryExamples`, `featureSuggestionRoom`, and `recordAsked`, which writes the `ai_asked` log directly, outside undo.
  `Ledger.wroteSince` answers whether events of given types came after a point. `guessTestRows` picks the rows a model is
  tested on, `modelRows` gives any rows as a model is asked about them, and `similarGuessesWithoutPayee` (`similar.ts`) is the
  comparison, with each row's payee left out of what is learned.
- **Transfers for a selection** (`transfer-plan.ts`): `ledger.planTransfers(ids)` changes nothing; the command
  `linkTransfers` takes its pairs and plans them again first.
- **Fixes** (`fixes.ts`): `ledger.fixRefusal(item)` and `ledger.fixesFor(accountId, ids?)` change nothing (they roll back a
  dry run); the command `applySuggestions` is the only way they are applied. `fixesFor` is what the MCP tool answers from.
- **Assistant suggestions** (`assistant-suggestions.ts`): `ledger.assistantSuggestions(accountId?)` and
  `ledger.suggestionsOutcome({ leaveOut, leaveOutSteps, accountId? })` change nothing; the command `applySuggestions` takes each
  item with its version and, optionally, the category set. It approves no row. `listAccounts` gives each account's count of
  open suggestions as `suggestions`.
- `Ledger.attempt(fn)` is a savepoint inside the open transaction; use it, not a bare `SAVEPOINT`, around writes that may be
  taken back while the transaction goes on, since the ledger remembers some of what it wrote.
- **Category changes** (`category-changes.ts`): `ledger.categorySetRefusal(item)`, `ledger.categoryChanges(leaveOut?)` and
  `ledger.categoryUses()` change nothing; the command `applyCategoryChanges` is the only way a suggested set is applied, and
  answers with the id each `create` made (a suggestion for a row can ask for one by its `ref` before it exists). A
  change that calls `keepingEnvelopes` many times over goes inside `envelopesOnce`.
- **Income categories:** `listCategories` marks each with `income`, and `incomeIds(db)` gives their ids.
- **Read helpers** (`txquery`, `summary`, `report`, `report-changes` (`whatChanged`), `balances`, `investment-activity`): a transaction query, or an account and dates, in; pages, totals or
  balance points in whole cents out. They change nothing. One place builds the transaction filter. Splits count under their own
  categories. Totals always leave out starting balances, and leave out transfers unless asked for.
- **Budgeting** (`budget.ts`, read only): `ledger.budgetView({ today, from, to })`, `envelopeDetail` and `cardDetail`. A line's `ahead` says this month's
  spending is ahead of its own past months, with the figures.
  Changes are the commands `stopBudget`, `setEnvelopeLevel`, `moveMoney`, `setAllocated`, `distribute`, `settleRows` and `setGoal`
  (`budget-commands.ts`). All that move money take the newest move's id (`lastMoveId`) and answer 409 on a stale one. The
  ledger writes the budget's start itself when a household is first opened; there is no command for it. `ledger.suggestSplit`
  reads the suggested split, where an item for a bill carries `due`, the day it is expected (null otherwise);
  `budgetView`'s `toDistribute.came` is the money that came in since the last Distribute, for wording and which button is
  the main one, never a limit. `ledger.runBudgetFill(today)` is the daily run, which the server calls.
- **Password hashing** (`passwords.ts`: Argon2id, `checkPassword`), shared by the server and the CLI. It needs
  `crypto.argon2` (Node 24.7+) only when it hashes. Weaker parameters or another format would break stored passwords.
- **`Users` and `ProviderStore`** work on `users.db`: users, sessions, memberships, tokens, recovery codes, saved AI providers.
  Sessions, tokens and codes are stored as hashes only. `server_settings` holds what
  is set in the app for the whole server: the switch for outside assistants (`assistantsChoice`, `setAssistants`, server owner only). Errors: `UsersError`; providers use the two above.

## Rules and traps

**Writes, events, undo**
- Whatever writes a guess on a waiting row asks `keepsSuggestion` (`guess-rank.ts`) first: an assistant's open suggestion
  gives way only to a rule.
- Every write in a command path uses `insertRow`, `updateRow` or `deleteRow`; raw SQL can't be undone. A table with a `version` column
  belongs in `VERSIONED` (`ledger.ts`), so `updateRow` raises it; a stale save is accepted silently otherwise.
- A reader that treats an event as a lasting fact uses `eventStands` (`undo.ts`), since the action may have been undone.
- History comes only from events (`history.ts`). A new event type or proposal kind needs a mapping there, or a place on
  the hidden lists in `test/boundaries.test.ts` (in the repo's root) with the reason. New event data keys need debug-bundle scrubbing rules.
- History entries carry ids (`userId`, `startedBy`), never names: names live in `users.db`, and the server adds them.
- In the importer, "this source already has it" means the export (`exportOf`: a CSV's columns are part of it), not `source`.
- Actors are `user:<id>` or `user:<id>/token:<tid>`. Use `isPersonActor`, never `=== "user"`.

**Dry runs**
- `ledger.transaction(…, { dryRun: true })` runs and rolls back. Inside another transaction (any command) it throws, since
  it would otherwise commit.

**Deleted rows**
- A row a person deleted is hidden with its bank records still standing. Code that restores hidden rows, or expects
  hidden rows to hold no standing record, asks `deletedByPerson` (`delete.ts`).

**Money in and out**
- A row not yet approved has no category in totals (reports, summary, budget). Lists use the saved one; `counted:
  "unapproved"` too. `walkRows` and `somePart` (txquery.ts) must agree.
- One calculation: `walkRows` gives each part of a row its category, amount and side; `moneyReport` and `summarize` both add
  up what it gives. Don't total money in or out anywhere else.

**Starting balances**
- Inside `startingBalancesOnce` (`starting-balance.ts`) a starting balance row is stale until the batch ends: read no totals
  there, and no dates of rows that may be one.

**Rows**
- A hand-entered row that no bank row has matched is the one case where the user owns date and amount (`editManualTransaction`,
  `deleteManualTransaction`). A bank row that matches it clears it. Pending and reconciled rows are locked for `setCleared`;
  `unlockTransaction` is the only way a person takes a lock off, one row at a time.
- Guessed and imported categories never approve a row and never replace a category the user chose.
- A learned name doesn't always follow its description: one that is only a bank's name reaches only near amounts
  (design/payees.md), so `PayeeLookup.find` needs the account and amount.
- A store that sells all sorts gets no guess from the past (`mixedRow` in `categorize.ts`); `refreshWaiting` and
  `reguessPayees` redo waiting order suggestions before re-guessing, and take back stale history and similar guesses.
- `deleteAccount` removes the account and all its rows through `deleteRow` as one undoable action.
- Account kinds are slugs in `ACCOUNT_SUBTYPES`; their labels are in the web's `AccountDetailsDialog` (`SUBTYPES`). Keep the two in step.
- Categories are a tree of any depth and any category can hold transactions. Find Ready to Assign by `role`, never by name.
  To ask whether a category is income, use `CategoryNode.income` or `incomeIds`, not the role: that is only Ready to Assign.
  Deleting a used category merges it into another.

**Tracking-only accounts** (`accounts.on_budget = 0`)
- Read from the account each time, never written to a row. `TRACKING` in `txquery.ts` is the one test; `TO_REVIEW`,
  `UNCATEGORIZED`, the category filter and facet, the unapproved counts, `summary` (unless accounts are named) and the training
  filter all use it. A new list, count, total or learner has to decide what these rows do.

**Imports between files**
- The core has no import loop, and `test/boundaries.test.ts` keeps it that way. Files import `Ledger` as a type only.
- Code that runs another command inside its own takes a `run` function (`acceptProposal`, `applyChanges`) instead of
  importing `commands.ts`.

**Amounts and new columns**
- Wherever a transaction's amount changes, call `amountChanged` (`transfers.ts`): it takes apart transfer links and
  questions that no longer add up. Import undo puts back through `restorePair`, both rows together, every link or
  question the import took apart or withdrew, whatever the reason. A link put back is marked `restored`:
  it is not a person confirming a transfer (no pattern learned) or changing the row (`keptByUndo`). What the user decided
  rules out linking again, not asking again. No live row stays `suggested` without an open transfer question: closing one
  puts both sides back to `resting`.
- Every new column needs a debug-bundle rule (`packages/fileimport/CLAUDE.md`).

**Rules from one area that any change can hit** (the whole story is in that design file)
- A new command that changes which categories or accounts exist, where a category sits, or whether it or an account
  counts, runs inside `keepingEnvelopes` (budgeting).
- Removing or merging a transaction, or deleting its proposals, calls `releaseTransaction` first: the foreign keys require
  it (retail-orders).
- Test for a transfer waiting with `isWaiting` or `WAITING_SQL`, never `= 'awaiting'`. Anything that counts waiting,
  uncategorized or spending uses `BEFORE_HISTORY`. Drop a question or link through `resting` (transfers).
- A query for a row's records uses `notUndone` (import-undo).
- "Is this row from a bank?" counts bank records only, never a `history:` one (history-import).
- A moved row's account can differ from what older events say: ask `accountAt` (accounts).
- No index, trigger or stored column may use `activity_kind`, or the file can't be opened elsewhere (reports).

## Tests

`pnpm test packages/core`. For matching, sync or ledger changes the scorecard must stay clean: `pnpm eval --every 1`, `2`, `3`
and `5`. All four run before the merge.

`test/combinations.test.ts` runs imports, transfers, store orders, commands and undo in a seeded random order, with a bank
feed that sometimes lags or gives its rows new ids and a bank that is connected again, and checks the ledger's rules after every step (among them
that a sync that isn't behind leaves the bank's balance, and that an import keeps what a person approved). After changing import, transfer, order or undo logic, run more seeds than its
default, for example `COMBINATIONS_SEEDS=200 pnpm test packages/core/test/combinations.test.ts`
(`COMBINATIONS_FROM` picks the first seed, `COMBINATIONS_STEPS` the actions per seed). A failure names the seed to repeat.
