# Move transactions to another account

Board: [docs/mockups/MoveTransactions.dc.html](../../mockups/MoveTransactions.dc.html). For rows that were typed into, or
imported from a file into, the wrong account. After a move the ledger is as if the rows had been put in the right account in
the first place: both totals follow, and nothing the user or the bank said about a row changes.

When in doubt a row is refused, with the reason. Refused rows stay; the others in the selection move.

## Which rows move

A row moves when it was typed by hand, or came only from files, and none of these apply:

| Refused | Why | Words on screen |
| --- | --- | --- |
| Any record from a synced connection, even one gone | The bank says whose it is. Moving it would leave both accounts wrong against the bank for good | Synced from the bank |
| A `history:` record | The account pairing of a history import is chosen there, and its opening balance rests on it | From an imported history |
| Reconciled | The user agreed that total with the bank | Reconciled |
| Pending | Its posted copy would arrive in the old account | Pending |
| Starting balance | It belongs to its account | Starting balance |
| Linked to a transfer, or added by gmoney as a transfer's other side | Its link names the account. Unlink it first | Linked transfer |
| Counted in its account's starting balance (below) | Taking it out would change a figure worked out from the bank's | Part of the starting balance |
| Another row was merged into it, or one of its records was ever on another row (a `record.relinked` or `record.reimported` event names it) | It may stand in for a row the starting balance counted (`takesPlaces`), and two rows' records would have to be untangled | Merged with another |
| An open duplicate question names it | Answered after the move, Merge would fold rows of two accounts into one | Possible duplicate: answer that first |
| The new account already has a live record of the same format and id | It is the same row | Already in the other account |
| The new account has an undone record of the same format and id | The unique index on (`source`, `external_id`) counts it. Importing the file there again brings the row back | Its import there was undone |
| It looks like a row there that Merge couldn't join without losing something ("Duplicates") | The user can delete the typed one, or undo the import | Already in the other account |

Also refused, for the whole move: the same account, a closed or unknown account, and going between an on-budget and a tracking-only
account (categories would appear or vanish). The picker shows those accounts greyed out. Every household is its own database, so another
household's accounts can't be named at all; view-only people can't move.

Not a reason to refuse: approved, split, categorized, matched to a store order, or being in an account that syncs.

## What a move does

One command, `moveTransactions { rows: [{ id, version }], accountId }`, at most 500 rows, one action for Undo. A stale version refuses
all of it (409). For each row, through the row writers:

1. **The row** gets the new `account_id`, `user_touched = 1` (so undoing the import that brought it keeps it) and a
   `transaction.moved` event with both account ids. Date, amount, description, payee, category and its source, splits, memo, approval
   and store order stay. A hand-typed row becomes uncleared, since the mark was about the old bank; a file row stays cleared.
   `transfer_like` is worked out again, because it depends on the account's type.
2. **Its file records** (every one, undone ones too) are filed under the new account with a `record.moved` event: `account_id`, the source's
   account part (`file:<format>:<account>`) and the fingerprint. What the bank sent (id, date, amount, description, raw) is never touched.
   A row without an id whose fingerprint the new account already has takes the next free occurrence number.
3. **Duplicate questions** are asked where the table below says so. Open transfer questions on the row are closed, and both rows go back with `resting`.
4. **Transfer pairing** then runs again, as after an import, for the moved rows with no duplicate question that aren't approved, split or given a category by the user:
   linking clears a category, and a move never clears one the user chose. A learned pair links at once, as today, and a guessed category goes with it.
5. **Starting balances** of both accounts are recomputed.

### Duplicates

Each moved row is compared with the live rows of the new account, one to one, best score first. It uses the import's scoring, with the window for typed rows when one side is
typed and the cross-source window otherwise. Every pair is compared, two file rows of the same format included, except two typed rows.

