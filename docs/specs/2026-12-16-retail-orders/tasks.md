# Tasks: retail orders (Amazon first)

Spec: `spec.md` in this folder. Wait for user-defined categories and manual accounts (above this in BACKLOG.md).
Files the implementer needs: `packages/core/src/{migrations,commands,categorize,history,importer,types,index}.ts`,
`packages/fileimport/src/{service,csv,values,bundle}.ts`, `apps/server/src/app.ts`, `apps/web/src/Transactions.tsx`
and the details panel, `packages/corpus`.

## Before building
- [ ] Mockup `docs/mockups/OrderMatch.dc.html` (made-up store orders): the To review row with items and suggested
      parts, the split editor pre-filled, and the details panel's Order section; published to the canvas and
      reviewed by the owner.
- [ ] Small made-up samples of the zip's three CSVs and both extension CSVs in `test/fixtures`, built from their headers (never a real export; `pnpm gmoney scrub` if a real file is ever used).

## Core
- [ ] Migration: `retail_orders`, `retail_items`, `retail_charges`, `retail_charge_items`, `retail_product_categories`.
- [ ] Debug-bundle `RULES` for every new column; export and backup cover the tables.
- [ ] Matcher (`packages/core/src/retail.ts`): candidates, reported charges, inferred charges (order, shipment,
      subset), refunds, digital and gift-card-only orders; scores and reasons; runs after order and bank imports.
- [ ] Split suggestion: scaling, largest-remainder rounding, category order, merge by category, memos.
- [ ] Commands `acceptOrderMatch`, `dismissOrderMatch`; user edits drop a suggestion; learning on accept; every write through the undoable row helpers.
- [ ] Events and `history.ts` mappings.

## File import
- [ ] Retail parser in `packages/fileimport`: the Request Your Data zip (Order History, Refund Details, Digital Content Orders) and both extension CSVs, skip repeated headers, money and gift labels,
      digital and cancelled orders; preview and undoable batch; re-import updates by order number.
- [ ] Gift card account offer and gift card rows through the normal importer.

## Server and web
- [ ] `POST /api/retail/import`, `GET /api/retail/orders`, `order` in the transaction detail response.
- [ ] To review row: order and items, suggested parts; Enter/A accept, S edit, X dismiss.
- [ ] Details panel Order section.

## Tests
- [ ] Parser, matcher, splits and commands tests as listed in the spec.
- [ ] Mock Amazon orders in the scorecard corpus; zero wrong links at every interval.
