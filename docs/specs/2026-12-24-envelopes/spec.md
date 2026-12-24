# Envelope budgeting

Designed-by: Claude Opus 5.6. The owner agreed with the direction on 12/23/2026. **The boards aren't approved yet, and nothing is built
before the stabilization round ends.**

**The owner decided:** no months in the ledger, and a period is optional; accounts and envelopes are two views of one ledger; an envelope is a collection
of categories; money moves between envelopes; overspending lowers To distribute, below zero if need be, and the envelope shows how much it is over; a card's payment
is an envelope that card spending fills, overpaying overspends it, and what a payment doesn't use stays in it; leaving some on the card brings To distribute back up; interest
is an ordinary purchase; goals are an amount by a date, and each one finishes or saves again; envelopes come before Plan, and using only a few of them is fine; "ahead" never assumes an even pace.
**Everything else here is a proposal,** including every formula, limit and number of days. *Proposal* in the text marks the ones that people would notice most.

Boards: `docs/mockups/BudgetStart`, `BudgetEnvelopes`, `BudgetOver`, `BudgetMoneyIn`, `BudgetCards`, `BudgetEdit` and `BudgetToday`
(`.dc.html`). Sizes, color and components: `docs/agents/ui.md`. Order of work: [tasks.md](tasks.md).

Money comes in, the person distributes it into envelopes, and spending takes it out. Nothing in that needs a month.
This spec is the Envelopes style. Plan, Vibe and None come later on the same amounts ("Other styles", at the end).

## The model

**One ledger, two views.** Accounts say where the money is, envelopes say what it's for. Both are sums over the same rows, and
neither is stored as the truth.

| What happens | In accounts | In envelopes |
|---|---|---|
| Money comes in | goes up | To distribute goes up |
| A purchase from a bank account | goes down | its envelope goes down |
| A purchase on a card | the person owes more | the amount goes from its envelope to that card's payment envelope |
| A payment to a card | the bank goes down, the person owes less | that card's payment envelope goes down |
| A transfer between bank accounts | one down, one up | nothing |
| Distributing or moving money | nothing | one down, one up |

- **An envelope is a collection of categories.** A category belongs to at most one envelope (*Proposal*, so a purchase never counts twice).
  A subcategory goes with its nearest ancestor that is in an envelope, unless it is put in another one itself.
- **Spending in a category with no envelope,** or in none, comes straight out of To distribute.
- **To distribute** is an envelope with no row of its own: it is what the others leave.
- **Each card has a payment envelope,** also without a row. A card is an on-budget account of type `credit` or `loan`. Every other on-budget account is **cash**.
- **A goal** is an envelope with an amount and a date. It may have categories, and most have none.
- **Left** is a running balance: everything put in less everything spent, since the budget was started. Nothing resets, so nothing rolls over.

Always: **cash = To distribute + what's left in every envelope + what's left in every card payment envelope.** Money on the way (below) counts in
cash as if it hadn't moved yet.

Filling a few envelopes and leaving the rest in To distribute is a normal way to use it. gmoney never asks the person to distribute more.

### Which rows count

- Money is `walkRows`' (`report.ts`), the calculation the reports use: a guessed category counts, splits count part by part, a refund
  goes back to its category. Pending rows count, as they do in an account's balance.
- `walkRows` leaves out transfers, which cards need, so a card's payment envelope reads all the card's rows itself.
- **Starting.** `started_at` and `start_date` are stored. A row *counts* in an envelope when it is dated on or after `start_date`, was
  added after `started_at` and isn't a starting balance. Every other row only changes an account's balance: it is already in the cash on the first day, or changes To
  distribute when it arrives late. On a card it shows as not covered.
- **A transfer that straddles the start.** When one side of a linked transfer doesn't count, neither does the other. So a card payment that left the bank before the start lowers what's owed when
  it reaches the card, and takes nothing from the payment envelope.
- **Money on the way** (*Proposal*). A payment leaves the bank days before the card shows it, and To distribute would drop until then. So a
  counting row is *held* while it waits for its other side: `transfer_state` is `awaiting` or `suggested`, `POSSIBLE_TRANSFER` holds and `SETTLED_TRANSFER` doesn't, and it is
  dated within the last 14 days. A held row changes neither To distribute nor a payment envelope, whichever side came first, and To distribute names it: "On the way to Store card $512".
  It ends when the sides are linked, the person says what the row is (To review already asks), or the 14 days are over; then the row counts for what it is.
  A row marked `expected` is never held: the person has said its other account isn't in gmoney, so the money is gone.
  `deleteAccount` leaves the other side of the account's linked transfers as `expected` instead of `awaiting` for the same reason (with its `transfer.expected` event, which `resting` reads), so deleting an account never puts money back on the way.
