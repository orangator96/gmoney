# Sam's Club: a third store

Adds to `docs/specs/2026-12-23-costco-receipts`; build it after that one. What the pages hold was checked against one real
delivery order (its printed receipt and its page) and the page of one real purchase in the club (not stored). No mockup: the
Costco screens (`docs/mockups/CostcoReceipts.dc.html`) are reused unchanged.

## Goal

The user copies a Sam's Club receipt and pastes it anywhere in gmoney. gmoney finds its card charge and suggests a split by
item, with the driver tip as an item of its own. As with the other stores, no software reads the store's site.

Out of scope until someone has checked a real copy: returns, fuel receipts and the printed receipt of a purchase in the club.

## What can be copied

| Copy | Has | Use |
| --- | --- | --- |
| **Print receipt** of an order | number, date, every item, totals, payments; no address | the one gmoney suggests: nothing has to be opened first |
| An order's page, items open | the same, among menus and the delivery address | accepted |
| An order's page, items closed | a number of items and no names | refused: "Open the order's items and copy it again." |
| Purchase history | totals **without** the tip, no items | refused: "Open an order, choose Print receipt and copy that." |

The printed receipt needs only plain text. The page needs the HTML, where item names are links. With plain text alone it says to
copy the page itself. Names, addresses, the club's location, card digits and links are never read, so nothing stores them.

A copy is taken for Sam's Club only when it names the club: a link to `samsclub.com`, or "from club", "Sam's Cash" or
"Scan & Go" in the text. Walmart is the same company and may print the same layout, so a copy that names neither is not guessed
at: it is refused with "This receipt doesn't say which store it's from."

## Reading it

Only the part from the order's date to its last total or payment is read. By shape and label, never class names.

| | Printed receipt | Order's page |
| --- | --- | --- |
| Which one | `Order` and 15 digits | the same with dashes, or `TC` and 19 digits in groups for a purchase in the club |
| Item | the name, which can wrap, then `Qty 1 $12.34` | a link with the name, `Qty 1`, then the price without its point: `$1234` |
| Sold by weight | not seen | `lb 1.50 lb` instead of `Qty` |
| Price before a discount | alone on the next line | after `Was`; the price paid follows `Discount price` |
| Totals | `Subtotal`, `Promotion`, `Tax`, `Total`, then `Driver tip` | the same, some of them twice; the tip comes before `Total` and is in it |
| Paid with | `Sam's Cash $5.00`, `Ending in 1234 $20.00` | the same, or `*1234` in the club |

- **An item's price** on the page is the dollar amount written without a point, read as cents. Unit prices (`1.5¢/ea`,
  `$1.99/lb`) have a point and are skipped. An item with none, or with two different ones, can't be read.
- **Quantity** is the number after `Qty`, and the price covers the whole line. Something sold by weight is stored as 1, since
  quantities are whole numbers.
- **A name** wrapped over lines is joined with a space, and `Non- Stick` becomes `Non-Stick`, so both copies give the same name.
  A promotion line (`$1.00 from promo code`) between a name and its `Qty` isn't part of the name.
- The sentence about a temporary hold repeats the card amount and isn't a payment.
- A total repeated with the same label and amount counts once.

**When it's accepted.** Only when it adds up to the cent. "Lines" are the signed amounts between `Subtotal` and `Total`, such as
tax, promotion or a delivery fee, known or not, without the tip:

1. the items, at the price paid, add up to the subtotal plus the promotion (a negative amount);
2. the subtotal plus the lines, with or without the tip, is the printed `Total`;
3. the subtotal plus the lines plus the tip is what the ways of paying add up to.

Otherwise nothing is imported: "This receipt doesn't add up, so nothing was added." As with Costco, an accepted copy is imported
at once, with Undo.

## Storing it

No new table or column.

- **Order:** `retailer` is `sams_club`. `order_ref` is the order number without dashes, so the receipt and the page are one order. For a
  purchase in the club it is a hash of the `TC` number, which may be what the receipt's barcode holds; it shows as "Receipt
  11/14/2026", like Costco's.
