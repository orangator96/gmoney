# Envelope budgeting

Designed-by: Claude Opus 5.6. The first version's boards were approved on 12/24/2026. **Revised later that day:** what going over does, card debt, the envelope level,
"other" and people who don't budget all changed. Step 1 was built on the first version; [tasks.md](tasks.md) has the step that brings it up to date.

**The owner decided:**

- **The model:** no months in the ledger; accounts and envelopes are two views of one ledger; envelopes come before Plan, and using only a few of them is fine.
- **Envelopes are the category tree,** not a list of their own. The person picks which level in a branch is an envelope. Everything below it is only for reporting. There is never an envelope inside an envelope.
- **Spending filed above the envelopes** is flagged. gmoney shows those transactions and offers to reassign them, make a category for them, or allocate money to cover them.
- **Going over on a card** settles at once into debt on that card. The category stands at $0 and says it went over; nothing else about it is tracked. That is also so for a purchase before payday in a category that is empty: money put in on a later day is for new spending, and gmoney doesn't offer to cover the debt with it. The debt is paid down by allocating money to the card.
- **Going over from a bank account** leaves the category negative, which has to stand out more than anything else on the screen. Paying a card more than it has available does the same to the card. A negative one can be covered bit by bit.
- **To distribute** is lowered by every negative one. The person may give out more than it shows, so it can go below zero until money comes in. Then it says "You're over-allocated" and nothing more.
- **Not budgeting is one envelope for all spending.** Its number is Available. "To distribute" and the Allocated and Available columns are for people who budget; spending by category is the In and out report's job.
- **Cards:** a card is an envelope that spending on it fills, and what a payment doesn't use stays in it; interest is an ordinary purchase. The list shows each card's balance and uses the same words as for categories. The top shows only the total card debt.
- **Goals** are set on a category: an amount every so often or by a date, and one with a date is hidden or saves again once it is spent. Any category can be filled automatically every so many days.
- **The screen:** the list opens on a period the person picks, amounts are typed in the list without a dialog, spending is compared with what was allocated (what the category started with, plus what was put in), and nobody is asked when
  their next money comes. "Ahead" never assumes an even pace.

**Everything else here is a proposal,** including every formula, limit and number of days. *Proposal* in the text marks the ones that people would notice most.

Boards (`docs/mockups/*.dc.html`): `BudgetOne`, `BudgetStart`, `BudgetEnvelopes`, `BudgetShowBy`, `BudgetDeep`, `BudgetOther`, `BudgetOtherNew`, `BudgetOver`, `BudgetOverCard`, `BudgetOverAllocated`, `BudgetMoneyIn`, `BudgetMonth`, `BudgetCards`,
`BudgetManyCards`, `BudgetEdit` and `BudgetToday`. Sizes, color and components: `docs/agents/ui.md`. Order of work: [tasks.md](tasks.md).

Money comes in, the person distributes it into envelopes, and spending takes it out. Nothing in that needs a month.
This spec is the Envelopes style. Plan, Vibe and None come later on the same amounts ("Other styles", at the end).

## The model

**One ledger, two views.** Accounts say where the money is, envelopes say what it's for. Both are sums over the same rows, and
neither is stored as the truth.

| What happens | In accounts | In envelopes |
|---|---|---|
| Money comes in | goes up | To distribute goes up |
| A purchase from a bank account | goes down | its envelope goes down |
| A purchase on a card | the person owes more | what its envelope has moves to that card's envelope; the rest is debt on the card |
| A payment to a card | the bank goes down, the person owes less | that card's envelope goes down |
| A transfer between bank accounts | one down, one up | nothing |
| Distributing or moving money | nothing | one down, one up |

- **Each branch of the category tree has one envelope level.** A category is an envelope or a *group* (`split`). An envelope holds everything under it, at any depth, and what is under it only has spending, for reporting. A group only adds up:
  each category directly under it is an envelope, or a group in turn. So a row's envelope is found by walking down its category's path to the first category that isn't a group.
- **"Other".** A row filed on a group itself is above the envelopes. It shows on a line of its own, "Home, other", listed only while it has rows or money in the period, or a goal. It is flagged until it has been given money (see "Above the envelopes"); given money, that line is an
  envelope like the ones beside it. So every category id is at most one envelope, and no categorized row is without a line.
- **At the start there are no groups:** every top-level category can become an envelope. A new category follows its parent, or can become one at the top level or under a group.
- **Ready to Assign** (`role`) is never an envelope: what is filed there is money in To distribute. Its parent is listed only when it holds something else. A category that a person made for income (outside Ready to Assign since [income categories](../2026-12-30-income-categories/spec.md)) is an envelope like any other, and
  money filed there raises it, as a refund does; the reports count it the same way.
