# Tasks

Two pull requests. Sonnet builds; both need an Opus review (category guesses, and in phase 2 what leaves the machine).
Rebase on the current work on store orders before starting each.

## Phase 1: core (and one line of web)

- [x] Failing tests for criteria 1, 2 and 4 first
- [x] `retail-stores.ts`: `oneThing` and `mixedStore`, with tests for whole words
- [x] `categorize.ts`: history and similar skip mixed rows; history leaves out payees named after a mixed store; `payeeDefaults` too
- [x] `compare-guesses.ts`: `mixed_store`; its type in `apps/web/src/api.ts` and words in `transactions/Guesses.tsx`
- [x] `rows-for-model.ts`: `rowsForModel` and `guessTestRows` leave out mixed rows
- [x] `retail-match.ts` and `retail-view.ts`: remove `usual`; fix tests that relied on it, saying why in each
- [x] `proposeFromOrder`: keep a rule or imported guess when no part has a category
- [x] `reguessWaiting`: clear stale history and similar guesses, and feature guesses on mixed rows; update its comment ("never cleared")
- [x] `restoreGuess`: no history or similar guesses
- [x] `ledger.ts`: `refreshWaiting` and `reguessPayees` run `matchRetail` first; test that a second run writes nothing
- [x] Docs: `design/categories.md` and `design/retail-orders.md` (how it works, why, decided against), `packages/core/CLAUDE.md` (interface), README on guesses, `packages/mcp/src/help.ts` (no backlog item for this)
- [x] Checks: `pnpm typecheck`, `pnpm test:affected`, `COMBINATIONS_SEEDS=200 pnpm test packages/core/test/combinations.test.ts`, `gmoney ai eval --feature categorize`, `pnpm eval --every 1`, `2`, `3`, `5`, and the full suite before the merge

## Phase 2: the model names items (after the owner's first choice)

- [x] Core: `items-for-model.ts` (`itemsForModel`, `itemExamples`, `recordItemGuesses`), exports, tests
- [x] Core: `itemCategory` reads the model's answer after rules; `OrderPart.model` to `origin_model`
- [x] Core: `retail_item.guessed` on the hidden list in `test/boundaries.test.ts` with its reason; debug-bundle rules for its data keys, with a test
- [x] AI: `itemRequest`; `orderItems`, version 2 and the purpose in `features.ts`; tests for criterion 8
- [x] Server: items in `guess-job.ts`, the `retail.imported` trigger, `waitingItems`, the preview; tests for criterion 9
- [x] Web: the consent dialog's items line and count
- [ ] Manual check with sample data: link an order, let a local model answer, review the split, undo (covered by a server test with a stand-in model; no real model run)
- [x] Docs: `packages/ai/design/category-guesses.md`, `packages/ai/CLAUDE.md`, `apps/server/CLAUDE.md`, core's `CLAUDE.md` and `design/retail-orders.md`, README "Category guesses from a model" (what is sent, allowing again), `help.ts`
- [x] Checks as in phase 1