- **Total:** `total` includes the tip. It is what the ways of paying add up to, not the printed `Total`.
- **Items:** `product_ref` stays empty, also when the page's link holds a product number. The receipt and purchases in the club have
  none, and a product known by number in one copy and by name in the other would have to be taught twice. `productKey` already
  falls back to the name without case and punctuation. `amount` is the price paid.
- **Driver tip:** an item named "Driver tip", with quantity 1. So it has a place in the split, its category is remembered like any
  product's, and no screen changes.
- **Tax:** nothing says which items were taxed, so tax and any fee are shared over all items but the tip, by amount. The core
  does this the way it does for Costco receipts: the parser marks every product as taxed and the tip as not. It is an
  estimate: food carries some of the tax that belongs to other things. The split still adds up to the cent, and "Split by
  amount" lets the user correct it.
- **Paid with:** `card_total` is the sum of the card lines and `gift_card` is the Sam's Cash. Any other way of paying counts toward
  neither. With several card lines, each becomes a `retail_entries` row, as for Costco. When Sam's Cash paid part, each item's
  part of the charge is its share, as with a Costco shop card.

**The same order again.** One order can be pasted as a receipt and as a page, or once more after its charge changed:

- The latest copy's items, totals and payments replace the stored ones, and an undecided match is redone. Payment entries are
  replaced too, never counted together with the earlier copy's.
- The two copies can show different dates (the day it was ordered and, it seems, the day it was delivered). The earlier one is kept,
  and entries take the order's date.
- Once a match with the order is accepted, another copy changes nothing: "Already here."

## Matching

The settings in `RETAILERS`:

- **Words in the bank's description:** `SAMS CLUB`, `SAM'S CLUB`, `SAMSCLUB`. The tests cover each.
- **Charged in parts:** no, as for Costco. Fuel at the same store would otherwise fit some set of items. An order that really was
  charged in parts, or whose tip was charged by itself, stays under No match.
- **Days before the order's date:** 3, a new setting that is 0 for the other stores. A receipt seems to carry the delivery date, while
  a bank can date a charge by the day it was ordered. The window after it stays 14 days, for `retail_entries` made from an
  order's own payments too, since the card is charged only when the order ships or is picked up.

The page warns that the amount can be a temporary hold and the final charge may differ. gmoney matches to the cent, so such an
order stays under No match until the user copies it again. It never links a charge that is only close. If the bank row itself
changes from the hold to the final amount while the match is undecided, the match is redone and falls away.

## The link

An order's number links to `https://www.samsclub.com/orders/<order number>`, the address the site's own page gives. A purchase
in the club gets no link, since its number isn't kept. gmoney never fetches the link.

## Turned down

| Idea | Why |
| --- | --- |
| Working out which items were taxed, from the rate or from food categories | Often several sets of items fit, rates differ by place, and it matters little |
| Matching from the purchase history's totals | They leave out the tip, so they'd miss or fit the wrong charge |
| A column for the tip | An item does the same with nothing new to store or show |

## Tests

Fixtures are made up from scratch. So are the examples above.

- Receipt: a wrapped name, a discounted item, a tip, Sam's Cash with a card, two cards, no tip, a quantity of 2, a delivery fee,
  an unknown way of paying, and each of the three sums off by a cent. Card digits are not in what is sent.
- Page: unit prices with a point, a price without one, `Was`, an item sold by weight, a `TC` number, repeated totals, items closed,
  plain text only, purchase history. No name, address, club location or card digits in what is sent.
- A receipt that doesn't name the club is refused.
- Receipt then page, and page then receipt, give one order with the same items, the earlier date and one set of entries. After
  an accepted match neither changes anything.
- Learning: a category taught from the receipt is suggested when the same product comes from a page. "Driver tip" is remembered.
- Items, tax and tip add up to the total, and the split adds up to the charge when Sam's Cash paid part. The tip carries no tax.
- A charge 2 days before the receipt's date links; one 4 days before doesn't. Costco's and Amazon's windows are unchanged.
- An order next to an unrelated fuel charge that some items fit links nothing to it. A changed final charge links nothing until the new copy.
- A Sam's Club charge never links to another store's order, or the other way round.
- Scorecard: mock orders, one with a tip and Sam's Cash, with zero wrong links at every interval.
