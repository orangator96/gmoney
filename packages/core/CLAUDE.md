# packages/core: the ledger

Owns the ledger, import matching, categories, undo, history, households, users and migrations. Depends on nothing else in
the repo. Design: `docs/DESIGN.md` ("Architecture", "Core data model", "Import and matching", "Signing in").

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
- **For a model that guesses categories** (`rows-for-model.ts`): `rowsForModel` (waiting rows a suggestion would be taken
  for, by the same checks as `proposeOne` in `takesCategorySuggestion`, without pending and hand-entered ones),
  `categoryExamples`, `featureSuggestionRoom`, and `recordAsked`, which writes the `ai_asked` log directly, outside undo.
  `Ledger.wroteSince` answers whether events of given types came after a point. `guessTestRows` picks the rows a model is
  tested on, `modelRows` gives any rows as a model is asked about them, and `similarGuessesWithoutPayee` (`similar.ts`) is the
  comparison, with each row's payee left out of what is learned.
- **Read helpers** (`txquery`, `summary`, `report`, `balances`, `investment-activity`): a transaction query, or an account and dates, in; pages, totals or
  balance points in whole cents out. They change nothing. One place builds the transaction filter. Splits count under their own
  categories. Totals always leave out starting balances, and leave out transfers unless asked for.
- **Password hashing** (`passwords.ts`: Argon2id, `checkPassword`), shared by the server and the CLI. It needs
  `crypto.argon2` (Node 24.7+) only when it hashes. Weaker parameters or another format would break stored passwords.
- **`Users` and `ProviderStore`** work on `users.db`: users, sessions, memberships, tokens, recovery codes, saved AI providers.
  Sessions, tokens and codes are stored as hashes only. `server_settings` holds what
  is set in the app for the whole server: the switch for outside assistants (`assistantsChoice`, `setAssistants`, server owner only). Errors: `UsersError`; providers use the two above.

## Rules and traps

**Writes, events, undo**
- Every write in a command path uses `insertRow`, `updateRow` or `deleteRow`; raw SQL can't be undone. A table with a `version` column
  belongs in `VERSIONED` (`ledger.ts`), so `updateRow` raises it; a stale save is accepted silently otherwise.
- `events.action_id` groups what one user action wrote. `undoAction` reverses it as a new action (redo is undoing the undo);
  a conflict on any field refuses the whole thing. So does one that would leave a transfer link between unequal amounts
  or on a row with a category or split, a split that doesn't add up and has neither the flag nor an open bank change, or another date or amount on a row
  reconciled since (`undo.ts`; only rows whose such columns it wrote are checked, so an older fault doesn't block it).
  The command then closes transfer questions whose amounts stopped being opposite and questions about rows that are
  hidden (it looks at both rows of each question and at the rows of the order charges it wrote), and
  recomputes the starting balance wherever a row came, went or changed its amount.
  Another person's action is refused (`not_yours`).
- A reader that treats an event as a lasting fact uses `eventStands` (`undo.ts`), since the action may have been undone.
- History comes only from events (`history.ts`). A new event type or proposal kind needs a mapping there, or a place on
  the hidden lists in `test/boundaries.test.ts` (in the repo's root) with the reason. New event data keys need debug-bundle scrubbing rules.
- History entries carry ids (`userId`, `startedBy`), never names: names live in `users.db`, and the server adds them.
- Actors are `user:<id>` or `user:<id>/token:<tid>`. Use `isPersonActor`, never `=== "user"`.

**Money in and out** (`report.ts`, `report-dates.ts`, `docs/specs/2026-12-23-reports`)
- One calculation: `walkRows` gives each part of a row its category, amount and side; `moneyReport` and `summarize` both add
  up what it gives. Don't total money in or out anywhere else.
- Which rows count is SQL beside `TRACKING` in `txquery.ts`, so the list behind a number (`counted`, `exactCategory`) holds
  the rows that make it. The side is decided twice, `sideOf` (report.ts) and `moneyIn` (txquery.ts): change both, with the
  test that compares each number with its list. The same goes for a row's parts (`somePart`): a split that no longer adds up
  to its row has an uncategorized rest, so in minus out still equals the rows.
- A row that only looks like a transfer is left out until the person chose its category or split, or approved it with one. A
  guess isn't enough, or a card payment would count on top of the card's purchases.
- `activity_kind` is a SQLite function that `openDb`, `openDbRaw` and `openDbReadOnly` add. No index, trigger or stored column
  may use it, or the file couldn't be opened elsewhere.
- `report-dates.ts` is the only place that turns presets, intervals and limits into days. An interval is one entry in
  `INTERVALS`.
- `moneyReport`'s `detail` adds `payees` on each side (categorized money of accounts on budget, so payees + uncategorized
  + tracking = the side's total), `payees` on each category line for its own rows only (add those under it to get its
  total), `periods` (an amount per interval drawn) on every line, and `whole` beside a chosen category. The rows without a
  payee are `payeeIds: ["none"]` in a query.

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
  worked out, and was dated no later than the balance reached (`starting-balance.ts`, "The starting balance" below).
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

**Reconciling** (`reconcile.ts`, `docs/specs/2026-12-23-reconcile`)
- `bankCheck` is the one rule for "agrees with the bank". `listAccounts` returns it as `bank_check`; screens and tools
  read that rather than comparing `bank_balance` with a sum of their own.
- A row holds one `needs_review` reason, so a bank change to a reconciled row replaces `split_mismatch`. `resolveConflict`
  checks the splits again, whichever the answer.
- The `reconcile` command takes the total the user was shown and refuses when the rows no longer add up to it.
- `useBankAmount` folds a hand-typed row into a bank row. The hand row goes; the bank's record and fields don't change.
  It refuses a row the bank's starting balance counted (`inStartingBalance`: typed before it was worked out, by event
  order, and dated no later than it reached); `reconcileReport` still shows the pair, with `canMerge: false`. Deleting such a row
  doesn't move the starting balance, so a screen offering it says the total changes by the row's amount.
