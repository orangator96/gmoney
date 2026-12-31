# Tasks: category changes an assistant suggests

Sonnet builds; Opus reviews each pull request. Steps 1 and 2 need no mockup. Step 3 can be drawn at any time; step 4 waits for its approval and for step 2.

## 1. Core and server (one pull request)

- [x] `types.ts`: `CategoryChange`, the `categories` `ProposalItem`, `problems` on a skipped result, `applyCategoryChanges`, `waitsElsewhere`.
- [x] `category-changes.ts`: `planCategorySet` (pure), tests first: refs, `was`, `inside`, a ref used before its `create`, a category used after it is merged.
- [x] Running a step, and `otherUses`; `ledger.categorySetRefusal` in a dry run.
- [x] `proposals.ts`: storing a set, replacing the same assistant's, the skip codes; `proposer` makes the dry run before `execute`.
- [x] `waitsElsewhere` in `reviewCounts`, `reviewQueue`, `acceptProposal` and `listProposals`; `reviewCounts.categoryChanges`.
- [x] `ledger.categoryChanges(leaveOut)`: savepoint per step, counts, flags, `basis`, To distribute now and after.
- [x] The command `applyCategoryChanges`, with undo and redo tests.
- [x] Budget tests first (criterion 6), passing with the slow code: a set against the same commands one by one.
- [x] `budget-commands.ts`: take `follow` out of `keepingEnvelopes` with nothing else changed; the existing budget tests pass untouched.
- [x] `envelopesOnce` with `mark` and `back`, and `keepingEnvelopes` inside a batch. Use it in the refusal check, the preview and applying; `back` at every savepoint rollback.
- [x] Measure suggest, preview and apply again (criterion 15) and put the figures in the pull request. Still over 2 seconds: stop and ask Opus, with a new profile.
- [x] `ledger.categoryUses()`.
- [x] Server: `GET /api/categories/changes`, `applyCategoryChanges` in `SESSION_ONLY_COMMANDS`, token tests.
- [x] Debug bundle test: names in a set, in `proposals` and in `events`.
- [x] Docs: `packages/core/design/suggestions.md` (how sets work, why one row, why no dependency graph), `packages/core/design/budgeting.md` (`envelopesOnce`: why, what may
      run in it, the ideas turned down in the spec), a pointer in `design/categories.md`, the interface in `packages/core/CLAUDE.md`, the session-only command and the route in
      `apps/server/CLAUDE.md`, the `proposals` row in `docs/DESIGN.md`.

## 2. MCP (its own pull request)

Until step 4 is in, a suggested set has no screen. Don't release this step without step 4: merge it behind step 4, or right before it.

- [x] `list_categories { usage }` and its projection; the answer without `usage` is unchanged.
- [x] `suggest_category_changes`, its projection, and sets in `list_suggestions`.
- [x] `ReadLedger`, `readonly.test.ts`, and tests for a read token and gmoney's own features.
- [x] `packages/mcp/CLAUDE.md` (a third kind that doesn't wait in To review) and `DESIGN.md`.

## 3. Mockup

- [ ] `docs/mockups/CategoryChanges.dc.html` with the states listed under Screen, at desktop and 390px; its row in the README there and `canvas.json`.
- [ ] The person approves it. Put what they change in the spec.

## 4. The screen (web)

- [ ] `api.ts` types and calls, with a line in `test/web-types.test.ts`; the label in `undo.ts`.
- [ ] `categoryChanges.ts`: grouping and words, with tests.
- [ ] `CategoryChanges.tsx`: the review, unticking, Apply, Dismiss, a 409, view only.
- [ ] The line above the tree in `Categories.tsx`, and the one on Today.
- [ ] `screens.test.tsx`; screenshots with sample data at 1440, 1280, 1024 and 390px, light and dark, and by keyboard.
- [ ] Docs: `packages/mcp/src/help.ts` (the categories topic), `README.md`, `apps/web/CLAUDE.md`, the board marked built.

## 5. Finish

- [ ] `BACKLOG.md`: this feature, and Ask Glen suggesting category changes as a later item (needs a compact category list).
- [ ] Each pull request: `pnpm typecheck` and `pnpm test:affected` while coding; before the merge the full suite and `pnpm eval --every 1`, `2`, `3` and `5`.
- [ ] Try it through a real MCP client on sample data: list, suggest, revise, apply, undo.
