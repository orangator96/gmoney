# What changed

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsChange`, `ReportsChangePhone`; moving in `docs/mockups/reports-motion.html`. The third report: money
out in one stretch of time against another, by category, and why. Counting, accounts, the address (`/reports/what-changed?dates=…&against=…`), lists behind numbers and
pinning are those of [spec.md](spec.md). Money in isn't compared.

## The two ranges

- **Now** is the report's dates, cut off at today, so a month in progress is compared with the same days of another.
- **Against** (`against=`):
  - `before` (the default), the period before. Ranges of whole calendar months or years, and those that start on the 1st and end today, step back by that many months. A range that ends
    on a month's last day ends on the last day there too; otherwise the day stays, or is the month's last when it's shorter (03/30 against 02/28). Any other range uses the same number of days just before it.
  - `last-year`, the same dates a year earlier, with the same rule for month ends.
  - `average-3` and `average-12`, the average of that many periods before, each found as `before` finds one.
  - two days, `2026-10-01..2026-10-23`.
- The button names the choice and its days. With This month it reads "Last month", with This year "Last year"; an average reads "Average of 3".
- All time has nothing before it, so this report shows This year in its place; the setting stays as it was for the other reports. "By" and a chosen category don't apply either.
- When the accounts' first counted row is later than the start of an earlier range, a line says "Nothing before 11/09/2026". When there is nothing in it at all, the page says "Nothing to compare with" and
  shows only the figures for now. An average uses only the periods that lie fully after that row, and says how many ("Average of 2").

## Why

Worked out from the rows, never by a model, for each top category (and Uncategorized, and each tracking account on the out side) and in it each payee, "No payee" too, from the parts under that category.
`n` is how many transactions have a charge there, `A` what the charges add up to, `B` what refunds add up to (zero or below); 0 is before, 1 is now.

- `n0 = 0` and `n1 > 0`: all of `A1` is **New** if the payee has no counted row in these accounts before Now starts, else **Not last time**.
- `n1 = 0` and `n0 > 0`: `−A0` is **Not this time**.
- Both above zero: `often = round((n1 − n0) × A0 / n0)` in whole cents, **More often** or **Less often**; the rest, `(A1 − A0) − often`, is **Costs more** or **Costs less**.
- `B1 − B0` is **Refund**.
- So a payee's reasons add up to its change, payees to their category's change, and categories to the report's, to the cent.
- **Against an average** counts don't divide evenly, so there is no "often" or "costs": a payee is New, Not last time, Not this time, **More** or **Less**. Each payee's average is rounded to a cent, and
  categories and totals are sums of those, so everything still adds up.
- A payee shows one tag, its largest reason without signs (on a tie, the first in the order above). A category's *Biggest reason* is the payee with the largest change in the category's own direction, with that payee's tag and change; none when nothing changed.

## The page

- **Figures:** money out now, and the difference ("More than" or "Less than" the other range; "Same as" at zero).
- **Steps chart:** a bar for before, a step per category, a bar for now. Categories with a change, most added first and most saved last; at most 8, the smallest changes together as "Other (n)" where its sign puts it. A step up is `--spend`, down is `success`.
  When both totals are above zero and the steps are small beside them, the scale starts above zero and the two bars show a break; it never starts above the lowest level drawn.
  Pointing at a step or a row lights both. Clicking opens the row.
- **Table:** in the same order, with categories that didn't change among them. A row opens its payees: "2 → 4 times, $41 each" (averages in whole dollars), the tag and the change; those with none are one line, "2 with no change".
- **Clicks:** an amount opens its own range's transactions. A payee opens those of now, or of before when there are none now. Against an average, the average opens nothing.
- **Phone:** the steps are rows, each with its bar where the last one ended. Tapping one opens its payees as a page (`inside=<id>`, as in [money-flow.md](money-flow.md)).
- **Tile:** half (the default) or full: the three or five largest changes and the difference. No quarter, no Show, no "By"; the settings have Against.
- The steps draw one after another when the page opens and when the dates change, 2 seconds at most, with the rules in [play.md](play.md).

## Core, server, Glen

- `whatChanged(db, { dates, accounts, against }, { today })` in the core, on the same walk as `moneyReport` and with its total for the same days. `GET /api/reports/what-changed`.
- A tool `what_changed` for Glen and MCP clients, with the ranges, categories, payees and reasons, and the tile in the answer as `in_and_out` has. It answers "why did I spend more this month?". Glen repeats the reasons and doesn't add any.
  Its data classes are those of `in_and_out` and payee names.

## Tests

1. Ranges: this month on the 1st, 23rd and last day; 02/28, 02/29, 03/30, 03/31; a whole month, quarter and year; 10 hand-picked days; today before the range's end.
2. Reasons: each one alone; more often and costing less at once; a refund only; a split over two categories; no payee; New against Not last time; amounts that don't divide.
3. Sums at every level, for a year of generated rows, against each choice. The totals equal `moneyReport`'s, except against an average.
4. History that starts inside the earlier range, or after it.
5. The chart's order, Other, and its scale with a total at or below zero.
6. Glen's eval: "why did I spend more" names the largest reasons.
