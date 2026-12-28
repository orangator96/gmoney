# Spending over time: stacked bars

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `ReportsStacked`, `ReportsStackedPhone`; moving in `docs/mockups/reports-motion.html`. A second way to draw In and out's bars: money out only,
one bar per interval, split by category. Counting, dates, accounts, "By" and pinning are those of [spec.md](spec.md); slices, colors and going inside are those of [ring.md](ring.md).

- **Where:** a switch above the bars, *In and out* (the default) or *Spending*, beside "By". The setting is `chart: "spending"`, `chart=spending` in the address, and `last` remembers it. The figures, ring and table don't change with it.
- **The interval is the person's:** "By" with all its choices. A pair of bars becomes one, so the limits hold as they are: 62 intervals, and the next longer one is drawn when a bar would be under 8px.
- **The pieces** are the ring's slices, with the same colors, the same "Other" in gray and Uncategorized in its violet. They are worked out once for the whole range, so a category keeps its place and color in every bar: the largest at the
  bottom, then Other, then any category without a slice (below), Uncategorized always on top. The list beside the ring is the legend.
- **Below zero:** a category with more refunds than spending in an interval hangs under the line there. One with no slice (below zero over the whole range) is a gray piece with its own name, between Other and Uncategorized, and isn't counted in Other.
- **The bar's total** stands above it when it fits, and is the true net total, so with a refund it is a little less than the bar's height.
- **Pointing at or focusing** a piece, a slice or a row of the list lights that category in every bar and in the ring. A piece's tip has its name, the interval and the amount.
- **Clicking a piece** goes inside its category, and the bars are then split into what is inside it, down to payees at the deepest level; a piece that has nothing inside it does what its slice does. On a phone the pieces are too small to
  aim at: tapping a bar shows its interval, as with the paired bars, and the list goes inside.
- **Keyboard and screen readers:** each bar is one stop, named by its interval and total; the table is the text version. A 1.5px gap in the card's color separates the pieces; a piece too thin for it has none.
- **Tile:** the visual *Spending* (`stacked`), half (the default) or full, no quarter, with "By" in the tile's settings, money out as its amount and the names below. With a category it shows what is inside it. Pin to Today on the report pins this visual when the switch is on Spending.
  The visual alone says how a tile is drawn: its settings never hold `chart`, and opening the report from it sets `chart` from the visual.
  Glen's tiles don't change.
- **Core and server:** the numbers are the `periods` of [ring.md](ring.md)'s `detail`, and step 6 also adds `chart` to the core's settings and the visual `stacked` to the server's check, so this step is the web app only.
  The reason an interval is disabled says "More than 62 bars" (`chooseInterval` says pairs today; step 6 changes it, as it's true of both).

## Tests

1. The pieces of every bar add up to its money out in cents, by day, week, month and quarter, with a refund, a category without a slice, Other, Uncategorized and a tracking account; inside a category, to its total there.
2. A category has the same place and color in every bar, and the ring's color.
3. The setting survives a reload and `last`; a pinned tile opens the drawing it shows, also after its visual was changed; a tile with the visual is accepted, one of quarter width is drawn as half.
4. Too many bars, one bar, an empty interval, all below zero.
