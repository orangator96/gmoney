# Paste store orders: copy Amazon's pages into gmoney by hand

Adds to `docs/specs/2026-12-16-retail-orders`; build it after that spec's screens are merged. What each page holds was
checked against one real copy of it (not stored). Mockup: `docs/mockups/AmazonPaste.dc.html`, approved December 22, 2026.

## Goal

Amazon's own export carries everything matching needs but takes days to arrive. Between exports, the user copies pages in
their own browser and pastes them into gmoney:

| Page | Gives | Needed |
| --- | --- | --- |
| Orders | order number, date, what the card paid, item names | the everyday one: enough for any order paid with one card charge |
| One order's own page | the price of each item, tax, gift card part | only to split an order before the export arrives |
| Transactions | every charge and refund with its order number | optional: orders charged in parts, refunds, equal amounts, gift card parts |

Each imports on its own, in any order. The export later fills in what is missing, without duplicates and without touching
what the user approved.

No software reads Amazon's site: no extension, bookmarklet or sign-in. See "Turned down" below.

## What the clipboard holds

Checked in Chromium with a made-up page: "select all, copy" puts both `text/html` and `text/plain` on the clipboard.
Safari and Firefox are still to be checked (a task).

- The HTML keeps the elements, class names and links, with full addresses. Scripts and `display: none` parts are left out.
- The plain text loses every link, so there is no product id and no shipment id. It also adds image descriptions, which
  repeat product names, and text meant only for screen readers.

So gmoney reads the HTML for the Orders page and an order's own page. With plain text alone it says to copy the page itself.
The Transactions page needs no links, so its plain text is enough.

**PDFs are left for later.** Text copied out of a PDF is no use: it has no links, item names wrap and lose hyphens, and labels
come apart from their amounts. The file itself is better. Chrome's "Save as PDF" of an order's page was checked once: it is
tagged and keeps the product links, so everything could be read. But it holds nothing the pasted page doesn't, takes more
steps for the user, needs a large new dependency to parse files gmoney can't trust, and other browsers write PDFs differently.

## The pages

For all of them: read by labels and link shapes, never class names, which change whenever Amazon rebuilds a page. An unknown
label is skipped, not an error. **Names, addresses and card digits are never read,** so nothing stores them.

**Orders** (10 orders a page). Each order has a header and one block per delivery:

| Field | Where | Notes |
| --- | --- | --- |
| Order number | "Order #", and `orderID=` in the order's links | 3-7-7 digits |
| Date | under "Order placed" | |
| Card total | under "Total" | what the card paid, **without** the gift card part, so an order a gift card paid in full says $0.00. Missing on a cancelled order |
| Item name and product id | links to `/dp/<ASIN>` | several per order. Other links to the same product ("Buy it again", reviews) are not items |
| Shipment | `shipmentId=` in that delivery's "Track package" link | can be missing |
| Cancelled | the "Cancelled" heading of a delivery | the order is cancelled only when it has no Total and every delivery is. Otherwise only that delivery's items are left out, since `cancelled` can't be taken back |

It shows no prices, tax or gift card part. Whole Foods orders (links under `/fopo/`) are cut off at "and N more" with no
names, so there is nothing to show for them: they are skipped and counted in the preview. Digital orders are on a tab of
their own, which nobody has checked yet.

**One order's own page.** There are two, "Order Details" and the invoice ("Order Summary"). Both are accepted; the invoice
only lacks the shipment links, so items keep the shipment an Orders page gave them. gmoney's own links open the invoice,
which is the cleaner one to copy: `https://www.amazon.com/gp/css/summary/print.html?orderID=<order number>`. It was
seen to work for an ordinary order; Whole Foods and digital orders may need another page, so they get no such link. They hold the order number and date, the summary lines (subtotal, shipping, discounts, tax,
gift card amount, grand total) and, for each item, its link followed by its price. The grand total is the card total.

Prices are taken only when the page adds up to the cent:

1. The item prices add up to "Item(s) Subtotal". The sample showed no quantity above one. With a single item, a subtotal that
   is a whole multiple of the price gives the quantity.
2. The subtotal and every other signed line, leaving out "Total before tax", add up to the grand total. An unknown line
   counts, so a new kind of discount works by itself.

Otherwise the preview says the prices don't add up, and the order is imported without them. Nothing is guessed.

**Transactions.** One entry per charge or refund, newest first, as five lines:

