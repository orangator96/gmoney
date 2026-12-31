# Tasks: an assistant's suggestion can replace gmoney's own guess

One pull request, core first. Sonnet builds; Opus reviews (it changes how guesses rank and touches the importer). No mockup needed.

## 1. Core: ranking

- [x] Tests first, failing: an assistant's suggestion survives `refreshWaiting`, `reguessPayees`, a rename and a changed bank description (criterion 4). To set one
      up before step 2, suggest on an empty row, then give its payee a history.
- [x] `guess-rank.ts`: `REPLACEABLE_GUESSES`, `hasAssistantSuggestion`, `keepsSuggestion`, `supersedeGuess`.
- [x] `categorize.ts`: `reguessWaiting` uses them. A feature's suggestion ranks as before. Update the comments that say history replaces an assistant's.
- [x] `importer.ts`, `applyBankUpdate`: the same, also for an empty guess; supersede the proposal when a rule or a transfer reading takes the row (criteria 5, 6).
- [x] `payee-back.ts`: `putBack` keeps the category of a row with an open assistant suggestion (criterion 7).

## 2. Core: suggesting and dismissing

- [x] `types.ts`: `set_by_rule`.
- [x] `proposals.ts`, `proposeOne`: the table in the spec, for origin `mcp` only; `no_difference`; supersede a feature's open proposal. Leave
      `takesCategorySuggestion` alone: it is about rows with no category (criteria 1 to 3).
- [x] `dismissProposals`: after clearing, one `reguessWaiting` with `onlyIds` for all the dismissed category rows, never one per row. Order suggestions keep
      `dismissOrderSuggestion` (criteria 8, 9).
- [x] `PROPOSAL_LIMITS`: 200, 2,000, 2,000, 2,000. Check the readers of these constants: `reviewQueue`, `listProposals`, `proposeLookalike`, `guess-job.ts` (criterion 10).

## 3. Core: finding the rows

- [x] `GuessSource` and `TransactionQuery.guessedFrom`; the filter in `transactionWhere`; the check in `normalizeTransactionQuery` (criterion 11).
- [x] `test/web-types.test.ts` still passes without a change in the web app.

## 4. MCP

- [x] `projectRow`: `guessedFrom`, null as the spec says.
- [x] `list_transactions`: the filter (not in the shared `FILTERS`, which `spending_summary` also takes), its description and `shares`.
- [x] `suggest_categories`: 200 items, the new description. The other suggest tools stay at 50.
- [x] Tests (criterion 12); `readonly.test.ts` still passes.

## 5. Measure

- [x] A made-up file of 20,000 rows, 5,000 waiting, 1,800 suggestions open: time a call of 200, a filtered page and `reguessWaiting`, before and after
      (criterion 13). Put the figures in the pull request.
- [x] Only if a call of 200 takes over 1 second: count the caps once per call in `overLimit`. Still over: stop and ask Opus, with a profile.

## 6. Docs

- [x] `packages/core/design/suggestions.md`: what an assistant may replace, the ranking, what dismissing gives back, the new caps, why it's built this
      way, and the spec's "Decided against" table.
- [x] `packages/core/design/categories.md`: the order of guesses, with a pointer there.
- [x] `packages/core/CLAUDE.md`: a trap: whatever writes a guess on a waiting row asks `keepsSuggestion` first.
- [x] `packages/mcp/CLAUDE.md` and `DESIGN.md`: `guessedFrom`, and that a suggestion may take the place of a guess (the skip list there says "already categorized").
- [x] `README.md`: the `list_transactions` and `suggest_categories` rows of the tool table. `packages/mcp/src/help.ts`: one sentence.
- [x] `BACKLOG.md`: this feature.

## 7. Checks

- [x] While coding: `pnpm typecheck` and `pnpm test:affected`.
- [x] `COMBINATIONS_SEEDS=200 pnpm test packages/core/test/combinations.test.ts`, against the failures `BACKLOG.md` already lists.
- [ ] Look at a replaced row in the app with sample data, desktop and phone (criterion 15).
- [ ] Through a real MCP client on sample data: list by `guessedFrom`, suggest 200, approve some, pick another on one, undo.
- [x] Before the merge: the full suite, and `pnpm eval --every 1`, `2`, `3` and `5`.
