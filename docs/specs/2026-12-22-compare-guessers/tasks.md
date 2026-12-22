# Tasks

Spec: [spec.md](spec.md). Two pull requests, in this order.

## 1. Core and server (after the import loop change)

- [ ] `similar.ts`: `SimilarModel.explain`, with `guess` built on it; a model that leaves one row out, never cached
- [ ] `categorize.ts`: one function per way, used by `categorize`; payee history that can leave one row out
- [ ] `compareGuesses` and its types, on `Ledger` and exported from `src/index.ts`; remove `guessSimilar` if nothing uses it
- [ ] `apps/server/src/app.ts`: `GET /transactions/:id/guesses`
- [ ] Tests 1 to 9
- [ ] `packages/core/CLAUDE.md` (the read helper, and that a row is never its own evidence)
- [ ] `docs/DESIGN.md`, "Decided against": the spec's first two

## 2. Screen (after the mockup is approved and the new details panel is merged)

- [ ] `api.ts`: the types and the call
- [ ] The section in the details panel, in its own file under `apps/web/src/transactions/`
- [ ] Test 10; compare with the board at 1440 and 390px, light and dark
- [ ] README's transaction details section; `docs/mockups/README.md` (built); tick the item in `BACKLOG.md`
