# core: reports

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## Rules and traps

**Money in and out** (`report.ts`, `report-dates.ts`, `docs/specs/2026-12-23-reports`)

- **What changed** (`report-changes.ts`, `docs/specs/2026-12-23-reports/what-changed.md`) walks the same rows and keeps only
  the parts on the out side, by top category and payee. Its ranges are `comparisonRanges`, not `periodBefore`: cut at
  today, stepped by months or days. It reads the whole history each time, for the first counted day and who is new. Against
  an average, a payee's figures are each rounded to a cent and everything above is a sum of payees, so it adds up, but the
  total can differ by cents from averaging the money report's totals. When there is nothing to compare with, it gives the
  total for now and no categories.

- Money in is what is filed in an income category (design/categories.md), and uncategorized money into an account that
  isn't owed on. Money in lines roll up as money out ones do, but stop at Ready to Assign wherever it sits.
- Which rows count is SQL beside `TRACKING` in `txquery.ts`, so the list behind a number (`counted`, `exactCategory`) holds
  the rows that make it. The side is decided twice, `sideOf` (report.ts) and `moneyIn` (txquery.ts): change both, with the
  test that compares each number with its list. The same goes for a row's parts (`somePart`): a split that no longer adds up
  to its row has an uncategorized rest, so in minus out still equals the rows.
- A row that only looks like a transfer is left out until the person chose its category or split, or approved it with one. A
  guess isn't enough, or a card payment would count on top of the card's purchases.
- `activity_kind` is a SQLite function that `openDb`, `openDbRaw` and `openDbReadOnly` add. No index, trigger or stored column
  may use it, or the file couldn't be opened elsewhere.
- `report-dates.ts` is the only place that turns presets, intervals and limits into days. An interval is one entry in
  `INTERVALS`.
- `moneyReport`'s `detail` adds `payees` on each side (categorized money of accounts on budget, so payees + uncategorized
  + tracking = the side's total), `payees` on each category line for its own rows only (add those under it to get its
  total), `periods` (an amount per interval drawn) on every line, and `whole` beside a chosen category. The rows without a
  payee are `payeeIds: ["none"]` in a query.

- A row not yet approved has no category in totals (`docs/specs/2026-12-28-unapproved-uncategorized`): `walkRows` gives it
  one empty part and keeps the saved ones in `stored`. `somePart` (txquery.ts) is its SQL twin; change both. The Transactions
  list, its category filter and tabs, learning and exports use the saved category. A `counted` list uses the counted one,
  except `counted: "unapproved"`, which lists what waits for a category and so uses the saved one (`waitingFor`).

**The list's order** (`transactionOrder` in `txquery.ts`)
- The list, paging, the window refresh (`through`) and the CSV all take their order from it. Newest first keeps the plain
  cursor; another order's cursor names its column and direction, and one from another order is `bad_cursor`. Apps don't build
  cursors: a page's `end` is the one to send back.
- A column sorts on what its cell shows, so a linked transfer sorts by its payee, and in the category column by "To …"
  or "From …" the other account. Text
  compares without case for plain letters only. Equal values list newest first.
- Sorting by anything but date reads the whole match for each page; there is no index, and 30,000 rows take milliseconds.

## Why it's built this way

| Choice | Why |
|---|---|
| A category's total holds only approved money, with the amount waiting said beside it | Guesses counted as if they were right. Approving is the one step that confirms a category. |
| Every report has a full page and a small summary tile, and each person pins the tiles they want to Today | Which numbers matter at a glance differs by person. A tile carries its own dates and accounts, so one report can be pinned twice, and opening it shows the same numbers (`docs/specs/2026-12-23-reports/`). |
| Money in and out is one calculation, read by the report, its tiles, Ask Glen and later the budget | Two would disagree. Possible transfers wait outside it, because a card payment would count on top of the card's purchases; refunds lower their category instead of looking like income. |
| Glen answers with the report's own tile, drawn from the days asked about | The number in the words and the number in the tile come from one calculation, and the model never writes a link or a chart. An old answer keeps its meaning after the month turns; pinning keeps the preset, so the pinned tile moves on. |
| Every report opens on the top-level categories, and deeper levels come one category at a time | Everything at once was too much to take in, so Money flow's **All levels**, which draws the whole tree, is a switch that starts off, for someone who asks to see it all. A button that stays on screen leads back out, the same on every report; a small ✕ above the charts scrolled out of sight on a phone. |
| A report's settings are in its address | It can be reloaded, linked and opened from a tile or an answer of Glen's the same way. |
| Why spending changed is worked out from the transactions (how often, how much each time, new payees), not written by an AI model | The reasons add up to the change to the cent, can be opened and checked, and work without AI. Glen repeats them. |
| A month in progress is compared with the same days of another month | Against a whole month, spending would always look lower until the last day. |

## Decided against

| Idea | Why not |
|---|---|
| Counting guesses in their category with a note beside it | The total would mix confirmed and unconfirmed money. |
| Counting a category the person chose before approval | Two rules for what counts. |
| A report's settings kept in the browser, or a tile that follows the report's last settings | A computer and a phone would show different tiles, and trying other dates on the report would change Today. Tiles are stored per person and household on the server. |
| Several categories open at once in a report | The figures, ring and bars all describe what is open, so with two there is no clear total or way back. The stacked bars already show categories side by side. |
| Accounts as streams in Money flow | Most people pay for the same categories from two or three accounts, so every category would split into thin streams with repeated names, in place of its subcategories. The Accounts setting shows one account's flow. |