| Line | Example (made up) | Notes |
| --- | --- | --- |
| Date and merchant | `Jan 05, 2026·AMZN Mktp US` | the merchant can be blank and isn't used |
| Paid with | `Visa••••1234` or `Amazon Gift Card` | only "card" or "gift card" is kept |
| Order number | `Order #111-0000000-0000001` | `D01-...` for Kindle and other digital orders |
| Amount | `-$12.34` | a refund has a plus sign |
| Status | `Charged`, `Refunded` | anything else, such as pending, is skipped and counted |

- An order paid partly by gift card has one entry for the card and one for the gift card.
- One order can have several refunds, even the same amount twice on one day. Those are separate refunds.
- A Whole Foods entry has a different kind of order number and is skipped. So is an entry naming several orders.
- More rows load while scrolling, so only what was scrolled into view is copied.

## Pasting

- **One order's own page** is applied at once, with "Added prices to 2 items" and Undo, when the order is already here and the
  page adds up. That keeps a run of orders to open, copy, paste. Anything else opens the preview.
- Pasting anywhere in gmoney already imports a copied bank table. The same handler first asks whether the clipboard holds one
  of these pages, and if so opens the order import preview. More pages can be pasted into an open preview.
- The browser reads the pages into rows with only the fields above and sends them to `POST /api/retail/import` as one CSV per
  preview, so the limit of 6 files doesn't limit pages. Pages in one preview can overlap: each page's entries are counted
  on their own and the largest count per key goes into the CSV. Adding a page replaces the preview's earlier CSV. The copied page never leaves the browser.
- If a page is recognized but nothing in it can be read, say that Amazon may have changed it. An order with an unreadable
  total or date is listed as skipped.

## Storing it

One new migration:

- `retail_items.amount` becomes nullable: NULL is unknown, 0 is free. The table is rebuilt, since SQLite can't drop NOT NULL.
- `retail_orders.card_total`: what the card paid, NULL when no source says.
- `retail_entries`: what the Transactions page said, one row per entry: retailer, order number, date, signed amount, `card`
  or `gift_card`, batch. **An entry is evidence, not a link.** It has no state and points at no transaction.
  `retail_charges` stays the only record of which order a transaction paid for.

All three get debug-bundle rules, and are written through the row helpers so an import undoes.

