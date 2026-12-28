# Tasks: unapproved transactions count as uncategorized

One pull request, core first. It touches money totals and the budget, so it gets an Opus review. Rules and reasons: [spec.md](spec.md).

## Core

- [x] `report.test.ts`: failing tests for criteria 1 to 5. Existing tests that expect an unapproved row under its category approve it first;
      don't loosen what they check. Update the list test's own helper to the new rule.
- [x] `txquery.ts`: `somePart` with its `stored` option, `transactionWhere`'s `asCounted`, "uncategorized" without settled transfers.
      `CHOSEN` and `POSSIBLE_TRANSFER` stay as they are.
- [x] `report.ts`: `walkRows` (one uncategorized part, `stored`), `waitingFor`, `MoneyReport.unapproved`, the start of "All".
- [x] `summary.ts`: `unapproved`, and parts filtered for "uncategorized".
- [x] `ledger.ts`: category facets under `counted`, with a test (criterion 6).
- [x] `budget.ts`: `BudgetView.unapproved`. Tests for criteria 7 to 9 in `budget.test.ts`, using imported rows (hand-entered ones arrive approved).

## Assistants

- [x] `tools.ts`: `notApproved` in both totals tools, their descriptions and `shares`; tests in `totals.test.ts`.
- [x] `help.ts`: in `review-and-approve`, a category counts in reports and the budget once approved; in `reports` and `budget`, one sentence
      each on the "not approved" link.

## Web

- [x] `api.ts` types, `waitingText` and `Notes`; both reports, inside a category too.
- [x] The line on tiles that show categories.
- [x] The link on Budget, with `openList` from `App.tsx`.
- [x] Tests for criterion 11 in `screens.test.tsx`; update the canned reports there and in `askReports.test.tsx`.

## Docs

- [x] `packages/core/design/reports.md`: the rule, stored against counted category, and that `sideOf`/`moneyIn` and `walkRows`/`somePart`
      change together. Under "Why it's built this way": a category's total holds only confirmed money, with one step that confirms it. Under
      "Decided against": counting guesses in their category with a note beside it (the total mixes confirmed and unconfirmed money); counting a
      chosen category before approval (two rules for what counts).
- [x] `packages/core/design/budgeting.md`: unapproved spending comes out of To distribute, approving writes nothing, a row approved after a
      change of level behaves like a late one. Under "Decided against": the budget counting guesses while reports don't (the two would
      disagree on what a category spent).
- [x] `packages/core/CLAUDE.md`, "Money in and out": unapproved rows have no category there; `counted: "unapproved"` uses the stored one.
- [x] `packages/mcp/CLAUDE.md`: `notApproved` in both tools. `README.md`: "Reports" and the table of tools.
- [x] The two replaced lines in the reports and envelopes specs, and "the category's own" counts in `ring.md`, point to this spec.

## Checks

- [x] `pnpm typecheck` and `pnpm test:affected` while working.
- [x] In a browser at desktop and phone width with sample data (criterion 12), with screenshots.
- [ ] Before the merge: the full suite, `pnpm eval --every 1`, `2`, `3` and `5`, and the Opus review.
