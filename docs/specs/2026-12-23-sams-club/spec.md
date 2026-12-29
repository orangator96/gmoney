# Sam's Club: a third store

Adds to `docs/specs/2026-12-23-costco-receipts`; build it after that one. What the pages hold was checked against one real
delivery order (the receipt shared from the phone app and the order's page) and the page of one real purchase in the club (not stored). No mockup: the
Costco screens (`docs/mockups/CostcoReceipts.dc.html`) are reused unchanged.

## Goal

The user copies a Sam's Club receipt and pastes it anywhere in gmoney. gmoney finds its card charge and suggests a split by
item, with the driver tip as an item of its own. As with the other stores, no software reads the store's site.

Out of scope until someone has checked a real copy: returns, fuel receipts, the receipt of a purchase in the club, and
the website's "Print receipt" page. One that names the club but can't be read says "This receipt can't be read yet."

## What can be copied

| Copy | Has | Use |
| --- | --- | --- |
| An order's page, items open | everything, among menus and the delivery address | the one gmoney suggests |
| The text of a receipt shared from the phone app | the same: every item, totals, payments; no address | accepted. The app shares a PDF, whose text can be selected and copied |
| An order's page, items closed | a number of items and no names | refused: "Open the order's items and copy it again." |
| Purchase history | totals **without** the tip, no items | refused: "Open an order, show its items and copy that." |

A receipt needs only plain text, and its reader is the same at any width. The page needs the HTML; its item names are usually links. With
plain text alone it says to copy the page itself. Names, addresses, the club's location, card digits and links are never read, so
nothing stores them.

A copy is taken for Sam's Club only when it names the club: a link to `samsclub.com`, or "from club", "Sam's Cash" or
"Scan & Go" in the text. Walmart is the same company and may print the same layout, so a copy that names neither is not guessed
at: it is refused with "This receipt doesn't say which store it's from."

A copy that can't be read says what to copy instead. A page whose items have no `Subtotal` after them says to copy the whole
page, down to the total. The "Print receipt" view draws the receipt as a picture, so its copy is only the site's menus: it
says to open the order's page with its items. A picture that is pasted, dropped or chosen says gmoney can't read pictures.

## Reading it

Only the part from the order's date to its last total or payment is read. By shape and label, never class names.

| | Receipt | Order's page |
| --- | --- | --- |
| Date | `Nov 14, 2026`, the line before the number | the same, a `\|` between them |
| Which one | `Order` and 15 digits | the same with dashes, or `TC` and 19 digits in groups for a purchase in the club |
| Item | the name, which can wrap, then `Qty 1 $12.34` | a link with the name, `Qty 1`, then the price without its point: `$1234` |
| Sold by weight | not seen | `lb 1.50 lb` instead of `Qty` |
| Price before a discount | alone on the next line | after `Was`; the price paid follows `Discount price` |
| Totals | `Subtotal`, `Promotion`, `Tax`, `Total`, then `Driver tip` | the same, some of them twice; the tip comes before `Total` and is in it |
| Paid with | `Sam's Cash $5.00`, `Ending in 1234 $20.00` | the same, or `*1234` in the club |

- **An item's price** on the page is the dollar amount written without a point, read as cents. Unit prices (`1.5¢/ea`,
  `$1.99/lb`) have a point and are skipped, and so is the amount after `Was`. An item with none left, or with two different ones, can't be read.
- **Names that aren't links** (seen on a purchase in the club) are read by lines: the name (only the line right before the rest, so nothing further up joins it), then the unit price and `Qty` or
  the weight, then the price without its point, which ends the item. The plain text of the copy is read this way too when the
  HTML can't be.
- **Quantity** is the number after `Qty`, and the price covers the whole line. Something sold by weight is stored as 1, since
  quantities are whole numbers.
- **A name** wrapped over lines is joined with a space, and `Non- Stick` becomes `Non-Stick`, so both copies give the same name.
  A promotion line (`$1.00 from promo code`) between a name and its `Qty` isn't part of the name.
- The sentence about a temporary hold repeats the card amount and isn't a payment.
- A total repeated with the same label and amount counts once.

**When it's accepted.** Only when it adds up to the cent. "Lines" are the signed amounts between `Subtotal` and `Total`, such as
tax, promotion or a delivery fee, known or not, without the tip. The receipt's `Total` leaves the tip out and the page's has it in:

1. the items, at the price paid, add up to the subtotal plus the promotion (a negative amount);
2. the subtotal plus the lines, with or without the tip, is the printed `Total`;
3. the subtotal plus the lines plus the tip is what the ways of paying add up to.

Otherwise nothing is imported: "This receipt doesn't add up, so nothing was added." As with Costco, an accepted copy is imported
at once, with Undo.

## Storing it

No new table or column.

- **Order:** `retailer` is `sams_club`. `order_ref` is the order number without dashes, so the receipt and the page are one order. For a
  purchase in the club it is a hash of the `TC` number, which may be what the receipt's barcode holds, with `T` in front to tell it from an order number. The browser sends the number and the server hashes it, as for a Costco
  receipt's numbers, since hashing in the browser needs HTTPS. It is never stored; it shows as "Receipt
  11/14/2026", like Costco's.
- **Total:** `total` includes the tip. It is what the ways of paying add up to, not the printed `Total`.
- **Items:** `product_ref` stays empty, also when the page's link holds a product number. The receipt and purchases in the club have
  none, and a product known by number in one copy and by name in the other would have to be taught twice. `productKey` already
  falls back to the name without case and punctuation. `amount` is the price paid.