- A linked transfer from cash to a tracking-only account comes out of To distribute. *Proposal, later:* an envelope can hold tracking-only
  accounts as it holds categories, so that money set aside for investing is used by the transfer.

### Overspending

An envelope stops at $0 and To distribute covers the rest, below zero if need be. The envelope reads "$102 over", and To distribute lists
each one that went over with its amount. To distribute is the only envelope that can stay below zero.

**The shortfall is calculated, never written.** A sync writes no budget rows, and a purchase that arrives late, changes or is deleted needs
no repair.

- For a spending envelope or a goal: `raw = put in − taken out − spent`. Left is `raw` or 0, over is `−raw` or 0. The order of rows doesn't matter.
- Money put into an envelope that is over covers that first, so To distribute doesn't change by that part.
- "Over" ends when money is moved in, or at the next Distribute, which writes a `cover` move from To distribute for each one that is still over.
  That changes no balance, because To distribute had already paid.

### Cards

A payment envelope is filled by spending on its card and emptied by payments. It needs its own arithmetic for one reason: after a payment larger than
the envelope held, the next purchase must fill it for the next bill, not repay the shortfall. So walk the days of its counting rows and moves in order,
with `left` and `over` starting at 0. Each day:

1. Add the day's purchases (all rows that raise what is owed) to `left`.
2. Money put in by hand lowers `over` first, then raises `left`.
3. Take out the day's payments, refunds and money moved out. What `left` can't pay goes to `over`.

Working by whole days makes the order within a day irrelevant, and a purchase that arrives after the payment but is dated before it corrects the shortfall.

- **Owed** is the card account's own balance, held rows left out. The payment envelope never stands for it.
- **Not covered yet** = owed − left in the payment envelope, when above 0. It is the debt: calculated, never stored. Buying doesn't change it, with one
  exception: a purchase dated on or before a payment or refund that took more than the envelope held fills that shortfall instead, and To distribute gets the money back.
- **Paying down:** put money in the payment envelope. Money a payment doesn't use stays there.
- **Leaving some on the card:** money moved from the payment envelope to To distribute. *Proposal:* when To distribute is below zero, that card's envelope still
  holds money and a payment to it is dated in the last 30 days, offer "Leave $102 on the card" with the smaller of the two amounts. gmoney
  never does it alone, and doing nothing is fine.
- **Interest** is a purchase in an Interest category, paid by that category's envelope or by To distribute.
- **A refund** goes back to its category's envelope and out of the payment envelope.
- **A card that already has a balance** starts with an empty payment envelope, so all of it is not covered yet, also when the card is added after the start.
  Nothing is asked.
- *Proposal:* when the envelope holds more than is owed (paid too much, then bought something), offer to move the difference to To distribute.

There is no "pays in full" setting, no carried state and no question after a payment.

**Example.** $3,000 arrives and all of it is distributed: Rent 1,500, Groceries 600, Utilities 300, Fun 300, Dining out 200, Insurance 100.

| After | Cash | To distribute | Envelopes | Card payment | Card owed |
|---|---|---|---|---|---|
| Rent is paid | 1,500 | 0 | 1,500 | 0 | 0 |
| $800 on the card, from Groceries and Utilities | 1,500 | 0 | 700 | 800 | 800 |
| $302 on the card for Dining out, which has $200 | 1,500 | −102 | 500 | 1,102 | 1,102 |
| A payment of $800 | 700 | −102 | 500 | 302 | 302 |
| "Leave $102 on the card" | 700 | 0 | 500 | 200 | 302 |
| $3,000 arrives | 3,700 | 3,000 | 500 | 200 | 302 |
| $52 put in to pay down | 3,700 | 2,948 | 500 | 252 | 302 |
| $2 of interest, no envelope for it | 3,700 | 2,946 | 500 | 254 | 304 |
| A payment of $254 | 3,446 | 2,946 | 500 | 0 | 50 |

A payment of all $1,102 instead leaves cash 398, To distribute −102 and nothing owed; the next money fills it. Moving $102 from Fun to Dining out
instead puts To distribute back at 0.

## Targets, goals and the suggested split

- **A target** is optional: an amount every week, two weeks, month or year, whatever the budget's period. It means "put this much in each time", so it doesn't depend on what's left.
  With a more frequent period or payday, what's still to put in is spread over those left in the target's window. A target more frequent than the period counts how often it falls in it.
