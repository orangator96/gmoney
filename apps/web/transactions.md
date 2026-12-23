# The Transactions screen

- `src/transactions/` is the Transactions screen. `index.ts` is its only public entry (the screen, and the `Run` and `Batch` types its
  commands take); a test in `test/boundaries.test.ts` fails on an import that reaches past it.

  | File | Holds |
  | --- | --- |
  | `TransactionsView.tsx` | the screen: cursor, selection, keyboard, adding, which rows show |
  | `Header.tsx`, `Shortcuts.tsx` | title, count, search; tabs, review actions, the CSV download, row height, Add; the shortcuts popover |
  | `TransactionList.tsx` | the table, its column widths and filters, and `useRowWindow` (only visible rows are drawn) |
  | `Row.tsx` | one row: in-place editing, the approve and Bank marks, the lines under it (questions, notes, what needs deciding) |
  | `CategoryCell.tsx`, `ClearedMark.tsx`, `RowQuestions.tsx`, `SplitEditor.tsx`, `SourceMark.tsx` | what a row's cells show and ask; the category control and Bank mark, which the details panel uses too |
  | `StoreOrder.tsx`, `OrderSection.tsx` | what a row, its split guess and the details panel say about a store order |
  | `AddRow.tsx`, `TransactionDetail.tsx` | the add row (and small-screen form); the details panel |
  | `Guesses.tsx` | "Compare guesses" in the details panel: closed until asked for, keyed by the row so another row starts closed |
  | `RuleIdeas.tsx`, `bulk.ts`, `BulkBar.tsx` | Glen's rule cards; actions on many rows, and their bar |
  | `PhoneList.tsx`, `PhoneHead.tsx` | the list on a phone, and the search and filters it puts in the phone's bar |
  | `ColumnFilter.tsx`, `EmptyText.tsx` | one column's filter and the empty list's words, shared by the table and the phone |
  | `rowState.ts`, `transfers.ts`, `types.ts` | what a row's state allows and how its payee reads; transfer wording; command types |

- **Speed is the point of Transactions** (the bar is YNAB): keyboard first, type to filter, approve in the same motion, only visible rows drawn. A row
  click only moves the cursor; D or the details button opens the details panel.
- A row is approved only by a deliberate act. The category picker opens with nothing chosen (Enter closes it, Tab goes on), and
  choosing "Uncategorized", there or for many rows, never approves. Picking the first option by default once approved rows
  people only tabbed past.
- In the category picker Tab completes the highlighted category's path, so a subcategory's name can be typed straight after it, and
  a second Tab picks and moves to the next row. Enter stays the one-key pick.
- A suggestion from a store order has its own box mark. A split with a part that has no category has a plain box, names
  that part first, and approving opens the editor. The editor keeps each part's item names as its memo.
- The details panel fetches again when a row's `store_order` changes: taking an order off may leave the row's version alone.
- Guesses are shown with where they came from: ↺ last time, § a rule, ↧ imported, gold ✦ Glen (a model or similar rows). There is no separate suggestions
  screen; they wait in To review.
- A new row's amount has no Out/In control: plain or `-` is money out, a leading `+` is money in (`typedAmount` in `AddRow.tsx`). The sign
  beside the box is a button that flips it, for phone number pads with no `+`. Editing a saved row's amount in place is still signed:
  plain is money in there.
- Under 1280px the add row becomes a small form: narrower than that, its fields are too small to read. Opening it closes the
  details panel, and details opened while adding float over the table, which keeps its width.
- The add row is two `<tr>`s, Memo on the second. Tab is handled so it still reaches Memo straight after the category (`tabThrough` in
  `AddRow.tsx`): a new control in either line has to be an `input`, `select` or `button` to be in that order.
- `TransactionsView.tsx` alone decides the table's layout (`docked`, `full` from 1400px, `mid` from 1280px, else `narrow`), and so whether
  the details panel sits beside the table (`.with-panel`) or floats. Don't restate it as a media query or `:has()`: the two drift apart.
  Docked, the table drops the Account column and the details button. A column that goes away is not rendered, never hidden with CSS, or
  `colSpan` leaves a gap; `Row.tsx` counts the columns the same way for its lines.
- Up to 1023px there is no table: `PhoneList.tsx` draws 64px rows with no checkboxes, a tap opens the details over the whole screen, and
  Split closes them to show the editor under the row. What goes under a row comes from `rowAsks` (`RowQuestions.tsx`) in both, so a new
  question reaches both.
- A row is one `<tbody>`: the row, then a `<tr>` for each kind of line under it. The virtualizer measures the whole `<tbody>`, and a row's
  height estimate in `useRowWindow` is for a row with no line. While a transfer or duplicate question is open, the category is plain text.
- The `?` and Escape keys ask `Shortcuts` through a ref: an open popover closes itself on Escape, so nothing behind it may act on that key.
