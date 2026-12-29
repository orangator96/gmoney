# Reports: In and out, its tiles, and Ask Glen

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards in `docs/mockups/`: `Reports`, `ReportsStates`, `ReportsToday`,
`ReportsTiles`, `ReportsPhone`, `ReportsGlen`, and `ReportsArrange` (a later step). Sizes, color and components: `docs/agents/ui.md`.

The first report: what came in, what went out and on what. Every report has a full page and a small summary tile, and each person pins the
tiles they want to Today. Not here: a budget, reports by payee or person, comparing years, exports.

## What counts

One rule for the page, the tiles and Glen. Whole cents everywhere; screens show whole dollars with the exact amount in the `title`.

- **Never:** linked transfers, whichever accounts are chosen; starting balances; deleted rows.
- **Rows that look like one side of a transfer are left out:** state `awaiting`, `expected`, `before_history` or `suggested`, unless the person chose the
  category or split, or approved the row with one. A guessed category isn't enough: a card payment would count on top of the card's
  purchases. That exception never applies to a tracking row, whose stored category means nothing. The report says how many rows were left out and their size, the sum of their amounts
  without signs (both sides of a suggested pair count). Rows older than history (`BEFORE_HISTORY`) are settled, so they are in neither figure.
- **In:** rows and splits under Ready to Assign, and uncategorized money into an account that isn't a credit card.
- **Out:** every other category, net. A refund lowers its category on the day it arrived, so a category can be below zero. Uncategorized
  money out counts; uncategorized money into a card lowers it.
- So in minus out always equals the sum of the rows counted.
- Pending rows count. A row not approved counts as uncategorized, and the report says how much is waiting
  ([unapproved](../2026-12-28-unapproved-uncategorized/spec.md)).
