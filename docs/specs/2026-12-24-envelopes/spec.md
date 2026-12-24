# Envelope budgeting

Designed-by: Claude Opus 5.6. **The boards were approved on 12/24/2026.** Nothing is built before the stabilization round ends.

**The owner decided:**

- **The model:** no months in the ledger; accounts and envelopes are two views of one ledger; envelopes come before Plan, and using only a few of them is fine.
- **Envelopes are the category tree,** not a list of their own. The person picks the level in each branch that is an envelope. Everything below it, however deep, is grouped into it; levels above only add up.
  What is filed above the envelopes gets an "other" envelope.
- **Money** moves between envelopes. Overspending lowers To distribute, below zero if need be, and the envelope shows how much it is over.
- **Cards:** a card's payment is an envelope that card spending fills, overpaying overspends it, and what a payment doesn't use stays in it; leaving some on the card brings To distribute back up; interest is an ordinary purchase.
- **Goals** are set on a category: an amount every so often or by a date, and one with a date is hidden or saves again once it is spent. Any category can be filled automatically every so many days.
- **The screen:** the list opens on a period the person picks, amounts are typed in the list without a dialog, the word is Available, and nobody is asked when their next money comes. "Ahead" never assumes an even pace.

**Everything else here is a proposal,** including every formula, limit and number of days. *Proposal* in the text marks the ones that people would notice most.

Boards: `docs/mockups/BudgetStart`, `BudgetEnvelopes`, `BudgetShowBy`, `BudgetDeep`, `BudgetOver`, `BudgetMoneyIn`, `BudgetMonth`, `BudgetCards`, `BudgetEdit` and `BudgetToday`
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

- **Each branch of the category tree has one envelope level.** A category is *split* or not. Not split, it is one envelope with everything under it, at any depth. Split, it is a group: each category
  directly under it is an envelope, or split in turn. So a row's envelope is found by walking down its category's path to the first category that isn't split.
- **"Other".** Rows filed on a split category itself belong to its own envelope, "Home, other", named as in the reports. It is listed when it has rows, money or a goal. So every category id is at most one envelope,
  and no categorized row is without one.
- **At the start nothing is split:** every top-level category is one envelope. A new category follows its parent, or is an envelope at the top level or under a split parent.
- **Ready to Assign** (`role`) is never an envelope: what is filed there is money in To distribute. Its parent is listed only when it holds something else. A category that a person made for income is an envelope like any other, and
  money filed there raises it, as a refund does; the reports count it the same way.
- **In use.** `used_from` on the category says since when its envelope counts. Empty means not in use: its spending comes straight out of To distribute, it shows no "over", and Available is empty. The first money put in, or the first goal, sets it to
  the first of this month (*Proposal*), or to the day the budget started when that is later. Rows dated before it are paid by To distribute, also when they arrive late, so old spending never uses up new money. Clearing a goal or emptying the envelope doesn't end it;
  starting the budget again does. When it is set, moves that already point into the envelope are evened out by an `adjust` in the same action, so it starts with nothing but its spending since then. An undo that would clear it is refused while a counting move made after it was set, by another action, points into the envelope, or while the envelope has a goal that another action set.
- **Uncategorized spending** comes out of To distribute.
- **To distribute** is an envelope with no row of its own: it is what the others leave.
- **Each card has a payment envelope,** also without a row. A card is an on-budget account of type `credit` or `loan`. Every other on-budget account is **cash**.
- **A goal** is a setting on an envelope, not another kind of thing. An emergency fund is a category that rarely has spending.
- **Available** is a running balance: everything put in less everything spent, since the budget was started. Nothing resets, so nothing rolls over.

