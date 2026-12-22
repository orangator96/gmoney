# Tasks

Spec: [spec.md](spec.md). Two pull requests, in this order. The first needs an Opus review (a migration and the import path).

## 1. Core

- [ ] Migration: `payee_aliases.split_at`; its rule in `packages/fileimport/src/bundle.ts`
- [ ] `payee-split.ts`: evidence, the chooser, and the one lookup; move the four callers of `findPayeeByAlias` to it (`trial.mjs` is the reference; delete it once its histories are in the test)
- [ ] `importer.ts`: read the evidence once per batch, only when a split description exists
- [ ] `categorize.ts`: a split description uses only the chosen payee's history
- [ ] `setPayee` result, renaming back, and `onlyThisPayee` (`types.ts`, `commands.ts`, `set-payee.ts`); `applyChanges` renames only the rows in its list
- [ ] `history.ts`, `types.ts`: `payee_by: "learned"`, `transaction.payee_restored` and the alias events
- [ ] Criteria 1 to 12
- [ ] `packages/core/CLAUDE.md`: what a split description is, and that the chooser never learns from its own names
- [ ] `docs/DESIGN.md`: the `payee_aliases` row, and "Import and matching"

## 2. Screen (after the mockup is approved)

- [ ] `api.ts`: the result, the command and the new history value; its wording in `TransactionDetail.tsx`; `undo.ts`: the label
- [ ] The toast (`App.tsx`) takes a second button; the three places that rename (`Row.tsx`, and the payee field and "Use the bank's description as payee" in `TransactionDetail.tsx`) use it and share their wording
- [ ] Criterion 13, and a web test for the button and for a rename that offers none
- [ ] `README.md` (renaming a payee, and the known limits); `docs/mockups/README.md` (built); tick the item in `BACKLOG.md`
