# Tasks

Two pull requests, in order (the last two groups go together). Sonnet builds. Both need an Opus review (money, budget, guesses, assistants' tools).

## 1. Core: what counts as income

- [x] Failing tests for criteria 2 to 7
- [x] `categories.ts`: `income` on `CategoryNode`, `INCOME_IDS`, `incomeIds` (exported); drop the refusal in `checkParent`; template `add` skips entries whose parent is income
- [x] `report.ts` and `txquery.ts` together: the side by `income`
- [x] `report.ts`: roll money in up to Ready to Assign, with `own` and `parentId`
- [x] `budget.ts` and `budget-commands.ts`: test `income` instead of the role
- [x] `budget-rules.test.ts`: moves into and out of income in the random runs, undo and redo included
- [x] `retail-settle.ts`: `learn` skips income
- [x] Docs: `packages/core/CLAUDE.md` (the interface; "ask `income`, not the role, unless you mean Ready to Assign itself"), `design/categories.md` (the rule, why, and a flag and the "Income" group under Decided against), `design/reports.md`, `design/budgeting.md`, `docs/DESIGN.md` (the `categories` row), and a pointer here from the envelopes spec's sentence
- [x] Checks: `pnpm typecheck`, `pnpm test:affected`, `COMBINATIONS_SEEDS=200 pnpm test packages/core/test/combinations.test.ts`; before the merge the full suite and `pnpm eval --every 1`, `2`, `3`, `5`

## 2. Guesses, imports and assistants

- [x] Failing tests for criteria 8 to 10
- [x] `training.ts` and `categorize.ts`: the income history query, `incomeHistory`, the three steps, the memo's prefix
- [x] `compare-guesses.ts`: the same functions
- [x] `import-categories.ts`: `reguessImported` takes `inflow` rows
- [x] `ynab-service.ts`: matching by name alone skips income, and creating a YNAB group never uses an income category as the parent (Ready to Assign renamed to a group's name)
- [x] `packages/mcp`: `isIncome`, the no-tile test, the two descriptions
- [x] Docs: `design/categories.md` (guess order), `packages/mcp/CLAUDE.md` (the no-tile note), `packages/fileimport/DESIGN.md` if it describes YNAB name matching
- [x] Checks as in 1, and `gmoney ai eval --feature categorize`

## 3. Web

- [ ] `api.ts`: `Category.income`; add it to the tests' made-up categories
- [ ] `categoryPaths.ts`: Ready to Assign as a parent, with tests
- [ ] `Categories.tsx`: New inside, Indent, drop, Shift+N and the tag; hide and delete stay locked
- [ ] `Categories.tsx`: the question before a move across the line, for every way of moving (menu, keys, drag)
- [ ] `budget/AboveRows.tsx`, `Details.tsx`, `dialogs.tsx`: leave out income
- [ ] `InAndOut.tsx`, `MoneyFlow.tsx`, `Tiles.tsx`: `side` from `income`; a pinned income tile draws money in
- [ ] `ReportTable.tsx`: the lines under Money in, on a phone too; `common.tsx`: the way back from Ready to Assign
- [ ] Tests for criterion 11
- [ ] Docs: `packages/mcp/src/help.ts` (categories and reports topics, in this pull request since they name buttons), `README.md` (categories, reports, guesses), `apps/web/CLAUDE.md` if a trap turned up
- [ ] Manual check with sample data at desktop and phone width, with screenshots (criterion 12)
- [ ] Checks: `pnpm typecheck`, `pnpm test:affected`; before the merge the full suite