- A reconciled row counts as one a person kept when a bank or file import is undone.

**Rows**
- A hand-entered row that no bank row has matched is the one case where the user owns date and amount (`editManualTransaction`,
  `deleteManualTransaction`). A bank row that matches it clears it. Pending and reconciled rows are locked for `setCleared`.
- Guessed and imported categories never approve a row and never replace a category the user chose.
- `deleteAccount` removes the account and all its rows through `deleteRow` as one undoable action.
- Account kinds are slugs in `ACCOUNT_SUBTYPES`; their labels are in the web's `AccountDetailsDialog` (`SUBTYPES`). Keep the two in step.
- Categories are a tree of any depth and any category can hold transactions. Find Ready to Assign by `role`, never by name.
  Deleting a used category merges it into another.

**Tracking-only accounts** (`accounts.on_budget = 0`)
- Read from the account each time, never written to a row. `TRACKING` in `txquery.ts` is the one test; `TO_REVIEW`,
  `UNCATEGORIZED`, the category filter and facet, the unapproved counts, `summary` (unless accounts are named) and the training
  filter all use it. A new list, count, total or learner has to decide what these rows do.
- The stored category stays on `TransactionView`; whoever shows a row leaves it out when `tracking` is true. `to_review` is
  `TO_REVIEW` for that row.
- A bank update doesn't re-guess their category. Clearing one (`categorize` with null) also removes a split and its
  `split_mismatch`, the only way out for such a row.
- No category is guessed for them, the category commands refuse one (clearing is allowed), and switching to on budget
  guesses the waiting rows in the same action.
- `ensureSourceAccount` and `createAccount` share `onBudgetByDefault`: investments and loans start tracking only.

**Imports between files**
- The core has no import loop, and `test/boundaries.test.ts` keeps it that way. Files import `Ledger` as a type only.
- Code that runs another command inside its own takes a `run` function (`acceptProposal`, `applyChanges`) instead of
  importing `commands.ts`.

**Importing** (`importer.ts`)
- `match.ts` holds the thresholds (`MATCH`) and date and score helpers, `transfers.ts` pairs and links transfers, and
  `starting-balance.ts` creates, adjusts and recomputes starting balances.
- Keep per-row work free of table scans (30,000 rows import in about 7 seconds): an import holds payee names and history
  defaults for its batch (`categorizeMemo`; empty `history` wherever a batch changes an existing row), a query on
  `imported_records` with `external_id IS NULL` names its index (`INDEXED BY`), or SQLite reads every record of the source
  (`test/import-speed.test.ts`), and a subscriber can name the event types it wants.
- Wherever a transaction's amount changes, call `amountChanged` (`transfers.ts`): it takes apart transfer links and
  questions that no longer add up. Import undo puts back through `restorePair`, both rows together, every link or
  question the import took apart or withdrew, whatever the reason. A link put back is marked `restored`:
  it is not a person confirming a transfer (no pattern learned) or changing the row (`keptByUndo`). What the user decided
  rules out linking again, not asking again. No live row stays `suggested` without an open transfer question: closing one
  puts both sides back to `resting`.
- A duplicate question that closed because a row went away (`superseded`) can be asked again, an answered one can't.
  Asking runs after the pending cleanup.
- Merging a duplicate into a reconciled row (`acceptSuggestion`) keeps the row's facts, and raises a bank conflict when
  the amount differs. When only the row that goes away was reconciled, the kept one becomes reconciled if it ends up
  with that amount.
