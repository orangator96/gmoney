# The Transactions screen

- `src/transactions/` is the Transactions screen. `index.ts` is its only public entry (the screen, and the `Run` and `Batch` types its
  commands take); a test in `test/boundaries.test.ts` fails on an import that reaches past it.

  | File | Holds |
  | --- | --- |
  | `TransactionsView.tsx` | the screen: cursor, selection, keyboard, adding, which rows show |
  | `Header.tsx` | title, account line, search; tabs, row height, shortcut keys |
  | `TransactionList.tsx` | the table, its column filters, and `useRowWindow` (only visible rows are drawn) |
  | `Row.tsx` | one row: in-place editing, the Bank mark, what needs deciding under it |
  | `CategoryCell.tsx`, `RowQuestions.tsx`, `SplitEditor.tsx`, `SourceMark.tsx` | what a row's cells show and ask |
  | `AddRow.tsx`, `TransactionDetail.tsx` | the add row (and small-screen form); the details panel |
  | `RuleIdeas.tsx`, `bulk.ts`, `BulkBar.tsx` | Glen's rule cards; actions on many rows, and their bar |
  | `rowState.ts`, `transfers.ts`, `types.ts` | what a row's state allows and how its payee reads; transfer wording; command types |

- **Speed is the point of Transactions** (the bar is YNAB): keyboard first, type to filter, approve in the same motion, only visible rows drawn. A row
  click only moves the cursor; D or the details button opens the details panel.
- In the category picker Tab completes the highlighted category's path, so a subcategory's name can be typed straight after it, and
  a second Tab picks and moves to the next row. Enter stays the one-key pick.
- Guesses are shown with where they came from: ↺ last time, § a rule, ↧ imported, gold ✦ Glen (a model or similar rows). There is no separate suggestions
  screen; they wait in To review.
- Under 1100px the add row becomes a small form: narrower than that, its fields are too small to read. Opening it closes the
  details panel, and details opened while adding float over the table, which keeps its width.
- `docked` in `TransactionsView.tsx` alone decides whether the details panel sits beside the table (`.with-panel`) or floats. Don't restate
  it as a media query or `:has()`: the two drift apart. A column that goes away is not rendered, never hidden with CSS, or `colSpan` leaves a gap.
