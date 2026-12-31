# Money flow

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsFlow`, `ReportsFlowPayees`, `ReportsFlowFood`,
`ReportsFlowShort`, `ReportsFlowPhone`. The second report. Counting, dates, accounts, the address
(`/reports/money-flow?…`), lists behind numbers and pinning are those of [spec.md](spec.md).

- **Streams, left to right:** who the money came from, everything together, and the top-level categories. Nothing deeper is drawn to begin with (All levels draws it, below). Payees join as the last column when their switch is on. Widths are on one scale.
- **Going inside:** a click on a category opens it, as on In and out: `category=<id>`, the same setting, so it stays when switching between the two, with the same row and ways back out ([ring.md](ring.md)). Then the left is the category, the next column the
  categories directly inside it, or its payees when there are none, and the figures are its total and its share of money out. A click on one of those goes one level further. Payers and "Not spent" aren't drawn there. A Transactions link opens the category's list.
- **Not spent** is its own stream when more came in than went out. When more went out, a red stream "More out than in" joins on the left, so both sides
  always balance. It doesn't say where that money came from: a balance and a card's debt look the same here.
- **Refunds:** a category below zero can't be a stream out, so it comes in on the left as "Travel, refunded". A payer below zero goes out on the right
  the same way, "Acme Corp, returned". The figures at the top are In and out's own. Going inside a category that has a line below zero
  shows its lines and amounts as a list, without streams (with All levels, see below).
- **Payers** are the in side's `payees` (its categorized money), then "Uncategorized" (its uncategorized line, whoever paid) and a line for each tracking account, under the account's name. The three never overlap. No payee is "No payee". A tracking account's money
  out stands among the categories.
- **Small ones:** two or more categories under 3.5% of everything together (the middle) each become "Other (3)", except Uncategorized, which is always last and by itself. Payers group by the
  same rule. At most 6 payers, 10 categories and 6 inside one; what goes over joins Other. Inside a category only that limit makes an Other, however small its lines are. A parent's own rows are "Food, other". No stream is thinner than 1.5px; labels keep 20px each.
- **Hover or focus** lights one stream's path and dims the rest. **A click** on a payer, a payee, "Travel, refunded", Uncategorized, a tracking account or "Food, other" opens its transactions, like the numbers in In and out; Other opens
  a list of its members in place, and each does what its own stream would. "Not spent", "More out than in" and the middle open nothing.
- **Payees, the last column,** are drawn when the switch Payees is on (off to begin with; the setting `payees` of [ring.md](ring.md)) and the chart is at least 600px wide, which every desktop-width window gives (it is 620px high then). Under that width the switch isn't shown, nor where the streams are payees already. A category's payees are added up by payee over it and every category under it; those of "Food, other" only over its own rows. Up to 3 lines each: all of them, or the two largest and "2 more", by net amount. The column holds a line per 24px of height; when there are more, the categories with the least
  money out go without payees until the rest fit. Not spent, Other and Uncategorized have none, nor a tracking account, nor a category where a payee is below zero. A payee paid in two categories stands in both.
  A click opens its transactions in that category (`payeeIds` and `categoryIds`, with `exactCategory` only for "Food, other"); "2 more" opens a list of them in place.
- **All levels** (a switch beside Payees, off to begin with; the setting `levels`, remembered like `payees`; designed by
  Claude Opus 5.6, approved by the owner 12/29/2026). Every category at every depth has its own column, after everything
  together, and no category is grouped into Other (payers still are). A parent's own rows are "Food, other". A branch
  with no children stops at its column; with Payees on its flow goes on to the payees' column, up to 3 lines per category
  and no limit on the column.
  Everything together is 520px high (440 on a phone) and each branch keeps its own band,
  so nothing crosses and the chart grows as tall as it needs. Columns are at least 180px (165 on a phone); past the
  chart's width it scrolls sideways inside its card. Offered on phones too (Payees still isn't), and inside a category,
  where it shows everything below; not offered where the streams are payees already. Tiles never draw it.
- **A refund under a category, with All levels** (designed by Claude Opus 5.6, 12/31/2026). A category whose own figure
  is below zero (refunds or reimbursements beat spending), at any depth, is one stream in from the left for that amount,
  "Water, refunded" ("Home, other refunds" for a parent's own rows), opening its transactions, and isn't opened further.
  A category whose parts are drawn is as thick as those parts, worked out from the deepest level up, so it is over its
  own figure by the refunds under it: what is drawn less those refunds is what In and out says. Hover and screen readers
  give it as "spent, refunded, net"; the chart carries no line explaining it. A category below zero itself is as at the
  top level, and going inside one lists its lines. Inside a chosen category the refunds come in on its left the same way.
  A phone draws no left side and lists them in words. While playing, a moment's refunds join "Refunded". Money in with a
  line below zero directly in a category still stops there.
  - This replaces "a category with a line below zero directly in it stops there", which hid all of a category's
    subcategories over one refund.
  - Decided against: keeping the parent at its net and squeezing its parts into it, which breaks the one scale.
- **Accounts aren't in the picture.** The Accounts setting already shows one account's flow, and splitting each category by account would repeat the same names on thin streams.
- **Phone:** everything together, then categories, and going inside as above. The left side isn't drawn, here or
  in the half tile; when it has "More out than in" or a refunded category, the page lists those with their amounts under the figures. The tile leaves them out.
- **Tile:** half (the default) or full width; no quarter, and the tile settings hide Show and "By". Not spent, the three largest categories and Other, which holds Uncategorized too, here only; full width adds payers. Never payees. A row by itself on a phone. The stored visual is `flow`, its only one.
  Pinned from inside a category, the tile keeps it: named for the category, with its total, and the category on the left to the three largest inside it and Other. A click opens the report there.
- **Reports** gets tabs under its title, one per report; dates and accounts stay when switching. The title becomes "Reports". "By" doesn't apply here and stays as it was on In and out.
- **Screen readers and print:** a table with the same names and amounts, visually hidden.
- **Core:** the `detail` and the `"none"` filter of [ring.md](ring.md), so this waits for step 6; everything else is there.
- **No chart library.** The columns and their order are fixed, so the layout is stacking and one curve per stream: a plain function with tests, drawn as SVG.
  `d3-sankey` solves a harder problem (any graph) and was last released in 2019.

## Tests

1. Left and right add up to the same cents: more in, more out, nothing in, a refunded category, a returned payer, a tracking account on both sides.
2. The payees' column: 599 and 600px, 3 and 4 payees, one below zero, too many lines, a third level of categories, an "Other", a parent's own rows; the switch off and on; each category's lines add up to it.
3. The layout: no overlapping streams or labels with 1, 10 and 40 categories; Other's count and amount; Uncategorized never in Other.
4. Every stream equals the sum of the list it opens.
5. Going inside, two levels down and back out; a category chosen on In and out is open here too; a category with a line below zero.
