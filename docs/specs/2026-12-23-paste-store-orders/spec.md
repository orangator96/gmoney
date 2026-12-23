# Paste store orders: copy Amazon's pages into gmoney by hand

**Status: draft.** The Orders page is settled. The Transactions page and the page of a single order are written from
other projects' descriptions, and the parts marked "to confirm" wait for a real copy of each. Don't build yet. Build it
after the screens of `docs/specs/2026-12-16-retail-orders` are merged; this adds to that spec.

## Goal

Amazon's own export carries everything matching needs but takes days to arrive. Between exports, the user copies two
Amazon pages in their own browser and pastes them into gmoney, which matches card charges to orders and shows the items.
The export later fills in prices, without duplicates and without touching what the user approved.

No software reads Amazon's site: no extension, bookmarklet or sign-in. See "Turned down" below.

## What the clipboard holds

Checked in Chromium with a made-up page: "select all, copy" puts both `text/html` and `text/plain` on the clipboard.
Safari and Firefox are still to be checked.

- The HTML keeps the elements, class names and links, with full addresses. Scripts and `display: none` parts are left out.
- The plain text loses every link, so there is no product id and no shipment id. It also adds image descriptions, which
  repeat product names, and text meant only for screen readers.

So gmoney reads the HTML. With plain text alone it says to copy the page itself, not text that went through a notes app.

## The pages

**Orders** (10 orders a page). Each order has a header and one block per delivery:

| Field | Where | Notes |
| --- | --- | --- |
| Order number | "Order #", and `orderID=` in the order's links | 3-7-7 digits |
| Date | under "Order placed" | |
| Total | under "Total" | missing on a cancelled order; can be $0.00 |
| Item name and product id | links to `/dp/<ASIN>` | several per order. Other links to the same product ("Buy it again", reviews) are not items |
| Shipment | `shipmentId=` in that delivery's "Track package" link | can be missing |
| Cancelled | the "Cancelled" heading | nothing was charged |

The page shows no prices, tax, shipping or gift card part. Quantity is to confirm.

- Read by labels and link shapes, never class names, which change whenever Amazon rebuilds a page.
- Header lines vary ("Ship to", "Pickup at", "Ordered by"), so an unknown label is skipped, not an error. Names and
  addresses are never read.
- Whole Foods orders (links under `/fopo/`) are cut off at "and N more" with no names. They are skipped and counted in the
  preview, as the retail spec leaves Whole Foods out.
- Digital orders are on a tab of their own, which is pasted the same way (to confirm).

**Transactions** (to confirm). Each entry is expected to have a date, the card, the signed amount, a status (pending or
charged) and the order number. This is the most useful page: it says what each charge was for, with no guessing. Pending
entries are skipped. More rows load while scrolling, so only what was scrolled into view is copied.

**One order's own page** (to confirm). Expected to add item prices, quantities, tax, shipping and the gift card part. It
is optional, for a split before the export arrives.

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
- **Total.** An order with no other source may have an unknown gift card part (`gift_card` NULL). Whether the page's total
  already leaves the gift card out is to confirm; a $0.00 order with items suggests that it does. Until that is known, a
  match may rest on a reported charge but not on this total.
- **Charges.** Each Transactions entry becomes a `reported` row in `retail_charges`, which the table already allows. The
  same entry is recognized by order, date and amount, counting repeats as refunds do today, so pasting twice adds nothing.
- **Refunds.** The export reports refunds too, perhaps on another day. A refund of the same order and amount within a few
  days is the same refund, not a second one.

## Matching

A reported charge comes before every inferred tier: same amount to the cent, same card when known, bank date 0 to 5 days
after. As now, a tie links nothing.

| What the charge paid for | Suggestion |
| --- | --- |
| The whole order, one item | the item, and its category if one is known |
| The whole order, items that share a category | the items and that category |
| The whole order, items in different categories, no prices | the items, no split. No amount is made up |
| Part of an order | the order and its items, marked as "some of these". No category unless all share one |

A partial charge has an order and no `retail_charge_items` until the export or the order's own page says which items it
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
- Paste twice, paste then export, and export then paste: the same orders, charges and refunds each time.
- An accepted order gets its prices and its transaction doesn't change; undo takes them back.
- Unknown prices: no tier or split treats one as 0.
- Scorecard: the mock orders also arrive as pastes, with zero wrong links at every interval.
