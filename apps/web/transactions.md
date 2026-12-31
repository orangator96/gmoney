# The Transactions screen

- `src/transactions/` is the Transactions screen. `index.ts` is its only public entry (the screen, and the `Run` and `Batch` types its
  commands take); a test in `test/boundaries.test.ts` fails on an import that reaches past it.

  | File | Holds |
  | --- | --- |
  | `TransactionsView.tsx` | the screen: cursor, selection, keyboard, adding, which rows show |
  | `Header.tsx` | title, count, search; tabs, review actions, the CSV download, row height and shortcuts (both from `../table`), Add |
  | `TransactionList.tsx` | the table, its column widths and filters; only visible rows are drawn (`../table/useRowWindow.ts`) |
  | `Row.tsx` | one row: in-place editing, the approve and Bank marks, the lines under it (questions, notes, what needs deciding) |
  | `CategoryCell.tsx`, `ClearedMark.tsx`, `RowQuestions.tsx`, `SplitEditor.tsx`, `SourceMark.tsx` | what a row's cells show and ask; the category control and Bank mark, which the details panel uses too |
  | `StoreOrder.tsx`, `OrderSection.tsx` | what a row, its split guess and the details panel say about a store order |
  | `AddRow.tsx`, `TransactionDetail.tsx` | the add row (and small-screen form); the details panel |
  | `MoveDialog.tsx` | moving rows to another account: the server's preview, then `moveTransactions` with the rows it named |
  | `MergeDialog.tsx` | two checked rows that are one transaction: which stays, then `mergeTransactions` |
  | `DeleteDialog.tsx` | the question before deleting a bank's or a file's rows, or a side of a transfer (other typed rows go without one). `otherSides.ts` fetches the sides it offers to delete too |
  | `Guesses.tsx` | "Compare guesses" in the details panel: closed until asked for, keyed by the row so another row starts closed; Use on a line categorizes the row |
  | `RuleIdeas.tsx`, `bulk.ts`, `BulkBar.tsx` | Glen's rule cards; actions on many rows, and their bar |
  | `PhoneList.tsx`, `PhoneHead.tsx` | the list on a phone, and the search and filters it puts in the phone's bar |
  | `ColumnFilter.tsx`, `EmptyText.tsx` | one column's filter and the empty list's words, shared by the table and the phone |
  | `rowState.ts`, `transfers.ts`, `types.ts` | what a row's state allows and how its payee reads; transfer wording; command types |

- **Sorting** (`sorting.tsx`): a heading sorts, reverses, then returns to newest first. The sort lives in `App` beside the
  filters and starts the list over. A hidden column's sort and a phone show a chip; a phone picks it in the filter dialog.
  While sorted, `keepInPlace` also holds edited rows the server still lists, or a row would jump while being worked on, so
  anything that edits a row from the list has to `keep` it first.
- **Unapprove** is the gray check in the table, U, the details' button, and the bulk bar when every checked row is
  approved. The phone list's check does nothing, so a stray tap takes nothing back.
- A loaded list belongs to the account and tab it was asked for (`sameList` in `App.tsx`). Until this one's arrives the
  view gets an empty list with `loading`, never the previous rows, counts or total. An answer is applied if it is for the
  query now showing, even when a newer request is on its way, or a slow server that keeps reporting changes would never
  show the list.
- Approving and unapproving mark the row's check at once (`saving`), until the save is answered; the answer itself is
  then drawn (`answered`), since a row leaving To review is fetched again only afterwards. A failed refresh after a save is
  not a failed save. A
  refused or lost save says "Couldn't approve …" and the check goes back. A second press meanwhile sends nothing.
- A category control that may be cut off uses `ui/tip-button.tsx`, not `title`: the browser's own tip is late or missing in
  Safari and never shows on a touch screen. It shows on hover, focus and a held finger, which doesn't open the picker.
- **Speed is the point of Transactions** (the bar is YNAB): keyboard first, type to filter, only visible rows drawn. A row
  click only moves the cursor; D or the details button opens the details panel.
