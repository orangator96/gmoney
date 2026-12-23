# Tasks

Two pull requests, the core first. Both need an Opus review.

## 1. Core, server (`[money]`)

- [x] `starting-balance.ts`: "counted" also means it was in this account then, in `openingAmount` and `inStartingBalance`. Tests first; existing ones unchanged
- [x] One helper for a file record's source, used by `fileimport/service.ts` (`sourceFor`) and the move
- [x] `move.ts`: the refusal reasons, the command and its preview (rolled back). No migration
- [x] Undo refusals, checked before anything is written
- [x] Redo of a move refused, and of any action on a row that is now in another account than when it ran
- [x] `acceptSuggestion` refuses a duplicate question between two accounts (never a transfer question), and doesn't pass a link on to a row the user approved, split or categorized
- [x] `fileimport/service.ts`: a remembered file asks again after a move, and "apply again" skips moved records. The core answers both questions, so no new SQL there
- [x] `transaction.moved` in history, with debug-bundle rules for its data
- [x] Server route for the preview, for members and owners only
- [x] `pnpm eval --every 1`, `2`, `3`, `5` at zero errors

Tests, each checking that the household's total changes only as the spec says:

- [x] Every refusal in the table, and a mixed selection
- [x] The same CSV and OFX file imported again into the new account adds nothing; one whose ids overlap, imported into the old account, adds its own rows and leaves the moved ones alone
- [x] Two identical rows, moved together and one at a time
- [x] A sync of the new account matches a moved hand-typed and a moved file row, before and after the move
- [x] Every line of the duplicates table, both ways round: after Merge no payee, category, split, memo or bank description is lost, also when the row that would be dropped is a linked transfer or a learned pair fits the moved row, and when the dropped row is linked by a later import before Merge
- [x] A row with an open duplicate question; a row that took the place of one the starting balance counted
- [x] The same file dropped in again after a move asks for the account; "apply again" on either account's profile leaves moved rows alone
- [x] An id the new account holds from an undone import
- [x] Rows dated before and after each account's coverage; an account with no starting balance; one from a history import; the new account's first sync after the move
- [x] Undoing the original import after a move; undoing the move at once, and each refused undo, with files that have ids and files that don't; undoing an older "unlink transfer" when both rows are now in one account
- [x] Redo after a move is undone is refused, and moving again after the file went into the right account finds the rows already there; move, reconcile, undo both, then redo the reconcile is refused
- [x] Random sequences of import, sync, move, merge, typed rows and undo keep each total equal to the sum of its rows, and undoing everything returns to the start
- [x] A split row, an approved row and one with an accepted store order keep all of it

## 2. Web

- [ ] Undoing a move empties the redo list
- [ ] Move… in `BulkBar`, the dialog, and Account in `TransactionDetail`
- [ ] `packages/mcp/src/help.ts` and `README.md`
- [ ] Screenshots at 1440, 1280, 1024 and 390px, light and dark, next to the board