- **Tracking accounts** take no categories, so each is its own line under "Tracking accounts", once under Money in and once under Money out when it has both. Sides go
  by sign: positive is in (dividends, interest, an employer's contribution), negative is out (fees). Two exceptions:
  - A loan account works like a card: positive rows lower its out, because a payment whose other side wasn't found isn't income.
  - In a tracking-only investment account, purchases and sales (`activityKind`) don't count: the money only changed form. A row whose kind isn't
    clear counts. An investment account on budget follows the ordinary rules.

## Settings of a report

`{ dates, accounts, by, categoryId?, against?, payees?, levels?, chart? }` (`against` only for What changed, step 8; `payees` from step 6, [ring.md](ring.md); `levels` is All levels, [money-flow.md](money-flow.md); `chart` from step 6b, [stacked-bars.md](stacked-bars.md)), the same shape for the page, a tile and Glen.

- **Dates:** This month (the default), Last month, Last 3, 6 and 12 months (this month and the ones before it), Year to date, This year, Last year, All, or
  From and To. Year to date (`year-to-date`) ends today, and its period before is 01/01 to the same day last year (02/28 for 02/29); This year runs to 12/31, so its columns don't move. A preset is stored as a preset, so it moves with the calendar. All (`all-time`) starts at
  the first counted row and ends today.
- **Accounts:** On budget (the default), All, Tracking only, or any ticked accounts, grouped as in the sidebar, where a heading ticks its group. A preset
  follows accounts added or changed later; a hand-picked list doesn't. Presets include closed accounts, which the picker lists last. A deleted account
  drops out of a list; an empty list means On budget.
- **By**, the time axis, separate from the dates: Automatic, Day, Week, 2 weeks, Month, Quarter, Year.
  - The intervals are one list in the core (id, how to step to the next start), so adding one is one entry there and a label in the web app. Weeks and 2 weeks count from the first day of the
    range; the others follow the calendar, cut off at the range's ends.
  - Automatic: up to 31 days by week, up to 12 months by month, up to 5 years by quarter, else by year.
  - **Too many:** at most 62 intervals (a pair of bars each), or 400 on a running total. An interval over that is disabled, with the reason in its `title`. If a stored
    choice goes over later (All by month, years on), or a narrow chart leaves a pair of bars under 8px, the next longer interval is
    drawn. The stored choice stays, and the label names the interval drawn.
- **Category** (for Glen, step 5; `category=<id>` in the address): the report for one category and those under it, shown as a chip that can be taken off, until step 6 puts
  the "All categories" button in its place.
- **One owner:** the core turns presets, intervals and limits into days. The answer holds the resolved days, the interval drawn, and which intervals are allowed and why not.
  The web app only has labels and sends presets by name; the register's own `DatePreset` stays a separate list, which gains Year to date and All. `test/web-types.test.ts` keeps the names in step.
- **The address holds them**, so a report can be linked, reloaded and gone back to:
  `/reports/in-and-out?dates=last-6-months&accounts=on-budget&by=week`, `dates=2026-07-01..2026-09-15`, `accounts=<id>,<id>`. `route.ts` alone reads
  and writes it, and it is the first route that keeps its own query. A change replaces the entry, so Back leaves the report. A value it can't read falls back to the default.

## Tiles

- **A tile is a report with its settings, a visual and a width**, so one report can be pinned several times. It names its settings, and
  a click opens the report with them. Changing the report afterwards never changes the tile.
- **Pin to Today** on the report adds a tile with what's on screen (Bars, half width); the toast has Undo. It can be pressed again for another.
- **Tile settings**, the button in the tile's corner: dates, accounts, visual, by, width, and Remove (with Undo). Full screen on a phone.
- **Visuals:** *Bars* (the default), in and out on one scale; *Over time*, a pair of bars per interval; *Running total*, money out adding up through the
  range, with the period before it in gray (the same number of months, or of days for custom dates; none for All); *Spending* (step 6b), stacked bars by category. "By" is hidden for Bars.
- **Widths:** full, half, quarter. Quarter is for Bars only; choosing another visual makes it half. Today's tiles sit on four columns. Measure the
  space, not the window (Ask Glen can be docked beside it): under 1000px a quarter becomes a half, under 640px a half becomes full.
  On a phone two quarters share a row, with each amount above its bar; every other width fills the row.
- No bar for zero. Money out below zero (refunds) has no bar and a minus amount.
- To start with, In and out is pinned at full width, This month, On budget. A person who removes every tile keeps none. At most 12.
- **Stored** per person and household in `users.db`, so every device shows the same. Table `report_settings` (`user_id`, `household_id`, `last` and
  `tiles` as JSON, `updated_at`), like `visits`: a migration, removed with the person or household. `last` is what the sidebar's Reports opens, from step 6 on without a chosen category. The
  server checks the JSON's shape. `PUT` writes only the fields it's sent, so remembering `last` on a phone never touches the tiles. A view-only
  member can save theirs (`PERSONAL_WRITES` in the server); an API token can't. For `tiles` the newest save wins. Delete the rows where `visits` rows are deleted: `removeMember`, `removeUser`, `forgetHousehold`.
- In the web app a report is an entry in one list: id, name, page, tile, default settings. Today, pinning and Glen know only that list.
- **Later step, arranging Today** (`ReportsArrange`): an Arrange button, then move, remove and add cards, the built-in ones too, by dragging or
  the keyboard. "Needs your review" stays first. Until then tiles sit in the order they were pinned.

## Core and server

- `packages/core/src/report.ts`. One function walks the counted rows and gives each part its category, its amount and its side (in or out).
  `moneyReport` and `summarize` both add up what it gives, so there is one calculation. The rule in SQL sits next to `TRACKING`.
  Purchases and sales need `activityKind`, which is JavaScript: register it as a SQLite function wherever a ledger is opened (`openDb` and `openDbReadOnly`), so lists, counts and paging
  use the same rule. No index, trigger or stored column may use it, or the file couldn't be opened elsewhere.
- `moneyReport(db, settings, { today, before })`, where the settings are `{ dates, accounts, by, categoryId }`: totals; in and out per interval; per category its parent and its amount per table column;
  counted and unapproved rows; left-out rows and their size; the running total of the period before, when asked. It reads only. The budget will
  read its category-by-month amounts.
- `summarize` changes with it: possible transfers no longer count, and a refund lowers money out instead of counting as money in. With
  `includeTransfers` the transfers left out by the rule are added by their sign, as today. A query that names an investment account
  no longer counts its purchases and sales. Tests that expect a refund as money in (`packages/mcp/test/totals.test.ts`) change on purpose.
- `TransactionQuery` gains `counted`, so the list behind a number holds exactly the rows that make it:
  - `counted: "all" | "in" | "out" | "leftOut" | "unapproved"`: rows the rule counts; with a part on that side; left out as above; counted, not approved and not
    tracking. The page's "12 not approved, $340" and its list both use the last, not `status: "review"`, which also holds approved rows with a question.
  - `exactCategory: true` with `categoryIds` leaves out the categories below, for "Food, other".
  - With `counted`, `"uncategorized"` also finds splits that have a part with no category. The Uncategorized tab doesn't change.
  - A split row is listed whole, so the list can show more than the number, as with the category filter.
- `GET /api/reports/in-and-out` takes the settings, with dates as presets or days, and the person's local today. `GET` and `PUT /api/reports/settings` hold `last` and `tiles`.
- Everything reads one household through the session the request came with, like every other route.

## The report's page

- **Reports** in the sidebar and the rail after Transactions. The page's title is the report's name; with one report there is no list of reports.
- Dates and Accounts reuse the filter popover's parts, with Apply. "By" is a menu beside them.
- **Chart:** paired bars; hover and focus give the dates and amounts, and the chart has a text description. In is `success`. Out is a new color,
  `--spend` (#b9791a, dark #c98f1c), added to the UI guide: green beside red can't be told apart by some people.
- **Table:** Money in, Money out, its categories, Difference. Its columns are the chart's intervals, so "By" (beside the dates and accounts)
  sets both. With one interval each row has a bar. Uncategorized comes first when it has any, then the person's own order. Categories open one level at a time; a
  parent's own rows are a line named "Food, other" in it. Rows with nothing in the range are left out.
- **Every number opens Transactions**, All, with dates, accounts, category and `counted` set, passed in the app's state like the payees page does, with
  a chip "In this report" that can be taken off. "Not approved" and "possible transfers" open their lists the same way.
- Phone: tapping a bar shows that interval below and in the figures; tapping it again shows the range. Pickers fill the screen.
- Empty: "Nothing in these dates". Loading and errors look as they do in Store orders.

## Ask Glen

Glen never adds up. Today `spending_summary` and `net_change` both read `summarize`. After this:

- A new tool `in_and_out` takes a report's settings (dates as days or a preset, accounts, category, by) and returns `moneyReport`'s numbers. It replaces `net_change`, which answered
  the same question, for Glen and for MCP clients; note that in the release notes. `spending_summary` stays for payees and other filters, on the same calculation.
- `callTool` runs on the household ledger of the person's own session and only reads, so Glen sees what they can and no more. The tool lists its data classes; the
  consent for a cloud model is unchanged.
- **The answer shows the tile**, the same component as on Today, at the panel's width. The tool's result carries `forUser: { report, settings, visual }`, as
  `propose_changes` does: the app gets it, the model doesn't. `ask` keeps the tiles of the last two calls. The tile loads its own
  numbers through the person's session, and a click opens the report with those settings, so no link has to come from the model.
- Glen's tile uses Over time when the question is by an interval, else Bars. A category's tile has the category's name, its total and money out only.
- **Pin to Today** on the tile pins it as it is. Pinning by asking Glen in words is a backlog item.
- The conversation in `sessionStorage` keeps the settings and the days they meant then, not the numbers. The tile in an answer draws those days, so an old answer keeps its
  meaning; it says "This month" while the preset still means them, and the dates after that. Opening it opens those days too once they differ. Pin uses the preset, so the pinned tile moves on.
- An MCP client outside gmoney gets the numbers only.

## Tests

1. Counting: a split over two categories; a refund in a later month; a card payment that is linked, suggested, awaiting with a guess, and given a category; uncategorized
   money into checking and into a card; a dividend, a reinvestment, an unclear row; an unlinked loan payment; a tracking row that looks like a transfer and has a stored category; a pending and a deleted row. In minus out equals the counted rows' sum.
2. `summarize` and `moneyReport` agree for the same dates and accounts, by category and by month.
3. Every number equals the sum of its `counted` list, using each split's own part: a category, "Food, other", Uncategorized with a split part, a tracking account, not approved
   (the count), left out (without signs). The SQLite function agrees with `activityKind` on the same descriptions.
4. Presets on 01/31, 02/29 and 12/31. Each interval over ranges that start mid-week and mid-month: no day missed or counted twice. The limits, and falling back.
5. Settings are private to a person and household, survive a bad value, and go with the person or household. A token is refused, a view-only member isn't. Saving `last` leaves `tiles` alone.
6. The address round-trips each setting and survives a reload.
7. Glen: the tile's numbers match the text's source, the model never sees `forUser`, the eval questions about totals still pass.