Merge (`acceptSuggestion`) keeps `other_transaction_id`, copies date, amount, description and pending from the row it drops, and loses whatever the user did on that one. So a
question is asked only when nothing can be lost. *Worked on* means `user_touched` (before the move), approved, a memo, splits, an accepted store order, or linked to a
transfer (Merge would pass the link on and clear the kept row's category).

| Moved row | Row already there | What happens |
| --- | --- | --- |
| Typed or file | From a bank or file, posted, not worked on, not reconciled | Question; the moved row is kept |
| Typed | The same, but pending | Question; the moved row is kept |
| File, not worked on | Typed and not reconciled, worked on or not | Question; the typed row is kept |
| Anything else that looks alike | | The row is refused |

`acceptSuggestion` also starts refusing a *duplicate* question between two accounts, whatever raised it. Transfer questions are always between two accounts
and stay as they are. What the user does to a row after the question is asked is handled as for an import's question today.

The dropped row can still become a linked transfer before Merge is pressed: `pairTransfers` also tries every waiting row, whatever it is given. So when the kept row is approved, split or has a
category the user chose, `acceptSuggestion` no longer passes the link on; the other side goes back with `resting`. This holds for an import's duplicate questions too.

### Why the records move too

The file belongs to the other account, so its ids and fingerprints do as well. Importing that file, or a later one, into the right account
recognizes the rows as already there. Leaving the records under the old account would be worse than a duplicate: ids are only unique within
one account, so the old account's own file could "recognize" a moved row and overwrite it, or drop its own row as already imported.

### The remembered file settings

An import profile remembers which account a file goes to, and a remembered file imports without a question. After a move that would quietly add the
rows to the old account again. So a preview whose account comes from a profile isn't `ready` when a file row of that format was moved out of that account since the profile's `last_import_at` (a
standing `transaction.moved` event). It asks for the account, with the remembered one filled in and the reason "You moved rows from this account to
Riverstone CU Visa". Importing sets `last_import_at`, which ends it. The profile itself isn't changed. Someone who still picks the old account gets the rows there again, shown as new.

Correcting a profile with "apply again" (`updateProfile` with `reapply`) skips records with a standing `record.moved` event, in both accounts: they were read with the old account's columns and signs, and the new
account's settings would misread them. If the new account's settings are corrected this way, a file without ids that holds the moved rows may then show them as
new or as possible duplicates.

A sync of the new account that returns the same purchase matches the moved row as it matches any file or hand-typed row today.

### Starting balances

`openingAmount` and `inStartingBalance` take a row as counted when it existed at the time the balance was worked out. They must also ask whether
it was **in this account** then (its `account_id` at that event, read the way `then()` reads amounts):

- A row that came in later was not counted. A file row dated before the new account's coverage comes out of its starting balance, as if
  imported there, so the total doesn't change; a hand-typed one changes the total, as if typed there.
- A counted row may not leave (refused above), so no account has to work out a figure without it.

A file imported whole into an empty account made that account's starting balance and bank balance too. There the fix is to undo the import
and import the file into the right account; the refusal is what leads there. A bank balance that a wrong file set isn't moved: the next sync or file
corrects it.

### Undo

The ordinary undo of the action, then both starting balances are recomputed in it (the amount; a date alone is left as it is, so that older actions can still be undone). It is refused, with a reason and nothing changed, when since the move:

- the row got a record or a merge the move didn't bring (a sync, another file, an answered duplicate question), or was reconciled;
- a starting balance was created in either account, with or without the row;
- the old account got a record with the same format and id, or the same fingerprint, undone ones included;
- the import that brought the row was undone;
- the old account was deleted, closed, or switched between on budget and tracking only.

Version and field conflicts are caught as usual. Check these before writing: `undoAction` doesn't turn a constraint error on an update into a refusal.

**There is no Redo of a move.** Between the undo and a redo the file may have been imported into the right account, or a starting balance worked out with the row, and a redo replays
the change without a move's checks. `undoAction` refuses to undo the undo of a move ("Move them again instead"), and undoing a move empties
the web app's redo list. Moving again runs every check.

Redo of any other action is refused when a transaction it changes is now in another account than when the action first ran. Otherwise reconciling a moved row, undoing both and redoing
the reconcile would mark it reconciled in the old account.

Undoing an older action must not reach across a move either: `undoAction` refuses a reversal that would leave two rows of one account linked as a transfer.

Undoing the import that brought a moved row keeps the row in its new account, like any row a person changed.

## Preview

The dialog shows both totals before and after, how many may already be there, and which rows stay and why. The core runs the same command and
rolls it back (as `previewRetailOrders` does), so the preview and the move can't disagree. The command takes only the rows the
preview said would move; one that has become refused since then refuses the whole command.

## Screens

- **Move…** in the bar for selected rows, on desktop. It opens the dialog with no account chosen; the button is off until one is.
- **Account** in the details panel, on desktop and phone alike, for a single row. It looks like any settled value (plain text, an outline on hover
  and focus) with a chevron, and opens the same dialog, full screen on a phone. With this field there, the panel's header shows only the date. View-only people and a
  starting balance get plain text.
- A row that can't move opens the dialog too, which names the row and the reason and has only Close. Nothing is said about it in the panel itself: most
  rows are synced, and a reason on each would be noise.
- The reasons that don't depend on the other account show as soon as the dialog opens. When every row is refused the dialog lists them and has only Close. While it loads, the totals show "…".
- Afterwards the toast says "Moved 6 to Riverstone CU Visa" with Undo, and the list stays where it was.
- History says "You moved it from Everyday Checking to Riverstone CU Visa".
- Reuse `Modal`, `Button`, `Field`, the native select and the existing toast and duplicate question. No new component.

## Left out

Moving synced rows, moving part of a split, moving between on-budget and tracking-only accounts, moving rows that a starting balance counted, selecting several rows on a phone, and
an assistant tool for it.
