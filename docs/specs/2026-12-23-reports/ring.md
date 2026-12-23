# The ring, and going inside a category

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsRing`, `ReportsRingHover`, `ReportsRingFood`, `ReportsRingLarge`,
`ReportsRingPhone`. Part of In and out; counting, dates, accounts and pinning are those of [spec.md](spec.md).

- **Where:** a card beside the bars, 384px wide; below 900px of space, and on a phone, it sits under them. The center has the total of money out.
- **Slices:** money out by category, largest first, clockwise from the top. Up to six named; with more, the six largest and "Other (n)" in gray. A tracking account that
  is on the out side is a slice like a category. Uncategorized is always last, hollow, and never inside Other. A parent's own rows are "Food, other".
- **Below zero** (more refunds than spending) there is no slice: the row stays in the list with its minus amount and no percentage, and the center still shows the true
  total. Percentages are of the slices, whole numbers that add up to 100 (largest remainder). With no slice at all, the card says "Nothing in these dates".
- **Colors:** six, in this order: `#257de0 #f47230 #00b894 #f2a600 #ee7fac #008a17`, dark `#338ced #e76624 #00a888 #d28e05 #e24d8b #0aac23`. They were checked for
  neighbors that look alike to color-blind people. Some are pale on the light card, so the list with names always stands beside the ring. They go by size, so
  a category's color can change with the dates; the name is what identifies it. They are tokens in the UI guide, used only for slices.
- **Pointing at or focusing** a slice or its row dims the others, puts its name and amount in the center, shows its share inside each bar of money out, and marks its row in the table.
  A bar whose share is below zero shows none.
- **Choosing a category** (a slice or its row in the ring's list) goes inside it: the setting `category=<id>`, the same one Ask Glen uses. The whole page follows: a chip with its name that can be taken off; figures
  for its total, its average a month (ranges over one month; the days counted, over 365 and times 12, so a part month isn't a full one) and its share of money out; bars of its money out only; the ring and the table of what is inside it.
- **Payees at the deepest level.** A category with none under it shows its payees, in the ring and in the table, by the same rules; no payee is "No payee". A payee opens
  its transactions. So does Uncategorized, and a tracking account. "Other" opens a list of its members in place; the setting doesn't change.
- **A page, not a dialog.** The arrow in the card's corner opens the ring large on the report's own address with `view=ring`. It is an ordinary link: Back returns, it can be
  reloaded, and Cmd or Ctrl opens a new tab. Large views of later charts work the same way. Pop-ups are only for small choices such as dates.
- **Back:** choosing a category and opening a view each add a history entry, unlike dates, accounts and "By", which replace it.
- **Phone:** the large page has the ring above its list with amounts, and inside a category a Transactions link.
- **Pin to Today** from inside a category pins it with its category: bars of money out, as Glen's tiles have. The ring itself isn't a tile yet.
- **Screen readers:** each slice is a button named "Food, $5,950, 20%"; the list is the text version, so the drawing's own text is hidden from them.
- **Core:** `moneyReport` takes `payees: true` and then gives each side `payees`, in the shape of a `ReportLine`. The rows already carry the payee and each part's side, so it is the
  same walk. Slices, Other and percentages are one plain function in the web app with tests; the ring is SVG, no library.

## Tests

1. Payees add up to their side's total, in cents, with a split over two categories, a refund and a row without a payee.
2. Slices: six and seven categories, one below zero, all below zero, Uncategorized alone, percentages that add up to 100.
3. `category` and `view` survive a reload; Back steps out one level at a time; a category that was deleted falls back to the whole report.