- **A goal** needs X by the end of a month. To put in now = what's missing ÷ paychecks or periods left, this one included. A skipped one raises the later ones, and the goal says so once.
- **When it's spent,** the person chose for each goal: *Finish* moves it to a folded Finished list, and closing it returns what's left to To distribute. *Save again* counts toward
  the same month a year later. *Proposal:* a goal counts as spent once its month has passed, or when it has been emptied within the 12 months before it.
- **The usual** month is the median of the last 6 full calendar months of the envelope's categories, and a usual day is that ÷ 30.4. An envelope is **everyday** when it has at least 3
  purchases in a usual month. "About 16 days" (left ÷ usual day) shows for everyday envelopes with 3 full months of history.
- **Next money** is typed, or estimated from money that came from one payee at similar gaps (the last 3 within 4 days of each other), the earliest payer first. With neither, count 30 days.
  The date is only used for suggestions, never in a balance. Someone paid once or twice a year types the date, and the split makes this money last until then.
- **The suggested split** (*Proposal*), whole dollars rounded up to $5, until To distribute runs out:
  1. bills due before the next money (the same payee at gaps of 25 to 35 days, 3 times or more), less what the envelope has;
  2. everyday envelopes without a target, up to their usual pace until then;
  3. targets; 4. goals.

  The rest stays in To distribute. Card debt is listed with what isn't covered yet and no amount. All of it is arithmetic, with no AI, and the person can change every amount.

**Periods** are optional: none (the default), week, two weeks, twice a month, month, quarter or year, each with its start; a year can start in any month. A period only chooses the window the
screen shows and what goals and targets are spread over. With none, the window is the last 30 days. A change applies at once, since no balance depends on it.

## Core

**Schema** (one migration, the next free number). Every table gets debug-bundle rules, a place in the JSON download, and `VERSIONED` where it has a `version`.

| Table | Columns |
|---|---|
| `budget` | one row: `style` (`envelopes` or `none`), `start_date`, `started_at`, `period`, `period_anchor`, `next_money_on`, `version` |
| `envelopes` | `id`, `name`, `kind` (`spending`, `goal`), `sort`, `closed_at`, `target_amount`, `target_every`, `target_anchor`, `goal_month`, `goal_after` (`finish`, `again`), `version`, `created_at`, `updated_at` |
| `envelope_categories` | `category_id` (primary key), `envelope_id` |
| `envelope_moves` | `id`, `date`, `amount` (above 0), `from_envelope_id`, `from_account_id`, `to_envelope_id`, `to_account_id`, `kind` (`distribute`, `move`, `cover`, `adjust`), `created_at` |

A move has two ends in one row, so it can't be unbalanced. An end is an envelope, a card (by its account), or To distribute (both empty). It never names the bank account the money sits in.
An end that is a card no longer on budget reads as To distribute. `deleteAccount` clears that end, and deletes a move left with none.

**Commands,** each one undoable action:

- `startBudget { envelopes, date }`: makes the picked envelopes with their categories. *Proposal:* the built-in Ready to Assign category is renamed To distribute here
  unless the person renamed it, so one thing has one name (it is still found by `role`).
