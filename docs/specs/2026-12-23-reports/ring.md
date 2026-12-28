# The ring, and going inside a category

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsRing`, `ReportsRingHover`, `ReportsRingFood`, `ReportsRingLarge`,
`ReportsRingPhone`,
`ReportsRingPayees`, `ReportsRingPayeesPhone`. Part of In and out; counting, dates, accounts and pinning are those of [spec.md](spec.md).

- **Where:** a card beside the bars, 384px wide; below 900px of space, and on a phone, it sits under them. The center has the total of money out.
- **Slices:** money out by category, largest first, clockwise from the top. Up to seven are named, a seventh in gray; with more, the six largest and "Other (n)" in gray. A tracking account that
  is on the out side is a slice like a category. Uncategorized is always last, in its own violet (`--slice-uncategorized`, on every report), and never inside Other. A parent's own rows are "Food, other".
- **Below zero** (more refunds than spending) there is no slice: the row stays in the list with its minus amount and no percentage, and the center still shows the true
  total. Percentages are of the slices, whole numbers that add up to 100 (largest remainder). With no slice at all, the card says "Nothing in these dates".
- **Colors:** six, in this order: `#257de0 #f47230 #00b894 #f2a600 #ee7fac #008a17`, dark `#338ced #e76624 #00a888 #d28e05 #e24d8b #0aac23`. They were checked for
  neighbors that look alike to color-blind people. Some are pale on the light card, so the list with names always stands beside the ring. They go by size, so
  a category's color can change with the dates; the name is what identifies it. They are tokens in the UI guide, used only for slices.
- **Pointing at or focusing** a slice or its row dims the others, puts its name and amount in the center, shows its share inside each bar of money out, and marks its row in the table.
  The share comes with the report for every interval. A bar whose share is below zero shows none.
- **Choosing a category** (a slice or its row in the ring's list) goes inside it: the setting `category=<id>`, the same one Ask Glen uses. The whole page follows: the way back out (below) in place of today's chip; figures
  for its total, its average a month and its share of money out; bars of its money out only; the ring and the table of what is inside it.
  - *A month:* the total divided by the months counted, from the range's first day to its last or today, whichever is earlier. A month counts by its days in that span
    (23 days of December are 23/31), so $5,950 over 07/01 to 12/23 is 5,950 / 5.74 = $1,036. Shown when that is over one.
  - *Of money out:* the whole report's money out is the other number. Not shown when that isn't above zero, or the category's own total isn't.
  - The counts of unapproved and left-out rows are the category's own (unapproved ones by
    [the saved category](../2026-12-28-unapproved-uncategorized/spec.md)); none left out shows nothing.
- **Payees at the deepest level.** A category with none under it shows its payees, in the ring and in the table, by the same rules; no payee is "No payee". A payee opens
  its transactions. So do Uncategorized, a tracking account and "Food, other" (`exactCategory`). "Other" opens a list of its members in place; the setting doesn't change.
- **The way back out** is the same on every report. While a category is open, a row between the settings and the figures has a button, "← All categories", and the category's name as a heading. One level further in, the button names the level above ("← Food"). The row
  sticks to the top of the page while it scrolls, since on a phone the category is chosen far below it. Clicking the ring's middle does the same (for a screen reader it is a button with that name), and so do Back and, when nothing else is open, Escape.
  The button goes back in the history when the entry before is the level above, else it replaces the entry. One category is open at a time.
- **Start at the top:** every report opens on the top-level categories, with nothing opened in the table, inside a category too (`ReportsRingFood` has its rows open to show them). Subcategories and payees come by going inside or by turning on Payees.
  So `last` is saved without `categoryId`: the sidebar's Reports never opens inside a category. An address, a tile and a reload keep it.
- **Payees, a switch** beside the dates and accounts on the large ring, off to begin with: the setting `payees: true` (`payees=1`), shared with [money-flow.md](money-flow.md) and remembered in `last`. A tile drops it.
  - It adds a ring around the categories: each one's payees in lighter shades of its color, up to three pieces: all of them, or the two largest and "2 more", by net amount. Added up over the category and all under it; "Food, other" has only its own rows' payees, and its links use `exactCategory`.
  - Other, Uncategorized, a tracking account and a category where a payee is below zero have none. No payee is "No payee".
  - In the list a category gets an arrow that opens those payees under it, closed to begin with; its name still goes inside. A payee opens its transactions in that category, "2 more" a list of the rest in place.
  - At the deepest level the slices are payees already, so the switch isn't shown.
- **A page, not a dialog.** The arrow in the card's corner opens the ring large on the report's own address with `view=ring`. It is an ordinary link: Back returns, it can be
  reloaded, and Cmd or Ctrl opens a new tab. Large views of later charts work the same way. Pop-ups are only for small choices such as dates.
- **Back:** choosing a category and opening a view each add a history entry, unlike dates, accounts and "By", which replace it.
- **Phone:** the large page has the ring above its list with amounts, and inside a category a Transactions link. There the bar at the top reads Reports with the menu, so "← All categories" is the only arrow back, and the row comes first, above the line with the dates and accounts.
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
4. `category`, `payees` and `view` survive a reload; Back, the button, the ring's middle and Escape step out one level at a time, also when the page was opened from a link; a category that was deleted falls back to the whole report.
5. The button is on screen at 390px after choosing each row of the list, scrolled down to it.
6. The outer ring: 3 and 4 payees, one below zero, no payee, inside a category with rows of its own ("Food, other"); each category's pieces add up to it.
7. `last` after going inside a category has none; `payees` and `chart` survive saving, and a tile has neither.
