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
| Another row was merged into it | Two rows' records and events would have to be untangled | Merged with another |
| The new account already holds the same file row (same format and id), or a reconciled row it would be a duplicate of | It is already there | Already in the other account |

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
2. **Its file records** are filed under the new account: `account_id`, the source's account part
   (`file:<format>:<account>`) and the fingerprint. What the bank sent (id, date, amount, description, raw) is never touched.
   Where the new account already has that fingerprint, the next free occurrence number is used.
3. **Open transfer questions** on the row are closed, and the other row goes back with `resting`. Pairing then runs again for the moved
   rows with the ordinary rules.
4. **Duplicates.** A moved row that looks like one already in the new account gets the ordinary duplicate question, never a merge. The
   same scores and windows as an import. The moved row is always `other_transaction_id`, the one kept, so Merge keeps the user's edits and takes
   the bank's facts from the row that was there. Two hand-typed rows aren't compared.
5. **Starting balances** of both accounts are recomputed.

### Why the records move too

The file belongs to the other account, so its ids and fingerprints do as well. Importing that file, or a later one, into the right account
recognizes the rows as already there. Leaving the records under the old account would be worse than a duplicate: ids are only unique within
one account, so the old account's own file could "recognize" a moved row and overwrite it, or drop its own row as already imported.

Importing the wrong file into the wrong account a second time adds the rows there again. The import's preview shows them as new.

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

The ordinary undo of the action. It is refused, with nothing changed, when since the move a sync or another file reported the row in its new
account, the row was reconciled there, or a starting balance was worked out with it. Version and field conflicts are caught as usual.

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
