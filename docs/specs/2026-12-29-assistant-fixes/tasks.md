# Tasks: fixes an assistant suggests

The board is approved. Sonnet builds; Opus reviews each pull request, since they change money and what assistants reach.

## 1. Reading (one pull request, useful by itself)

- [ ] Core: `findDuplicates` in its own file, read only, with the import that brought each row and `sameImport`. Tests first.
- [ ] MCP: `check_account`, `check_statement`, `find_duplicates` (10 pairs a page by default, `total` and `next` first), their projections and `readonly.test.ts`.
- [ ] Ask Glen gets them by itself: add their names to `TOOL_LABEL`, and a test that its data classes didn't grow.
- [ ] `packages/mcp/CLAUDE.md` and `DESIGN.md`: the new tools and what they share.

## 2. Suggesting and applying (core, server, MCP)

- [ ] Migration: `proposals.other_transaction_id`, its debug-bundle rule, export and backup.
- [ ] `ledger.transaction` throws on a nested `dryRun`.
- [ ] `fixes.ts`: checking and creating fixes, out of date, `fixesFor` with the dry run, `applyFixes`. Accepting through `run`, not by importing `commands.ts`.
- [ ] `acceptProposal` refuses fix kinds; `list_suggestions` shows them properly.
- [ ] Keep fixes out of `reviewCounts`, `reviewQueue` and `settleProposals`; `releaseTransaction` and import undo with a fix open.
- [ ] History lines for a fix suggested, applied and dismissed.
- [ ] Server: `GET /accounts/:id/fixes`, the count per account in the state, `applyFixes` refused for tokens.
- [ ] MCP: `suggest_fixes`.
- [ ] `packages/core/design/reconciling.md` and `suggestions.md`.

## 3. The panel (web)

- [ ] Fixes in `ReconcilePanel.tsx` (its own file), the bottom bar, and the ways in from the account and Today.
- [ ] Screen tests, screenshots against the board, `packages/mcp/src/help.ts` (the reconcile topic), `README.md`, the board's row in `docs/mockups/README.md`.

## 4. Ask Glen suggests too (mcp, ai, server, web)

- [ ] MCP: `FEATURE_SUGGESTS`, checked in `toolsFor` and `callTool`, and `forUser` on `suggest_fixes`.
- [ ] AI: the prompt line, taking `forUser` out, `fixes` in `AskResult`. Server: `propose` for a person who can edit.
- [ ] Web: the **Review … fixes** button under an answer.
- [ ] An Ask question in `packages/eval/src/ai` for the case under Goal.
- [ ] `packages/ai/design/ask-glen.md`, `packages/mcp/CLAUDE.md`.

## 5. Adjustment (core, server, MCP, web; its own pull request)

- [ ] Migration: `transactions.is_adjustment`, its debug-bundle rule, export and backup.
- [ ] `addAdjustment`; go through every use of `is_starting_balance` in core and decide it for adjustments too (reports, budget, learning, matching, moving, merging, undo).
- [ ] The `adjustment` fix, applied last. History lines.
- [ ] Web: **Add an adjustment** in `StatementCheck.tsx`; the row's look in the list and details.
- [ ] `packages/core/design/reconciling.md`, `help.ts`, `README.md`, and the adjustment entry in `BACKLOG.md`.

## 6. Payee or category of an approved row (core, server, MCP, web; its own pull request)

- [ ] Proposal kind `change`: creating, out of date, accepting through `applyChanges`, settling, To review's count and list.
- [ ] MCP: `suggest_changes`, for outside assistants only.
- [ ] Web: the question in `RowQuestions.tsx` (table and phone), and Approve answering it.
- [ ] `packages/core/design/suggestions.md`, `help.ts`.
