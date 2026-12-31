# core: budgeting

The ledger side of envelopes, the Budget screen, goals, the suggested split and automatic filling are built; the other styles are not. The rules themselves are in `docs/specs/2026-12-24-envelopes/`; this page says how the code does them. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

### Envelopes

Specified in `docs/specs/2026-12-24-envelopes/`. An older architecture review, `docs/budget-engine-review.md`, was input to it; where they differ, the spec holds.

- **Only approved rows reach an envelope.** An unapproved purchase comes out of To distribute like any uncategorized spending
  (on a card, To distribute sets it aside). Approving writes nothing to the budget; balances are worked out from the rows. A
  row approved after a change of level behaves like one that arrived late. The screen says how much is waiting.
- **One ledger, two views.** Accounts say where money is and envelopes say what it's for; both are sums over the same rows.
- **No period in the ledger.** Envelope balances run on and never reset. The period picked on the budget screen is only a window for looking. Plan is the one style that needs one.
- **Envelopes are the category tree.** In each branch the person picks the level that is an envelope. Everything below is grouped into it, at any depth, and levels above only add up. Rows filed above the envelopes have an "other" line. Income categories
  (design/categories.md) are never part of this: ask `income`, and what is filed there is money in To distribute.
- **Going over** on a card becomes debt on that card; from a bank account it leaves the category negative. **Credit cards** are envelopes that spending fills and payments empty, and debt is what is owed less that, never stored.
- **Code:** `budget-walk.ts` is the arithmetic: envelopes and cards walked together, a day at a time, with no database.
  `budget.ts` reads the rows once, hands them to the walk and puts the view together. `budget-commands.ts` holds the
  commands, the start and `keepingEnvelopes`; `budget-undo.ts` what an undo refuses. Three tables: `budget` (one row),
  `category_budgets` (a category's level, the days it counts from and was given money, its goal) and `envelope_moves`
  (both ends in one row, so a move can't be unbalanced). No balance is stored.
- **To distribute is a remainder:** cash less what every envelope and card has set aside, a negative one counting as
  nothing. So that equation can't break, and tests of it say nothing about the parts; test the parts against numbers.
- **Goals** are a setting on a category: an amount every so often or by a date. One can be filled automatically, which never takes To distribute below zero. A goal alone doesn't put a category in use.
  `budget-goals.ts` reads paydays, the usual month and the suggested split from the rows and stores none of it.
  `budget-fill.ts` is the daily run: it handles spent goals, then fills, as an action of the system's own. The server calls
  it hourly and after a sync or an import; running it again changes nothing.
- **Styles:** Envelopes first, filled fully or lightly; then Plan, which budgets income before it arrives and compares; Vibe and None are smaller. No style is forced.

- **Savings buckets:** goals that divide one savings account, for people who don't use envelopes. Not used together with envelopes.
- **A first budget from history:** suggested amounts from past spending.
- **Reports** show overspent and underfunded categories plainly.

## Rules and traps

- The view tells the screen three things it can't work out: each envelope's usual month, whether it is bought from often
  (`everyday`, which decides what Cover offers first) and how long it lasts; and `wentOver`, this month's overages on
  cards, whatever period is shown. Per card it gives `amount`, what is still over after this month's refunds, and
  `days`, the same by the day it went over (a refund takes off the latest day first). What a person has answered is kept
  per card and day, so covering or OK never hides a later day's overage, even after the answered one is moved away or
  refunded, and a later one never asks for the covered money again. A second overage on the same day as an answered
  one that has since gone stays hidden.
- `aheadOfUsual` (budget.ts) is the one test for "ahead"; `BudgetLine.ahead` carries what it found, and screens and
  assistants print those figures rather than working out their own. Its usual month is over the full months with history
  (the month of the first spending is left out), unlike `usualMonth`, which counts all 6.
- A card's details (`cardActivity`) list what each row, move and balance transfer did to the card's envelope, so the
  lines since the start add up to what is set aside less what the card is over. The walk records per card and day what
  each envelope set aside and put on debt: which of a day's rows the debt falls on is not known, so those added first are
  shown as the covered ones. `adjust` moves have no line, so after a change of categories or accounts the sum can be
  off by them.
- A line's `aboveEnvelopes` are the flagged rows; `envelopeDetail` gives all of them as `above`, with the version
  `settleRows` needs and only what of a split is filed on that category.
- A row counts only if it is dated on or after the start day **and** was added after the start (`created_at`). Moves count
  from `started_at` on. The start is dated the day before the server's, and so is a card's join: west of UTC the person
  is still on that day in the evening.
- The walk starts an envelope at nothing on `used_from`, so `walkBudget` leaves out an envelope end of any move dated
  before it. Its card end still counts.
- A card payment seen on one side, or only suggested as a pair, is held for 14 days: it changes neither To distribute nor a
  card. `expected` is never held, which is why deleting an account leaves the other side `expected`.
- A card's row is split between the two: parts in an envelope in use go to that envelope; the rest is a `flow` (`brought`,
  `refund` or `payment`). Only a transfer or half of one is a `payment`: other money in, categorized or not, is a
  `refund`, which never puts a card over.
- The sides of a transfer between cards can post days apart. Both change what is owed on the paid side's day.
- The gray figure of a category not in use comes from a second walk (`walkAsIfUsed`), as if it had been given nothing
  on the first of the month, so that a refund the card can't give back isn't counted as room.
- Money taken off a card on or before `budgeting_on` that it doesn't have is dropped, not owed: To distribute paid. So a
  first amount allocated to a card on the day of a payment is used by that payment.
- Every change that can move what an envelope counts goes through `keepingEnvelopes`, which writes `adjust` moves in the
  same action, all stamped with one moment. The walk cuts that day there: what was recorded before, then the `adjust`,
  then the rest. Undo reverses them and works nothing out.
- A set of category changes (`category-changes.ts`) is the one place that runs many such changes, inside `envelopesOnce`:
  the budget is read once, each change follows the amounts through the tree with the same `follow`, and the `adjust` moves
  are written once, after the last. Why: reading it at every step took 47 s for 100 steps on 20,000 rows. Only category
  commands may run in it, since an account command changes what cards count, which the amounts don't follow. Turned down:
  comparing only the first and last tree (a move in and out again, or a hide after a merge, would come out wrong), reusing
  one step's reading as the next one's (saves only about a third), and skipping steps that move nothing (no help to someone
  who budgets everything).
- An `adjust` on a card sets what is left and what it is over apart, unlike money put in by hand: to a card it adds to
  what is left, from a card it takes what is left and then puts it over, and **from a card to itself** it lowers what it
  is over.
- A card's `adjust` moves are dated no earlier than the card's last counted day, since rows can be dated ahead of the server.
- A card that joins a running budget stores `accounts.budget_joined_at` / `_date` (`cardJoin`), and everything older
  is ignored rather than cancelled: rows in `loadBudget`'s test, moves in `endKey` (pass it the move's `created_at`). A
  card pair newer than the later join is a card transfer. Don't write an `adjust` to empty a card: a transfer added
  afterwards takes the money first, at any date.
