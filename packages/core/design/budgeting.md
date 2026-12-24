# core: budgeting

The ledger side of envelopes is built; goals, the screens and the other styles are not. **The spec was revised after it was built:** going over, card debt, categories not in use, "other" and what a change of level does are different there. This page describes the code as it is until step 1b of `docs/specs/2026-12-24-envelopes/tasks.md` is merged; for new work the spec holds. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

### Envelopes

Specified in `docs/specs/2026-12-24-envelopes/`. An older architecture review, `docs/budget-engine-review.md`, was input to it; where they differ, the spec holds.

- **One ledger, two views.** Accounts say where money is and envelopes say what it's for; both are sums over the same rows. Cash always equals To distribute plus what's available in the envelopes.
- **No period in the ledger.** Envelope balances run on and never reset. The period picked on the budget screen (a week to a year, or the last 30 days) is only a window for looking. Plan is the one style that needs one.
- **Envelopes are the category tree.** In each branch the person picks the level that is an envelope. Everything below is grouped into it, at any depth, and levels above only add up. Rows filed above the envelopes have an "other" envelope. To begin with, every top-level category is one.
- **Overspending** stops the envelope at zero and lowers To distribute, which may go negative. The envelope keeps saying how much it is over until money is moved in or the next money is distributed.
- **Credit cards:** each card's payment is an envelope that spending on the card fills and payments empty. Debt is what is owed on the card less that envelope, calculated and never stored. There is no setting for how someone pays.
- **Code:** `budget.ts` reads everything once and works it out; `budget-commands.ts` holds the commands and
  `keepingEnvelopes`; `budget-undo.ts` what an undo refuses. Three tables: `budget` (one row), `category_budgets` (a
  category's level, day it was put in use, later its goal) and `envelope_moves` (both ends in one row, so a move can't be
  unbalanced). No balance is stored.
- **To distribute is a remainder:** cash less what every envelope and card payment envelope has. So the equation can't
  break, and tests of it say nothing about the parts; test the parts against numbers.
- **Goals** are a setting on a category: an amount every so often or by a date. One can be filled automatically, which never takes To distribute below zero.
- **Styles:** Envelopes first, filled fully or lightly; then Plan, which budgets income before it arrives and compares; Vibe and None are smaller. No style is forced.

- **Savings buckets:** goals that divide one savings account, for people who don't use envelopes. Not used together with envelopes.
- **A first budget from history:** suggested amounts from past spending.
- **Reports** show overspent and underfunded categories plainly.

## Rules and traps

- A row counts only if it is dated on or after the start day **and** was added after the start (`created_at`). Moves count
  from `started_at` on; older ones are kept and ignored.
- A card payment seen on one side, or only suggested as a pair, is held for 14 days: it changes neither To distribute nor a
  payment envelope. `expected` is never held, which is why deleting an account leaves the other side `expected`.
- Money in the envelopes is `walkRows`' `counted` parts. A card's payment envelope reads the card's rows itself, transfers
  included, day by day.
- Every change that can move what an envelope counts goes through `keepingEnvelopes`, which writes `adjust` moves in the
  same action. Undo reverses them and works nothing out.
- The moves a level change writes carry the moment of the split (`level_since`) as their `created_at`: a window from that
  day reads them as what each envelope started with.
- A card's `had` in a later window is what was left, not what was over, and transfers between cards are in none of its
  figures, so a card's line doesn't add up the way an envelope's does. Decide that before the cards screen.
- Money put into an envelope that is over is limited by what To distribute has, though covering the shortfall takes
  none of it (the spec's limit).
- Commands that have no date of their own date their `adjust` moves by the server's day (UTC).
- A card that joins a running budget stores `accounts.budget_joined_at` / `_date` (`cardJoin`), and everything older
  is ignored rather than cancelled: rows in `loadBudget`'s test (so `spends` and `cardRows` agree), moves in `endKey`
  (pass it the move's `created_at`). A card pair newer than the later join is a card transfer. Don't write an `adjust`
  to empty a card: a transfer added afterwards takes the money first, at any date, and leaves a false "over".
- The join day is stored as the day before the server's, `moveDay`'s tolerance. A late row dated that day may count;
  its envelope and the card change together, so nothing goes out of step.
- Known gap, not intended (BACKLOG.md): a row moved to a card that joined later stops counting, so its envelope gets that
  money back. To distribute stays right.
- Redoing a join or undoing a card's leaving can give out money twice. It isn't refused: To distribute goes below zero,
  which is how the budget says so.
- A card's `adjust` moves restore what a change shouldn't have moved, so `walkCards` applies them after everything
  else that day, card-to-card transfers included, and they are dated no earlier than the card's last counted day (rows
  can be dated ahead of the server). Applied any earlier, a take-out finds nothing and counts as overspending.
- Undoing a split of an envelope that isn't in use leaves the parts' rows and moves behind, not counted. Redoing it is
  refused if their money has since left To distribute (any undo or redo that turns a split on or off checks this).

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
