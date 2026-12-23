# Tasks: retail orders (Amazon first)

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. The core waits for the core
import-loop build (`docs/specs/2026-12-22-core-import-loop`), which moves the files it edits.

## File parser
- [x] `parseRetailFile` in `packages/fileimport`: the Request Your Data zip and its CSVs, both extension CSVs, with
      made-up samples in `test/fixtures/retail`.

## Core
- [x] Migration: `retail_orders`, `retail_items`, `retail_charges`, with their debug-bundle rules.
- [x] `previewRetailOrders` and `importRetailOrders`, with their types; undoing an import, newest first.
- [x] Migration: `retail_charge_items`, `retail_product_categories`, in `CATEGORY_REFS`. Deleting a category with nowhere
      to move what it taught forgets it.
- [x] Unlink charges before a transaction or proposal they point at is deleted (account deletion, import undo).
- [x] A matched order keeps its items once the match is accepted; a later file may still change its total and tax, which
      the accepted match ignores. An undecided match is redone from the newer file.
- [x] Skip cancelled orders.
- [x] Undoing an order import is refused once a charge from it was accepted, and removes open links and suggestions.
- [x] Matcher as a ledger subscriber: candidates, reported charges, inferred charges (order, shipment, subset),
      refunds, digital and gift-card-only orders; scores and reasons. Ambiguous candidates are returned, not stored.
- [x] Split suggestion: scaling, largest-remainder rounding, category order, merge by category, memos.
- [x] Proposals: the `order` origin; the retail settle module (accept, dismiss, learning).
- [x] Events and `history.ts` mappings.
- [x] Mock Amazon orders in the scorecard corpus (`store-orders`); zero wrong links at every interval.

Known gaps:
- Undoing a bank import gives an accepted match back if the row exists, without checking whether the user has since
  made that row a transfer. It affects only whether the order reads as matched, never amounts.
- The parser drops cancelled rows, so a cancellation that only a newer zip shows is lost; only the extension's orders
  file sets `cancelled`.
- A refund's suggestion uses the product's learned category now, not the categories the purchase was approved with.
- A refund to a gift card can't be told from one to a card until the zip's disbursement type is stored (gift card
  account).
- A suggestion for one item with no category yet has no proposal, so it can only be taken off from the details panel
  ("Not this order").
- Approve an order, take it off, let another charge of the same amount get it suggested, then undo the removal: the
  order is accepted on the first row and still suggested on the second until the next import. Approving the second
  releases the suggestion, so nothing is paid twice.

## Server
- [x] "Recent imports", in the web and the CLI, describes an order import (its summary isn't a bank import's).
- [x] `dismissOrderMatch` ("Not this order"), `store_order` on rows, `order` in the detail.
- [x] `POST /api/retail/import`, `GET /api/retail/orders`, `order` in the transaction detail response. The import
      route takes a larger file than a bank export: the Amazon zip can pass 20 MB. It still needs a size cap: one huge
      CSV cell within the parser's limits can use about 1.3 GB of memory.

## Web
- [x] Mockups (made-up store orders): the import preview, the To review row and split editor for an order, and the
      details panel's Order section.
- [ ] "Not this order" at the bottom of the Order section (`dismissOrderMatch`).
- [ ] Build them from the `Amazon*` boards. The split editor keeps each part's item names as its memo when it saves,
      its add button reads "+ Add", and an empty category reads "Uncategorized". A split part from an order may have no category
      (`categoryId` null), which the row and editor show that way.
- [x] Mockups of the list of imported orders.
- [ ] Move the register's column filters, search, row height switch and shortcuts button out of `transactions` so another
      table can use them.
- [ ] Build the list on them, with its links from the import screen and the Order section.

## Gift card account (last)
- [ ] Build the approved offer (on the import preview board), then the account and its rows through the normal importer.