- **Driver tip:** an item named "Driver tip", with quantity 1. So it has a place in the split, its category is remembered like any
  product's, and no screen changes.
- **Tax and other lines:** nothing says which items were taxed. So the net of every line except `Promotion`, which the item prices
  already have in them, is shared over all items but the tip, by amount. An unknown line counts too, or the items wouldn't add
  up to the order. The core does this with `shares`: the parser passes that one signed amount and marks every product as sharing it
  and the tip as not. `tax` keeps the tax, `shipping` a delivery fee, and any other line is in the item totals only. It is an
  estimate: food carries some of the tax that belongs to other things. The split still adds up to the cent, and "Split by
  amount" lets the user correct it.
- **Paid with:** `card_total` is the sum of the card lines and `gift_card` is the Sam's Cash. Any other way of paying counts toward
  neither. With several card lines, each becomes a `retail_entries` row, as for Costco. When Sam's Cash paid part, each item's
  part of the charge is its share, as with a Costco shop card.

**The same order again.** One order can be pasted as a receipt and as a page, or once more after its charge changed:

- The latest copy's items, totals and payments replace the stored ones, and an undecided match is redone. Payment entries are
  replaced too, never counted together with the earlier copy's. `card_total` and `gift_card` always come from the latest copy, also
  when its Sam's Cash is 0: `merged` in `retail-orders.ts` keeps a known gift card amount over a 0 today, which would leave a wrong card part.
- The two copies can show different dates (the day it was ordered and, it seems, the day it was delivered). The later one is kept,
  since the card is charged near it, and entries take the order's date.
- Once a match with the order is accepted, another copy changes nothing: "Already here."

## Matching

The settings in `RETAILERS`:

- **Words in the bank's description:** `SAMS CLUB`, `SAM'S CLUB`, `SAMSCLUB`. The tests cover each.
- **Charged in parts:** no, as for Costco. Fuel at the same store would otherwise fit some set of items. An order that really was
  charged in parts, or whose tip was charged by itself, stays under No match.
- **Days before the order's date:** 3, a new setting that is 0 for the other stores. A receipt seems to carry the delivery date, while
  a bank may date a charge by the day it was ordered. The window after it stays 14 days. Both hold for `retail_entries` made from an
  order's own payments too, since the receipt says cards aren't charged until the order ships or is picked up. Two places in the
  code count on a charge never being earlier: `since` in `matchRetailer` and the words `daysAfter` makes.

The page warns that the amount can be a temporary hold and the final charge may differ. gmoney matches to the cent, so such an
order stays under No match until the user copies it again. It never links a charge that is only close. If the bank row itself
changes from the hold to the final amount while the match is undecided, the match is redone and falls away.

## Pasting the shared receipt itself

Open question, not part of the first version. The phone app's Share, then Copy, puts a PDF on the clipboard, which a Mac nearby can
paste. What a web page then gets, from the browsers' source in December 2026 (not tried on a Mac, apart from one paste into a chat
app that arrived as a 596 by 842 picture):

| Browser | Gets |
| --- | --- |
| Chrome and others built on it | a picture of the first page at 72 dots an inch, never the PDF |
| Safari, Firefox | nothing: neither offers PDF data to a page |

A PDF copied or picked as a *file* does reach the page. So there are two ways to go further, both in the user's own browser and
loaded only when used:

| | Read the PDF's text (`pdfjs-dist`) | Recognize the picture (`tesseract.js`) |
| --- | --- | --- |
| Works with | a chosen, dropped or sent file | a paste in Chrome |
| Download, compressed | about 0.5 MB | about 4 MB |
| Accuracy | exact | on one real receipt: enlarged 3 times, item names came out nearly right and two of the prices lost a digit. Reading the price column at several sizes gave every digit right at some of them, but not at all |

**Recommended: read the PDF.** A misread price is caught by the sums, but a misread name isn't, and it would make a product look new.
Recognition stays possible for later, only if every sum is right and two readings agree on the order number. Until either is built, a
pasted picture says "gmoney can't read pictures. For a receipt, copy the order's page with its items open." Sending the
text from the phone's Share menu, which needs neither, is a low-priority item in `BACKLOG.md`.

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

- Receipt: the net of an unknown negative line shared over the items, a wrapped name, a discounted item, a tip, Sam's Cash with a card, two cards, no tip, a quantity of 2, a delivery fee,
  an unknown way of paying, and each of the three sums off by a cent. Card digits are not in what is sent.
- Page: unit prices with a point, a price without one, `Was`, an item sold by weight, a `TC` number, repeated totals, items closed,
  plain text only, purchase history. No name, address, club location or card digits in what is sent.
- A receipt that doesn't name the club is refused.
- Receipt then page, and page then receipt, give one order with the same items, the later date and one set of entries. A second copy
  with no Sam's Cash sets it to 0. After
  an accepted match neither changes anything.
- Learning: a category taught from the receipt is suggested when the same product comes from a page. "Driver tip" is remembered.
- Items, tax and tip add up to the total, and the split adds up to the charge when Sam's Cash paid part. The tip carries no tax.
- A charge 2 days before the receipt's date links; one 4 days before doesn't. Costco's and Amazon's windows are unchanged.
- An order next to an unrelated fuel charge that some items fit links nothing to it. A changed final charge links nothing until the new copy.
- A Sam's Club charge never links to another store's order, or the other way round.
- Scorecard: mock orders, one with a tip and Sam's Cash and one with an unknown negative line, with zero wrong links at every interval.