- **In use.** A category is *in use* once it was given money; a goal alone doesn't do it. `used_on` is the day of that. `used_from` says since when its spending counts: the first of that month (*Proposal*), or the day the budget started when that is later. Rows dated before it are paid by
  To distribute, also when they arrive late. A category that became a line of its own when its group was made counts only from that moment (`level_since`): rows dated later, and rows of that day added after it. What came before was paid by the envelope it was in; where that one wasn't in use there is nothing to charge twice, and all of it shows.
  Putting a category in use evens out, with an `adjust`, moves that already point into it, so it begins with nothing but its spending since then. Taking all the money out doesn't end it; Stop budgeting does. An undo that would clear it is refused while a counting move made
  after it was set, by another action, points into the envelope.
- **Not in use,** its spending comes straight out of To distribute, on a card too: the card gets the whole amount. The list shows a negative Available in gray, with no flag: what it would have if it were in use from today with nothing put in. So it is this month's spending in any window, and starts over with each month (*Proposal*).
  Putting in exactly that much brings it to $0 and leaves To distribute where it is.
- **Budgeting** is `budget.budgeting_on`: the day money was first allocated, to a category or a card. Stop budgeting clears it.
- **Uncategorized spending** comes out of To distribute.
- **To distribute** is an envelope with no row of its own: it is what the others leave. For someone who has nothing in use it is the only one, and is called Available.
- **Each card has an envelope,** also without a row. A card is an on-budget account of type `credit` or `loan`. Every other on-budget account is **cash**.
- **A goal** is a setting on an envelope, not another kind of thing. An emergency fund is a category that rarely has spending.
- **Available** is a running balance: everything put in less everything spent, leaving out what became card debt. Nothing resets, so nothing rolls over, and a negative one stays negative until it is covered.

Always: **To distribute = cash − what every envelope in use has − what every card has set aside,** where an envelope that is negative counts as 0 (for a card, set aside is `left` below, never less than 0). So a negative envelope is already taken out: the money left the bank. Covering it from To distribute
doesn't change To distribute, up to the amount that is missing. Money on the way (below) counts in cash as if it hadn't moved yet.

**When it starts** (*Proposal*). gmoney writes the start by itself: for a new household when it is made, for an existing one when it first runs the version with the Budget screen. What a card owes then is card debt. So there is nothing to set up, and someone
who starts allocating a year later has the right number from the first day.

Filling a few envelopes and leaving the rest in To distribute is a normal way to use it. gmoney never asks the person to distribute more.

### Which rows count

- Money is `walkRows`' (`report.ts`), the calculation the reports use: only an approved row has a category
  ([unapproved](../2026-12-28-unapproved-uncategorized/spec.md)), splits count part by part, a refund
  goes back to its category. Pending rows count, as they do in an account's balance.
- `walkRows` leaves out transfers, which cards need, so a card's envelope reads all the card's rows itself.
- **Starting.** `started_at` and `start_date` are stored. A row *counts* in an envelope when it is dated on or after `start_date`, was
  added after `started_at` and isn't a starting balance. Every other row only changes an account's balance: it is already in the cash on the first day, or changes To
  distribute when it arrives late. On a card it is debt.
- **A transfer that straddles the start.** When one side of a linked transfer doesn't count, neither does the other. So a card payment that left the bank before the start lowers what's owed when
  it reaches the card, and takes nothing from the card's envelope.
