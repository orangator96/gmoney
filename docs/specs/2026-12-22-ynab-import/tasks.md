# Tasks

Three pull requests, in this order. Sonnet builds; Opus reviews the first two (money and matching), Sonnet the third. The import loop cleanup
(`docs/specs/2026-12-22-core-import-loop`) has to be merged first.

## 1. Core

- [ ] The three guards in existing code, and `undoBatch` using the event's `pk`. A failing test first for each; the scorecard's tables stay the same
- [ ] Types, `planHistory` and the matching, with the edge cases that need no writing
- [ ] `importHistory`: older rows, matched rows, records, leftovers
- [ ] Transfers, then starting balances, then aliases and the one `reguessWaiting`
- [ ] Which rows `undoBatch` keeps for a `history:` batch
- [ ] `history.ts` lines for the new events; `historyAccounts`
- [ ] The ten-year made-up history test (acceptance 1 to 3)
- [ ] `packages/core/CLAUDE.md`: the interface, and the traps (never `setPayeeOn`, never `user_touched`, actor `sync`, what the `history:` prefix means)
- [ ] `docs/DESIGN.md`, "Import and matching": how history import differs from the importer

## 2. File reading

- [ ] `parseYnab` with made-up CSV and TSV fixtures: splits, transfers, a broken split, both date orders, the plan file, a zip
- [ ] `gmoney scrub` on a register
- [ ] Ask the owner to run a real export through it on their own computer; correct the assumptions (acceptance 5). Stop here if one was wrong in a way the spec doesn't cover
- [ ] Preview and commit in `ynab-service.ts`; debug bundle rules
- [ ] `packages/fileimport/CLAUDE.md` and the fixtures README

## 3. Screen

- [ ] `YnabImport.tsx` from the board, opened from the file import
- [ ] Tests: the choices sent, leftovers shown and hidden, an error keeps the choices, Undo
- [ ] Screenshots with made-up data beside the board
- [ ] `README.md`: moving from YNAB, connecting banks first; tick the item in `BACKLOG.md`