- `level_since` is set on the categories under a new group only when the group was in use. Without that there was
  nothing to charge twice, and their spending still shows.
- Cards are taken in the order of their account ids, so which of two cards takes a day's debt depends on their ids. A
  test comparing two ledgers needs the same ids in both.
- Commands that have no date of their own date their `adjust` moves by the server's day (UTC).
- A row moved to a card that joined later stops counting. So that its envelope doesn't get the money back, the move
  writes `adjust` moves for the difference between the ledger with and without the row counting (`keepingMoved`, which
  reads it with `loadBudget(..., asJoined)`). The row stays uncounted, so later edits to it don't reach its envelope. Such
  a move can't be undone once the old card left the budget, and the new card's join can't be undone under it.
  Not the new card taking over the old one's join day: that brings back the new card's own ignored rows and moves too.
- Redoing a join, a split or money out of To distribute can give out money twice. It isn't refused: To distribute goes
  below zero, which is how the budget says so.

- The daily run writes what it remembers (next day, payday, what is still owed) outside its action, so undoing a fill
  doesn't fill that day again. A missing part counts only while the move it belongs to still exists.
- A goal by a date also writes `auto_owed` when a fill was short, only so the details can say so; it is never paid.
  Every payday it fills on is remembered, also when nothing was needed, so money taken out later doesn't bring an old
  payday back.
