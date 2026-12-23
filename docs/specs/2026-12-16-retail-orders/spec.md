# Retail orders: match store orders to card charges and suggest splits

BACKLOG item: "Retail orders, Amazon first". Builds after user-defined categories and manual accounts (both above
it in BACKLOG.md). Mockups: the `Amazon*` boards in `docs/mockups/`, approved December 22, 2026.

Revised December 22, 2026 to build on proposals (migration 17), which arrived after the first draft: an order's
suggestion is a proposal, not a second mechanism.

## Goal

An Amazon purchase reaches gmoney as one card charge described "AMAZON MKTPL*AB12CD34", often for an odd amount,
because Amazon charges per shipment, not per order. After this, the user imports their order history, gmoney pairs
each charge with the order (or shipment) it paid for, and the row in To review shows the items and a suggested split
by category. Approving takes one key, as with a category guess. Nothing is ever applied without review (the user's
call, Dec 2026), and nothing overwrites a category, split or memo the user set.

The module is retailer-neutral: Amazon is the first source, and Target, Walmart or Costco later add a parser, not
tables.

## Where the data comes from

Update, December 23, 2026: a robot that reads Amazon was turned down, since it could put the user's Amazon account at risk.
Wherever this spec expects charges from the download robot, the user can paste Amazon's Transactions page instead. Its entries
are kept apart as evidence for the matcher, not as reported charges (`docs/specs/2026-12-23-paste-store-orders`).

Amazon has no consumer API and retired its Order History Reports page in 2023. gmoney never signs in to Amazon or
stores an Amazon password (design doc "Decided against", widened in this change to stores as well as banks). Order data arrives as files the user exports (the extension's CSVs day to day, Amazon's own zip once for history if
the user has it), and later from the download robot running in the user's own browser.

| Source | Status in this spec | What it carries |
| --- | --- | --- |
| Order History Reporter extension, orders view (CSV) | Built here, the everyday source (free, minutes to export) | `order id, order url, items, to, date, total, shipping, shipping_refund, gift, tax, refund, payments` |
| Order History Reporter extension, items view (CSV) | Built here | `order id, order url, order date, quantity, description, item url, unit price, total price, subscribe & save, ASIN` |
| Order History Reporter extension, transactions view | Not used: a paid feature of the extension | One row per real card charge: date, order id(s), card last four, amount |
| Amazon "Request Your Data" zip | Built here, optional: a one-time history backfill and richer shipment detail when the user has one (Amazon can take up to a month to deliver it, so nothing may depend on it) | `Your Amazon Orders/Order History.csv`: one row per item, back to the account's first order, with `Order ID, Order Date, Ship Date, Unit Price, Unit Price Tax, Original Quantity, Shipment Item Subtotal, Shipment Item Subtotal Tax, Shipping Charge, Total Discounts, Total Amount, Payment Method Type, Order Status, Website, ASIN, Product Name`; `Your Returns & Refunds/Refund Details.csv`: `Order ID, Refund Amount, Refund Date, Disbursement Type`; `Digital Content Orders.csv` for Kindle and other digital orders |
| Download robot recipe for Amazon | Later (robot not built) | Amazon's Your Payments › Transactions page (real charges) and order pages, posted to the same import as reported charges |

