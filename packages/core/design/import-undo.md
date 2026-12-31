# core: undoing a bank or file import

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- **Undoing a bank or file import hides rows rather than deleting them.** A row exists while an import that hasn't been
  undone reports it, a person edited it or an imported history added it, and importing it again brings back the same row. So a charge two sources
  reported survives undoing one, and the order of undos doesn't matter.

A row the person deleted is the exception: it stays deleted whatever imports report it. One an import brought back goes
again when that import is undone, unless another standing import has reported it since, which then holds it.

## Rules and traps

**Undoing a bank or file import** (`import-undo.ts`; history and store orders keep their own undo)
- A row from a bank or a file exists while an import that hasn't been undone reports it, a person edited it, or a
  history import added it (`heldByHistory` in `row-holds.ts`, also once the history is undone if a person's change to the row still
  stands: only the bank's records go then; rows the bank brought still go). Undoing hides it (`deleted`) and keeps its identity: its records stay, `gone` in an undone batch. Importing it again brings back
  the same row (`transaction.reimported`, which carries what `transaction.imported` does), so nothing has to be paired up
  and the order of undos doesn't matter. Known leftover: an amount corrected and corrected back, with four imports undone
  oldest first, can leave an amount no import left says. A hidden row's proposals are kept but not counted or listed as
  open. A record belongs to the import that first brought it, so a second sync from the same source that only saw it
  again doesn't keep the row. The exception: a record left standing by an undone import (an edited row) passes to the
  next import that sees it (`claim`, `importer.ts`).
- A row that stays never shows text only the undone import said: it takes a standing bank record's (posted before
  pending), and a payee named from the old text follows unless the row is the person's (`restoreText`).
- A file imported again whose row another source kept reattaches there, and changes the row only if the file now says
  something different.
- An **undone record** (`gone` and its batch undone) counts for nothing else: not "already imported", not a bank record,
  not in the detail panel. A query for a row's records uses `notUndone` (`history-records.ts`).
- A bank change to a posted row isn't taken back while another standing bank or file record has said the same since
  (posted, same date and amount, an event on that record after the change, written by a standing bank or file import):
  its own import wrote nothing on the row to keep it by. The change passes to the import that said it
  (`transaction.bank_update_kept`, in that import's batch, naming the event), so undoing that one takes it back, or
  passes it on again. A history undo matches and writes posted rows only.
  What a record says is read from the last standing import's event on it, not from the record: undo puts records back
  as it goes, which can hide a later import's word that repeats the undone one's. Putting the records back after the
  rows instead breaks the other order, where an earlier sync said what the row goes back to. Known leftover: the record
  itself can stay pending under a posted row, so the same purchase under a new bank id then makes a second row.
  A bank row coming back from an undone import posts a pending row even when its record is unchanged.
- Transfer links and suggestions the batch made are taken back only when one of the two rows goes.
- Separating a match (`unmatch`) whose record belongs to an undone import marks the new row `user_touched`: no import
  holds it, so the next one that claims the record couldn't take it away otherwise.
- `undoAction` refuses a reversal that would leave a standing record on a hidden row, or a row with only undone records.
  So the edit or reconcile that kept a row when its import was undone can't itself be undone.
- The starting balance (`openingAmount`): a row it counted and that was hidden since goes back into it, unless another
  row took its place (merged into it, or holding a record that was on it). It reads rows as they were from the events, so
  a change to a transaction's amount, pending or deleted must go through `updateRow`.
- Imports undone before this rule deleted their records, so their rows aren't recognized and their totals stay.

## Decided against

| Idea | Why not |
|---|---|
| Rebuilding a record from its events when an import is undone | It mended some records but newly left rows pending that the bank has posted. |
| Deleting undone rows, then pairing re-imported ones to them by date and amount | The pair breaks as soon as the bank corrects a row; keeping the row's identity needs no pairing. |
