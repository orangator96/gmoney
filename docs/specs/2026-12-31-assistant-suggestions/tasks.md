# Tasks: one place to apply what an assistant suggests

Sonnet builds every step. Opus reviews steps 1, 2 and 4 (money, and what assistants reach), and step 3 because it moves two reviews. Each step is its own pull request, in order. Read [spec.md](spec.md) first.

Before step 1: PR 163 (reconcile against a statement) and the bulk transfers and unlocking pull request are merged. Before step 3: so is the category review screen.

## 1a. Core: the new kinds

- [x] `types.ts`: `delete`, `link`, `unlink` and `cleared`'s `to` in `FixItem` and `FIX_KINDS`; `memo` and `split` on `change`.
- [x] `fixes.ts`: plan, stale check and run for each, tests first. One open fix of a kind per row; none beside a `duplicate` or `delete`.
- [x] `undo.ts` (`releaseFixes`), `openFixes`, `history.ts`: the new kinds. Search for every place that names kinds one by one.
- [x] `changes.ts` and `CHANGE_LIVE`: memo and split. Applying them, and the words under the row in the web app (`RowQuestions.tsx`).
- [x] Limits, the guess job's own batch size, and `reviewQueue` filtering in SQL.
- [x] Until step 3 lands, Reconcile's list shows only the kinds it knows: filter the new ones out of `fixesFor` and `fixCounts`.
- [x] Debug bundle test for memo and split text in `parts`.
- [x] Docs: `packages/core/design/suggestions.md`, `reconciling.md`, `packages/core/CLAUDE.md`.

## 1b. Core and server: reading and applying

- [x] The savepoint helper on `Ledger`, with its hidden payee test (criterion 6).
- [x] `addTransaction`'s `approved: false`, refused over HTTP.
- [x] `applyChanges`: don't read every row when `learn` is false. Its other tests pass untouched.
- [x] `assistant-suggestions.ts`: the list, the outcome and `applySuggestions`, taking `run` instead of importing `commands.ts`. Criterion 1 first.
- [x] Undo and redo of a mixed Apply. Run `combinations.test.ts` with 200 seeds.
- [x] Server: the two routes, `SESSION_ONLY_COMMANDS`, `reguessLater`, token and role tests.
- [x] `startingBalancesOnce` in `starting-balance.ts`, used by `runEach` and `refusalOf` (spec, "Applying"). Tests first: the same cents as one by one.
- [x] Measure again (criterion 13) and put the figures in the pull request. With 5,000 open: list 0.7 to 1.0 s, slowest call of 500
  1.7 s, Apply 2.6 to 3.6 s, figures after one untick 2.4 to 4.1 s, usually under 3 (limit 5). With 500 open: figures 1.0 to 1.5 s
  (limit 2) with budgeting on, 0.8 to 1.0 with it off. Within the limits, which were relaxed: the figures follow the tick.
- [x] Docs: why applying never approves, and why the category set runs last, in `suggestions.md`; the interface in both `CLAUDE.md` files.

## 2. MCP

- [ ] The new `suggest_changes`; the other three gone for outside assistants; `suggest_fixes` for Ask Glen only.
- [ ] Waiting rows that have gmoney's own guess go through whatever the bulk guess pull request settled.
- [ ] `project.ts`, `list_suggestions` for the new kinds, `readonly.test.ts`, tests per scope and for Ask Glen.
- [ ] Docs: `packages/mcp/CLAUDE.md`, `DESIGN.md`.
- [ ] Ready before step 3, but merged right after it: until then these suggestions have no screen.

## 3. The screen (web)

- [x] `docs/mockups/AssistantSuggestions.dc.html` from the approved drawing, with a phone, out of date, view only and empty; its row in the README there and `canvas.json`.
- [x] `api.ts` types and calls, `test/web-types.test.ts`, the route, the label in `undo.ts`.
- [x] Grouping, counting and words as plain functions, with tests.
- [x] The screen, on the category review's shared list. Ask for the outcome a short pause after the last tick, one request at a time, and drop an answer
  that is no longer for the ticks shown.
- [x] The four ways in.
- [x] An approved row with a `change` leaves To review: `TO_REVIEW`, `APPROVABLE`, `rowState.ts`, `reviewCounts`, and the wording in
  `help.ts` and `README.md`. Here and not earlier: until the screen exists, nothing else leads the person to those rows.
- [x] Reconcile's list of fixes and the category review move here. Then remove what nothing uses: `applyFixes`, `GET /accounts/:id/fixes`, the review modal, and the filter from 1a.
- [x] `screens.test.tsx`; screenshots with sample data at 1440 and 390px, light and dark, and by keyboard.
- [x] Docs: `packages/mcp/src/help.ts` (reconcile and categories topics, and a new one), `README.md`, `apps/web/CLAUDE.md`, the boards of the two old reviews.

## 4. A category that is only suggested (core, server, MCP)

- [ ] `parts.made` on `change`, its stale check, and the ids from `applyCategoryChanges`.
- [ ] Those rows run after the set; the screen says "Needs Pets" when its step is unticked.
- [ ] `suggest_changes` takes a `ref`; its description no longer asks for two rounds.

## 5. Finish

- [ ] `BACKLOG.md`: this feature. `docs/agents/not-built-yet.md`: the line on MCP write tools now says they were turned down, and points here.
- [ ] Each pull request: `pnpm typecheck` and `pnpm test:affected` while coding; before the merge the full suite and `pnpm eval --every 1`, `2`, `3` and `5`.
- [ ] Through a real MCP client on sample data: suggest every kind, untick some, apply, undo.