Always: **cash = To distribute + what's available in every envelope + what's available in every card payment envelope.** Money on the way (below) counts in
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
- **A card that joins later** (switched on budget, back from tracking only, added by hand or by a bank sync, or changed to a card type) joins at
  that moment, stored with its day, and starts empty. A row on it counts only if it was added after that moment and is dated on or after that
  day (stored as the day before the server's, since west of UTC the person is still on it in the evening), for envelopes and the card alike, so editing an old purchase or a late one changes neither. A linked pair of two cards on budget is one
  card transfer once either row was added after the later join (the new card has nothing to hand over); with both rows older, each side stands
  alone, as it did before. A move naming the card's envelope counts for it only if made after the join; an older one stays with To distribute.
  So joining changes no envelope, no other card and not To distribute, and writes no move. It is worked out from the rows, not cancelled by a
  move, because a card transfer can be added before or after the switch and dated either side of it, and no date on a move is right for all.
- **Moving a row** between two on-budget accounts never changes whether it counts: a move corrects which account it is on, and it was still
  spent from its envelope (a replaced card's history moved to the new one). Where the new account's join would change the answer, the row keeps
  the old one (`transactions.budget_counts`), until a card it is on joins again. The start rule still comes first.
- **Redoing a join, or undoing a card leaving,** isn't refused when its envelope's money has been given out again since: To distribute goes
  below zero by that much, which already says more was given out than there is.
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

- For an envelope: `raw = put in − taken out − spent`, over its category and everything grouped into it, rows from its `used_from` on. Available is `raw` or 0, over is `−raw` or 0. The order of rows doesn't matter.
- Money put into an envelope that is over covers that first, so To distribute doesn't change by that part.
- "Over" ends when money is moved in, or at the next Distribute, which writes a `cover` move from To distribute for each one that is still over. Filling automatically writes none.
  That changes no balance, because To distribute had already paid.

### Cards

A payment envelope is filled by spending on its card and emptied by payments. It needs its own arithmetic for one reason: after a payment larger than
the envelope held, the next purchase must fill it for the next bill, not repay the shortfall. So walk the days of its counting rows and moves in order,
with `left` (what is available) and `over` starting at 0. Each day:

1. Add the day's purchases (all rows that raise what is owed) to `left`.
2. Money put in by hand lowers `over` first, then raises `left`.
3. Take out the day's payments, refunds and money moved out. What `left` can't pay goes to `over`.

4. **A transfer from one card to another** (a balance transfer) pays nothing from cash. The payment envelope of the card that is paid hands over what it has left, up to the amount, to the other card's. The rest changes no envelope: it was not covered on one card and is
   now not covered on the other. All cards are walked together, and transfers on one day go by account id, then row id.

Working by whole days makes the order within a day irrelevant, and a purchase that arrives after the payment but is dated before it corrects the shortfall.

- **Owed** is the card account's own balance, held rows left out. The payment envelope never stands for it.
- **Not covered yet** = owed − what the payment envelope has, when above 0. It is the debt: calculated, never stored. Buying doesn't change it, with one
  exception: a purchase dated on or before a payment or refund that took more than the envelope held fills that shortfall instead, and To distribute gets the money back.
- **Paying down:** put money in the payment envelope. Money a payment doesn't use stays there.
- **Leaving some on the card:** money moved from the payment envelope to To distribute. *Proposal:* when To distribute is below zero, that card's envelope still
  holds money and a payment to it is dated in the last 30 days, offer "Leave $102 on the card" with the smaller of the two amounts. gmoney
  never does it alone, and doing nothing is fine.
- **Interest** is a purchase in an Interest category, paid by that category's envelope or by To distribute.
- **A refund** goes back to its category's envelope and out of the payment envelope.
- **A card that already has a balance** starts with an empty payment envelope, so all of it is not covered yet, also when the card is added after the start (see "A card that joins later").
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

## Goals and the suggested split

- **A goal** is optional and sits on an envelope, "other" included. There are two:
  - **Every:** an amount every N days, weeks or months, or every payday. It means "put this much in each time", so it doesn't depend on what's available.
  - **By a date:** X by the end of a month. To put in now = what's missing ÷ paydays left, this one included (months when no payday is known). A missed one raises the later ones, and the details say so once.
- **When a goal with a date is spent,** the person chose: *Hide it* hides the category, and what's available returns to To distribute. *Save again* moves the goal to the same month a year later.
  *Proposal:* it is spent once purchases dated on or after `goal_since` (the day the person set the goal) and after `goal_done_on` come to at least 90% of its amount or, in the goal's month or later, once such a purchase has emptied it. `goal_done_on` is the day it was
  last handled. It stays when the goal moves on a year or that is undone, so the same purchases never count twice and next year's do. Money moved out doesn't count. A month that passes unspent changes nothing: the money stays, nothing more is suggested or filled, and
  the goal reads "Was due Jun 2027". The daily run below does this, as an action of its own.
  "Other" can't be hidden on its own: there, *Hide it* removes the goal and returns what "other" has to To distribute, and leaves the category and the envelopes under it alone. The same holds when a category with such a goal is split.
- **The usual** month is the median of the last 6 full calendar months of the envelope's rows, and a usual day is that ÷ 30.4. An envelope is **everyday** when it has at least 3
  purchases in a usual month. "About 16 days" (available ÷ usual day) shows for everyday envelopes with 3 full months of history.
- **Payday** is estimated from money that came from one payee at similar gaps (the last 3 within 4 days of each other), the earliest payer first. Nobody is asked for it and it isn't stored.
- **"Make it last until"** shows only while distributing: the next payday, or 30 days from today when none is known. The person can change it for that one time, such as someone paid once or twice a year. It never affects a balance.
- **The suggested split** (*Proposal*), whole dollars rounded up to $5, until To distribute runs out:
  1. bills due before that date (the same payee at gaps of 25 to 35 days, 3 times or more), less what the envelope has;
  2. everyday envelopes without a goal, up to their usual pace until then;
  3. goals with an amount every so often; 4. goals by a date.

  The rest stays in To distribute. Goals that are filled automatically are left out. Card debt is listed with what isn't covered yet and no amount. All of it is arithmetic, with no AI, and the person can change every amount.

### Filling automatically

A switch on a goal, off to begin with. The amount and the rhythm are the goal's: every N days, weeks or months from the day it was switched on, or every payday. A goal by a date fills each payday, or on the first of the month when none is known.

- **It is an action of its own,** run by the server once a day, and after a sync or an import has finished. An import itself still writes no budget rows. It writes `auto` moves dated that day and shows in the history as done automatically.
- **Money first.** It goes down the list in its order and stops when To distribute is at zero, so it never makes To distribute negative. The last one can get part of its amount.
- **When there wasn't enough** (*Proposal*), an amount every so often keeps the missing part of its latest fill in `auto_owed` and gets it at the next run that finds money. Older missing parts are dropped, so they never pile up. A goal by a date
  keeps nothing: its later amounts rise.
- **Only while the budget runs:** `style` is `envelopes`, the category isn't hidden, and a goal by a date isn't reached. After stopping and starting again, the next day is worked out from today and nothing is owed.
- **Never twice.** The next day is stored on the category (`auto_next_on`). Several missed days, such as a server that was off, fill once. For paydays the date of the income row that set it off is stored (`auto_payday`), and the next payday must be
  at least half the usual gap later, whoever it is from, so that a new employer doesn't stop it. So a paycheck that posts a day later, is changed or is imported again fills once.
- **Undo** takes the money back, and the same day isn't filled again. `undoAction` reverses everything in an action, so a run writes two in one database transaction: the first moves the dates, `auto_owed` and `goal_done_on` on and isn't offered for undo; the second has
  the money moves, or the hiding or the later month of a spent goal. `auto_move_id` names the move a missing part belongs to; when that move was undone, nothing is owed. Setting a goal where there was none, or after removing one, clears `goal_done_on` and sets `goal_since`; changing the amount, month or rhythm of one does neither, and a change of kind counts as setting a new goal.
- **Undo of the start** is refused while money another action moved since still stands, wherever it went.
- **Redo** of any money move checks the same limits as the command, and is refused when the money is no longer there.
- To distribute says what was filled last: "Giving got $100 automatically on 12/15", or "5 categories got $430 automatically on 12/15".

## What the list shows

**Show by** (*picked in the list*): last 30 days, week, two weeks, twice a month, month, quarter or year. It opens on month. It is only a window for looking, kept for each person, and never changes a balance, a goal or a fill.
Weeks start as in the reports, and two weeks start on the last payday, or on a Monday when none is known.

- **Put in** and **Spent** count the window. Put in is everything moved in less everything moved out, with `cover` and `adjust` moves left out. A card's Put in counts only what was moved there, not what purchases filled.
- **Available** is the balance at the end of the window, or today. So had + put in − spent = available. A `cover` or `adjust` move in the window gets its own line in the details, "Covered by To distribute" or "Categories changed", and belongs in the sum; had and the sum are below zero while it is over.
- **The arrows** step to earlier windows, which are view-only. There is no later one than today's. To distribute is always today's.
- **Levels are today's,** also in earlier windows. An envelope shows balances only from the later of its `used_from` and `level_since`. A window before that day shows Spent alone, as for one not in use. A window that holds it starts there: "Had on 12/23", then Put in and Spent
  from that day, counting rows only. After a split, had is what the envelope got by the split plus what was spent that day: the split's `adjust` is part of had, not a line of its own, and a late row dated before the split lowers had.
  Put in counts only moves made after the split; earlier ones of that day are in had.

## Core

**Schema** (one migration of the ledger, the next free number, and one in `users-migrations.ts` for the columns on `report_settings`, which belong to a person). Every table gets debug-bundle rules, a place in the JSON download, and `VERSIONED` where it has a `version`.

| Table | Columns |
|---|---|
| `budget` | one row: `style` (`envelopes` or `none`), `start_date`, `started_at`, `version` |
| `accounts` (added) | `budget_joined_at`, `budget_joined_date`: when a card joined the running budget; empty is since its start |
| `transactions` (added) | `budget_counts`: empty, or whether a moved row counts (1) or not (0) |
| `category_budgets` | `category_id` (primary key), `split`, `used_from`, `level_since`, `goal_kind` (`every`, `by_date` or empty), `goal_amount`, `goal_n`, `goal_unit` (`day`, `week`, `month`, `payday`), `goal_month`, `goal_after` (`hide`, `again`), `goal_since`, `goal_done_on`, `auto`, `auto_next_on`, `auto_payday`, `auto_owed`, `auto_move_id`, `version`, `created_at`, `updated_at` |
| `envelope_moves` | `id`, `date`, `amount` (above 0), `from_category_id`, `from_account_id`, `to_category_id`, `to_account_id`, `kind` (`distribute`, `move`, `auto`, `cover`, `adjust`), `created_at` |

A category without a row in `category_budgets` isn't split and has no goal. There is no table of envelopes and nothing that says which categories an envelope holds: the tree says it. Show by and which rows are open are columns on `report_settings`, in the users database.

A move has two ends in one row, so it can't be unbalanced. An end is a category, a card (by its account), or To distribute (both empty). A category end counts in whatever envelope that category is in now. It never names the bank account the money sits in.
An end that is a card no longer on budget reads as To distribute. `deleteAccount` clears that end, and deletes a move left with none.

**Commands,** each one undoable action:

- `startBudget { date }`: sent together with the first money put in; there is no setup. *Proposal:* the built-in Ready to Assign category is renamed To distribute here
  unless the person renamed it, so one thing has one name (it is still found by `role`).
- `stopBudget`: style `none`, everything kept. Starting again sets a new `start_date` and `started_at`; older moves (by `created_at`) stop counting, and levels and goals stay, and every `used_from` is cleared, or set to the new start where there is a goal.
- `setEnvelopeLevel { categoryId, split, version }`, `setGoal { categoryId, goal, auto, version }`.
- `moveMoney { from, to, amount, date, lastMoveId }`: refuses more than the source has available, To distribute included, since envelopes only hold money that has arrived.
  A move is dated the day it is made, never in the past, and is refused if it would raise `over` on any day.
- `setPutIn { to, windowFrom, putIn, date, lastMoveId }`: what typing in the list does. It writes one `move` for the difference between the typed amount and what the window has, from To distribute, or back to it when the amount is lower. The same limits apply.
- `distribute { amounts, date, lastMoveId }`: writes the `cover` moves, then one move per amount. Refuses more in total than To distribute has.

All three ways of moving money answer 409 when `lastMoveId` isn't the newest move, so a double click or two people can't move the same money twice.

**One rule when envelopes change.** Changing a level, moving, merging, deleting or hiding a category, deleting an account, switching it on or off budget or changing its type between cash and card can all change which rows and moves an envelope counts. Each of these commands works out,
in its own action, every envelope's `raw` before, makes the change, works it out again, and writes one `adjust` move against To distribute wherever the result isn't what this table says. An envelope not in use is never adjusted and counts as nothing.

| Change | What each envelope must have after |
|---|---|
| Back to one envelope | the sum of those below that were in use, "other" included; one that was over lowers it, and To distribute gets that part back |
| Split | the ones directly under it share what was available by their usual month (*Proposal*; to the cent, the rest of the division to the largest). Without history, or when it was over, "other" keeps it all. Each new one takes the parent's `used_from`, so a purchase that arrives late or posts with another date still comes out of its envelope, and now is its `level_since` (a time, since moves of that day before and after it count differently). Not in use before: nothing |
| A category that is an envelope, or a group of them, moves under a split parent or to the top level | the same as before |
| One moves into an envelope, or is merged into one | the two sums together |
| A part of an envelope moves or is merged elsewhere | both the same as before, so a part brings no money |
| Deleted | its money is in To distribute. `deleteCategory` already refuses one that is still used by rows unless they get a target, which makes it a merge |
| Hidden | nothing: what was available is in To distribute |
| Accounts | the same as before. A payment envelope that goes away gives what it held to To distribute, and one that appears (a card switched on budget, or back) starts empty, as a card added with a balance does (see "A card that joins later") |

- When two come together and one was in use, the result is, from the earlier `used_from`. The moves of a merged or deleted category point to the target or to To distribute (`CATEGORY_REFS`).
- An envelope that comes to hold others clears their `split`, goals and `auto`, at any depth, so nothing hidden comes back with a later split; the screen says so before. On a split the goal stays on "other". Before the budget is started, levels are only stored.
- Hiding turns `auto` off. A hidden category is listed again while its balance isn't zero, such as after a late refund.
- So deleting a card doesn't hand its groceries back to Groceries, and deleting a bank account lowers To distribute by its balance.

Applying a category scheme and importing categories go through the same commands. Undo doesn't: it reverses the recorded changes, `adjust` moves included, and works nothing out. No transaction is recategorized. Recategorizing a transaction does change the envelopes, and that is the point of it.

**Reads** (`budget.ts`, plain functions, no writes): `budgetView(db, { today, from, to })` gives To distribute with its reasons (over, on the way, filled automatically), the tree with had, put in, spent, available and over for
each envelope, sums for the groups above and Spent for what is grouped below, and each card with owed and not covered; `envelopeDetail` adds months, entries and how much was spent on cards; `suggestSplit(db, { today, until })`. Everything the screens, Today and assistants show
comes from these. A household with 20,000 rows since the start answers in about 100 ms; the test allows three times that, so a busy machine doesn't fail it.

**Server.** `GET /api/budget`, `GET /api/budget/categories/:id`, `GET /api/budget/cards/:accountId`, `GET /api/budget/suggestion`. Commands go through `/api/commands` and need the right to edit.

## Screens

`apps/web/src/budget/`, with Budget in the sidebar between Transactions and Reports.

- **First time** (`BudgetStart`): the same list, with every top-level category as one envelope, its usual month under its name and empty amounts. The board shows Food after "By subcategory" was chosen, which works before the start too. Typing one, or Distribute, starts the budget.
- **The list** (`BudgetEnvelopes`, `BudgetDeep`): To distribute with Move money and Distribute. Distribute is the main action while money came in since the last one. Then the category tree in its own order, and the card payments. Three kinds of row:
  - **an envelope** has a bar, a field for Put in, Spent and Available;
  - **a group above** has the sums, in plain text;
  - **a category grouped below** has Spent alone, indented a step for each level, with "Dining out, other" for a parent's own rows.

  Rows open and close with an arrow, kept for each person; what is under an envelope is closed to begin with. A goal's bar is how much is saved; a card's is how much of what's owed is covered.
  Add makes a category or, from the details, a goal. Order and names are changed as on the Categories page.
- **Typing an amount** saves on Enter or when leaving the field, To distribute follows, and Undo takes it back. Too much, or less than was spent, says so at the field and saves nothing.
- **Show by** (`BudgetShowBy`, `BudgetMonth`): the menu on the period's name, and an earlier month.
- **Details,** docked as in Transactions: Move money, had, put in and spent with "On cards" under it, the goal, the usual month and the latest rows. A category with others under it has **One envelope** or **By subcategory**. "On cards" is there
  so that nobody thinks a card purchase lowers what was planned: it counts in Spent like any other.
- **Went over** (`BudgetOver`): "$102 over" in red, never color alone. Move money opens in the details, filled in with the amount and, as the source, the everyday envelope with the most available. One with a goal or a
  bill is never suggested as the source, but can be picked.
- **Distribute** (`BudgetMoneyIn`): no dialog. The first press fills the suggested amounts into the list, with "+$150" and the reason under each name, and To distribute shows what came in, what was there and what stays. The button then says
  "Distribute $2,770" and saves them all as one action; Clear puts the list back. Until then nothing is saved, typed amounts included.
- **Cards** (`BudgetCards`), **goals, levels and settings** (`BudgetEdit`). Settings has Stop budgeting, and Style once there is a second one.
- **Today** (`BudgetToday`): an "Available to spend" card with the total available in everyday envelopes and a row for each. Each person places it like a report tile (`report_settings`). Over the total sits
  one line for the envelope that is furthest over, with Move money and "Fine for now", which quiets it for that person
  for 30 days. That is a new column on `report_settings`, category ids with a date.
- **Phone:** the same parts in one column: To distribute, the list with name, bar and available, details as a full screen, Distribute with its button in a bar at the bottom. A board comes with the screen's step.
- Loading and errors as in Reports. View-only people see everything without the buttons. Undo after every change.

## Speaking up when ahead (its own step)

Over is always shown. "Ahead" never assumes an even pace: it compares the person with their own past months by the same day. All of these: an everyday envelope, 3 full months of history, more spent by this day than in every one of
the last 6 months, and heading more than 5% over its goal or usual month (spent so far plus what usually still follows). Bills early in the month never set it off.

## Other styles (not in this spec)

- **Plan** comes next and gets its own spec: income is a line beside the expenses, both planned before the money arrives and compared with what happened. It needs a period, never moves money and writes nothing to the ledger.
- **Vibe** (the usual, with a few guardrails), and goals without envelopes, are smaller.
- **None** is just the reports. Nobody is pushed into a budget. Switching style keeps the amounts.

## Tests

1. The example above, row by row, and both of its "instead" endings.
2. Random runs of purchases, refunds, payments, moves and income on two cards, with transfers between them: the equation always holds; a transfer between cards never changes To distribute; a card purchase changes To distribute only by what newly went over and doesn't change what isn't covered, unless a payment or refund that day or later had a shortfall;
   the same rows in any arrival order give the same answer.
3. A payment whose two sides arrive days apart, in both orders: To distribute never moves when the payment envelope covers the payment. After 14 days, and for
   an `expected` row, it does.
4. A purchase dated before a payment and imported after it corrects the shortfall.
5. Levels, four deep: every row lands in exactly one envelope or "other"; groups add up to what is under them. Every line of the table under "One rule when envelopes change", each with both sides in use, one, and none, one side over, and a flag or goal deeper down: every
   envelope and To distribute have what the table says, checked against their values before and not only by the equation, and one Undo restores everything. An envelope put in use after months of spending. A late refund to a hidden category.
   A late row, and a pending row that posts with another date, across a split. Two people putting money in a new envelope and the first one undoing; a part with old moves merged into an envelope not in use, then its first money undone at once. Money put in and a split on the same day. A goal to hide on "other".
6. Splits, a split that no longer adds up, uncategorized rows, subcategories in another envelope, pending rows that post with another amount.
7. A card switched to tracking only and back, closed, or deleted, with purchases paid off and with money in its envelope: the other envelopes keep what they had. The same for a bank account.
   Deleting the card, and separately the bank account, the day after a linked payment: right that day and after 14 days.
   A card added after the start with a balance: To distribute doesn't change. A payment on its way when the budget starts, in both orders.
8. Two people distributing at once; more than there is; stopping and starting again on the same day.
9. Suggestions: no history, no known payday, too little money, a year between paychecks.
   Filling automatically: twice on one day, after days off, two runs at once, half the money, nothing to distribute, an undone fill, a paycheck that posts a day later or is imported again, a goal reached, stopping and starting again, a redo without the money.
   A bill paid a month late, a goal emptied by moving money out, a spent goal handled once: two daily runs after it moved on, the second year's bill, and a small early purchase that empties it. A new employer.
10. Show by: every choice adds up to had + put in + covered + changed − spent = available, on the days around a month's end, the start and a change of level; typing an amount up and down in each.
11. Export, backup, restore and the debug bundle hold the new tables, and the bundle no names or amounts in the clear.
