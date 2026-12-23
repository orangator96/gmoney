# Money flow

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsFlow`, `ReportsFlowShort`, `ReportsFlowPhone`. The second report. Counting, dates, accounts, the address
(`/reports/money-flow?…`), lists behind numbers and pinning are those of [spec.md](spec.md).

- **Streams, left to right:** who the money came from, everything together, categories, the categories inside them, and where there's room, the payees. Widths are on one scale.
- **Not spent** is its own stream when more came in than went out. When more went out, a red stream "More out than in" joins on the left, so both sides
  always balance. It doesn't say where that money came from: a balance and a card's debt look the same here.
- **Refunds:** a category below zero can't be a stream out, so it comes in on the left as "Travel, refunded". A payer below zero goes out on the right
  the same way, "Acme Corp, returned". The figures at the top are In and out's own. A category with one below zero inside it isn't split; on a phone, going
  inside it shows its lines and amounts as a list, without streams.
- **Payers** are the in side's `payees` (its categorized money), then "Uncategorized" (its uncategorized line, whoever paid) and a line for each tracking account, under the account's name. The three never overlap. No payee is "No payee". A tracking account's money
  out stands among the categories.
- **Small ones:** two or more categories under 3.5% of everything together (the middle) each become "Other (3)", except Uncategorized, which is always last and by itself. Payers group by the
  same rule. At most 6 payers, 10 categories and 6 inside one; what goes over joins Other. Inside a category only that limit makes an Other, however small its lines are. A parent's own rows are "Food, other". A category with only one line inside it isn't split. No stream is thinner than 1.5px; labels keep 20px each.
- **Hover or focus** lights one stream's path and dims the rest. **A click** opens its transactions, like the numbers in In and out; Other opens
  a list of its members in place, and each opens its own. "Not spent", "More out than in" and the middle open nothing.
- **Payees, the last column,** are drawn when the chart is at least 1000px wide (it is 620px high then). A category's payees are those of the innermost category drawn, added up by payee over it and every category under it that isn't drawn; one with nothing inside it goes
  straight to its payees. Up to 3 lines each: all of them, or the two largest and "2 more", by net amount. The column holds a line per 24px of height; when there are more, the categories with the least
  money out go without payees until the rest fit. Not spent, Other and Uncategorized have none, nor a tracking account, nor a category where a payee is below zero. A payee paid in two categories stands in both.
  A click opens its transactions in that category (`payeeIds` and `categoryIds`, with `exactCategory` only for "Food, other"); "2 more" opens a list of them in place.
- **Accounts aren't in the picture.** The Accounts setting already shows one account's flow, and splitting each category by account would repeat the same names on thin streams.
- **Phone:** everything together, then categories. Tapping one shows what is inside it, then its payees at the deepest level, with a link to its transactions: `inside=<id>`, a history entry, which a wide screen ignores and a change of tab drops. The left side isn't drawn, here or
  in the half tile; when it has "More out than in" or a refunded category, the page lists those with their amounts under the figures. The tile leaves them out.
- **Tile:** half (the default) or full width; no quarter, and the tile settings hide Show and "By". Not spent, the three largest categories and Other, which holds Uncategorized too, here only; full width adds payers. Never payees. A row by itself on a phone.
- **Reports** gets tabs under its title, one per report; dates and accounts stay when switching. The title becomes "Reports". "By" and a chosen category don't apply here and stay as they were on In and out.
- **Screen readers and print:** a table with the same names and amounts, visually hidden.
- **Core:** the `detail` and the `"none"` filter of [ring.md](ring.md), so this waits for step 6; everything else is there.
- **No chart library.** The columns and their order are fixed, so the layout is stacking and one curve per stream: a plain function with tests, drawn as SVG.
  `d3-sankey` solves a harder problem (any graph) and was last released in 2019.

## Tests

1. Left and right add up to the same cents: more in, more out, nothing in, a refunded category, a returned payer, a tracking account on both sides.
2. The payees' column: 999 and 1000px, 3 and 4 payees, one below zero, too many lines, a third level of categories, an "Other", a parent's own rows; each category's lines add up to it.
3. The layout: no overlapping streams or labels with 1, 10 and 40 categories; Other's count and amount; Uncategorized never in Other.
4. Every stream equals the sum of the list it opens.