- A row is approved only by approving it (A, Enter, the check, Approve). Choosing a category, a transfer or "Uncategorized",
  on a row or for many rows, never does: the category is often not the last thing to do on a transaction. The picker opens
  with nothing chosen (Enter closes it, Tab goes on).
- An approved row's category has no dashed box or guess mark, however it was chosen.
- The rename field starts from the name on screen (`payeeName`), which for a check, or a transfer with no payee, isn't the stored one.
- A linked transfer shows its payee like any row, and the other account in the category column ("To …", "From …"):
  two transfers between the same accounts are told apart by their payees.
- "To …" or "From …" in the category column goes to the other side, on its account's page with its details (`onGoTo`).
- "Split between categories…" in the picker opens the split editor under the row.
- In the category picker Tab completes the highlighted category's path, so a subcategory's name can be typed straight after it, and
  a second Tab picks and moves to the next row. Enter stays the one-key pick. On a touch screen, the + on a category that
  can hold one does what the first Tab does.
- A suggestion from a store order has its own box mark. A split with a part that has no category has a plain box, names
  that part first, and approving opens the editor. The editor keeps each part's item names as its memo.
- A row with `possible_order` carries a dashed "Order?" mark after its category (the words and box on a phone, the words on
  a wide table, the box alone where the Category column is narrower). The details panel offers it (`possibleOrder`, Attach or
  Not this one). It is not the row's order until attached.
- The details panel fetches again when a row's `store_order` or `possible_order` changes: attaching or taking an order off
  leaves the row's version alone.
- Guesses are shown with where they came from: ↺ last time, § a rule, ↧ imported, gold ✦ Glen (a model or similar rows). There is no separate suggestions
  screen; they wait in To review.
- A new row starts as money out. Typing `+` in the amount picks In and `-` picks Out; the sign isn't kept in the box. Editing a saved row's
  amount in place is signed instead: plain is money in there.
- Under 1280px the add row becomes a small form: narrower than that, its fields are too small to read. Opening it closes the
  details panel, and details opened while adding float over the table, which keeps its width.
- The add row is two `<tr>`s, Memo on the second. Tab is handled so it still reaches Memo straight after the category (`tabThrough` in
  `AddRow.tsx`): a new control in either line has to be an `input`, `select` or `button` to be in that order.
- `TransactionsView.tsx` alone decides the table's layout (`docked`, `pinned`, `full` from 1400px, `mid` from 1280px, else `narrow`), and so whether
  the details panel sits beside the table (`.with-panel`) or floats. Under 1400px it floats unless the panel's Pin is on
  (offered from 1200px, remembered in this browser): `pinned` has a narrower panel and no Bank column. Don't restate it as a media query or `:has()`: the two drift apart.
  Docked, the table drops the Account column and the details button. A column that goes away is not rendered, never hidden with CSS, or
  `colSpan` leaves a gap; `Row.tsx` counts the columns the same way for its lines.
- Up to 1023px there is no table: `PhoneList.tsx` draws 64px rows with no checkboxes, a tap opens the details over the whole screen, and
  Split closes them to show the editor under the row. What goes under a row comes from `rowAsks` (`RowQuestions.tsx`) in both, so a new
  question reaches both.
- **Merge…** is on the bulk bar for two checked rows of one account and amount with no open question. The dialog offers the
  row that would lose most as the one to keep; the server refuses what can't merge. Not on a phone, which has no checkboxes.
- **Move** opens from the bulk bar and from the details' Account field. The dialog works nothing out: totals, what stays and why
  come from `api.movePreview`. Only its greyed-out accounts are judged here. A move is never redone, so its undo entry has
  `noRedo` (`src/undo.ts`) and undoing it empties the redo list.
- **Find it** (`FindTransfer.tsx`) opens from a waiting row's line through `h.find`; the view holds which row. It shows the
  server's candidates and links only those with no difference.
- A row is one `<tbody>`: the row, then a `<tr>` for each kind of line under it. The virtualizer measures the whole `<tbody>`, and a row's
  height estimate in `useRowWindow` is for a row with no line. While a transfer or duplicate question is open, the category is plain text.
- The `?` and Escape keys ask `Shortcuts` through a ref: an open popover closes itself on Escape, so nothing behind it may act on that key.