- A line's `goal` comes from `lineGoals` (budget-goals.ts), which the ledger hands to `budgetView` and
  `envelopeDetail`: budget.ts can't import the file that imports it.
- The run tries each fill in a savepoint and reads To distribute afterwards: putting a category in use also takes out
  what was refunded to it this month. What only covers a negative envelope takes nothing, so it goes in at once.
- A redo of a fill is checked after it is written, by what To distribute became.
- A payer's rows within 3 days of each other are one payday, so a paycheck that arrives twice doesn't break the rhythm.
- For a category not in use the split counts this month as if it were (`missing` for what it already lacks).
- The suggested split lists what is negative first, and that part (`missing`) doesn't come out of To distribute.
- Distributing on the screen only adds: an amount typed below what an envelope has stays as it is, since `distribute` takes
  only from To distribute. Taking money back is Move money, or typing in the list outside Distribute.
- A bill's item carries `due`, the earliest day one of its bills is expected; other items have null.
- `toDistribute.came` (`cameIn` in `budget.ts`): money into cash accounts that To distribute got: whatever no envelope in
  use took (uncategorized, unapproved, Ready to Assign, a category not in use, a refund to one included), and transfers
  from anywhere but another cash account or an on-budget card (a card sets the same amount aside; what a card in credit
  gives back reaches To distribute without being counted here, a known exception). Not held on the way, not a starting balance, dated in the last 35 days and added
  after the newest `distribute` move. The 35 days apply always, so history imported later isn't "money that just came in". An
  undone Distribute left no move. It words the Distribute step and picks the main button; it never limits an amount.

## Why it's built this way

| Choice | Why |
|---|---|
| What an envelope is short by is worked out from the rows, never written by a sync (`docs/specs/2026-12-24-envelopes`) | A written correction has to be found and changed again whenever a purchase arrives late, changes or is deleted. Calculated, the same rows give the same answer in any order, and imports write no budget rows. |
| Each branch of the category tree has one envelope level, stored as a flag on the categories that are split | One list for categories and budget. Money moves name a category, so changing the level needs no table of who holds what. |
| A card's payment is an envelope, and debt is what's owed less that envelope | One rule covers paying in full, carrying a balance, interest and refunds, with no setting per card and nothing to keep in step. |
| Proposal: a payment seen on only one side is held out of the budget for up to 14 days, until the other side arrives | The bank shows a card payment days before the card does. Counting one side alone would make the money to distribute drop and come back. |

## Decided against

| Idea | Why not |
|---|---|
| The budget counting guesses while reports don't | The two would disagree on what a category spent. |
| Months in the budget's ledger, with rollover rules | Not everyone is paid or plans by the month. A running balance needs no rollover, and a period can still be used for looking. |
| Envelopes as a list of their own, each holding any set of categories | Two lists to set up and keep in step. The category tree already groups spending, and "other" catches what is filed above the level. |
| Goals as a separate kind of envelope | Most are spent from in the end, and something like a yearly tax is both. A goal on a category covers every case. |
| A dialog for distributing money, and a setting for the next payday | Amounts are typed where they are shown, and few people could answer the question. Payday is worked out from past income. |
| A "pays in full" or "carries a balance" setting for each card | The payment envelope makes it unnecessary. |
| To distribute covering a category that went over on a card (built, dropped in the revised spec) | Paying by card already says how it was covered: with debt. Taking it from To distribute as well hides that, and makes someone who never planned to pay it off at once look out of money. |
| Keeping track of a card overage in the category after it became debt | It is a fact about that period. The debt is on the card, which is where it is paid down. |
| Holding money back for a negative category, with a choice to put it back in To distribute | To distribute already leaves it out, and letting the person give out more than it shows does the same with nothing to explain. |
| An amount planned for a category, typed beside what is put in it | Two numbers to keep for each category. What was allocated is what spending is compared with. |
| An envelope inside an envelope, with spending taken from the closest one | Harder to picture than one level per branch, for little gain. |
| Letting spending above the envelopes pass unnoticed, or taking it from an envelope below | The first hides a mistake, and in the second gmoney would guess which one. It is flagged, with its transactions. |
| A budget list for people who don't budget | It would be the In and out report again. They have one envelope: what is available. |