- `stopBudget`: style `none`, everything kept. Starting again sets a new `start_date` and `started_at`; older moves (by `created_at`) stop counting, and envelopes, categories and targets stay.
- `updateBudget` (period, next money), `createEnvelope`, `updateEnvelope`, `reorderEnvelopes`, `closeEnvelope` (what's left goes to To distribute, its categories to no envelope).
- `setEnvelopeCategories { envelopes: [{ id, version, categoryIds }] }`: names every envelope that gains or loses a category, so each one's version is checked.
- `moveMoney { from, to, amount, date, lastMoveId }`: refuses more than the source has left, To distribute included, since envelopes only hold money that has arrived.
  A move is dated the day it is made, never in the past, and is refused if it would raise `over` on any day.
- `distribute { amounts, date, lastMoveId }`: writes the `cover` moves, then one move per amount. Refuses more in total than To distribute has.

Both ways of moving money answer 409 when `lastMoveId` isn't the newest move, so a double click or two people can't move the same money twice.

**Envelopes stay put when categories or accounts change.** Changing which past spending an envelope counts must not change what is left in it that day. `setEnvelopeCategories`, `closeEnvelope`,
deleting, merging or moving a category, and deleting an account, switching it on or off budget or changing its type between cash and card, all work out each envelope's
spending before and after, and write one `adjust` move against To distribute for the difference, in the same action. A payment envelope that goes away gives what it held to To distribute.
So deleting a card doesn't hand its groceries back to Groceries, and deleting a bank account lowers To distribute by its balance.
No transaction is recategorized. Recategorizing a transaction does change the envelopes, and that is the point of it.

**Reads** (`budget.ts`, plain functions, no writes): `budgetView(db, { today, from, to })` gives To distribute with its reasons (over, on the way), and each envelope, goal and card
with had, put in, spent, left, over, owed and not covered; `envelopeDetail` adds months and entries; `suggestSplit(db, { today })`. Everything the screens, Today and assistants show
comes from these. A household with 20,000 rows since the start answers in under 100 ms, with a test.

**Server.** `GET /api/budget`, `GET /api/budget/envelopes/:id`, `GET /api/budget/cards/:accountId`, `GET /api/budget/suggestion`. Commands go through `/api/commands` and need the right to edit.

## Screens

`apps/web/src/budget/`, with Budget in the sidebar between Transactions and Reports.

- **First time** (`BudgetStart`): top-level categories offered as envelopes with their subcategories and their usual month. The four most used are checked. ⋯ renames one or changes its categories.
- **The list** (`BudgetEnvelopes`): To distribute with Move money and Distribute. Distribute is the main action while money came in since the last one. Then envelopes, goals and card
  payments, each with a bar, put in, spent and left for the window, and its details docked beside it as in Transactions. The control above the list opens the period. Rows are dragged to sort.
  A goal's bar is how much is saved; a card's is how much of what's owed is covered.
- **Went over** (`BudgetOver`): "$102 over" in red, never color alone. Move money opens in the details, filled in with the amount and, as the source, the everyday envelope with the most left. A goal or a
  bill's envelope is never suggested as the source, but can be picked.
- **Distribute** (`BudgetMoneyIn`): what came in since the last time, what was already there, and the split. "Show the other 4" lists the ones with no suggestion. The main button says the total.
- **Cards** (`BudgetCards`), **new, edit and settings** (`BudgetEdit`). Settings shows Style only once there is a second one.
- **Today** (`BudgetToday`): a "Left to spend" card with the total left in everyday envelopes and a row for each. Each person places it like a report tile (`report_settings`). Over the total sits
  one line for the envelope that is furthest over, with Move money and "Fine for now", which quiets it for that person
  until the period ends, or for 30 days without one. That is a new column on `report_settings`, envelope ids with a date.
- **Phone:** the same parts in one column: To distribute, the list with name, bar and left, details as a full screen, Distribute with its button in a bar at the bottom. A board comes with the screen's step.
- Loading and errors as in Reports. View-only people see everything without the buttons. Undo after every change.

## Speaking up when ahead (its own step)

Over is always shown. "Ahead" never assumes an even pace: it compares the person with their own past months by the same day. All of these: an everyday envelope, 3 full months of history, more spent by this day than in every one of
the last 6 months, and heading more than 5% over its target or usual month (spent so far plus what usually still follows). Bills early in the month never set it off.

## Other styles (not in this spec)

- **Plan** comes next and gets its own spec: income is a line beside the expenses, both planned before the money arrives and compared with what happened. It needs a period, never moves money and writes nothing to the ledger.
- **Vibe** (the usual, with a few guardrails), and goals that divide a savings account without envelopes, are smaller.
- **None** is just the reports. Nobody is pushed into a budget. Switching style keeps the amounts.

## Tests

1. The example above, row by row, and both of its "instead" endings.
2. Random runs of purchases, refunds, payments, moves and income on two cards: the equation always holds; a card purchase changes To distribute only by what newly went over and doesn't change what isn't covered, unless a payment or refund that day or later had a shortfall;
   the same rows in any arrival order give the same answer.
3. A payment whose two sides arrive days apart, in both orders: To distribute never moves when the payment envelope covers the payment. After 14 days, and for
   an `expected` row, it does.
4. A purchase dated before a payment and imported after it corrects the shortfall.
5. Changing an envelope's categories, deleting, merging and moving a category leave every balance as it was; one Undo restores everything.
6. Splits, a split that no longer adds up, uncategorized rows, subcategories in another envelope, pending rows that post with another amount.
7. A card switched to tracking only and back, closed, or deleted, with purchases paid off and with money in its envelope: the other envelopes keep what they had left. The same for a bank account.
   Deleting the card, and separately the bank account, the day after a linked payment: right that day and after 14 days.
   A card added after the start with a balance: To distribute doesn't change. A payment on its way when the budget starts, in both orders.
8. Two people distributing at once; more than there is; stopping and starting again on the same day.
9. Suggestions: no history, no known payday, too little money, a year between paychecks.
10. Export, backup, restore and the debug bundle hold the new tables, and the bundle no envelope names or amounts in the clear.
