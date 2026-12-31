# Tasks: reconcile an account against a statement

Two pull requests, in this order. Built by Sonnet, reviewed by Opus (money). Stop and ask if a step seems to need a migration, a new
event, or a change to `reconcile` or `bankCheck`.

## Before the screen

- [ ] List the board in `docs/mockups/README.md` (after `ReconcileFixes`) and in `docs/mockups/canvas.json` (`ReconcileStatement.dc.html`: w 2052, h 1584,
      x 111298, y 0, and after `ReconcileFixes.dc.html` in `order`).
- [ ] The owner has approved the board. The core work can start before that.

## Pull request 1: accounts with no bank balance

Core
- [ ] Write the tests for criteria 1 to 9 in `packages/core/test/reconcile.test.ts`.
- [ ] Extend `StatementCheck` and `statementCheck` (`notCounted`, `counted`, `toLock`, `canReconcile`, `adjustment`), and `Ledger.statementCheck`.
- [ ] Write the check both commands share, in `reconcile.ts`.
- [ ] Add `reconcileStatement`: type, function, case in `commands.ts`.
- [ ] Add `adjustToStatement`, running `addTransaction` through `run`.

Server
- [ ] Read `notCounted` in the `statement-check` route, with the 200 limit, and its tests (criterion 12).

Web
- [ ] Update the type and call in `api.ts`; `test/web-types.test.ts` checks the type.
- [ ] `StatementCheck.tsx`: ticks, asking again, **Reconcile N transactions**, the reconciled state.
- [ ] `StatementCheck.tsx`: the adjustment card, with `CategoryPicker` on on-budget accounts.
- [ ] `ReconcilePanel.tsx` and `Header.tsx`: the title and link read **Reconcile**; pass `run`, `busy`, `act` and `canEdit` down.
- [ ] `undo.ts`: words for both commands.
- [ ] Screen tests, criteria 13 to 16. Existing tests that look for **Check a statement** on an account with no bank balance change to **Reconcile**.
- [ ] Look at it in a browser at 1440 and 390px, light and dark, and by keyboard; take screenshots.

Docs
- [ ] `packages/core/design/reconciling.md`: how locking on a statement and the adjustment work. Under "Why it's built this way": its own command, the
      ticks, two presses, no guessed category. Under "Decided against": replace "Lock an older month from a typed balance"
      with "Loosen `reconcile` to take a typed balance", and add "Add the adjustment and lock in one press".
- [ ] `apps/web/CLAUDE.md` (the `ReconcilePanel.tsx` entry) and `apps/server/CLAUDE.md` (`notCounted`).
- [ ] `README.md`, "Keep an account by hand": what the check offers now.
- [ ] `packages/mcp/src/help.ts`, topic `reconcile`: **Reconcile** shows for every account but investments; checking, ticking, adjusting, locking. Remove the
      line that says a hand-kept account can't be reconciled.
- [ ] `BACKLOG.md`: tick "Reconcile an account with no bank balance". Add "Reconcile a past statement on an account with a bank balance"
      (pull request 2) and "Set an opening balance on an account that has none".

## Pull request 2: accounts with a bank balance

- [ ] Write the tests for criteria 10 and 11.
- [ ] Write the helper "would it agree afterwards", used by `statementCheck` and both commands, in place of the step 1 refusal.
- [ ] Show the button, the adjustment and the one line in the section under **Check a statement**; screen tests.
- [ ] Update the design file, `README.md`, `help.ts` and `BACKLOG.md`.

## Checks, for each pull request

- [ ] `pnpm typecheck` and `pnpm test:affected` while working.
- [ ] `COMBINATIONS_SEEDS=200 pnpm test packages/core/test/combinations.test.ts`.
- [ ] Once before the merge (the reviewer): the full `pnpm test`, and `pnpm eval` at `--every 1`, `2`, `3` and `5`. Matching doesn't change, so any
      difference in the scorecard is a mistake.
- [ ] No real payees, banks, amounts or quoted words in the code, tests, screenshots, commits or pull request.
