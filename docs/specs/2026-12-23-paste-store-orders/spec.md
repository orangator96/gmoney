# Paste store orders: copy Amazon's pages into gmoney by hand

Adds to `docs/specs/2026-12-16-retail-orders`; build it after that spec's screens are merged. What the two pages hold was
checked against one real copy of each (not stored).

## Goal

Amazon's own export carries everything matching needs but takes days to arrive. Between exports, the user copies two
Amazon pages in their own browser and pastes them into gmoney, which matches card charges to orders and shows the items.
The export later fills in prices, without duplicates and without touching what the user approved.

No software reads Amazon's site: no extension, bookmarklet or sign-in. See "Turned down" below.

## What the clipboard holds

Checked in Chromium with a made-up page: "select all, copy" puts both `text/html` and `text/plain` on the clipboard.
Safari and Firefox are still to be checked (a task).

- The HTML keeps the elements, class names and links, with full addresses. Scripts and `display: none` parts are left out.
- The plain text loses every link, so there is no product id and no shipment id. It also adds image descriptions, which
  repeat product names, and text meant only for screen readers.

So gmoney reads the HTML for the Orders page. With plain text alone it says to copy the page itself, not text that went
through a notes app. The Transactions page needs no links, so its plain text is enough.

## The pages

**Orders** (10 orders a page). Each order has a header and one block per delivery:

| Field | Where | Notes |
| --- | --- | --- |
| Order number | "Order #", and `orderID=` in the order's links | 3-7-7 digits |
| Date | under "Order placed" | |
| Card total | under "Total" | what the card paid, **without** the gift card part, so an order a gift card paid in full says $0.00. Missing on a cancelled order |
| Item name and product id | links to `/dp/<ASIN>` | several per order. Other links to the same product ("Buy it again", reviews) are not items |
| Shipment | `shipmentId=` in that delivery's "Track package" link | can be missing |
| Cancelled | the "Cancelled" heading | nothing was charged |

The page shows no prices, tax, shipping or gift card part. An item with no visible quantity is stored as 1, which the export
corrects.

- Read by labels and link shapes, never class names, which change whenever Amazon rebuilds a page.
- Header lines vary ("Ship to", "Pickup at", "Ordered by"), so an unknown label is skipped, not an error. Names and
  addresses are never read.
- Whole Foods orders (links under `/fopo/`) are cut off at "and N more" with no names, so there is nothing to show for
  them. They are skipped and counted in the preview, as the retail spec leaves Whole Foods out.
- Digital orders are on a tab of their own.

**Transactions.** One entry per charge or refund, newest first, as five lines:

| Line | Example (made up) | Notes |
| --- | --- | --- |
| Date and merchant | `Jan 05, 2026·AMZN Mktp US` | the merchant can be blank |
| Paid with | `Visa••••1234` or `Amazon Gift Card` | the last four, when it's a card |
| Order number | `Order #111-0000000-0000001` | `D01-...` for Kindle and other digital orders |
| Amount | `-$12.34` | a refund has a plus sign |
| Status | `Charged`, `Refunded` | pending entries weren't in the sample: anything but these two is skipped and counted |

- It is the most useful page: it says which order each charge was for, with no guessing, and gives the gift card part.
- An order paid partly by gift card has one entry for the card and one for the gift card.
- One order can have several refunds, even the same amount twice on one day. Those are separate refunds.
- A Whole Foods entry has a different kind of order number from the one on the Orders page. It is skipped, like the order.
- More rows load while scrolling, so only what was scrolled into view is copied.

One order's own page may show its prices, which would allow a split before the export arrives. It is left out of this
version until someone has checked what a copy of it holds.

## Pasting

- Pasting anywhere in gmoney already imports a copied bank table. The same handler first asks whether the HTML is an Amazon
  page, and if so opens the order import preview. Several pages can be pasted into one preview.
- The browser reads the page into rows with only the fields above and sends those to `POST /api/retail/import` as a small
  CSV, as a pasted bank table already does. The copied page, with its names and addresses, never leaves the browser.