- Known leftover: when a file with purchase dates is loaded before the bank and someone often pays the same amount at
  the same shop, matches can chain, so the spare row ends more than six days from its twin and nobody is asked. Asking
  that far apart would question ordinary repeat purchases, so it's left to Reconcile.
- Merging two real, identical charges without a word is worse than a duplicate that is flagged, so a row takes over a
  record only when nothing else is possible; when gmoney can't tell, both rows stay and it asks.
- A source's own row is found by its id. A feed (an account that came with a `window`) also hands out new ids for rows
  it already sent, so a posted row with an id no record has takes over a posted record there with the same date, amount
  and description, exactly as sent (not only the same description key: check numbers tell rows apart), whose id the
  response no longer has (`unlistedRecord`, event `record.reissued`), one record per row. Of two posted records on a row,
  only the newest can be taken over. A pending row never takes one over: one that drops out goes away by itself, so a new
  id makes no double (a row the person worked on stays, flagged `pending_disappeared`), while taking it over lost the
  second of two identical charges for good. Files never do this: one that lacks an id says nothing about it.
  A dropped row's open questions close as the sync's (`by: "sync"`, so History says nothing), and are asked again if the
  row comes back under its id (`reopenDropped`), except a same payee question answered or gone stale meanwhile.
  The records are read once per account and batch, not found by fingerprint, which keeps what the row said when first
  seen. Undoing an import leaves the new id.
- A posted row of a feed that is new, or posted in this sync, and is a little off from a record the feed stopped listing
  (up to 3 days, a like description) is asked about, never merged (`reissuedRows`).
- Known limit: when an answer leaves out the first of two identical posted charges just as the second arrives, gmoney takes
  the second for the first under a new id and has one; once the first is listed again it adds the second row, without a
  question, since both are listed.
- Rows without ids that a newer file restates get a duplicate suggestion, never a merge (`restatedRows`). Rows a newer file no
  longer has stay.
- A file may date a charge when it was bought and a bank when it posted. A posted row is matched, in this order: on the
  same date, then by purchase day (`purchaseDayMatch`), then on a date only near (`findCandidates`). A purchase day is a
  pending copy's date (from the event log if the id was kept) or a stated day, and counts only when it is at least two
  days before the posting. With none known it only asks (`askAcrossSources`, also for a row that just posted).
- A purchase fit is *blocked* when another row of the batch is dated like that transaction, and *taken* when this source
  already has a row on it that fits it less well (`takenFit`). Neither is matched: a new row asks about it.
  A claimed transaction still counts as a rival for a date match, so an unclear one isn't made silently.
- A purchase-day match ends dated the day it posted, whichever source came first. A plain date match within 3 days still
  takes the later import's date. Stage B must not stop at another source's row the batch already matched, or a real
  purchase is lost.
- A pending copy seen for the first time can turn a file's posted row pending, since a feed may lag a file; one seen again
  never takes a posted row back (`refreshRecord`). A posted row that then joins the file's record by fingerprint posts that
  row (stage B).
- A row whose posted amount the bank corrects is asked about like one that just posted (`ctx.posted`).
- A row only another app's history knows needn't sound like a posted row to be asked about (up to 3 days apart): its
  names are the person's own words.
- A file's own categories are a per-source setting, map or ignore (`import-categories.ts`); a mapped one is only a guess, source `imported`.

**The starting balance** (`starting-balance.ts`)
- It is the bank's balance minus what that balance already counts. `starting_balance_from` is the day it covers from: rows
  posted before it are inside it. It is the earlier of the balance's date and the start of what that import covers (its
  window, else its oldest posted row); older rows already there don't move it.
- Rows dated after the balance aren't in it. It counts rows up to `through`, the later of the balance's date and the date
  of the newest transaction this import's posted rows are on (which a purchase-day match can leave later than the row
  itself; where coverage starts is still read from the rows), and keeps `through` in its event. `openingAmount`, `inStartingBalance` and
  `countedInStartingBalance` all read it; an event without it has no limit.
- A counted row that a bank or file has since said posted after `through` goes back into the starting balance, unless
  the source that gave the balance had listed it by then: a CSV can date a purchase when it was made, before that balance held it.
- When undoing a history takes its opening balance, one is made from the bank's: `through` then comes from the posted rows
  of the source that last reported that balance (`lastReporterPosted`).
- Coverage is judged by when a row posted (`POSTED`: the latest posted date a bank or a file gave it, or its own if
  later), so a file that dates a purchase when it was made doesn't move a bank row inside.
- A bank change to a row dated before the coverage, or moved there, works the balance out again (`staleBalance`) rather
  than adjusting it by the difference in amounts.

