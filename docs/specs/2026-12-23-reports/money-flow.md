# Money flow

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsFlow`, `ReportsFlowShort`, `ReportsFlowPhone`. The second report. Counting, dates, accounts, the address
(`/reports/money-flow?…`), lists behind numbers and pinning are those of [spec.md](spec.md).

- **Streams, left to right:** who the money came from, everything together, categories, the categories inside them. Widths are on one scale.
- **Not spent** is its own stream when more came in than went out. When more went out, a red stream "More out than in" joins on the left, so both sides
  always balance. It doesn't say where that money came from: a balance and a card's debt look the same here.
- **Refunds:** a category below zero can't be a stream out, so it comes in on the left as "Travel, refunded". A payer below zero goes out on the right
  the same way, "Acme Corp, returned". The figures at the top are In and out's own. Inside a category, streams show the ones above zero, scaled to fit the
  category's own stream; a category with one below zero inside it isn't split.
- **Payers** are money in by payee. Uncategorized deposits are "Uncategorized", whoever paid; a tracking account's money in is a payer under the account's name; no payee is "No payee". A tracking account's money
  out stands among the categories.
- **Small ones:** two or more categories under 3.5% each become "Other (3)", except Uncategorized, which is always last and by itself. Payers and inner categories group by the
  same rule, at most 6 payers, 10 categories and 6 inside one; what goes over joins Other. A parent's own rows are "Food, other". A category with only one line inside it isn't split. No stream is thinner than 1.5px; labels keep 20px each.
- **Hover or focus** lights one stream's path and dims the rest. **A click** opens its transactions, like the numbers in In and out; Other opens
  all of its categories' transactions. "Not spent", "More out than in" and the middle open nothing.
- **Accounts aren't in the picture.** The Accounts setting already shows one account's flow, and splitting each category by account would repeat the same names on thin streams.
- **Phone:** everything together, then categories. Tapping one shows what is inside it, with a link to its transactions (`category=<id>`, a history entry). Payers aren't shown.
- **Tile:** half (the default) or full width; no quarter, and the tile settings hide Show and "By". Not spent, the three largest categories and Other, which holds Uncategorized too, here only; full width adds payers. A row by itself on a phone.
- **Reports** gets tabs under its title, one per report; dates and accounts stay when switching. The title becomes "Reports". "By" and a chosen category don't apply here and stay as they were on In and out.
- **Screen readers and print:** a table with the same names and amounts, visually hidden.
- **Core:** `payees` from [ring.md](ring.md); everything else is there.
- **No chart library.** The columns and their order are fixed, so the layout is stacking and one curve per stream: a plain function with tests, drawn as SVG.
  `d3-sankey` solves a harder problem (any graph) and was last released in 2019.

## Tests

1. Left and right add up to the same cents: more in, more out, nothing in, a refunded category, a returned payer, a tracking account on both sides.
2. The layout: no overlapping streams or labels with 1, 10 and 40 categories; Other's count and amount; Uncategorized never in Other.
3. Every stream equals the sum of the list it opens.
