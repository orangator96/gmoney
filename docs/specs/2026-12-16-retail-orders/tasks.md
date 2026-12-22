# Tasks: retail orders (Amazon first)

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. The core waits for the core
import-loop build (`docs/specs/2026-12-22-core-import-loop`), which moves the files it edits.

## File parser
- [x] `parseRetailFile` in `packages/fileimport`: the Request Your Data zip and its CSVs, both extension CSVs, with
      made-up samples in `test/fixtures/retail`.

## Core
- [ ] Migration: `retail_orders`, `retail_items`, `retail_charges`, `retail_charge_items`, `retail_product_categories`;
      add the last to `CATEGORY_REFS`.
- [ ] Debug-bundle `RULES` for every new column; export and backup cover the tables.
- [ ] `previewRetailOrders` and `importRetailOrders`, with their types; undoing an import.
- [ ] Matcher as a ledger subscriber: candidates, reported charges, inferred charges (order, shipment, subset),
      refunds, digital and gift-card-only orders; scores and reasons.
- [ ] Split suggestion: scaling, largest-remainder rounding, category order, merge by category, memos.
- [ ] Proposals: the `order` origin; the retail settle module (accept, dismiss, learning).
- [ ] Events and `history.ts` mappings.
- [ ] Mock Amazon orders in the scorecard corpus; zero wrong links at every interval.

## Server
- [ ] `POST /api/retail/import`, `GET /api/retail/orders`, `order` in the transaction detail response. The import
      route takes a larger file than a bank export: the Amazon zip can pass 20 MB.

## Web
- [ ] Mockups (made-up store orders), approved before any code: the import preview, the To review row and split editor
      for an order, and the details panel's Order section.
- [ ] Build them.

## Gift card account (last)
- [ ] Mockup of the offer, then the account and its rows through the normal importer.