- **Card total.** The matcher's card part is `card_total` when known, else `total - gift_card`. A source that knows both the
  total and the gift card part (the export, or an order's own page) sets it from them, over a pasted one, so a changed order
  isn't matched on an old amount. A change redoes undecided matches, like the other columns in `MATCHED_ON`.
- **Overlapping pastes.** Entries are counted per order, date, amount and way of paying. The stored count becomes the larger
  of what is stored and what this paste holds. So two equal refunds stay two, and pasting them again adds none. A copy cut off
  between two equal entries can be one short until the next paste, never one too many.
- **A card total the export set** is not replaced by a later paste.
- **Gift card.** When no other source gives the gift card part, the matcher and the screens work it out from the entries. A
  gift card entry never looks for a bank row, paid or refunded.
- **An entry whose order isn't here** (Kindle, or orders older than the pasted pages) waits, keyed by its order number, and
  counts from the moment the order is imported. No empty order is made.
- **Which source wins for items:** the export, then an order's own page, then the Orders page. A thinner one never replaces a
  fuller one, as now.

## Matching

**An order with no card payment entries** is matched as today, with the card total: the whole order against one charge within
14 days. That is the everyday case and needs only the Orders page. A $0.00 order never matches a card. Tiers that estimate
from prices skip an order with an unknown price; an unknown price is never counted as 0.

**An order with card payment entries** is matched only by them, so nothing is guessed about an order whose real charges are
known:

- An entry is explained when the order has an accepted charge of that amount. Equal entries need as many charges.
- Each one left looks for a bank row of the same amount, 0 to 5 days after the entry's date. A tie links nothing, except that
  equal entries of one order are interchangeable: they pair with equal bank rows in date order when there are as many of
  each.
- The link is an ordinary inferred charge. If the row already had the same suggestion, it stays as it is.
- Its items are the whole order when the amount is the card total. Otherwise they are the one shipment or the one set of
  items whose prices fit, as in the existing tiers. If none or several fit, the charge has the order and no items.
- An item is named by at most one live purchase charge and one live refund. A set that another charge already names doesn't
  fit, so the second of two equal charges or refunds gets the order and no items, and both can be accepted.

**Refunds.** Refund entries to a card work the same way, with the 10 days reported refunds have today. The export's refunds
may carry another date, so for one order and amount gmoney expects the larger of the two counts, never the sum. The export
doesn't say which refunds went to a gift card, so gift card refund entries of that order and amount are first taken off its
count. An order with any refund entry is left out of the tier that
infers refunds from a total, so a gift card refund never claims a bank deposit.

| What the charge paid for | Suggestion |
| --- | --- |
| Items with known prices | as today: a category, or a split |
| One item, no price | the item, and its category if one is known |
| Several items, some price unknown, all in one category | the items and that category |
| Several items, some price unknown, different categories | the items, no split. No amount is made up |
| Items unknown (part of an order) | the order and its items, marked "Paid for some of these". No category unless all share one |
| A refund | the same rules. With a price unknown there is no split |

## Settling

- Today two charges of one order are rivals when either has no items (`rivals` and `dropDoubles` in `retail-settle.ts`), so
  accepting a second part charge would drop the first. New rule: charges without items are rivals only when there are more of
  them than the order's entries explain. Accepting both parts keeps both. The second check in `dropDoubles` (`emptied`)
  releases a charge only if it had items and lost them, not one that never had any.
- An order is matched when its accepted charges name every item, or when they add up to its card total.
- Approving a charge whose items aren't known teaches no product a category.

## Filling in later

- Orders are matched by order number, so an export updates pasted ones.
- An undecided match is redone from the fuller data, so it can now suggest a split.
- Today an accepted order keeps its items as they were, so prices would never arrive. New rule for an accepted order: fill in a
  missing price together with the quantity, where a stored item and an incoming one pair up one to one by product id; and
  name the items of an accepted part charge when exactly one shipment or set of items fits it and no other charge names them. Never add, remove or rename
  its items, and teach nothing.
- An accepted row's category, split and memo never change.
- **Undo.** Undoing an order import is refused today once it touched an order with an accepted match. It is now allowed when the
  match was accepted before that import and the import left the accepted charge itself, its transaction and its order alone.
  Filling in prices, quantities or a part charge's items, changing an order's totals or `refunded`, and adding refunds or
  entries that nobody has accepted a charge for all allow it. It stays refused when a match that rests on the import was
  accepted afterwards.

## Screens

Board: `AmazonPaste`.

- "Import" on the list of orders opens a dialog with links to Amazon's Orders and Transactions pages, and the file picker for
  the export. A link opens a new tab; gmoney never fetches it.
- The preview is the existing one, with cancelled orders counted as it does now, plus a line for Whole Foods orders left out.
- The Order section shows items without a price as names only, with a link to the order's invoice at Amazon to copy.
- The list of orders gains a **Needs prices** tab: orders matched to a charge nobody has approved yet, with an unknown price
  and items that don't all share one category. Those are the ones a price would let gmoney split. Each row's order number
  already opens that order at Amazon, here the invoice, so the user opens, copies, pastes and goes on to the next; a row leaves once its prices
  are in. The tab is hidden when it's empty.
- The No match tab offers the Transactions page in one line, only when it could help: an order older than 5 days has no match
  and no entries.
- Copying a whole page is a computer job, so none of this is offered at phone width. Pasted orders show there like any other.

## Turned down

| Idea | Why |
| --- | --- |
| A browser extension or bookmarklet that reads Amazon | Amazon's terms ban data-gathering tools and let it close accounts, a risk not worth taking with someone's account |
| Order emails | Since July 2026 they no longer name the items |
| Dividing a charge evenly when prices are unknown | It would put made-up amounts in the budget |
| Opening every order automatically to collect prices | That is software reading Amazon again. The user opens each order from an ordinary link |
| Storing pasted entries as reported charges | They would double charges already inferred from the order, and each would need a state of its own |

## Tests

All fixtures are made up from scratch, never edited from a real page.

- Reader: several items, two deliveries, cancelled, $0.00, Whole Foods, an unknown header line, plain text only, both forms of
  an order's own page, prices that don't add up, a discount, a blank merchant, and a page whose layout changed. No name,
  address or card digits in what is sent.
- Every order of importing the three pages and the export gives the same orders, links and refunds. So does pasting twice or
  with overlapping dates. Two equal refunds on one day stay two.
- The Orders page alone links whole-order charges. Paste entries after a match was suggested, and after it was accepted: no
  second charge.
- Needs prices lists an order only while a price would change its suggestion.
- Two part charges of one order are both accepted, undone and redone. Undoing "Not this order" on one keeps the other.
- An order whose entries are known but whose bank row hasn't arrived links nothing else.
- Gift card payments and refunds never link to a bank row, also when the export lists the same refund.
- Two equal refunds of one order are both accepted. The same page pasted twice into one preview counts once.
- An order with one cancelled delivery isn't cancelled.
- An accepted order gets its prices and its transaction doesn't change; undo takes them back, and is refused when the match
  was accepted after the import.
- Unknown prices: no tier, split or refund treats one as 0.
- Scorecard: the mock orders also arrive as pastes, with zero wrong links at every interval.
