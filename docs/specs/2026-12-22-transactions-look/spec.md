# The Transactions screen's new look

Approved by the owner on 12/22/2026. Restyle the screen; change nothing it does. Boards in `docs/mockups/`: `TransactionsNew` (list and details),
`TransactionsNewAdd` (review, add row, selection), their `Dark` twins, and `TransactionsNewPhone`. Style rules: `docs/agents/ui.md`.

Two changes come first. Check that both are on `main`:

- `Transactions.tsx` split into smaller files. The names below (`Decision`, `SourceMark`, `CategoryCell`) are its components, wherever they live by then.
- Dates written mm/dd/yyyy everywhere, with forgiving typing, in `src/dates.ts`.

Work in `apps/web` only: no server, API or database change is needed.

## Sizes on a desktop

The boards are 1440px wide. These sizes hold from 1400px up; narrower windows are below.

Page padding 24px, 16px between blocks, 16px between table and panel. The panel is 360px wide. Payee takes the width that's left.

| Column | Details docked | Full width |
| --- | --- | --- |
| Checkbox, approve | 40 each | 40 each |
| Date | 96 | 108 |
| Category | 168 | 208 |
| Account | not rendered | 184 (not on an account's page) |
| Amount (right) | 104 | 160, room for Out/In in the add row |
| Bank (centered) | 88 | 96 |
| Details button | not rendered | 40 |

A comfortable row is 45px with its line (4px above and below its two lines of text), even with no bank description. A row with a question under it is
81px: the question starts 4px under the row's text, with 8px below it. A compact row is 32px, one line. The table header is 36px.

### Narrower windows

| Window | Layout |
| --- | --- |
| 1280 to 1399px | The table keeps its full width. Details float over it. Account is 144, Amount 160, Date 96, Bank 88; Payee and Category share the rest 4 to 3. The add row still fits |
| 1024 to 1279px | The same, without the Account column and with Amount at 104. Adding uses the form, not the row |
| 1023px and under | The phone's bar, menu and list (below) |

So docking moves from 1280 to 1400px, the add form's limit from 1100 to 1280px, and the phone layout's from 760 to 1023px. Keep each limit in one place.

## What changes

1. **Header.** Title, count, search, Add. Search's placeholder is "Search" and shows the `/` key. An account's page keeps its Account details link beside the
   title and its balance line under it.
2. **Tabs row.** Tabs with plain counts ("To review 72"). At the right: Select duplicates and Approve all (review only), the two row-height
   icons, the keyboard icon.
3. **Shortcuts** move from the page into a popover on the keyboard icon, which `?` also opens. All the shortcuts listed today stay listed and keep working.
4. **Status column.** The header is the filter button alone, named "Filter by status". On To review there's no status filter, as today: the header is empty, with
   "Status" for screen readers. Approve is as in the guide's patterns.
5. **Category cell.** Guess, empty and settled as in the guide. The `SourceMark` icons and their hover text stay as they are now. A transfer shows the
   two-arrow icon and "Transfer", with the account in its `title`.
6. **Questions** all move to a line under the row: transfer matches, "Transfer? waiting" with Not a transfer, duplicates ("Same as…?"), and the `Decision` rows. So do the notes
   without an answer ("Possible duplicate of…", "Other side of…?", "Transfer pair?", "Changed by bank"), as quiet text. Keep the app's words where the boards' differ. While a match or duplicate
   question is open, the category cell shows the row's category as quiet text, or nothing, and can't be edited, as today. In code it's a second `<tr>` in
   the row's `<tbody>` with a `colSpan`; the board overlays it only because of how the canvas works. Every answer offered today stays. A warning from the bank
   keeps its amber background.
7. **"Entered by hand"** goes from the row. The details panel still says it.
8. **Add row.** Two lines: the fields in their columns, then Memo under payee and category (under payee alone where there is no Account column, to leave the buttons room) with Cancel, "Save, add another" and Save at the right. The hint line goes: the
   keys are on the buttons. An error shows on the second line, before the buttons.
9. **Details panel.** Payee, amount, date and account on top; then the fields, As downloaded, History; then Approve and Split, and the quieter actions below
   (use the bank's description, and Delete on a hand-entered row). "Never changed by gmoney" goes.
   Approve shows whenever the row needs approving (`needsApprove`), which includes an approved row the bank changed since; otherwise Split stands alone. The Status field goes: Approve says it,
   and the Bank field has the row's own mark and button: Pending, Uncleared, Cleared or the lock with "Reconciled".
10. **Selection bar.** Same buttons and rules as now, including Merge and Select all matching, in the board's look.

Empty states, the loading row, the split editor, Glen's rule ideas, filter chips and the picker aren't drawn. Keep what they do and give them the guide's sizes and colors.

## On a phone, and up to 1023px

- The sidebar becomes a menu: a button in a 56px bar opens it as a dialog, and choosing a place closes it. This applies to every screen, so the bar also holds
  the page's title. Ask Glen, sync, the household, the user and redo
  move into the menu; undo stays in the bar. On Transactions the bar adds search, filter and Add.
- The table becomes a list, not a narrowed table: 64px rows with approve, payee and amount, then category, bank word and date. Tapping the row opens its details; approve
  and category keep their own taps. No checkboxes, row heights or Select duplicates here: a duplicate is answered on its row.
  On To review, Approve all sits in a line between the tabs and the list.
- On an account's page the bar's title is the account's name, and its balance line and Account details link sit above the tabs.
- Search opens in place of the title. Filter opens one full-screen dialog holding the same filters as the column headers.
- Adding is the full-screen form on the board; details fill the screen. Both keep their buttons in a bar at the bottom.

## Must stay true

- Only visible rows are drawn, and scrolling and typing are as fast as now.
- Every existing test passes, changed only where a label or its place changed on purpose. New tests: the shortcuts popover, a question line's answers, the phone
  list and menu.
- Old rules in `styles.css` that nothing uses any more are deleted. Other screens still use some of them: search before deleting.

The order of work is in `tasks.md`.
