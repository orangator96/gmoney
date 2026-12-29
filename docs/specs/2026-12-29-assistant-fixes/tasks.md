# Tasks: fixes an assistant suggests

The board is approved. Sonnet builds; Opus reviews each pull request, since they change money and what assistants reach.

## 1. Reading (one pull request, useful by itself)

- [ ] Core: `findDuplicates` in its own file, read only, with the import that brought each row and `sameImport`. Tests first.
- [ ] MCP: `check_account`, `check_statement`, `find_duplicates` (25 pairs a page by default), their projections and `readonly.test.ts`.
- [ ] Ask Glen gets them by itself: add their names to `TOOL_LABEL`, and a test that its data classes didn't grow.
- [ ] `packages/mcp/CLAUDE.md` and `DESIGN.md`: the new tools and what they share.

## 2. Suggesting and applying (core, server, MCP)

- [ ] Migration: `proposals.other_transaction_id`, its debug-bundle rule, export and backup.
- [ ] `fixes.ts`: checking and creating fixes, out of date, `fixesFor` with the dry run, `applyFixes`. Accepting through `run`, not by importing `commands.ts`.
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
