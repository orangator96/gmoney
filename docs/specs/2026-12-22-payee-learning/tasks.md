# Tasks

Spec: [spec.md](spec.md). Two pull requests, in this order. The first needs an Opus review (a migration and the import path).

## 1. Core

- [x] Migration: `payee_aliases.split_at`; its rule in `packages/fileimport/src/bundle.ts`
- [x] `payee-split.ts`: evidence, the chooser, and the one lookup; move the four callers of `findPayeeByAlias` to it (its histories are in `payee-split.test.ts`)
- [x] `importer.ts`: read the evidence once per batch, only when a split description exists
- [x] `categorize.ts`: a split description uses only the chosen payee's history
- [x] `setPayee` result and changing back (`set-payee.ts`, `payee-back.ts`); `applyChanges` renames only the rows in its list
- [x] `history.ts`, `types.ts`: `payee_by: "learned"`, `transaction.payee_restored` and the alias events
- [x] Criteria 1 to 12
- [x] `packages/core/CLAUDE.md`: what a split description is, and that the chooser never learns from its own names
- [x] `docs/DESIGN.md`: the `payee_aliases` row, and "Import and matching"

## 2. Screen (after the mockup is approved)

- [x] `api.ts`: the new history values and their wording in `TransactionDetail.tsx` (done with the core, which the types require)
- [ ] The three places that rename (`Row.tsx`, and the payee field and "Use the bank's description as payee" in `TransactionDetail.tsx`) share the toast wording, from `followed` and `split` (`api.ts`)
- [ ] Criterion 13, and a web test for the wording
- [ ] `README.md` (renaming a payee, and the known limits); `docs/mockups/README.md` (built); tick the item in `BACKLOG.md`
