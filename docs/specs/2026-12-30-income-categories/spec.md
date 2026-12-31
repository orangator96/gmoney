# Income categories

Designed-by: Claude Opus 5.6. Steps: [tasks.md](tasks.md).

## Goal

People can make their own income categories, such as Salary or Interest. What is filed there counts as money in everywhere, by
category, and still goes to To distribute for people who budget. Households that make none see no change.

## The rule

**A category is income when it is Ready to Assign (found by `role`) or anywhere under it.** Nothing is stored. Today a category can't be put
inside Ready to Assign, so lifting that one refusal is what turns the feature on.

| Choice | Why |
|---|---|
| Income is a place in the tree, not a flag | Create, move, merge, delete, undo, export and the pickers already work on places. A flag needs a command, a control, and rules for a child that disagrees with its parent. |
| Under Ready to Assign, not under the "Income" group some templates have | That group is found only by its name, and people may already have categories in it. Counting those as income would change their past figures without being asked. |
| Ready to Assign stays the default and keeps its role | Starting balances, YNAB's "Inflow: Ready to Assign" and unsorted deposits need one fixed place. It can be renamed, for example to "Money in". |

The path reads "Income › Ready to Assign › Salary" in templates that have the group.

## How it behaves

- **In or out follows the category, not the sign.** A negative row in Salary (pay taken back) lowers money in. A refund filed in Groceries still lowers Groceries.
- **Approval** works as now: a row not yet approved counts as uncategorized.
- **Budget:** an income category is never an envelope, a group or part of one. It has no goal, level or line on Budget, and can't be given money.
- **Moving a category into income** is allowed, also with spending, rules, money or a goal:
  - Its transactions, splits and rules stay on it. Its past rows move to the money in side of every report, and spending there lowers money in.
  - An envelope's positive balance goes back to To distribute. A negative one was already taken out, so To distribute stays. Its goal and level are removed. Other envelopes and all cards keep what they have.
  - `keepingEnvelopes` and `tidy` do this once `envelopeOf` and `atLevel` know income.
- **Moving one out** makes it an ordinary category, not in use. To distribute stays the same; under an envelope in use, that envelope keeps what it had.
- **The web app asks first** when a move crosses that line and the category or anything under it has transactions or splits. Every move can be undone.
- **Deleting and merging** work as for any category. Merging Salary into Ready to Assign keeps it money in; merging it into Groceries makes it a refund there, as today.
- **Hiding** an income category is allowed. Its rows still count as money in, and guesses skip it. Ready to Assign, and any group holding it, still can't be hidden or deleted.
- **Undo** reverses the recorded changes, `adjust` moves included, as for other category changes.

### Reports

- Money in rolls up as money out does, stopping at Ready to Assign: its line is the total, and its own rows are "Ready to Assign, other".
- **In and out, whole report:** when an income category has money in the range, the table lists each under Money in, then "Ready to Assign, other", then "Uncategorized", so the lines add up. They have no bars, since the scale is money out's.
  A phone, which leaves the Money in row out, shows it and these lines in this case. Otherwise the table is as now.
- **A report about one income category** looks at money in, as one about Ready to Assign does. Back from Ready to Assign goes to All categories.
- **Money flow** keeps who paid on its left. The ring and Spending of the whole report stay money out. What changed stays spending only.

### Guesses for money coming in

For a row the inflow rule covers (money into an on-budget checking, savings or cash account), after the person's rules:

1. **The payee's past income:** its reviewed inflows to such accounts, filed in any income category. Same rules as `merchantHistory`: 2 of the last 3 to move, near amounts, stores that sell everything left out. Used only when it gives a visible category other than Ready to Assign. Source `history`.
2. **The file's own category,** when mapped to a visible income category other than Ready to Assign. Source `imported`.
3. **Ready to Assign,** source `inflow`, as now.

Inflows filed in spending categories don't count here and don't change this guess. A payee with a past in Ready to Assign moves to Salary after two paychecks filed there; a new payee after one.

## Affected files

