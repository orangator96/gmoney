# Tasks: retail orders (Amazon first)

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. The core waits for the core
import-loop build (`docs/specs/2026-12-22-core-import-loop`), which moves the files it edits.

## File parser
- [x] `parseRetailFile` in `packages/fileimport`: the Request Your Data zip and its CSVs, both extension CSVs, with
      made-up samples in `test/fixtures/retail`.

## Core
- [x] Migration: `retail_orders`, `retail_items`, `retail_charges`, with their debug-bundle rules.
- [x] `previewRetailOrders` and `importRetailOrders`, with their types; undoing an import, newest first.
- [ ] Migration: `retail_charge_items`, `retail_product_categories`; add the last to `CATEGORY_REFS` and decide what
      deleting a category does to what it taught.
- [ ] Unlink charges before a transaction or proposal they point at is deleted (account deletion, import undo).
- [ ] A matched order keeps its items, but a later zip can still change its total and tax: decide what the match does then.
- [ ] Skip cancelled orders; telling a refund to a gift card from one to a card needs the zip's disbursement type stored.
- [ ] Undoing an order import is refused once a charge from it was accepted, and removes open links and suggestions.
- [ ] Matcher as a ledger subscriber: candidates, reported charges, inferred charges (order, shipment, subset),
      refunds, digital and gift-card-only orders; scores and reasons.
- [ ] Split suggestion: scaling, largest-remainder rounding, category order, merge by category, memos.
- [ ] Proposals: the `order` origin; the retail settle module (accept, dismiss, learning).
- [ ] Events and `history.ts` mappings.
- [ ] Mock Amazon orders in the scorecard corpus; zero wrong links at every interval.

## Server
- [ ] "Recent imports", in the web and the CLI, describes an order import (its summary isn't a bank import's).
- [ ] `POST /api/retail/import`, `GET /api/retail/orders`, `order` in the transaction detail response. The import
      route takes a larger file than a bank export: the Amazon zip can pass 20 MB.

## Web
- [x] Mockups (made-up store orders): the import preview, the To review row and split editor for an order, and the
      details panel's Order section.
- [ ] Build them from the `Amazon*` boards. The split editor keeps each part's item names as its memo when it saves,
      its add button reads "+ Add", and an empty category reads "Uncategorized".
- [ ] Mockup of the list of imported orders, approved before any code.
- [ ] Build the list, with its links from the import screen and the Order section.

## Gift card account (last)
- [ ] Build the approved offer (on the import preview board), then the account and its rows through the normal importer.
