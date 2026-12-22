# Tasks

Spec: [spec.md](spec.md). Two pull requests, in this order. The first needs an Opus review (a migration and the import path).

## 1. Core

Merge it together with, or right before, the second: from here on a rename no longer reaches the other rows until the screen asks.

- [ ] Migration: `payee_aliases.split_at`; its rule in `packages/fileimport/src/bundle.ts`
- [ ] `payee-split.ts`: evidence, the chooser, and the one lookup; move the four callers of `findPayeeByAlias` to it (`trial.mjs` is the reference; delete it once its histories are in the test)
- [ ] `importer.ts`: read the evidence once per batch, only when a split description exists
- [ ] `categorize.ts`: a split description uses only the chosen payee's history
- [ ] `setPayee` result and `answerPayeeOthers` (`types.ts`, `commands.ts`, `set-payee.ts`); `applyChanges` renames only the rows in its list
- [ ] `history.ts`, `types.ts`: `payee_by: "learned"`, and the alias events
- [ ] Criteria 1 to 12; adjust the older tests that expect a rename to reach other rows at once
- [ ] `packages/core/CLAUDE.md`: what a split description is, and that the chooser never learns from its own names
- [ ] `docs/DESIGN.md`: the `payee_aliases` row, and "Import and matching"

## 2. Screen (after the mockup is approved)

- [ ] `api.ts`: the result, the command and the new history value; its wording in `TransactionDetail.tsx`; `undo.ts`: the label
- [ ] The question under the row (`Row.tsx`) and in the details panel (`TransactionDetail.tsx`), sharing one component
- [ ] Criterion 13, and a web test for each answer and for no answer
- [ ] `README.md` (renaming a payee, and the known limits); `docs/mockups/README.md` (built); tick the item in `BACKLOG.md`
