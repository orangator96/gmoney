# What changed

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsChange`, `ReportsChangePhone`; moving in `docs/mockups/reports-motion.html`. The third report: money
out in one stretch of time against another, by category, and why. Counting, accounts, the address (`/reports/what-changed?dates=…&against=…`), lists behind numbers and
pinning are those of [spec.md](spec.md). Money in isn't compared.

## The two ranges

- **Now** is the report's dates, cut off at today, so a month in progress is compared with the same days of another. Hand-picked dates that all lie after today show "Nothing in these dates".
- **Its length** comes from the dates before the cut: This and Last month 1 month; Last 3, 6 and 12 months that many; Year to date, This and Last year 12 months; hand-picked days from the 1st of a month to
  the last of one, the months in them. Any other hand-picked range (01/01 to 06/15 too) has a length in days, counted after the cut.
- **One step back** moves both ends by that length. By months: a range that ends on a month's last day ends on the last day there too; otherwise the day stays, or is the month's last when it's shorter
  (03/30 against 02/28). So This year on 06/15 is 01/01 to 06/15 against the same days last year. By days: the same number of days just before.
- **Against** (`against=`):
  - `before` (the default): one step back.
  - `last-year`: 12 months back, whatever the length, with the same rule for month ends.
  - `average-3` and `average-12`: the average of the ranges 1 to 3, or 1 to 12, steps back. Each is counted from Now, never from the one after it (03/30 gives 02/28, then 01/30).
  - two days, `2026-10-01..2026-10-23`.
- This is new code in `report-dates.ts`. `periodBefore` there draws the running total's gray line by other rules (whole ranges, not cut at today); leave it as it is.
- The button names the choice and its days. With This month it reads "Last month", with This year or Year to date "Last year"; an average reads "Average of 3".
- All has nothing before it, so this report shows Year to date in its place; the setting stays as it was for the other reports. "By" and a chosen category don't apply either.
- When the accounts' first counted row is later than the start of an earlier range, a line says "Nothing before 11/09/2026". When the earlier range ends before that row (an earlier range the history covers but that holds no rows compares as $0), the page says "Nothing to compare with" and
  shows only the figures for now. An average uses only the periods that start on or after that row's day, divides by how many those are, and says so ("Average of 2"); with none, there is nothing to compare with.

## Why

Worked out from the rows, never by a model, for each top category (and Uncategorized, and each tracking account on the out side) and in it each payee, "No payee" too, from the parts under that category.
`n` is how many transactions have a charge there, `A` what the charges add up to, `B` what refunds add up to (zero or below); 0 is before, 1 is now.

- `n0 = 0` and `n1 > 0`: all of `A1` is **New** if the payee has no counted row in these accounts before Now starts, else **Not last time**.
- `n1 = 0` and `n0 > 0`: `−A0` is **Not this time**.
- Both above zero: `often = round((n1 − n0) × A0 / n0)` in whole cents, **More often** or **Less often**; the rest, `(A1 − A0) − often`, is **Costs more** or **Costs less**.
- `B1 − B0` is **Refund**.
- So a payee's reasons add up to its change, payees to their category's change, and categories to the report's, to the cent.
- **Against an average** counts don't divide evenly, so there is no "often" or "costs": with charges on both sides a payee is **More** or **Less**, `A1 − A0`. New, Not last time, Not this time and Refund work as above.
  `A0` and `B0` are each the average rounded to a cent (halves away from zero), a payee's average is their sum, and categories and totals are sums of payees, so everything still adds up. `n0` is above zero when any of the periods has a charge.
- A payee shows one tag, its largest reason without signs (on a tie, the first in the order above). A category's *Biggest reason* is the payee with the largest change in the category's own direction, with that payee's tag and change; none when nothing changed.

## The page

- **Figures:** money out now, and the difference ("More than" or "Less than" the other range; "Same as" at zero).
- **Steps chart:** a bar for before, a step per category, a bar for now. Categories with a change, most added first and most saved last; at most 8 steps, Other included, the smallest changes together as "Other (n)" where its sign puts it. A step up is `--spend`, down is `success`.
  When both totals are above zero and the steps are small beside them, the scale starts above zero and the two bars show a break; it never starts above the lowest level drawn.
  Pointing at a step or a row lights both. Clicking opens the row.
- **Table:** in the same order, with categories that didn't change among them. A row opens its payees: "2 → 4 times, $41 each" (averages in whole dollars), the tag and the change; those with none are one line, "2 with no change".
- **Clicks:** an amount opens its own range's transactions. A payee opens those of now, or of before when there are none now. Against an average, the average opens nothing.
- **Phone:** the steps are rows, each with its bar where the last one ended. Tapping one opens its payees as a page: `inside=<id>`, a history entry, which a wide screen ignores and a change of tab drops. It has the same "← All categories" button and heading as
  the other reports ([ring.md](ring.md)).
- **Tile:** half (the default) or full: the three or five largest changes and the difference. No quarter, no Show, no "By"; the settings have Against.
- The steps draw one after another when the page opens and when the dates change, 2 seconds at most, with the rules in [play.md](play.md).

## Core, server, Glen

- `against` joins the settings of a report ([spec.md](spec.md)), left out for the others: one of the four names, or `{ from, to }` as in `dates`; `a..b` in the address. The server's check of saved settings and tiles accepts it, so a pinned tile keeps its choice.
- `whatChanged(db, { dates, accounts, against }, { today })` in the core, on the same walk as `moneyReport` and with its total for the same days. `GET /api/reports/what-changed`.
- A tool `what_changed` for Glen and MCP clients, with the ranges, categories, payees and reasons, and the tile in the answer as `in_and_out` has. It answers "why did I spend more this month?". Glen repeats the reasons and doesn't add any.
  Its data classes are those of `in_and_out` and payee names.

## Tests

1. Ranges: this month on the 1st, 23rd and last day; This year on 01/15, 06/15 and 12/31; averages from 12/23, 03/30 and 03/31; 02/28, 02/29, 03/30, 03/31; a whole month, quarter and year; 10 hand-picked days; today before the range's end.
2. Reasons: each one alone; more often and costing less at once; a refund only; a split over two categories; no payee; New against Not last time; amounts that don't divide; against an average, a payee with only refunds, and one with both.
3. Sums at every level, for a year of generated rows, against each choice. The totals equal `moneyReport`'s, except against an average.
4. History that starts inside the earlier range, or after it.
5. The chart's order, Other, and its scale with a total at or below zero.
6. Glen's eval: "why did I spend more" names the largest reasons.