- If a page is recognized but nothing in it can be read, say that Amazon may have changed the page. An order with an
  unreadable total or date is listed as skipped, never guessed.

## Storing it

- **Items with no price.** `retail_items.amount` becomes nullable; NULL means unknown and 0 means free. This is a new
  migration that rebuilds the table, since SQLite can't drop NOT NULL.
- **Card total.** The Orders page gives the card's part and not the whole, which `total` and `gift_card` can't say when the
  gift card part is unknown. `retail_orders` gains `card_total` (NULL when no source says), with a debug-bundle rule. The
  matcher's card part is `card_total` when known, else `total - gift_card`. The gift card payments add up to `gift_card`, and `total` is
  then the two added together.
- **Charges.** Each card entry becomes a `reported` row in `retail_charges`, which the table already allows. A gift card
  entry never becomes a charge, since no bank row will match it: a payment sets the order's `gift_card`, and a refund to a
  gift card counts only toward `refunded`.
- **Pasting overlapping dates.** Entries are counted per order, date, amount and way of paying. The stored count becomes
  the larger of what is stored and what this paste holds, as refunds from the export work today. So two equal refunds stay
  two, and pasting them again adds none. A copy cut off between two equal entries can be one short until the next paste,
  never one too many.
- **Refunds from both sources.** The export may date a refund differently. Refunds of the same order and amount are paired
  one to one, the closest date first and at most 5 days apart, and only the ones left over are added.
- **An entry whose order isn't here yet** (Kindle, or an Orders page not copied that far back) makes an order with its number
  and no items. It shows the order number and "Items not imported yet", and suggests nothing until another paste or the export
  names them. An order with no items never counts as matched for having every item paid for.

## Matching

A reported charge comes before every inferred tier: same amount to the cent, same card when known, bank date 0 to 5 days
after. As now, a tie links nothing, with one exception: equal entries of one order are interchangeable, so they pair with
equal bank rows in date order when there are as many of one as of the other.

| What the charge paid for | Suggestion |
| --- | --- |
| The order's whole card total, one item | the item, and its category if one is known |
| The whole card total, items that share a category | the items and that category |
| The whole card total, items in different categories, no prices | the items, no split. No amount is made up |
| Part of an order | the order and its items, marked as "some of these". No category unless all share one |

A partial charge has an order and no `retail_charge_items` until the export says which items it
paid for. Tiers that estimate from prices skip an order with any unknown price. An unknown price is never counted as 0.

## When the export arrives

- Orders are matched by order number, so the pasted ones are updated.
- Today a matched and accepted order keeps its items as they were, so prices would never arrive. New rule: on an accepted
  order, fill only missing prices, and only where a stored item and an incoming one pair up one to one by product id. Never
  add, remove or rename its items.
- An undecided match is redone from the fuller data, so it can now suggest a split.
- An accepted row's category, split and memo never change.
- A later paste never replaces what the export gave.
- Undoing the import takes the prices out again.

## Turned down

| Idea | Why |
| --- | --- |
| A browser extension or bookmarklet that reads Amazon | Amazon's terms ban data-gathering tools and let it close accounts, a risk not worth taking with someone's account |
| Order emails | Since July 2026 they no longer name the items |
| Dividing a charge evenly when prices are unknown | It would put made-up amounts in the budget |

## Tests

All fixtures are made up from scratch, never edited from a real page.

- Reader: several items, two deliveries, cancelled, $0.00, Whole Foods, an unknown header line, plain text only, and a page
  whose layout changed.
- Paste twice, paste overlapping dates, paste then export, and export then paste: the same orders, charges and refunds each
  time. Two equal refunds on one day stay two.
- An order paid partly, and one paid wholly, by gift card; an entry for an order with no items; a blank merchant.
- An accepted order gets its prices and its transaction doesn't change; undo takes them back.
- Unknown prices: no tier or split treats one as 0.
- Scorecard: the mock orders also arrive as pastes, with zero wrong links at every interval.
