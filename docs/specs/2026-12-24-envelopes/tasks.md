# Tasks

Spec: [spec.md](spec.md). One pull request per step, in this order. Steps 1, 1b and 2 are core changes with an Opus review; the screens are Sonnet's.

- [x] **1. The ledger side** (Opus review), on the spec's first version: migration, levels in the category tree, moves, `budgetView`, cards and money on the way, windows, balances that stay put, bundle rules, JSON download, server routes
- [x] **1b. The ledger side, brought up to the revised spec** (Opus review; bigger than it sounds: money logic, a migration, and `budgetView`'s interface). No screen uses it yet, so nothing has to stay compatible. Tests 1 to 8, 10 and 11
  - `budget.ts`: envelopes are walked day by day, together with the cards. Refunds never make a card negative, and a card never has more than it owes. A card purchase beyond what there is becomes debt; an envelope can be negative; a category not in use pays from To distribute and shows it; To distribute counts negatives as 0; the total card debt; allocated in every line; the rows above the envelopes
  - `budget-commands.ts`: `setAllocated` replaces `setPutIn`, To distribute may go below zero, `distribute` writes no `cover` moves, `settleRows` is new, `stopBudget` as described, `startBudget` goes and the start is written by gmoney
  - `keepingEnvelopes`: the shorter table, cards' debt kept too, a new group's money stays on "other" (no sharing by usual month), Stop budgeting is one of the changes, and a day with an `adjust` is walked in two parts
  - `budget-undo.ts`: what it refuses for the start, for levels and for goals changes with the above
  - a new migration for `used_on` and `budgeting_on`, and for `cover` moves, which are dropped, with bundle rules, JSON download and README's list of its columns
  - then `packages/core/design/budgeting.md`, which describes the first version until this is merged
- [ ] **2. Goals, the suggested split and filling automatically** (Opus review): the usual, everyday, payday, `suggestSplit`, the daily run. Test 9. The fill can be a pull request of its own.
  A draft on the first version, unreviewed and never merged, is on the branch `claude/project-thread-ls2aq8` (`budget-goals.ts`, `budget-fill.ts` and their tests). Start from it after 1b. What to change in it: a goal no longer puts a category in use, negative ones come first in the suggestion, and whatever read "over"
- [x] **3. The Budget screen** (built ahead of step 2, without what needs goals: setting a goal, its bar and line, and "filled automatically"; the built-in Ready to Assign keeps its name. No phone board was drawn: the phone keeps the typed amounts in the list and opens details full screen. Was: To distribute, card debt, the tree with typing amounts, cards, negatives, not budgeting): the columns on `report_settings` (users database), not budgeting, first time, the tree, typing amounts, Show by, details with goals and levels, move money, negatives with their banner, the notice for cards, settings; a phone board first
- [x] **4. Above the envelopes:** the flag and its three choices
- [ ] **5. Distribute**
- [ ] **6. Cards in the list and details,** on the way
- [ ] **7. Today:** the banner, the notice and Available to spend
- [ ] **8. Speaking up when ahead** (core, Opus review, then the two screens)
- [ ] **9. Assistants:** a read tool for the budget in `packages/mcp`, Ask Glen, `help.ts`

With each step: the module's `CLAUDE.md`, `README.md` where people see a change, and `docs/mockups/README.md` when a board is built.
The built-in Ready to Assign category keeps its name until step 3 decides whether to rename it To distribute (*Proposal*); then also `docs/brand/README.md`, which lists it as a kept name.
Then a new spec for Plan.