**Undoing a bank or file import** (`import-undo.ts`; history and store orders keep their own undo)
- A row from a bank or a file exists while an import that hasn't been undone reports it, a person edited it, or a
  history import added it (`heldByHistory` in `row-holds.ts`, also once the history is undone if a person's change to the row still
  stands: only the bank's records go then; rows the bank brought still go). Undoing hides it (`deleted`) and keeps its identity: its records stay, `gone` in an undone batch. Importing it again brings back
  the same row (`transaction.reimported`, which carries what `transaction.imported` does), so nothing has to be paired up
  and the order of undos doesn't matter. Known leftover: an amount corrected and corrected back, with four imports undone
  oldest first, can leave an amount no import left says. A hidden row's proposals are kept but not counted or listed as
  open. A record belongs to the import that first brought it, so a second sync from the same source that only saw it
  again doesn't keep the row. The exception: a record left standing by an undone import (an edited row) passes to the
  next import that sees it (`claim`, `importer.ts`).
- A file imported again whose row another source kept reattaches there, and changes the row only if the file now says
  something different.
- An **undone record** (`gone` and its batch undone) counts for nothing else: not "already imported", not a bank record,
  not in the detail panel. A query for a row's records uses `notUndone` (`history-records.ts`).
- A bank change to a posted row isn't taken back while another standing bank or file record has said the same since
  (posted, same date and amount, an event on that record after the change, written by a standing bank or file import):
  its own import wrote nothing on the row to keep it by. The change passes to the import that said it
  (`transaction.bank_update_kept`, in that import's batch, naming the event), so undoing that one takes it back, or
  passes it on again. A history undo matches and writes posted rows only.
  A bank row coming back from an undone import posts a pending row even when its record is unchanged.
- Transfer links and suggestions the batch made are taken back only when one of the two rows goes.
- Separating a match (`unmatch`) whose record belongs to an undone import marks the new row `user_touched`: no import
  holds it, so the next one that claims the record couldn't take it away otherwise.
- `undoAction` refuses a reversal that would leave a standing record on a hidden row, or a row with only undone records.
  So the edit or reconcile that kept a row when its import was undone can't itself be undone.
- The starting balance (`openingAmount`): a row it counted and that was hidden since goes back into it, unless another
  row took its place (merged into it, or holding a record that was on it). It reads rows as they were from the events, so
  a change to a transaction's amount, pending or deleted must go through `updateRow`.
- Imports undone before this rule deleted their records, so their rows aren't recognized and their totals stay.

**History from another app** (`history-import.ts`, `docs/specs/2026-12-22-ynab-import`)
- `planHistory` (writes nothing) and `importHistory` take whole histories (`HistoryInput`); they know nothing about any
  one app. `historyAccounts(origin)` says which account each name went to before. One batch, source `history:<origin>`;
  each account's records use `history:<origin>:<accountId>`. Readers also use `listAccounts({ closed: true })` and
  `importCategoryMap(db, key)`.
- A `history:` record is not a bank's (`history-records.ts`). Anything that asks "is this row from a bank?" counts
  bank records only: a row with just history is still hand-entered, a bank's copy never renames or recategorizes a row
  with history, `unmatch` refuses its record, and merging it into a bank row changes none of the bank's fields.
- Writes under the actor `sync`, so no transfer pattern is learned. It never sets `user_touched` (the import couldn't be
  undone) and writes payee aliases directly, never `setPayeeOn` (that marks each row and guesses again each time).
- A row that pairs with nothing is older (added, approved) only when it is before the account's boundary (`boundaryOf`) and on
  no day a bank or file import covered (`coveredDays`: first record to last, imports a week or less apart as one stretch,
  undone ones not at all); else it is a leftover.
- An opening balance it made has its own rule (`starting-balance.ts`): recompute and adjust both hand over to it.
- Undo keeps a row a person changed since, or a bank has a record on, whole: fields, splits, link and record.

**Store orders** (`retail-orders.ts`, `docs/specs/2026-12-16-retail-orders`, `2026-12-23-paste-store-orders`, `2026-12-23-costco-receipts` and `-sams-club`)
- A store is an entry in `RETAILERS` (`retail-stores.ts`: its label, the words in the bank's description, whether it
  charges in parts, its order link, which of its orders are receipts), a reader in the browser and a name on screen. No
  new column: if a store needs one, the shared design is wrong.
- `latestWins` (Sam's Club): one order is copied in two forms, and again after its charge changed, so the latest copy
  replaces items, payments (`retail_entries`, removed and written again) and every amount, 0 included, keeping the later
  date. Once a match is accepted another copy changes nothing. Other stores only add to what's stored.
- `daysBefore` (Sam's Club, 3): a charge may be dated before its order, since a receipt carries the delivery date. It
  applies to the order's date and its listed payments, never to refunds.
- `spread` on an order, with `spread` on its items, is how a store without per-item totals gets them: the core shares the
  signed amount over the marked items with `shares`, and refuses an order whose totals then don't add up. Neither is stored.
- `card_total` is total less gift card, except when a source states both (a receipt part paid in cash): then it's stated.
- Kept beside the ledger: importing changes no transaction. `previewRetailOrders` is `importRetailOrders` rolled back, so
  they can't disagree.
- A file knows only part of an order (the extension splits totals and items across two files), so a value a file lacks
  never replaces a stored one, and a thinner list of items (names only < prices < totals) never replaces a fuller one.
- An item's `amount` is null when its price is unknown; never read it as 0 (`priced` in `retail-match.ts`).
- `card_total` is what the card paid when a source says only that; with `total` and `gift_card` both known it follows
  from them. Read it through `cardPartOf`.
- `retail_entries` (the store's list of payments) is evidence, not a link: no state, no transaction, no order id, since
  the order may arrive later. `retail_charges` alone says which order a transaction paid for.
- Order imports that touched the same orders are undone newest first: an earlier one alone would leave half of what a
  later one added. Imports of other orders don't block each other.
- `cancelled` stays set once a file says so: the other files do not mention it. Nothing was charged for such an order.

**Matching orders to charges** (`retail-match.ts`; what follows a match is `retail-settle.ts`)
- A store that doesn't charge in parts matches an order only by its whole card amount or a listed card payment: the
  shipment, some-items and combined-orders tiers are skipped, and no items are picked for part of an order.
- When every item of a charge has a known total, the ones with no category share one part of the suggestion, and the row
  can be filed item by item (`byItem` on `transactionOrder`, the `splitByItem` command in `retail-split.ts`). That teaches
  from the items themselves, so `settleRetail`'s guessing by equal part amounts never runs for it.
- A durable subscriber, `retail-match`, after each bank or order import. `matchRetail` is exported and returns the ambiguous
  candidates, which are not stored: when two things fit one charge, or one fits two, nothing is linked or suggested.
- An order with listed card payments is matched only by them, one bank row each, 0 to 5 days after the payment (at a
  `latestWins` store, whose payments come with the order: the order's own window). Its
  charge may name no items (part of the order, which items unknown).
- Every run plans all undecided matches afresh and changes only what differs, so a second look-alike charge takes back
  an earlier suggestion. Accepted matches are never touched. An approved or user-categorized row still counts as a
  candidate, so it can make a match ambiguous, but is never linked by itself: when it is the one explanation, the charge
  is stored as `candidate`.
- A charge is `suggested`, `accepted`, `candidate` or `dismissed` (only the memory that an order and a transaction don't
  belong together); `open` is a refund a file reported that has no transaction yet. A charge over several orders has no
  `order_id`: find its orders through `retail_charge_items` (`ordersOfCharge`, `chargesOfOrder`).
- A `candidate` (`docs/specs/2026-12-23-closest-match`) is the closest match: the one fit on a row the user decided. It
  holds items and never a proposal, and its `retail_charge.candidate` event makes no history line. It is **not a match**:
  whatever asks what is matched leaves it out, so ask for `state IN ('suggested', 'accepted')`, never `!= 'dismissed'`.
  `chargesOfOrder` leaves it out unless asked. It is **undecided** (`isUndecided`): planned afresh by every run,
  swapped with a suggestion when the row stops or starts being decided, and released wherever a suggestion is.
- `attachOrder` accepts a candidate without writing the transaction, and teaches only from an approved, categorized,
  unsplit purchase. `dismissOrderMatch` takes it too.
- Anything that removes or merges a transaction, or deletes its proposals, calls `releaseTransaction` first (the foreign
  keys require it).
- A release of what the user decided (accepted, dismissed) stays in the import that caused it, so undoing that import
  brings it back; releasing a suggestion or a candidate doesn't. Whatever restores charges calls `dropDoubles` afterwards, so no item
  is accepted twice and no undecided match stands on a row with another amount (`resolveConflict` that takes the bank's
  amount calls it for the same reason). An undo also passes it the undecided
  charges on the rows it wrote, since it may have put back an older amount under one. An undo also withdraws an open order
  proposal left without a suggested charge (`dropStrandedOrderGuesses`). `undoBatch` never replays a bank import's charge events raw: `restoreReleased` puts a charge back
  only if it is still as the release left it and everything it points at exists.
- A kept match's suggestion is redone when what would be suggested changes. Undoing a category change runs the matcher
  inside the undo.
- Accepting and learning happen in the user's own action (`settleRetail`, called by `settleProposals`, also for a charge
  with no proposal), so one Undo takes it back. `retail-settle.ts` imports no `proposals.ts`.
- `proposeFromOrder` is the only maker of `order` proposals. They replace gmoney's guesses (never the user's), have no
  caps, and a split may hold a part with no category, which blocks approving until filled. While one is open, re-guessing
  and bank updates leave the row's category alone (`hasOrderSuggestion`).
- Learned categories are one row per product per charge that taught it, never a counter, so undoing one choice removes
  only its own rows. `learnedCategory` takes the most rows, the newest on a tie. A deleted category's rows move with the
  merge, or are forgotten when there is nowhere to move them.
- Whether an order is matched is never stored: `orderMatched` works it out from accepted charges. `status` holds only
  what someone sets (`ignored`).
- "These two don't go together" has one path (`unpair` in `retail-settle.ts`), for a dismissed order proposal and for
  the `dismissOrderMatch` command, which also takes an accepted match off: it forgets what accepting taught, leaves
  the row's category and splits, and runs the matcher.
- A dismissed pair outlives the row becoming a transfer; it goes only with the row or the order.
- One transaction holds one live charge: any other on it is a rival. An undo that leaves two on one runs the matcher.
  Charges of one order that name no items are rivals only when there are more of them than listed payments (`explained`).
- What screens read about orders is in `retail-view.ts`: `listRetailOrders`, `transactionOrder` (the detail's `order`)
  and each row's `store_order`. A candidate shows only as an order's `closest`, the detail's `possibleOrder` and a row's
  `possible_order`. Read only.
- An order import releases undecided matches of orders it changes, outside its batch. It never adds, removes or renames
  the items of an accepted order; it fills in a missing price, and names a part charge's items once one set fits.
- Undoing an order import is refused only when an accepted match rests on it: accepted after it, or the import added the
  order or changed the charge.

**Payees the bank states** (`bankPayeeName` in `payee.ts`, `bankPayee` in `categorize.ts`)
- Order: the description's rename (`payee_aliases`), a rule's payee, a rename of the bank's payee, ATM withdrawal, the
  source's `payee`, then the name read from the description. A split description still wins.
- A source's payee is used only when it says more than the description: not missing, generic words, a code, cut off
  mid-word, or a payment service when the description names someone else. Judged per row; never list banks.
- A rename of a row named this way also writes a `bank:<NAME>` alias (no description key has small letters). Changing a
  follower back to the bank's name teaches only its description. Merging the payee away learns it, unless a rename
  already did. A bulk change never teaches one (`teachBank`), and `putBack` restores only the changed description.
- The bank payee's own category history comes first, then the description-named payee's (`merchantHistory`).
- Rows stored earlier keep their names, apart from ATM withdrawals: a re-guess uses the bank's payee only on a row that
  arrived under it (`followsBank`). Don't widen that without the count on real data.
- `nameAtmWithdrawals` runs after every import, in its own action outside the batch, so undoing an import leaves the
  names. Rows a person named or typed in are never renamed.

**Payees for a description** (`payee-split.ts`, `payee-back.ts`, `docs/specs/2026-12-22-payee-learning`)
- `payee_aliases` maps a cleaned description to a payee. `split_at` set means the description covers several: `payee_id` is the
  usual one and the chooser names each row. Look a description up only through `PayeeLookup`, one per batch or re-guess run.
- The chooser learns only from names a person set or approved (and older rows that still have the usual payee), never from its own.
  A row a person named, here or in imported history, keeps its payee, and on a split description only that one payee's
  category history is used.
- A description splits when a person changes back a row that a rename moved, or one that arrived under the learned name. It is
  part of that `setPayee`, so one Undo takes it back. A bulk change never splits.
- Every write to an alias records `split_at`, even when null: that is how undo refuses to reverse a rename made before a split.
  `reguessPayees` (the refresh after a category pick) never renames on a split description.
- The test's histories are the spec's table. Change the chooser's arithmetic only with that table in hand.

**Category guesses** (`categorize.ts`, `similar.ts`), in this order: rule, inflow, payee history, imported, similar, and only
then a model's proposal. History follows YNAB: the default changes only when 2 of the payee's 3 most recent categorized rows
agree on another category. `similar` is local (naive Bayes over approved rows, in memory) and abstains under 30 rows, 3 similar rows or
0.8. Each way is its own function in `categorize.ts`, shared with `compare-guesses.ts`, so a change to one reaches both; the
similar limits are only in `SimilarModel.explain`. Check a change with `gmoney ai eval --feature categorize`.

**The payees page** (`payee-rename.ts`, `payee-hidden.ts`, `payee-list.ts`, `docs/specs/2026-12-23-payees`)
- `renamePayee` writes no transaction row (they point at the payee by id). It learns where the old name came from the way
  `mergePayees` does (`payee-learn.ts`, shared), or the next import would bring the old name back. A taken name is refused
  with `payee_exists`.
- A hidden payee (`payees.hidden_at`) is shown again by `insertRow`/`updateRow` when a live transaction gets it, so no
  caller has to remember to. It is checked once per payee and database transaction. Undo puts back what was there, and
  undoing an import skips payees, so it doesn't hide it again. Hiding changes no transaction and no learned name.
- `listPayees` includes hidden ones, marked; whoever offers payees leaves them out (assistants' `find_payees` doesn't).
  `descriptions` are the learned aliases only, so a payee nothing was learned for has none.
- `listLookalikes` must answer what comparing every pair with `compareNames` would (a test does that), so a change to the
  matching rules has to be followed in its grouping and in `canBeFuzzy`'s bound.
- `keepPayeesApart` records a dismissed `payee_merge` proposal with no transaction.

**Look-alike payees and proposals**
- An import that creates a payee close to an existing one writes a `payee_merge` proposal (`lookalike.ts`, no model). `mergePayees`
  is one undoable action.
- Assistants write only through `proposer` and the internal `proposeSuggestions`, into `proposals`, never a user-owned field.
  Approving the row accepts what's proposed (`approve` applies an open split first); choosing otherwise supersedes it. A rule idea has
  no transaction and is accepted through `acceptProposal`.
- `applyChanges` (`bulk-edit.ts`) is the one undoable action behind Ask Glen's bulk changes.

**Suggestion caps** (`overLimit`, `PROPOSAL_LIMITS`): an assistant's are per origin, per household and per day. gmoney's own
features (origin `feature`) have one larger cap on open ones, no daily cap, and don't count toward the household's, since
a first run over waiting rows is large. Anything that lists open suggestions has to hold the sum of both caps.

**Transfers waiting for their other side** (`transfer-wait.ts`, `transfer-search.ts`)
- A payment app's name is not transfer wording (`isPaymentApp`, not in `TRANSFER_PATTERNS`), so such a row never waits
  by itself; it does count toward a pair with a matching row. Nothing links without asking unless `mayAutoLink` says so:
  not over a category the user gave, nor two rows they unlinked or undid.
- `WAITING_STATES` are `awaiting` (gmoney's), `expected` and `before_history` (the user's word, never replaced by anything
  gmoney works out). Test for waiting with `isWaiting` or `WAITING_SQL`, never `= 'awaiting'`.
- `BEFORE_HISTORY` is the rule for "older than history". The automatic case is worked out on each read and never stored
  (the row stays `awaiting`; `TransactionView.transfer_state` says `before_history`). Anything that counts waiting,
  uncategorized or spending has to use it.
- Every place that drops a question or a link puts the row back with `resting` (`transfers.ts`), which keeps what
  the user said. Don't write `awaiting` directly.
- A row that is `before_history` by the user's word gets no category guess. Money sent to a person (Venmo, Zelle) is
  never marked automatically.
- `linkTransfer` takes only equal and opposite amounts. `transferCandidates` also lists near ones; they can't be linked.

**Backups** (`backups.ts`, `docs/specs/2026-12-22-backups-and-downloads`)
- Each database is copied by `copyDatabase` on its own connection holding a read snapshot, so writes made meanwhile don't
  restart it. Don't copy through a household's live connection, which may be closed under it.
- Restore takes the household offline with `Households.hold` before it first waits: its ledger is closed and opening it
  throws `restoring`. Anything cached around that ledger must be dropped afterwards.
- The restored copy is sanitized before the swap (`sanitize`). A feature that follows Ask Glen is compared by the provider
  it resolves to, not its own empty one. A new table or column that holds a credential, a link or a
  permission to share needs its rule there.
- The swap is checkpoint, check no `-wal` is left (another process has it open), hard link, rename over. A `-wal` of the old
  file must never meet the new one.
- A listed household whose file is missing or empty is refused (`missing`), never created: `Households` makes the file, with
  a database header in it, only when it makes the household.
- A file that may be damaged is read with `openDbReadOnly`, after checking it isn't empty: a normal connection writes the
  `-wal` into it on close, and SQLite deletes the `-wal` beside an empty file.
- Unpacking reads the archive to its end: gzip's checksum is what catches a flipped bit, which `quick_check` doesn't.
- A damaged or missing household is left out (`manifest.missing`), never a reason to fail; a damaged `users.db` or a full
  disk still fails the whole backup. Pruning keeps the last backup holding any listed household. Restoring over a damaged
  file keeps it as `<file>.damaged-<backup id>`; nothing deletes those.
- Errors stored for the screen (`lastError`) never name a household or a path.

**Downloads and opening a file** (`export.ts`)
- `csvExport` and `jsonExport` are synchronous generators: drain one without awaiting and it holds one moment. They are
  also where a new column of a transaction, account or category goes if people should get it (adding a JSON field keeps
  `JSON_VERSION`).
- `writeGmoneyFile` and `cleanOutsideDatabase` share one stripping step (`EMPTIED`, which includes the `ai_asked` log; AI features off; `VACUUM`). A new table
  or column that holds a credential, a link or a permission to share needs its rule there, as well as in backups' `sanitize`.
- A file from outside, or a debug bundle, is checked and stripped before `Households` lists it: tables and indexes only,
  judged by each schema row's SQL, not its `type`; and every one written exactly as the file's recorded migrations write
  it, with no extras. Anything looser was got past in review (names differing in case, constraints that skip an update).
  A newer version's file or bundle is held to that only for the stripped tables. So a bundle from a branch whose schema
  differs is refused, and a release that changes a stripped table's shape can't be opened by an older one.

**Migrations** (`migrate.ts`, `migrations.ts`, `users-migrations.ts`)
- Every open of a database goes through `migrate()` (`openDb`). `schema_migrations` records each one's checksum and channel, so a
  released migration is never edited.
- Builds are `release` (CI on the default branch) or `dev` (everything else). It blocks on `unreleased` (a dev build on release data,
  `GMONEY_ALLOW_DEV_MIGRATION=1`), `newer` and `diverged` (any build, `GMONEY_ALLOW_DOWNGRADE=1`). Release builds on release
  data migrate silently.
- An accepted unreleased or destructive upgrade keeps one `<file>.pre-migration` copy. Clones and debug bundles count as dev data.
- mise sets the dev override for `./data`; tests pass their own env explicitly.
- Every new column needs a debug-bundle rule (`packages/fileimport/CLAUDE.md`).

**Households and users**
- One SQLite file per household, listed in `households.json`: the original `ledger.db` is "home", others are `households/<id>.db`.
  Removing one moves its file to `households/removed`. Clones start with daily sync off and every AI feature off.
- `users.db` sits beside them with its own migration list under the same guard, and is never in a debug bundle.
- A household `users.db` has never seen (`known_households`) goes to the first owner at start; one that was ever owned is
  never handed over, so insert memberships only through `addMembership`. Roles are owner, member and view-only; the server
  enforces them (`capScope`, `roleAtLeast`). Households are private from each other, not from whoever runs the server.
- Making a household (`create`, `clone`, `openBundle`, `openFile`) claims its owner before listing it, and on any failure undoes file,
  listing and claim (`undoing` in `households.ts`). The claim goes only once the list no longer names the household.
- **People** (`Users`): invites make new people only (`createInvite`, `useInvite`); `addMember`, `setRole`, `removeMember` and
  `removeUser` take who is asking as `by` and check the right themselves. A household keeps an owner. Removing a person
  promotes only someone already in the household, and returns the households only they were in for the caller to remove
  (`Households.remove`, then `forgetHousehold`). The `invites.kind` column is unused (always `account`).
- `resetOwnerPassword` (the CLI's prompt) takes a hash, ends the owner's sessions and unused reset codes, and keeps every
  other way in.
- **Reset codes**: from the shell (`createResetCode`) or by the server owner for someone else (`createResetLink`,
  `reset_codes.created_by`). Only the second makes `useResetCode` remove passkeys, passwords, recovery codes and tokens.
  The person is told through `pendingResetLink` and `resets` (read from `auth_log`, which must stay).
- `visits` (per person and household) drives what Today calls new. `recordVisit` starts a new visit only after
  `VISIT_GAP_MS` away. The core's read helpers are passed the time and never read `users.db`.
- `report_settings` (per person and household, like `visits`) holds `last` and `tiles` as JSON. The server checks their
  shape; the row goes with the person or the household, and `saveReportSettings` refuses a person who isn't a member.
- A removed person keeps their `users` row (`removed_at`); `owner`, `byName` and `list` skip it, `byId` doesn't.
- AI providers live in `users.db`, never in a household; consent stays per household, tied to the provider's `consent_epoch`. A provider's
  key never enters the event log.
- SimpleFIN access URLs are encrypted with AES-256-GCM (`secrets.ts`), using `GMONEY_SECRET_KEY` or `data/secret.key`.

## Tests

`pnpm test packages/core`. For matching, sync or ledger changes the scorecard must stay clean: `pnpm eval --every 1`, `2`, `3`
and `5`. All four run before the merge.

`test/combinations.test.ts` runs imports, transfers, store orders, commands and undo in a seeded random order, with a bank
feed that sometimes lags or gives its rows new ids and a bank that is connected again, and checks the ledger's rules after every step (among them
that a sync that isn't behind leaves the bank's balance, and that an import keeps what a person approved). After changing import, transfer, order or undo logic, run more seeds than its
default, for example `COMBINATIONS_SEEDS=200 pnpm test packages/core/test/combinations.test.ts`
(`COMBINATIONS_FROM` picks the first seed, `COMBINATIONS_STEPS` the actions per seed). A failure names the seed to repeat.