- **A card that joins later** (switched on budget, back from tracking only, added by hand or by a bank sync, or changed to a card type) joins at
  that moment, stored with its day, and starts empty. A row on it counts only if it was added after that moment and is dated on or after that
  day (stored as the day before the server's, since west of UTC the person is still on it in the evening), for envelopes and the card alike, so editing an old purchase or a late one changes neither. A linked pair of two cards on budget is one
  card transfer once either row was added after the later join (the new card has nothing to hand over); with both rows older, each side stands
  alone, as it did before. A move naming the card's envelope counts for it only if made after the join; an older one stays with To distribute.
  So joining changes no envelope, no other card and not To distribute, and writes no move. It is worked out from the rows, not cancelled by a
  move, because a card transfer can be added before or after the switch and dated either side of it, and no date on a move is right for all.
- *Known gap* (BACKLOG.md): a row moved (`moveTransactions`) to a card that joined later is older than the join, so it stops counting and its
  envelope gets the money back.
- **Redoing a join, or undoing a card leaving,** isn't refused when its envelope's money has been given out again since: To distribute goes
  below zero by that much, which already says more was given out than there is.
- **Money on the way** (*Proposal*). A payment leaves the bank days before the card shows it, and To distribute would drop until then. So a
  counting row is *held* while it waits for its other side: `transfer_state` is `awaiting` or `suggested`, `POSSIBLE_TRANSFER` holds and `SETTLED_TRANSFER` doesn't, and it is
  dated within the last 14 days. A held row changes neither To distribute nor a card's envelope, whichever side came first, and To distribute names it: "On the way to Store card $512".
  It ends when the sides are linked, the person says what the row is (To review already asks), or the 14 days are over; then the row counts for what it is.
  A row marked `expected` is never held: the person has said its other account isn't in gmoney, so the money is gone.
  `deleteAccount` leaves the other side of the account's linked transfers as `expected` instead of `awaiting` for the same reason (with its `transfer.expected` event, which `resting` reads), so deleting an account never puts money back on the way.
- A linked transfer from cash to a tracking-only account comes out of To distribute. *Proposal, later:* an envelope can hold tracking-only
  accounts as it holds categories, so that money set aside for investing is used by the transfer.

### Going over

What an envelope has is worked out from its rows and moves, day by day, and never written: a sync writes no budget rows, and a purchase that arrives late, changes or is deleted needs no repair. For an envelope in use, `left` starts at 0 on its `used_from`. Each day, in this order:

1. Money put in is added and money moved out is taken out.
2. Purchases from bank accounts are taken out, and refunds to them added. `left` may go below zero.
3. Refunds on a card are first set against this envelope's own purchases on that card that day; only what is left over of either goes on to this step or the next. A refund left over first lowers what this envelope has put on that card as debt (*Proposal*). At the end of each day, what an envelope has put on a card as debt is lowered to the card's debt when that is less, so debt that was paid off is gone for good. On a card that always carries a balance it isn't, and a refund lowers debt first; the person can move that money back.
   Envelopes go by category id, each using what the ones before it left.
   The rest goes back to `left`, as far as the card has it set aside: what it had when the day began, less that day's payments and money moved out. What the card no longer has was already paid to the bank, so it lowers the card's debt or leaves the card in credit, and the category doesn't get it.
4. Purchases on cards take what `left` has above zero, and that much is set aside on the card. The rest is debt on that card. `left` doesn't change by it. Cards go by account id, then rows by id.

Envelopes and cards are walked together, a day at a time.

- **From `used_from` through `used_on`** step 4 is different: until it was given money the category wasn't in use, so To distribute paid. A card purchase then is taken from `left` in full and set aside in full, and makes no debt. So $500 put into a category with $410 already
  spent this month has $90 available, and To distribute goes down by $90. With $300 put in it has −$110, To distribute doesn't change, and it doesn't matter whether the spending was earlier or on the same day, by card or not.
- **Negative** means that more was spent than it had, from a bank account or before it was given money. It is red until covered, and nothing covers it by itself. Money put in fills it first.
- **A day is the smallest step.** Money put in later on the day of a card purchase still covers it, and the debt and the note are gone. From the next day on it is settled.
- **On card debt:** "$102 over, on Visa debt" ("on card debt" for more than one card) is what became debt in the period being shown. It is a plain note that goes with the period, not a warning. Money put in on a later day is for new spending and doesn't change the note or the debt.
- **A purchase that arrives late** counts on its own date, so it can turn purchases after it into debt. If money was moved out in between, the envelope can go negative through a card purchase as well. *Proposal:* that is left as it is, red, since the same money was given out twice.
- **A group** adds up its lines, gray and negative ones too, and repeats the note: "$102 over".

### Above the envelopes

A row filed on a group itself, whose "other" line isn't in use, comes out of To distribute like any other spending without an envelope. That line is flagged: "2 not in an envelope", in amber with an icon, and on the group's own line when the group is closed.
Its details list those rows, all checked, with three choices:

- **Reassign:** the checked rows get another category.
- **New category:** a name, where it goes (this group, to begin with) and an amount, filled in with what the checked rows come to, leaving out those that no longer need money because they are dated before the category's `used_from`. It makes the category, moves the rows into it and allocates the amount, as one action (`settleRows`).
- **Allocate:** puts in what the line is short by, whichever rows are checked, which puts it in use and ends the flag. From then on it goes over like any other envelope.

Nothing is blocked and gmoney never picks an envelope by itself. Uncategorized rows aren't flagged here; To review already asks about them.

### Cards

Spending on a card fills its envelope and payments empty it. After a payment larger than it had, the next purchase must be kept for the next bill, not repay the shortfall. So walk the days of its counting rows and moves in order,
with `left` (what is set aside) and `over` starting at 0. Each day:

1. Add to `left` what the day's purchases brought (above): all of it from a category not in use and from uncategorized rows, and only the covered part from an envelope.
2. Money put in by hand lowers `over` first, then raises `left`.
3. Take out the day's payments and money moved out. What `left` can't pay goes to `over`; on days up to and including `budgeting_on` it is dropped, since To distribute has paid and there is nothing to cover.
4. Take out refunds: what the envelopes got back, and for spending that To distribute paid as far as `left` has it. They never make `over`.
5. **A transfer from one card to another** (a balance transfer) pays nothing from cash. The card that is paid hands over what it has left, up to the amount, to the other card. The rest changes no envelope: it was debt on one card and is
   now debt on the other. All cards are walked together, and transfers on one day go by account id, then row id.
6. **Never more than is owed.** What `left` has above what the card owes at the end of that day (nothing, for a card in credit) lowers `over`, and the rest goes back to To distribute. So a payment larger than what was available is negative until covered or until purchases use up the credit, and after a late refund purchases use up the credit first.

Working by whole days makes the order within a day irrelevant, and a purchase that arrives after the payment but is dated before it corrects the shortfall.

- **Available** is −`over` while there is any, otherwise `left`. It is red and flagged like a negative category for as long as `over` is above 0, so new purchases don't hide it; what they have set aside since is a line of its own in the details.
- **Balance** is the card account's own balance, held rows left out, shown as what is owed.
- **Debt** = balance − `left`, when above 0: calculated, never stored. It includes what the card owed before the start. It never lowers To distribute. The total of all cards stands beside To distribute.
- **Paying down:** allocate money to the card, then pay it. Money a payment doesn't use stays there. No more can be allocated than `over` and the debt come to.
- **Leaving some on the card:** move money from the card to To distribute. That much is debt again.
- **Interest** is a purchase in an Interest category, paid by that category's envelope or, when it isn't in use, by To distribute.
- **A card that already has a balance** starts with nothing available, so all of it is debt, also when the card is added after the start (see "A card that joins later"). Nothing is asked.

There is no "pays in full" setting, no carried state and no question after a payment.

**Example.** $3,000 arrives and all of it is distributed: Rent 1,500, Groceries 600, Utilities 300, Fun 300, Dining out 200, Insurance 100. The card owes nothing.

| After | Cash | To distribute | Envelopes | Card available | Card balance | Card debt |
|---|---|---|---|---|---|---|
| Rent is paid | 1,500 | 0 | 1,500 | 0 | 0 | 0 |
| $800 on the card, from Groceries and Utilities | 1,500 | 0 | 700 | 800 | 800 | 0 |
| $302 on the card for Dining out, which has $200 | 1,500 | 0 | 500 | 1,000 | 1,102 | 102 |
| A payment of $800 | 700 | 0 | 500 | 200 | 302 | 102 |
| $3,000 arrives | 3,700 | 3,000 | 500 | 200 | 302 | 102 |
| $52 allocated to the card | 3,700 | 2,948 | 500 | 252 | 302 | 50 |
| $2 of interest, no envelope for it | 3,700 | 2,946 | 500 | 254 | 304 | 50 |
| A payment of $254 | 3,446 | 2,946 | 500 | 0 | 50 | 50 |

Three other ways on from the third line:

- **All $1,102 is paid:** cash 398, the card −102 and nothing owed, To distribute −102. When $3,000 arrives, To distribute is 2,898; $102 allocated to the card brings the card to 0 and leaves To distribute at 2,898.
- **The $102 is covered from Fun:** Fun 198, the card has 1,102, no debt, To distribute 0. Dining out still says it went over.
- **The $302 was paid from checking instead:** cash 1,198, Dining out −102, the card has 800 and owes 800, To distribute −102.

**A second one,** giving out more than there is. Dining out is −$300, paid from checking, and with a $1,000 paycheck To distribute is $700.

| After | Dining out | Others | To distribute |
|---|---|---|---|
| $100 allocated to Dining out | −200 | as before | 700 |
| $900 allocated to others | −200 | +900 | −200 |
| The next $1,000 arrives | −200 | +900 | 800 |

## Goals and the suggested split

- **A goal** is optional and sits on an envelope, "other" included. There are two:
  - **Every:** an amount every N days, weeks or months, or every payday. It means "put this much in each time", so it doesn't depend on what's available.
  - **By a date:** X by the end of a month. To put in now = what's missing ÷ paydays left, this one included (months when no payday is known). A missed one raises the later ones, and the details say so once.
- **When a goal with a date is spent,** the person chose: *Hide it* hides the category, and what's available returns to To distribute. *Save again* moves the goal to the same month a year later.
  *Proposal:* it is spent once purchases dated on or after `goal_since` (the day the person set the goal) and after `goal_done_on` come to at least 90% of its amount or, in the goal's month or later, once such a purchase has emptied it. `goal_done_on` is the day it was
  last handled. It stays when the goal moves on a year or that is undone, so the same purchases never count twice and next year's do. Money moved out doesn't count. A month that passes unspent changes nothing: the money stays, nothing more is suggested or filled, and
  the goal reads "Was due Jun 2027". The daily run below does this, as an action of its own.
  "Other" can't be hidden on its own: there, *Hide it* removes the goal and returns what "other" has to To distribute, and leaves the category and the envelopes under it alone. The same holds when a category with such a goal becomes a group.
- **The usual** month is the median of the last 6 full calendar months of the envelope's rows, and a usual day is that ÷ 30.4. An envelope is **everyday** when it has at least 3
  purchases in a usual month. "About 16 days" (available ÷ usual day) shows for everyday envelopes with 3 full months of history.
- **Payday** is estimated from money that came from one payee at similar gaps (the last 3 within 4 days of each other), the earliest payer first. Nobody is asked for it and it isn't stored.
- **"Make it last until"** shows only while distributing: the next payday, or 30 days from today when none is known. The person can change it for that one time, such as someone paid once or twice a year. It never affects a balance.
- **The suggested split** (*Proposal*), whole dollars rounded up to $5, until To distribute is at zero (the person can go further, the suggestion doesn't):
  1. bills due before that date (the same payee at gaps of 25 to 35 days, 3 times or more), less what the envelope has;
  2. everyday envelopes without a goal, up to their usual pace until then;
  3. goals with an amount every so often; 4. goals by a date.

  A bill already suggested counts toward an amount every so often on the same envelope (*Proposal*). For a category not in use, what it already lacks
  this month is added, since that takes nothing from To distribute, and what was refunded to it counts as there.

  Before these come the negative ones, filled in with all that is missing (*Proposal*). That takes nothing from To distribute, and the person can lower it to cover only part.

  The rest stays in To distribute. Goals that are filled automatically are left out. Card debt is listed with what it comes to and no amount. All of it is arithmetic, with no AI, and the person can change every amount.

### Filling automatically

A switch on a goal, off to begin with. The amount and the rhythm are the goal's: every N days, weeks or months from the day it was switched on, or every payday. A goal by a date fills each payday, or on the first of the month when none is known.

- **It is an action of its own,** run by the server once a day, and after a sync or an import has finished. An import itself still writes no budget rows. It writes `auto` moves dated that day and shows in the history as done automatically.
- **Money first.** It goes down the list in its order and stops when To distribute is at zero, so it never makes To distribute negative. The last one can get part of its amount.
- **When there wasn't enough** (*Proposal*), an amount every so often keeps the missing part of its latest fill in `auto_owed` and gets it at the next run that finds money. Older missing parts are dropped, so they never pile up. A goal by a date
  is paid nothing later: its later amounts rise. It remembers what it was short by only to say so.
- **Only while the budget runs:** `style` is `envelopes`, the category isn't hidden, and a goal by a date isn't reached. When it is switched on again after Stop budgeting, the next day is worked out from today and nothing is owed.
- **Never twice.** The next day is stored on the category (`auto_next_on`). Several missed days, such as a server that was off, fill once. For paydays the date of the income row that set it off is stored (`auto_payday`), and the next payday must be
  at least half the usual gap later, whoever it is from, so that a new employer doesn't stop it. So a paycheck that posts a day later, is changed or is imported again fills once.
- **Undo** takes the money back, and the same day isn't filled again. `undoAction` reverses everything in an action, so a run writes two in one database transaction: the first moves the dates, `auto_owed` and `goal_done_on` on and isn't offered for undo; the second has
  the money moves, or the hiding or the later month of a spent goal. `auto_move_id` names the move a missing part belongs to; when that move was undone, nothing is owed. Setting a goal where there was none, or after removing one, clears `goal_done_on` and sets `goal_since`; changing the amount, month or rhythm of one does neither, and a change of kind counts as setting a new goal.
- **The start** isn't an action of a person and can't be undone. Stop budgeting can.
- **Redo** of any money move checks the same limits as the command, and is refused when the money is no longer there.
- To distribute says what was filled last: "Giving got $100 automatically on 12/15", or "5 categories got $430 automatically on 12/15".

## What the list shows

**Show by** (*picked in the list*): last 30 days, week, two weeks, twice a month, month, quarter or year. It opens on month. It is only a window for looking, kept for each person, and never changes a balance, a goal or a fill.
Weeks start as in the reports, and two weeks start on the last payday, or on a Monday when none is known.

- **Allocated** = what it had when the window began + what was put in, less what was moved out. It is the number the person types. **Spent** counts the window. So had + put in = allocated, and allocated − spent + what became card debt − refunded to the card = available. What became card debt goes down when a refund lowers it, also below zero. "Refunded to the card" is what the category didn't get because the card had already been paid; it is listed only when there is some. The details show each on a line.
  `adjust` moves in the window get their own line, "Categories changed", and belong in the sum.
- **A category not in use** follows the same sum: had is what it already lacked when the window began. In a window longer than this month, Spent also has the earlier spending that To distribute paid, and the sum starts at the first of the month. For a line made during the window (`level_since`), Spent and the sum start there.
- **A card** shows Allocated, Balance and Available. Allocated is what is available + what was paid in the window, so it includes what purchases brought; the details list what came in and out.
- **Available** is the balance at the end of the window, or today.
- **Typing an amount** moves the difference from To distribute, or back to it when it is lower. A higher amount is never refused, also when it leaves the category negative. A lower one takes out at most what is available. Less than the category started with is fine.
- **The arrows** step to earlier windows, which are view-only. There is no later one than today's. To distribute and card debt are always today's.
- **Levels are today's,** also in earlier windows. An envelope shows balances from its `used_from`; a window before that shows Spent alone, and one that holds it starts there.

## Core

**Schema** (one migration of the ledger, the next free number, and one in `users-migrations.ts` for the columns on `report_settings`, which belong to a person). Every table gets debug-bundle rules, a place in the JSON download, and `VERSIONED` where it has a `version`.

| Table | Columns |
|---|---|
| `budget` | one row, written by gmoney itself: `style` (`envelopes`; others come with Plan), `start_date`, `started_at`, `budgeting_on`, `version` |
| `accounts` (added) | `budget_joined_at`, `budget_joined_date`: when a card joined the running budget; empty is since its start |
| `category_budgets` | `category_id` (primary key), `split`, `used_from`, `used_on`, `level_since`, `goal_kind` (`every`, `by_date` or empty), `goal_amount`, `goal_n`, `goal_unit` (`day`, `week`, `month`, `payday`), `goal_month`, `goal_after` (`hide`, `again`), `goal_since`, `goal_done_on`, `auto`, `auto_next_on`, `auto_payday`, `auto_owed`, `auto_move_id`, `version`, `created_at`, `updated_at` |
| `envelope_moves` | `id`, `date`, `amount` (above 0), `from_category_id`, `from_account_id`, `to_category_id`, `to_account_id`, `kind` (`distribute`, `move`, `auto`, `adjust`), `created_at` |

`split` marks a group. A category without a row in `category_budgets` isn't one, isn't in use and has no goal. There is no table of envelopes and nothing that says which categories an envelope holds: the tree says it. Show by, which rows are open and which notices were answered with OK are columns on `report_settings`, in the users database.

A move has two ends in one row, so it can't be unbalanced. An end is a category, a card (by its account), or To distribute (both empty). A category end counts in whatever envelope that category is in now. It never names the bank account the money sits in.
An end that is a card no longer on budget reads as To distribute. `deleteAccount` clears that end, and deletes a move left with none.

**Commands,** each one undoable action:

- `stopBudget`: every envelope gives what it has to To distribute and stops being in use, and automatic filling is turned off. Cards keep what they have and their debt, and groups, goals and the start stay, so it is one envelope again and its number is right. A category put in use again starts over.
- `setEnvelopeLevel { categoryId, split, version }`, `setGoal { categoryId, goal, auto, version }`.
- `moveMoney { from, to, amount, date, lastMoveId }`: an envelope or a card can't give more than it has available, and a card can't get more than it can use. To distribute can: it goes below zero. A move is dated the day it is made, never in the past.
- `setAllocated { to, windowFrom, allocated, date, lastMoveId }`: what typing in the list does. It writes one `move` for the difference. The same limits apply.
- `distribute { amounts, date, lastMoveId }`: one move per amount, from To distribute.
- `settleRows { transactionIds, categoryId or newCategory, amount, lastMoveId }`: the choices under "Above the envelopes". It checks each row's version like any recategorizing.

All ways of moving money answer 409 when `lastMoveId` isn't the newest move, so a double click or two people can't move the same money twice.

**One rule when envelopes change.** Making a group, going back to one envelope, moving, merging, deleting or hiding a category, deleting an account, switching it on or off budget, changing its type between cash and card, and Stop budgeting can all change which rows and moves an envelope counts. After each of them,
**everything has what it had before**: every envelope's available, every card's available and debt, and To distribute. The exceptions are only these:

| Change | What is different after |
|---|---|
| Back to one envelope; an envelope moves into another; two are merged | the one that remains has the sum, a negative one included. If only one was in use, the result is |
| An envelope becomes a group | its money and its goal stay on its "other" line until the person moves them. The categories under it aren't in use and owe nothing for what was spent before |
| Stop budgeting | what every envelope had is in To distribute, and a negative one is gone, since To distribute had paid. What a card was over by is gone too. Card debt stays, also when a category is put in use again later |
| Deleted or hidden | what it had is in To distribute. `deleteCategory` already refuses one that is still used by rows unless they get a target, which makes it a merge |
| A card leaves (deleted, tracking only, or no longer a card) | what it had is in To distribute, and so its debt is gone from the total. One that appears starts with nothing available (see "A card that joins later") |

- A category that is only for reporting has no money, so moving or merging it elsewhere brings none.
- **How:** the command works everything out before, makes the change, works it out again and writes `adjust` moves against To distribute, for cards as well as categories, in its own action. A changed envelope is worked out anew day by day, so what had become debt can differ; the card's `adjust` puts it back.
  A day with an `adjust` is walked in two parts, by when things were recorded: what came before it, then the `adjust`, then the rest. So a purchase later that day comes out of what the screen shows.
- An envelope that remains counts from the first of the current month, with the day before the change as its `used_on`, so that card purchases go on becoming debt. The moves of a merged or deleted category point to the target or to To distribute (`CATEGORY_REFS`).
- An envelope that comes to hold others clears their group marks, goals and `auto`, at any depth, so nothing hidden comes back later; the screen says so before.
- Hiding turns `auto` off. A hidden category is listed again while its balance isn't zero, such as after a late refund.
- So deleting a card doesn't hand its groceries back to Groceries, and deleting a bank account lowers To distribute by its balance.

Applying a category scheme and importing categories go through the same commands. Undo doesn't: it reverses the recorded changes, `adjust` moves included, and works nothing out. No transaction is recategorized. Recategorizing a transaction does change the envelopes, and that is the point of it.

**Reads** (`budget.ts`, plain functions, no writes): `budgetView(db, { today, from, to })` gives To distribute (on the way, filled automatically), the total card debt, whether anything is in use, the tree with had, put in, allocated, spent, on card debt and available for
each envelope, sums for the groups above and Spent for what is below, the rows above the envelopes, and each card with balance, available and debt; `envelopeDetail` adds months, entries and how much was spent on cards; `suggestSplit(db, { today, until })`. Everything the screens, Today and assistants show
comes from these. A household with 20,000 rows since the start answers in about 160 ms; the test allows about three times that, so a busy machine doesn't fail it.

**Server.** `GET /api/budget`, `GET /api/budget/categories/:id`, `GET /api/budget/cards/:accountId`, `GET /api/budget/suggestion`. Commands go through `/api/commands` and need the right to edit.

## Screens

`apps/web/src/budget/`, with Budget in the sidebar between Transactions and Reports.

- **Not budgeting** (`BudgetOne`), until money is allocated (`budgeting_on` is empty): Available, Card debt, a link to In and out, and **Start budgeting**. No list, since In and out has it. Start budgeting opens the page below; nothing is saved until money is allocated.
- **First time** (`BudgetStart`): the list, with every top-level category, its usual month under its name and empty amounts. The board shows Food after "By subcategory" was chosen, on the first day, so nothing counts yet; the usual months come from the history.
- **The top:** To distribute and Card debt, with Move money and Distribute. Distribute is the main action while money came in since the last one. Below zero, To distribute is red with "You're over-allocated" under it (`BudgetOverAllocated`), there as amounts are typed, with no other warning.
- **The list** (`BudgetEnvelopes`, `BudgetDeep`): the category tree in its own order, then the cards. Three kinds of row:
  - **an envelope,** or a category that can become one, has a bar, a field for Allocated, Spent and Available;
  - **a group** has the sums, in plain text;
  - **a category below an envelope** has Spent alone, indented a step for each level, with "Dining out, other" for a parent's own rows.

  Rows open and close with an arrow, kept for each person; what is under an envelope is closed to begin with. A goal's bar is how much is saved; a card's is how much of its balance is available.
  Add makes a category or, from the details, a goal. Order and names are changed as on the Categories page.
- **Cards** (`BudgetManyCards`, `BudgetCards`): Allocated, Balance, Available, with the debt in small text under the name. More than five fold into one line with their totals, closed to begin with (*Proposal*); those with debt or a negative come first.
- **Typing an amount** saves on Enter or when leaving the field, To distribute follows, and Undo takes it back. Taking out more than is available says so at the field and saves nothing.
- **Show by** (`BudgetShowBy`, `BudgetMonth`): the menu on the period's name, and an earlier month.
- **Details,** docked as in Transactions: Move money, had, put in, allocated and spent with "On cards" under it, the goal, the usual month and the latest rows. A category with others under it has **One envelope** or **By subcategory**. "On cards" is there
  so that nobody thinks a card purchase lowers what was planned: it counts in Spent like any other.
- **Negative** (`BudgetOver`), only while budgeting: a red banner across the top of Budget and of Today, "Dining out −$300" with Cover, with a line for each when there are several. It can't be dismissed and goes when it is covered. **Cover** opens in the details: From, and an amount filled in with all that is missing,
  with what a smaller one leaves.
- **Went over on a card** (`BudgetOverCard`): the note under Available, and once, at the top of Budget and Today, "Dining out went $102 over, on Summit Rewards Visa debt" with Cover and OK (*Proposal*). OK hides it for that person until the category goes over again. Cover, on that day or later, moves money from another category to the card,
  filled in with the everyday envelope that has the most available; one with a goal or a bill isn't suggested but can be picked. The note under Available stays.
- **Above the envelopes** (`BudgetOther`, `BudgetOtherNew`).
- **Distribute** (`BudgetMoneyIn`): no dialog. The first press fills the suggested amounts into the list, with "+$150" and the reason under each name, and To distribute shows what came in, what was there and what stays. The button then says
  "Distribute $2,770" and saves them all as one action; Clear puts the list back. Until then nothing is saved, typed amounts included.
- **Goals, levels and settings** (`BudgetEdit`). Settings has Stop budgeting, and Style once there is a second one.
- **Today** (`BudgetToday`): the banner and the notice, and an "Available to spend" card with the total available in everyday envelopes and a row for each. Each person places the card like a report tile (`report_settings`): it is first to begin with, and **Pin to Today** on Budget puts a removed one back.
- **Phone:** the same parts in one column: To distribute, the list with name, bar and available, details as a full screen, Distribute with its button in a bar at the bottom. A board comes with the screen's step.
- Loading and errors as in Reports. View-only people see everything without the buttons. Undo after every change.

## Speaking up when ahead (its own step)

Going over is always shown. "Ahead" never assumes an even pace: it compares the person with their own past months by the same day. All of these: an everyday envelope, 3 full months of history, more spent by this day than in every one of
the last 6 months, and heading more than 5% over its goal or usual month (spent so far plus what usually still follows). Bills early in the month never set it off.

- **The months** compared are those of the last 6 after the month of the envelope's first spending, which may be a part one; at least 3 of them. On a month's last day, and for a shorter month, the whole month counts as "by this day".
- **Heading for** is this month's spending so far plus the median of what was spent after this day in those months, less the bills that already came. A payee with at most two purchases in the envelope in every compared month is a bill: when it has been paid k times this month,
  its k earliest purchases of each compared month don't count as still to follow. So a bill that arrives early isn't expected twice. Payees bought from more often, rows without a payee and refunds are left as they are. The usual month here is their median, so it differs from the one the list shows only while there are under 6.
- **The goal** stands in for the usual month when it is an amount every so many days, weeks or months, taken as a month's worth (30.4 days). A goal by a date or every paycheck says nothing about a month.
- **Only now, and only for an envelope that was given money.** It is always about this calendar month, whatever Show by is, and not shown on an earlier period.
- **How it shows** (Designed-by: Claude Opus 5.6): "Ahead of usual" in amber under Available, on the Budget row and on its row in Today's Available to spend; in the details, "Heading for $760, usually $665" (or "goal $650"). No banner, no OK, nothing to dismiss.
  An envelope shows one note: a negative Available or a card overage in the period wins. Assistants get the same figures.

## Other styles (not in this spec)

- **Plan** comes next and gets its own spec: income is a line beside the expenses, both planned before the money arrives and compared with what happened. It needs a period, never moves money and writes nothing to the ledger.
- **Vibe** (the usual, with a few guardrails), and goals without envelopes, are smaller.
- **None** is just the reports. Nobody is pushed into a budget. Switching style keeps the amounts.

## Tests

1. Both examples above, row by row, and the three other ways on.
2. Random runs of purchases, refunds, payments, moves and income in envelopes in use and not, on two cards and a bank account, with transfers between the cards: To distribute is what the rule says, worked out apart from the code; a transfer between cards never changes it, except for what step 6 gives back because a card was in credit; a card purchase dated after the envelope's `used_on` never lowers it;
   every card purchase is either set aside or debt, to the cent, with the same exception; covering a negative one from To distribute leaves it alone; the same rows in any arrival order give the same answer. Bank and card purchases in one envelope on one day, money put in the same day, and refunds of a purchase that was all, partly or not at all debt, before and after the debt was covered.
   A first amount above and below what was already spent that month, on a card and from a bank account, on the day of the purchase and the day after: the same result.
   Cards: a refund after the purchase was paid, then another purchase; a refund on a card with old debt and nothing set aside; paying ahead, then buying; paying off the balance from before the start while nobody budgets, then a purchase and a first amount, and a first amount on the day of that payment; a purchase and its refund on one day; a refund of a paid purchase in a category whose old debt was paid long ago, with and without newer debt from another category on that card; a refund and a payment on one day; a card paid too much, then purchases: it stays red until it is covered or the purchases use up its credit. None leaves money set aside for a card that owes less, or a false red.
3. A payment whose two sides arrive days apart, in both orders: To distribute never moves when the card's envelope covers the payment. After 14 days, and for
   an `expected` row, it does.
4. A purchase dated before a payment and imported after it corrects the shortfall.
5. Levels, four deep: every row lands on exactly one line; groups add up to what is under them. Every line of the table under "One rule when envelopes change", each with both sides in use, one, and none, one side negative, one with card debt, and a group or goal deeper down: every
   envelope, card, debt and To distribute have what the table says, checked against their values before and not only by the equation, and one Undo restores everything. An envelope put in use after months of spending. A late refund to a hidden category. A group made mid-month, then money moved from "other" to a subcategory: earlier spending isn't charged twice. Stop budgeting with card debt, and starting again in a later month: debt and To distribute stay.
   A late row, and a pending row that posts with another date, across a change of level, and a purchase later on the day of one. Two people putting money in a new envelope and the first one undoing; a part with old moves merged into an envelope not in use, then its first money undone at once. Money put in and a new group on the same day. A goal to hide on "other". The three choices for rows above the envelopes, with only some rows checked, a split part among them, and one Undo.
6. Splits, a split that no longer adds up, uncategorized rows, subcategories in another envelope, pending rows that post with another amount.
7. A card switched to tracking only and back, closed, or deleted, with purchases paid off and with money in its envelope: the other envelopes keep what they had. The same for a bank account.
   Deleting the card, and separately the bank account, the day after a linked payment: right that day and after 14 days.
   A card added after the start with a balance: To distribute doesn't change. A payment on its way when the budget starts, in both orders.
8. Two people distributing at once; more than there is, then money coming in; stopping and using a category again on the same day. Nobody budgeting for months, with card purchases and payments, then a first amount.
9. Suggestions: no history, no known payday, too little money, a year between paychecks.
   Filling automatically: twice on one day, after days off, two runs at once, half the money, nothing to distribute, an undone fill, a paycheck that posts a day later or is imported again, a goal reached, stopping and switching it on again, a redo without the money.
   A bill paid a month late, a goal emptied by moving money out, a spent goal handled once: two daily runs after it moved on, the second year's bill, and a small early purchase that empties it. A new employer.
10. Show by: every choice adds up to had + put in + changed − spent + on card debt − refunded to the card = available, on the days around a month's end, the start and a change of level; typing an amount up and down in each, for categories in use and not.
11. Export, backup, restore and the debug bundle hold the new tables, and the bundle no names or amounts in the clear.
