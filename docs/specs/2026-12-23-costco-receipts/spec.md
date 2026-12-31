# Costco: a second store

Adds to `docs/specs/2026-12-16-retail-orders` and `docs/specs/2026-12-23-paste-store-orders`; build it after the second.
What the pages hold was checked against one real in-warehouse receipt and one real Costco.com order page (not stored). Mockup:
`docs/mockups/CostcoReceipts.dc.html`, approved December 22, 2026.

## Goal

The user opens an in-warehouse receipt or a Costco.com order on Costco's site, copies it and pastes it anywhere in gmoney.
gmoney finds its card charge and suggests a split by item, remembering each product's category. As with Amazon, no software reads the store's site.

Out of scope until someone has checked a real copy: returns, receipts from outside the US, and gas
receipts. A receipt whose total isn't above zero is refused with that reason.

## An in-warehouse receipt

Plain text, one line per thing. Its tabs matter little: read by shape.

| Line | Example (made up) | Meaning |
| --- | --- | --- |
| Item | `E 1000001 OLIVE OIL 15.99 N` | an optional `E`, item number, short name, price for the whole line, `Y` taxed or `N` not |
| Quantity | `2 @ 4.99` | comes **before** its item, whose price already covers both |
| Discount | `300001 / 1000001 3.00-` | takes money off the item it names, by number or by a word of its name (`/OIL`) |
| Totals | `SUBTOTAL`, `TAX`, `Total` | |
| Paid with | `Cobrand VISA 52.10` between the total and `Change` | one line per way of paying |
| Which receipt | date, `Whse:`, `Trm:`, `Trn:` | the date may run straight into its time, as in `03/04/202613:05` |

**Never kept:** the member number, the barcode, card digits, the approval lines and the warehouse's address. The browser reads
the receipt and sends only the fields used here.

**When it's accepted.** Only when it adds up to the cent:

1. items minus discounts = subtotal;
2. subtotal + tax = total;
3. the ways of paying add up to the total;
4. every discount names exactly one product and isn't larger than it. A word has to fit one product only. Lines with the same
   item number are merged into one item before discounts are applied;
5. there is no tax without a `Y` item.

Otherwise nothing is imported: "This receipt doesn't add up, so nothing was added." An unknown line that holds an amount
counts as not adding up.

A receipt that adds up is imported at once, with Undo and no preview. That differs from one Amazon order's page, which opens
the preview when the order isn't here yet, because a Costco copy is complete by itself. Pasted while an Amazon preview is open,
it is imported separately: an import holds one store.

## A receipt as a PDF

A receipt page saved or printed to PDF can be dropped on gmoney or chosen in Import orders. The browser takes the PDF's
text, one line per row (`orders/pdfText.ts`), and reads it as a pasted copy, with the same checks. The file never reaches the
server, since it holds the member number, barcode and card digits. The PDF library (pdf.js) is large, so it is loaded only
when a PDF is first opened.

Decided against: reading it on the server, which would send the private lines there. A scanned or photographed receipt has
no text and isn't read, and neither is a PDF of a Costco.com order (its items are told by links) or of another store.

## A Costco.com order

Built. Between the order's "Total" and the first item only a delivered shipment's progress lines may stand, so a Shop Card
shown there is refused, and every "Item" number after the totals must be one of the items read. An order not yet delivered
shows other lines there and is refused until one has been checked. A "Shop Card" or an amount off anywhere from the order's
number to its last item is refused too, as are items linked anywhere but costco.com. The real page's copied HTML hasn't been checked in a browser: if its rows run
together on one line, the copy is refused, not misread.

The **Order Details page** is the one page to copy. It is mostly menus and footer links, so the reader starts at the "Order
Number" line. Only this layout is read (made-up values, one line per row; a browser may break the lines differently, so a
label's value may be on its line or the next):

```
Order Number 1000000001
Order Date 03/04/2026
[Print Invoice]
Shipping Address, Contact Information, Billing Address (name, address, phone, email)
Payment Method
Visa
Ending in
1111
Membership Number
(number)
Subtotal
$50.00
Shipping
$0.00
Tax
$3.75
Total
$53.75
Want to buy all of your items again?   (then shipping status and tracking, with dates of their own)
[Item name]                            (a link to a `.product.` page)
Item 1234567
$25.00
Quantity 1
Total
$25.00
Item name
1234567
[Return or Replace Item]
Item 1234567
```