**`packages/core`** (Opus review)
- `categories.ts`: `CategoryNode.income: boolean` (**interface**), set in `listCategories`. New `INCOME_IDS` (SQL: a recursive select from the role) and `incomeIds(db): Set<string>`; export `incomeIds` from `index.ts`. `checkParent` drops the refusal.
  `applyCategoryScheme` in `add` mode skips an entry whose parent is income (someone may have renamed Ready to Assign to a template's group name).
- `report.ts`: `sideOf` uses `incomeIds`; the roll-up as above. `ReportLine.parentId` and `own` now also occur on the in side (**interface**). `txquery.ts`: `moneyIn` uses `INCOME_IDS`. Change both together.
- `budget.ts`: `envelopeOf`, `atLevel`, `lines`. `budget-commands.ts`: `setGoal`, `setEnvelopeLevel`, `split` and `tidy` test `income` instead of the role.
- `categorize.ts`: `incomeHistory` and the order above. Its history query is a sibling of `trainingFilter` in `training.ts`; `trainingFilter` itself doesn't change. In `CategorizeMemo.history` its keys get a prefix, so clearing the memo empties both.
- `compare-guesses.ts`: the same functions, so the comparison names the way that was used.
- `import-categories.ts`: `reguessImported` also takes rows with source `inflow`, so a new mapping reaches waiting deposits.
- `retail-settle.ts`: `learn` skips every income category.
- Not changed: `starting-balance.ts`, `category-schemes.ts`, `readyToAssignId`, paydays, `summary.ts` and `report-changes.ts` (they read `walkRows`).

**`packages/fileimport`**: `ynab-service.ts`: matching by name alone skips income categories, so a spending category "Interest" isn't taken for income. The same group and name still match.

**`packages/mcp`** (Opus review)
- `project.ts`: `list_categories` adds `isIncome` (**interface**); `isReadyToAssign` stays.
- `tools.ts`: `in_and_out`'s no-tile test uses `income`; the descriptions of `spending_summary` and `in_and_out` say money in is Ready to Assign and the categories under it.
- `help.ts`: the categories and reports topics.

**`packages/eval`**: no change. Its sample household has no income categories.

**`apps/web`**, after the core is merged
- `api.ts`: `Category.income`.
- `Categories.tsx`: New inside, Indent and drop work on Ready to Assign; its tag reads "Money in"; the question before a move.
- `categoryPaths.ts`: Ready to Assign can be a parent, also the default one for a row filed in it.
- `budget/AboveRows.tsx`, `budget/Details.tsx`, `budget/dialogs.tsx`: leave out all income categories.
- `reports/InAndOut.tsx`, `MoneyFlow.tsx`, `Tiles.tsx`: `side` from `income`. A pinned tile of an income category shows money in; today every drawing but Spending and Money flow shows money out, so $0.
- `reports/ReportTable.tsx`: the lines under Money in. `reports/common.tsx`: the way back.
- `transactions/AddRow.tsx`: no change (see Out of scope).

**No new screen, so no mockup.** The question uses the existing `Dialog`: "Count Side work as money in?" with "Its past transactions move too." and **Move** / **Cancel**; the other way, "Stop counting Side work as money in?".

## Schema and API changes

No migration, table, column, route or command. `createCategory` and `moveCategory` accept Ready to Assign, or a category under it, as `parentId`. `GET /api/categories` and the state answer carry `income`. Export, backup and the debug bundle already hold `parent_id` and `role`.

## Edge cases

| Case | What happens |
|---|---|
| Existing deposits in Ready to Assign | Same category, same side, same totals |
| A category already under Ready to Assign | Only possible if someone renamed Ready to Assign to a template group's name and then added that template. It starts counting as income. |
| Salary beside Ready to Assign, in the "Income" group | An ordinary category, as now. Moving it under Ready to Assign makes it income. |
| An income row on a card | As Ready to Assign on a card: money in for reports, a refund on the card's envelope |
| A split paycheck: Salary, and a negative Insurance part | Each part goes by its own category |
| Undoing a move out after money was put in the category | The category is income again, so that money counts in To distribute; `tidy` removes the leftover setting at the next category change |
| Two tabs move the same category | 409 on the stale version, as now |
| Going back to an older gmoney | The file opens, but the older version counts these categories as spending and envelopes |

## Acceptance criteria

1. With no category under Ready to Assign, the existing report, budget, guess and txfilters tests pass unchanged. Only a test of the refusal itself may change.
2. Salary under Ready to Assign, $2,000 in and $100 back: money in is $1,900 in `moneyReport`, `summarize` and the `counted: "in"` list, for the whole report and for Salary alone; Ready to Assign's line is its own rows plus the categories under it. (`report.test.ts`; every number against its list)
3. The same rows change To distribute by $1,900, Budget has no line for Salary, and `moveMoney`, `setGoal` and `setEnvelopeLevel` on it are refused. (`budget.test.ts`)
4. An envelope with $40 left and a goal, moved into income: To distribute rises by $40, the goal is gone, every other envelope and card is the same. One at -$30: To distribute stays. Undo restores all of it, redo repeats it. (`budget-rules.test.ts`)
5. Moving a part of an envelope into income, and Salary out to the top level and under an envelope in use, leaves To distribute, all other envelopes and cards the same. The random runs include such moves. (`budget-rules.test.ts`)
6. A move writes no event on a transaction, split or rule. (`categories.test.ts`)
7. Create, rename, hide, delete with a merge, and undo work under Ready to Assign; Ready to Assign and its group still can't be hidden or deleted; template `add` puts nothing under it. (`categories.test.ts`, `category-schemes.test.ts`)
8. Guesses follow the three steps, never approve, and give Ready to Assign when Salary is hidden. The comparison names the same way. (`payee-default.test.ts`, `import-categories.test.ts`, `compare-guesses.test.ts`)
9. `list_categories` marks income, and `in_and_out` lists it under money in. (`packages/mcp/test/totals.test.ts`)
10. A YNAB spending category "Interest" isn't paired with the income category "Interest". (fileimport's YNAB test)
11. Web: make Salary with New inside and from a picker; a move across the line with transactions asks, one without doesn't; the table's money in lines add up; a pinned Salary tile isn't $0. (`categoryPaths.test.ts`, `screens.test.tsx`)
12. Manual, desktop and phone width with sample data: Settings → Categories, In and out, Budget.
13. `pnpm eval --every 1`, `2`, `3` and `5` have zero errors.

## Needs care in review

- `sideOf` and `moneyIn` agree, on splits and unapproved rows too.
- `keepingEnvelopes` when an envelope stops being one: cards, and undo and redo.
- Guess order: with no income categories, every guess and its source is as before.
- The money in lines add up, uncategorized included.

## Out of scope

- A ring, stacked bars or Money flow column of income by category, and comparing income between periods. These are new drawings and need a mockup.
- Income categories in the starter templates, and renaming Ready to Assign.
- The add row's category for typed-in money: it stays Ready to Assign until picked.
- Planned income (the Plan style), and assistants creating categories.

This replaces the sentence in [the envelopes spec](../2026-12-24-envelopes/spec.md) that says a category made for income is an ordinary envelope: that now holds only outside Ready to Assign. No **Decided against** table lists any of this.
