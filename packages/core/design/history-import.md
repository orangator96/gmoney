# core: history from another app

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

**History from another app** (`history-import.ts`, `docs/specs/2026-12-22-ynab-import`; YNAB first) is its own path, not
the importer. It has both complete lists in hand and settles pairs together: same amount with alike names, then groups
with as many rows on each side. The importer decides row by row and would ask thousands of questions about years of
overlap, since other apps keep payee names, not bank text. A row already brought in is never touched again; a matched
row only takes what the user hasn't set; older rows arrive approved with the user's own past categories; and what the
bank's history doesn't have is left out unless the user asks to review it, so an account's total stays what the bank says.
Its records carry a `history:` source, which the rest of the core treats as "what the user knew", never as a bank.

## Rules and traps

**History from another app** (`history-import.ts`, `docs/specs/2026-12-22-ynab-import`)
- `planHistory` (writes nothing) and `importHistory` take whole histories (`HistoryInput`); they know nothing about any
  one app. `historyAccounts(origin)` says which account each name went to before. One batch, source `history:<origin>`;
  each account's records use `history:<origin>:<accountId>`. Readers also use `listAccounts({ closed: true })` and
  `importCategoryMap(db, key)`.
- A `history:` record is not a bank's (`history-records.ts`). Anything that asks "is this row from a bank?" counts
  bank records only: a row with just history is still hand-entered, a bank's copy never renames or recategorizes a row
  with history, `unmatch` refuses its record, and merging it into a bank row changes none of the bank's fields.
- Writes under the actor `sync`, so no transfer pattern is learned. It never sets `user_touched` (the import couldn't be
  undone) and writes payee aliases directly, never `setPayeeOn` (that marks each row and guesses again each time).
- A row that pairs with nothing is older (added, approved) only when it is before the account's boundary (`boundaryOf`) and on
  no day a bank or file import covered (`coveredDays`: first record to last, imports a week or less apart as one stretch,
  undone ones not at all); else it is a leftover.
- An opening balance it made has its own rule (`starting-balance.ts`): recompute and adjust both hand over to it.
- Undo keeps a row a person changed since, or a bank has a record on, whole: fields, splits, link and record.

## Why it's built this way

| Choice | Why |
|---|---|
| History from another app is imported by its own pass (`importHistory`), not the importer, and arrives approved | It carries the user's own past choices, not guesses. The importer asks about each uncertain row, which for years of overlap would be thousands of questions; with both full lists, rows can be paired together. It fills only what the user hasn't set, and never changes a bank fact. |
| Rows another app has but the bank doesn't are left out unless the user asks for them | The bank decides what happened. Deleting rows one by one is no answer to a whole import, so adding a balance adjustment or a typing mistake would leave the account's total wrong. The same file can be imported again with the other answer. |
