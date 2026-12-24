# Tasks: check an account against a statement

One pull request, in this order. Built by Sonnet; reviewed by Opus, since it adds up money in core. Stop and ask if a step seems to need
a migration, a command, or a change to `reconcile` or `bankCheck`.

## Core

- [x] Write the core tests from the spec's acceptance criteria in `packages/core/test/reconcile.test.ts`.
- [x] Add `StatementCheck` and `statementCheck` to `src/reconcile.ts`, reading through `q` only. If importing `reportDay` from
      `report.ts` makes an import loop (`test/boundaries.test.ts`), check the day in `reconcile.ts` instead.
- [x] Add `Ledger.statementCheck` beside `reconcileReport`, and export the type from `src/index.ts`.

## Server

- [x] Add `GET /accounts/:id/statement-check` beside `/accounts/:id/reconcile` in `app.ts`, with the balance's format check, and its tests.

## Web

- [x] Add the type and `api.statementCheck` to `api.ts`, and a `fits` line to `test/web-types.test.ts`.
- [x] Move `Line` and `Heading` out of `ReconcilePanel.tsx` into `reconcileParts.tsx`, unchanged; export `OWED` from `AddAccountDialog.tsx`.
- [x] Build `StatementCheck.tsx`: the fields, **Check**, the answers, the sign for owed accounts, asking again on new data.
- [x] Show it in `ReconcilePanel.tsx`: behind a button with a bank balance; on its own, without loading the report, when there is none.
- [x] Add the **Check a statement** link to `Header.tsx`.
- [x] Add the screen tests from the spec to `apps/web/test/screens.test.tsx`.
- [x] Look at it in a browser at desktop and phone width (`docs/agents/running.md`) and take screenshots.

## Docs, in the same pull request

- [x] `packages/core/design/reconciling.md`: how the check works, which rows count and why. Add "Why it's built this way" (it only reads; two
      totals are tried) and "Decided against" (locking an older month from a typed balance; allowing nearby days).
- [x] `apps/web/CLAUDE.md` (the `ReconcilePanel.tsx` line) and `apps/server/CLAUDE.md` (the new route).
- [x] `README.md`: two sentences after the Reconcile paragraph.
- [x] `packages/mcp/src/help.ts`: the `reconcile` topic says how to check a statement, and that a hand-kept account can be checked but not
      yet locked; keep the "Not built yet" line true.
- [x] `BACKLOG.md`: add this feature as a done entry after Reconcile. Reword "Reconcile an account with no bank balance": checking a typed
      balance is built, what's left is locking the rows, and it still needs a mockup. Leave the line-by-line and adjustment entries as they are.

## Checks

- [x] `pnpm typecheck` and `pnpm test:affected` while working.
- [ ] Once before the merge (the reviewer): the full `pnpm test`, and `pnpm eval` at `--every 1`, `2`, `3` and `5`. Matching doesn't change, so
      any difference in the scorecard is a mistake.
- [x] No real payees, banks, amounts or quoted words in the code, tests, screenshots, commits or pull request.
