# The ring, and going inside a category

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsRing`, `ReportsRingHover`, `ReportsRingFood`, `ReportsRingLarge`,
`ReportsRingPhone`. Part of In and out; counting, dates, accounts and pinning are those of [spec.md](spec.md).

- **Where:** a card beside the bars, 384px wide; below 900px of space, and on a phone, it sits under them. The center has the total of money out.
- **Slices:** money out by category, largest first, clockwise from the top. Up to seven are named, a seventh in gray; with more, the six largest and "Other (n)" in gray. A tracking account that
  is on the out side is a slice like a category. Uncategorized is always last, hollow, and never inside Other. A parent's own rows are "Food, other".
- **Below zero** (more refunds than spending) there is no slice: the row stays in the list with its minus amount and no percentage, and the center still shows the true
  total. Percentages are of the slices, whole numbers that add up to 100 (largest remainder). With no slice at all, the card says "Nothing in these dates".
- **Colors:** six, in this order: `#257de0 #f47230 #00b894 #f2a600 #ee7fac #008a17`, dark `#338ced #e76624 #00a888 #d28e05 #e24d8b #0aac23`. They were checked for
  neighbors that look alike to color-blind people. Some are pale on the light card, so the list with names always stands beside the ring. They go by size, so
  a category's color can change with the dates; the name is what identifies it. They are tokens in the UI guide, used only for slices.
- **Pointing at or focusing** a slice or its row dims the others, puts its name and amount in the center, shows its share inside each bar of money out, and marks its row in the table.
  The share comes with the report for every interval. A bar whose share is below zero shows none.
- **Choosing a category** (a slice or its row in the ring's list) goes inside it: the setting `category=<id>`, the same one Ask Glen uses. The whole page follows: a chip with its name that can be taken off; figures
  for its total, its average a month and its share of money out; bars of its money out only; the ring and the table of what is inside it.
  - *A month:* the total divided by the months counted, from the range's first day to its last or today, whichever is earlier. A month counts by its days in that span
    (23 days of December are 23/31), so $5,950 over 07/01 to 12/23 is 5,950 / 5.74 = $1,036. Shown when that is over one.
  - *Of money out:* the whole report's money out is the other number. Not shown when that isn't above zero, or the category's own total isn't.
  - The counts of unapproved and left-out rows are the category's own; none left out shows nothing.
- **Payees at the deepest level.** A category with none under it shows its payees, in the ring and in the table, by the same rules; no payee is "No payee". A payee opens
  its transactions. So do Uncategorized, a tracking account and "Food, other" (`exactCategory`). "Other" opens a list of its members in place; the setting doesn't change.
- **A page, not a dialog.** The arrow in the card's corner opens the ring large on the report's own address with `view=ring`. It is an ordinary link: Back returns, it can be
  reloaded, and Cmd or Ctrl opens a new tab. Large views of later charts work the same way. Pop-ups are only for small choices such as dates.
- **Back:** choosing a category and opening a view each add a history entry, unlike dates, accounts and "By", which replace it.
- **Phone:** the large page has the ring above its list with amounts, and inside a category a Transactions link.
- **Pin to Today** from inside a category pins it with its category: bars of money out, as Glen's tiles have. The ring itself isn't a tile yet.
- **Screen readers:** each slice is a button named "Food, $5,950, 20%"; the list is the text version, so the drawing's own text is hidden from them.
- **Core:** `moneyReport` takes `detail: true` (and its route `detail=1`), on the same walk, since the rows already carry the payee and each part's side. It adds:
  - `payees` on each side, shaped like a `ReportLine` with the payee's id, or null for none. It holds only the parts that have a category, in accounts on budget, so
    **payees + uncategorized + tracking = the side's total**, and nothing is counted twice. With a category chosen, payees alone are the total.
  - `payees` on every category line too, for its own rows only, not those of categories under it. Added up over a category and all under it, they are its total. The table's
    opened rows and Money flow's last column read these.
  - `periods` on every line, on its `own` and on payees: its amount in each interval drawn, beside `amounts` for the table's columns.
  - `whole`: the whole report's money in and out, all categories, when one is chosen.
- **Filter:** `payeeIds` in `TransactionQuery` takes `"none"`, alone or beside ids. A payee's list is `payeeIds`, `counted` for its side and `categoryIds`: the chosen category, or the
  side's top categories, which keeps out uncategorized and tracking rows as the number does.
- Slices, Other and percentages are one plain function in the web app with tests; the ring is SVG, no library.

## Tests

1. Payees, uncategorized and tracking lines add up to their side's total, in cents, on both sides and in each interval, with a split over two categories, a refund, a row without a payee, an uncategorized deposit from a known payee and a tracking account. A category's own payees, with those of the categories under it, add up to its total. Each payee equals its list, "No payee" too.
2. Slices: six, seven and eight categories, one below zero, all below zero, Uncategorized alone, percentages that add up to 100.
3. A month: a full range, one that ends after today, one that starts mid-month. Of money out when the whole is zero or below.
4. `category` and `view` survive a reload; Back steps out one level at a time; a category that was deleted falls back to the whole report.