Observed in the Request Your Data zip (checked once against a real export, not stored): it takes Amazon
hours to weeks to deliver; dates are ISO timestamps (`2026-01-02T03:04:05.000Z`), so convert to the user's time
zone before taking the day; money can carry a leading quote (`'-1.00'`); `Shipment Item Subtotal` and its tax are per
shipment, repeated on each item row of that shipment (items sharing order, ship date and shipment subtotal are one
shipment); `Total Amount` is per item: (unit price + unit tax) x quantity + shipping + discounts (discounts negative);
`Payment Method Type` names the card's last four (`Visa - 1234`) and flags a gift card share (`Gift Certificate/Card
and Visa - 1234`) without its amount, so the card's part of such an order is unknown from the zip alone;
cancelled rows (`Order Status` Cancelled) and other sites (`Website` not the user's store, Whole Foods) are skipped;
files hold other folders (photos, cart history, reviews) that are never read or stored.

Observed in the extension's exports (checked against one user's 2026 files, not stored): the header row can repeat mid-file
(skip any row equal to the header); `payments` holds one entry per order on the order date equal to `total`, so it
is **not** the list of real charges, and `total` is the card's part only (net of `gift`); Kindle orders appear with no tax or shipping; cancelled orders have an empty
`total`; `total` often differs from items + tax + shipping because promotions and discounts aren't exported; `gift`
is the gift card balance used and can hold a label (`Gift Card: $5.00`); `refund` is the order's total refunded.

How each source fills an order: the card's charge is always `total - gift_card`. From the extension, `total` =
its `total` + its `gift` and `gift_card` = its `gift`. From the zip, `total` = the sum of the items' `Total Amount`
and `gift_card` is 0, or NULL when `Payment Method Type` names a gift card; an extension import of the same order
later fills it in (its `gift` only: the zip's items, with their item `total`, ship dates and shipments, are kept).
While `gift_card` is NULL, only tier 2c below applies, using the items' zip `total` unscaled: a subset fits when
those totals sum to the charge within 2 cents per item (items the gift card didn't pay for); otherwise no match, and
no gift card row is made. The reverse also holds: a zip import over an order the extension already
filled never replaces a known `gift_card` (the zip's NULL or 0 leaves it as is); it sets `total` from the zip's
items and replaces the items only when the order is unmatched. An order left open because its gift card amount is
unknown is listed by `GET /api/retail/orders?status=open` with that reason.

## Data model (migration N, next free number)

Module tables, retailer-neutral, foreign keys into the core, no copies of core facts:

```sql
CREATE TABLE retail_orders (
  id TEXT PRIMARY KEY,
  retailer TEXT NOT NULL,              -- 'amazon'
  order_ref TEXT NOT NULL,             -- the retailer's order number
  date TEXT NOT NULL,
  total INTEGER,                       -- full order total across all payment methods; NULL = unknown or cancelled
  tax INTEGER, shipping INTEGER,
  gift_card INTEGER,                   -- gift card part; 0 = none; NULL = used but amount unknown (zip only)
  refunded INTEGER NOT NULL DEFAULT 0,
  digital INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0, -- stays set; nothing was charged
  status TEXT NOT NULL DEFAULT 'open', -- open | ignored; "matched" (accepted charges cover every item) is worked out when read
  last4 TEXT,                          -- the card, when the source names one
  source_rows TEXT,                    -- the row(s) as received, never edited
  batch_id TEXT REFERENCES import_batches(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_retail_orders_ref ON retail_orders(retailer, order_ref);

CREATE TABLE retail_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES retail_orders(id),
  product_ref TEXT,                    -- ASIN
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL,             -- price x quantity, before tax
  total INTEGER,                       -- with tax, shipping and discounts, when a source reports it (zip `Total Amount`)
  ship_date TEXT, shipment_ref TEXT,   -- when a source reports them
  returned INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE retail_charges (          -- one card charge or refund, reported by a source or inferred
  id TEXT PRIMARY KEY,
  retailer TEXT NOT NULL,
  order_id TEXT REFERENCES retail_orders(id), -- NULL for a charge covering several orders
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,             -- negative = charge, positive = refund, as in transactions
  last4 TEXT,
  kind TEXT NOT NULL,                  -- reported | inferred
  transaction_id TEXT REFERENCES transactions(id),
  state TEXT NOT NULL DEFAULT 'open',  -- open | suggested | accepted | dismissed
  score REAL, reasons TEXT,
  proposal_id TEXT REFERENCES proposals(id), -- the suggestion this charge made
  batch_id TEXT REFERENCES import_batches(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE retail_charge_items (id TEXT PRIMARY KEY, charge_id TEXT NOT NULL REFERENCES retail_charges(id),
  item_id TEXT NOT NULL REFERENCES retail_items(id));
CREATE UNIQUE INDEX idx_retail_charge_items ON retail_charge_items(charge_id, item_id);
CREATE INDEX idx_retail_charges_tx ON retail_charges(transaction_id);

CREATE TABLE retail_product_categories ( -- one row per product per charge that taught it, when the user approves
  id TEXT PRIMARY KEY,
  retailer TEXT NOT NULL, product_key TEXT NOT NULL, -- ASIN, else a normalized name
  category_id TEXT NOT NULL REFERENCES categories(id),
  charge_id TEXT NOT NULL, taught_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_retail_product_categories ON retail_product_categories(charge_id, product_key);
-- A product's category is the one with the most rows, the newest on a tie.
-- Categories are a tree (docs/specs/2026-12-17-categories): add this table to CATEGORY_REFS in
-- packages/core/src/categories.ts so deleting a category merges its learned products too; any category, parent or not, is valid.
```

Every column gets a debug-bundle rule (`packages/fileimport/src/bundle.ts` `RULES`): item and order names, order
and product refs, `product_key` (it can be a product name), `shipment_ref`, `last4` and `reasons` scrubbed, none of
them kept, and `source_rows` left out whole; amounts scaled and dates shifted like the core's.
Export, backup and migrations cover the tables like any other.

## Import

`packages/fileimport` parses, the core stores. `parseRetailFile` reads the Request Your Data zip whole (only the three
files above, by path inside the zip), its CSVs one by one, and the two extension CSVs by their headers (either order).
It skips repeated header rows, returns money in cents and dates as days in the user's time zone, marks orders `digital`
from the zip's `Digital Content Orders.csv`, or in the extension's orders file when the order has no tax, no shipping
and no `to` recipient, and keeps in an order's `raw` rows (stored as `source_rows`) only the columns it reads, so no name or address is stored.

The core owns the plain types (`RetailOrder` with its items, `RetailRefund`; the parser returns them) and exports
`previewRetailOrders(ledger, input)`, which writes nothing, and `importRetailOrders(ledger, input)`, which writes one
`import_batch` through the row helpers. Both take `{ retailer, orders, refunds }` and decide what is new, updated,
unchanged or skipped with the same function, so the preview can't disagree with the import. Re-importing updates orders
by `(retailer, order_ref)`; an item set is replaced only when the order is unmatched and the new source has at least as
much detail (the extension's items never replace the zip's). Undoing an import also removes the open links and
suggestions made from it, and is refused with a clear message if a charge from it was accepted. Never special-case one
user's file: fix the general rule and add a made-up file to `test/fixtures/retail`.

## Matching

Runs after an order import and after every bank import (orders wait, like transfers waiting for their other side), as
a durable ledger subscriber: it names its event types, never one it writes itself, runs once per batch and returns at
once when no order is open. Rows of tracking-only accounts are skipped.
Candidates are bank transactions whose cleaned description matches the retailer (payee or description key contains
`AMAZON` or `AMZN`, configurable list per retailer), not already linked, not deleted, and not split or categorized
by the user.

1. **Reported charges** (v1 has only the zip's refunds, item 3; card charges come with the download robot later): same amount to the cent; same card when `last4` maps to
   an account (a mismatch rules it out, a missing `last4` doesn't); bank date 0–5 days after the charge date; ties
   go to the closest date, then the older transaction.
2. **Inferred charges** (orders and items only): per open order, build candidate charges in this order and stop at
   the first tier with exactly one fitting transaction in the window (order date to order date + 14 days):
   a. the whole order: `total - gift_card`;
   b. one shipment, when the zip supplied it and the order has no gift card part (items grouped by order, ship date and shipment subtotal; its charge is
      the sum of their item `total`), with `last4` from `Payment Method Type` ruling out other cards;
   c. a subset of items, for orders of at most 12 items (the usual path with the extension's files, which carry no
      shipments): each item's estimated charge is its `amount` scaled by
      `(total - gift_card) / sum(amount)` (folds in tax, shipping and discounts); a subset fits within 2 cents per item in it,
      and the remaining items must later fit another charge or stay open.
   Two or more fitting transactions, two orders fitting one transaction, or two subsets fitting one transaction: the
   first version suggests nothing. The charge stays in To review like any other row and the orders stay open.
   Letting the user pick the order is later work, with its own mockup and command (see Out of scope).
3. **Refunds:** when the zip supplied them, each `Refund Details` row (amount and date) is a reported refund charge
   under this item's rules, not item 1's, matched to a positive
   Amazon transaction 0–10 days after its refund date by amount. Without it, a positive Amazon transaction 0–60 days
   after an order with `refunded > 0` and equal amount (or a
   returned item's estimated charge) is linked to that order; its suggested split mirrors the categories the items
   were approved with.
4. **Digital orders** (Kindle books, apps, video, music) are spending and match like any order. Amazon often bills
   them under its own descriptor (`AMAZON DIGITAL`, `KINDLE SVCS`, `AMZN DIGITAL`), included in the candidate list,
   and often combines several digital orders from the same few days into one charge, so for digital orders the subset
   search in 2c also runs across orders: up to 6 open digital orders dated within 3 days before the charge.
5. **Orders that cost nothing on a card** (`total - gift_card` = 0: free or Kindle Unlimited books, or paid wholly by
   gift card)
   never match a card; with the gift card account they still land there as spending (below). Orders older than the oldest Amazon
   transaction in gmoney stay open quietly.

Each link stores a score and reasons ("same amount", "2 days after the order", "3 of 5 items") the review row
shows, as `match_suggestions` do today.

## Split suggestions

For a linked charge, each item's part is its estimated charge scaled to the transaction amount, rounded by largest
remainder so the parts sum to the cent. Category per item, first that applies: the product's learned category
(`retail_product_categories`), then a rule matching the item name, then the payee's usual category, else none.
Parts with the same category merge; each part's memo lists its item names (the proposals' 200-character cap, cut with
"…"). The suggestion is a proposal: one category for the whole charge is a category proposal (no memo, since the Order
section shows the items), several are a split proposal.

## Proposals from orders

Proposals get an origin kind `order` that only core code can set, never MCP or the API. It differs:

- It may replace a category gmoney guessed (otherwise refused as `has_category`), never one the user chose or
  approved. Dismissing it restores the earlier guess.
- It supersedes an open proposal from another origin, since an order is stronger evidence, and no other origin replaces
  it.
- The open and per-day caps don't apply, or a first import would stop partway.
- `dismissed_before` doesn't apply. A dismissed charge and transaction pair is remembered in `retail_charges`, so a
  different order can still be suggested.
- A split part may have no category, which is common before anything is learned. Accepting is refused until every part
  has one, and the split editor opens already filled in.

## Review

- The To review row shows the order and the suggested parts (`AmazonReview`). Under the payee, the item names with a
  small box mark take the place of the bank's description, which stays in the details panel and as the line's `title`.
  A suggestion from an order with every category known is a dashed box with its own round `SourceMark` (the same box
  mark). With any part unknown it is a solid box with no mark, like any empty one; that category reads "Uncategorized",
  and in a split it comes first ("Uncategorized · Household · Pets"), so
  cutting the label short never hides it.
- Approving accepts, the split editor opens pre-filled, and dismissing works as for any proposal. There is no retail
  accept command. While a part has no category, approving opens the editor instead.
- **"Not this order"** is a quiet text link at the bottom of the details panel's Order section, with no confirmation
  (Undo covers it), hidden from view-only people. It exists because nothing else dismisses a category or split
  suggestion in the app, and one item with no category has no proposal at all. Its command,
  `dismissOrderMatch { chargeId, version }`, is one undoable action: it dismisses any open order suggestion, unlinks
  the charge and remembers the order and transaction pair so they're never paired again; the order is open again, and
  the matcher runs, so another order may be suggested. It works after approval too: the link and what that approval
  taught go, and the user's category, split and memos stay. Dismissing an order proposal uses the same code.
- The split editor (`AmazonSplit`) shows each part's item names beside its category and keeps them as that part's memo
  when it saves (today it saves no memos). Its button to add a part reads "+ Add", for every split.
- Accepting, dismissing and learning happen inside the user's own action, not in a subscriber, so one undo takes all of
  it back. Where proposals settle or are dismissed, they call a small retail settle module that doesn't import
  `proposals.ts`, so no import loop appears. Accepting marks the charge `accepted` and teaches the products. If the user
  picks something else, the order link stays and it teaches only what is certain: every item when there is one category
  for the whole charge, or the items of a part whose amount is unchanged. Dismissing unlinks the charge and reopens the
  order.
- A later bank change to the amount re-runs matching for that transaction only.
- The details panel gets an Order section: order number with a link to the retailer's order page, items with prices,
  which of them this charge paid for, and the other charges of the same order.
- Every write goes through the ledger's undoable row helpers (`insertRow`, `updateRow`, `deleteRow`; every table has a
  single `id` key for that reason). `retail_orders` and `retail_charges` join the tables whose `version` `updateRow`
  bumps.
- Events: `retail.imported`, `retail.matched`, `retail.accepted`, `retail.dismissed`, mapped in `history.ts`
  ("Matched to Amazon order 112-…", "Split from Amazon order") and read through `eventStands`, so undone ones drop out.
  Their data keys get scrub rules.
- API: `POST /api/retail/import?name=&tz=&add=` takes one file as the body and previews everything under that upload
  (`add` is the token, so the extension's two files make one import; a file that isn't an order file answers
  `not_orders`, and the screen reads it as a bank file), then `POST /api/retail/import/:token/commit`.
  `GET /api/retail/orders?status=open|matched|ignored|cancelled`. The transaction detail response gains `order`, and
  every transaction row `store_order` (the item names, and whether the match is still a suggestion).
- An upload is at most 100 MB (the zip holds folders gmoney never reads). It is parsed when it arrives and only what
  was read is kept. Each order CSV is held to 30 MB, each cell to 20,000 characters, and one order to 1,000 rows and
  100 refunds.
- Import preview (`AmazonImport`): the date range; counts of new, updated, already here and cancelled orders; the
  newest orders; and, when a gift card paid part of any, the gift card account offer with "Add a gift card account"
  chosen (once that account is built). Afterwards: "Imported 90 orders · 61 charges to review" with Undo, or "Nothing
  new in these orders".
- Order section (`AmazonDetails`): the order's date and number (a link to the retailer's order page), the items this
  charge paid for with their prices, then the order's other charges and their items in quiet text.

## List of imported orders

Boards: `AmazonOrders`, `AmazonOrdersCompact`, `AmazonOrdersMore`, approved December 22, 2026.

A table of the imported orders that works like the Transactions register. It holds every store's orders, so it is titled
"Store orders" and nothing in its address, components or route names a store; a Store column comes with the second store. Comfortable rows show the date, the items with
the order number under them, the order total, and the card charges that paid for it, or "No match". Compact rows are one
line, with the order number in its own column; an order with several charges shows the first and "+1". The order number
opens that order at the retailer in a new tab. Choosing a charge opens its transaction.

- Tabs: All and No match. Column filters, search (`/`, which also finds order numbers), the row height switch and the
  keyboard shortcuts button are the register's own: pull them out of `apps/web/src/transactions` into something both
  tables use, don't copy them.
- No checkboxes or row actions: there is nothing to approve or change on an order.
- "Import" is the page's main button. It is opened from the import screen ("Imported orders") and from the Order section
  ("All orders"), not from the sidebar.
- On a phone: search, filter and import in the top bar, the tabs below, and the order number in each row.

What the funnels open: Date and Total are the register's date and amount pickers (totals have no money in or out), Items
and Order pick from the values listed, and Card charge is "Matched" or "No match". The only shortcuts here are `/` and `?`.
Cancelled orders aren't listed.

Its data is `GET /api/retail/orders`.

## Gift card balance as an account

Partly gift-card orders only add up if the gift card is money too (the user's idea, Dec 2026). With manual accounts
built, the import offers to create an "Amazon gift card" account (type `other`, on budget). Each order with
a known `gift_card > 0` adds a row to it for that amount, source `file:retail-gift:<accountId>`, through the normal importer
(so it keeps an imported record), with the same item split suggestion scaled to its share. A card charge to Amazon
whose description says gift card reload becomes a transfer into it through normal transfer matching; a refund to
the gift card is an inflow there. When the user enters Amazon's shown balance, it reconciles like any account.
Without the account the gift card part is just left out, and the card part's split is scaled to the card amount.

## Tests

- Parser: both CSVs, repeated headers, cancelled and digital orders, labelled gift amounts, quotes and newlines in
  item names (fixtures built by `pnpm gmoney scrub`).
- Matcher: whole order, two shipments of one order, three items in two charges, two identical orders on the same
  day (no suggestion), refunds, card mismatch, digital and gift-card-only orders, order before history.
- Matcher, more: an order with unknown `gift_card` (zip only) uses only the subset tier; several digital orders in
  one charge; a dismissed pairing is never proposed again; tier 2b is skipped for an order with a known gift card.
- Splits: rounding to the cent, merge by category, learned category beats rule, user edit drops the suggestion.
- Proposals: the `order` origin can't be set from outside and follows the differences above; approving with a part
  without a category is refused; undo of accept removes what it taught and reopens the suggestion; undo of dismiss
  reopens it.
- Import: re-import updates by `(retailer, order_ref)` and keeps a matched order's items; an extension import fills
  a zip order's unknown `gift_card` and keeps its items; a zip import over an extension order keeps its `gift_card`; gift card rows and their
  scaled split.
- Debug bundle: every new column and every `retail.*` event key has a rule (the bundle refuses otherwise).
- Scorecard: a mock Amazon order stream for the mock card in `packages/corpus`, replayed at every interval with
  zero wrong links.

## Out of scope

Picking the order when several fit one charge (later, with its own mockup and command). Whole Foods and Amazon Fresh, Subscribe & Save beyond ordinary shipments, non-US sites, Amazon Business, the
download robot recipe, LLM categorizing of items (later,
with the design doc's AI features), HSA flags on items (the HSA module).
