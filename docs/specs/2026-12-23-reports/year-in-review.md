# Year in review

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026 from the working drawing `docs/mockups/reports-motion.html`. A short story of one year, with Glen the mascot, a tab beside the other reports.

- **Cards**, one at a time: a sentence, a large number that counts up, a line, a small chart by month. Next, Back, the arrow keys and a swipe; bars at the top show where you are. 520px wide, a whole screen on a phone.
- **From the numbers, not from a model.** The cards are fixed sentences filled from `moneyReport` for the year, by month, with `detail`. It works without any AI and sends nothing anywhere.
- **Which year:** the latest with at least 6 months that have counted rows, or another from a menu; no tab until there is one. The current year is up to today and says "so far", except in December's last week.
  Accounts are those chosen for the reports.
- **The cards, in order;** one whose rule finds nothing is left out:
  1. Opening, with Glen waving. When over 10% of money out is uncategorized, a line says how much, and opens it.
  2. *You kept* in minus out, and its share of what came in. Below zero: *You spent more than came in*, without a share when nothing came in.
  3. *(Month) was the big one:* the month with the most money out, and its two categories furthest above their own monthly average.
  4. *You spent on (category):* among top categories with at least 3% of money out, the one with the largest part of its year in a single month, if that is 25% or more; it names the month.
  5. *(Category) came to:* the second-largest top category of the year (the third when card 4 has that one), with its average a month. The largest is usually the home, which surprises nobody.
- Averages count the months with any counted row, the current one by its days as in [ring.md](ring.md). Uncategorized and tracking accounts are never the subject of a card. On a tie, the larger amount wins, then the person's order.
- A number opens its transactions, as elsewhere. Nothing is shared or exported. It can't be pinned.
- Glen's lines are short and never judge spending (`docs/brand/README.md`).
- Reduced motion: no counting up.

## How it is built

- All in the web app: `yearCards.ts` (the rules), `YearInReview.tsx` (the card), `useYears.ts` (which years there are).
- Which years there are comes from the report of all time by month, asked with `before=1` so that many years fit by month. A month
  is counted when money came in or went out in it.
- It is not a report in `registry.ts`, since it can't be pinned, so the server knows nothing of it.
- A chart shows January to December, with a month below zero drawn downward.

## Tests

1. Each rule: found, not found, a tie, a month below zero, a year with 6 months, nothing in.
2. Every number equals the report's for those days.
