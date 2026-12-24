# core design

What this module is and why. Its interface and traps: [CLAUDE.md](CLAUDE.md). What all modules share: [docs/DESIGN.md](../../docs/DESIGN.md).

The ledger: the only module that touches the database. It owns accounts, transactions, payees, categories, import matching, events and undo, households, users and migrations. Changes are commands with a version check per row, and each committed change appends an event, which history and undo are read from. It depends on no other module.

| Feature design | Covers |
|---|---|
| [design/matching.md](design/matching.md) | recognizing rows again, pending and posted, duplicates |
| [design/transfers.md](design/transfers.md) | pairing, waiting and finding the other side |
| [design/payees.md](design/payees.md) | naming, renames, look-alikes, the payees page |
| [design/categories.md](design/categories.md) | the category tree and built-in guesses |
| [design/suggestions.md](design/suggestions.md) | proposals and their limits |
| [design/history-and-undo.md](design/history-and-undo.md) | the event log, history, undo and redo |
| [design/import-undo.md](design/import-undo.md) | undoing a bank or file import |
| [design/history-import.md](design/history-import.md) | bringing in history from another app |
| [design/accounts.md](design/accounts.md) | manual and tracking-only accounts, balances, moving rows |
| [design/reconciling.md](design/reconciling.md) | agreeing with the bank |
| [design/reports.md](design/reports.md) | money in and out and the report figures |
| [design/budgeting.md](design/budgeting.md) | envelopes and goals (planned) |
| [design/retail-orders.md](design/retail-orders.md) | store orders and matching them to charges |
| [design/households.md](design/households.md) | households, users, roles and people |
| [design/backups.md](design/backups.md) | backups, restore, downloads and opening a file |
| [design/migrations.md](design/migrations.md) | schema changes and the upgrade guard |

## Why it's built this way

| Choice | Why |
|---|---|
| No import loops in the core; a command that runs other commands is handed `run` | A file in a loop can't be read, tested or changed on its own, and passing `run` in keeps one action id without the file importing `commands.ts` again. |