It takes the order number, the date labelled "Order Date" (other dates on the page say when things arrived, and "Order
Placed" there has no year), the four totals, and the items. The name and number repeated below each item count once. The
member's name, addresses, phone, email, member number and card digits are never read into anything.

**When it's accepted.** One order number and one order date; the payment block is one card (no amount beside it: its charge
is the order's total); `Subtotal`, `Shipping`, `Tax` and `Total` follow each other with nothing between; price times quantity
is each item's total, the items add up to the subtotal, and subtotal, shipping and tax add up to the total. Then it is imported
at once, with Undo.

**Anything else is refused** with "This kind of order isn't supported yet, so nothing was added": a Shop Card, a second way of
paying, a discount line, or any line that isn't above in the payment block or among the totals. Guessing at layouts nobody has
seen imported wrong amounts and dates. Not seen on a real page yet: a Shop Card, two ways of paying, a discount, and a quantity
above 1 (the arithmetic checks that one).

**A copy without totals.** The totals sit in a part of the page that can be closed, and a copy made then lacks everything from
"Shipping Address" through the order's "Total". Each item still has a "Total" of its own, which is never taken for the order's.
Nothing is imported: "This copy has no total. Open the order's details on Costco's page and copy it again."

The printed invoice isn't needed, so it isn't read.

## Storing it

No new table or column.

- **Order:** `retailer` is `costco`. `order_ref` is `W` and a hash of the date, warehouse, register and transaction
  number, so pasting a receipt twice adds nothing. The hash matters: those fields together may be what the barcode holds. An
  online order uses its order number. Wherever an order number is shown, history included, a receipt reads "Receipt
  11/14/2026".
- **Item:** `product_ref` is the item number, since names are abbreviated. The same product may have another number online, so a
  category taught in the warehouse isn't assumed to carry over. `amount` is the price after its discount. `total` adds
  its tax: the receipt's tax is shared over the `Y` items by amount, to the cent. The core does this with `shares`, from the tax and the `Y` marks the parser passes on. So every item's `total` is
  known and they add up to the receipt. An online order doesn't say which items were taxed, so its tax, shipping and discounts
  are shared over all items by amount, as Amazon's are.
- **Paid with, receipts:** `card_total` is the sum of the card lines, 0 when there are none, which never matches. `gift_card` is
  the sum of the shop card lines. Cash and unknown ways of paying count toward neither. Only when there are several card lines
  does each card line become a `retail_entries` row, so each finds its own charge.
- **Paid with, online orders:** `card_total` is the order's total and `gift_card` is 0. A page that shows another way of paying is
  refused until someone has checked a real one (see above).

## Matching

The rules are the shared ones, with two settings per store in `RETAILERS`: the words in the bank's description (`COSTCO`), and
whether an order can be charged in parts. **For Costco it can't.** An order is matched only by its whole card total or its card
entries, and the tiers for a shipment or some of the items are skipped. With several items, some set of them often fits an
unrelated Costco charge such as gas. That goes for online orders too, until a real one charged in parts shows how to tell its
charges from the warehouse's. Until then such an order stays under No match.

The matcher already runs per retailer. Two receipts of the same amount within the window still link nothing.

## Choosing categories item by item

A receipt can have 20 items or more. Today each item without a category becomes a part of its own, and a part is limited to
200 characters of names. So, for any store, when every item of a charge has a known `total`:

- Items without a category share one "Uncategorized" part in the suggestion.
- The split editor lists items instead of parts: a category for each, its amount (not editable), and what each category comes to
  underneath. Uncategorized items come first, then the smallest category. Changing an item's category moves its amount.
- An item's amount is its share of the transaction, from `shares` over the item totals, sent by the core. When the card paid all
  of it, that is the item with its tax; when a shop card paid part, it is less.
- It is offered while the match is a suggestion. Once accepted, the row opens today's editor, since splits don't record which
  item went where. "Split by amount" switches to today's editor at any time.
- On a phone the same list shows in the split sheet, with the item's name above its category.

Saving is a new command, `splitByItem(transactionId, version, chargeId, chargeVersion, [{ itemId, categoryId }])`:

- A stale transaction or charge is a 409, since an import can change a match without touching the transaction.
- The item ids must be exactly the charge's items, each once, and each needs a category, as a split's parts do today.
- It stores ordinary splits, one per category. With a single category it files the whole row there, as `categorize` does.
- It accepts the match and teaches each product its own category, directly from the items. The teaching by equal part amounts in
  `settleRetail` is skipped, so nothing is taught twice. One Undo takes everything back.

Choosing one category on the row still files the whole charge there and teaches every item.

## What only fits Amazon today

Found by searching the code. None is in the database, so none is costly to change:

- `retail-orders.ts` and `retail.ts` accept only `amazon`; `combine` in `retail-service.ts` sets it.
- `orderUrl` in `retail-view.ts` always links to Amazon. Neither kind of Costco order gets a link for
  now, as the page's address holds parts nobody has checked, so `url` becomes nullable and `OrderSection.tsx` leaves it out.
- The proposal's origin is named "Amazon order", and the web app compares that name (`fromOrder`). It becomes "Store order",
  and the store's name is read from the charge's order. Events carry the retailer in their data, with a debug-bundle rule,
  since a released charge is deleted. Stored proposals keep working under the old name.
- "Amazon" in titles, history lines, the import message and errors comes from the retailer instead.
- `prepareRetailUndo` refuses to undo an order import when any later one exists, so a second receipt would block Undo on the
  first. It should refuse only when a later import touched the same orders.
- `packages/eval/src/replay.ts` replays only Amazon orders.
- The list is called "Store orders" and gains a Store column with the usual filter. Both are hidden while there is one store.

## A third store

Adding a store is: a reader in the browser for its page, an entry in `RETAILERS`, and its name and link. If it needs a new
column, the shared design is wrong and Opus looks at it first. `packages/fileimport/CLAUDE.md` and `packages/core/CLAUDE.md`
say this.

## Tests

Fixtures are made up from scratch.

- Reader: quantities, discounts by number and by word, a word that fits two items, taxed and untaxed items, a shop card, two
  cards, tabs lost, an unknown line with an amount, a zero or negative total. No member number, barcode or card digits in what is sent.
- Online order: menus and footer ignored, repeated names counted once, a copy without totals is refused, no personal
  detail is in what is sent.
- A receipt or online order never links to a charge that only some of its items fit. The scorecard has an online order next to
  an unrelated Costco charge like that.
- Paid in cash only, card and cash, card and shop card, and two cards.
- Undoing the first of two receipts works. The same item on two lines, with a discount.
- The item totals add up to the receipt. The same receipt twice adds nothing.
- A Costco charge never links to an Amazon order, or the other way round. The same product number at two stores is two products.
- `splitByItem`: amounts to the cent, more than 20 items, a stale transaction and a stale charge, one category for everything, part
  paid by shop card, an uncategorized item refused, what it teaches, undo.
- Scorecard: mock receipts for the mock card, with zero wrong links at every interval.
