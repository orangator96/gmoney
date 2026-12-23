# Tasks: paste store orders

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. Don't start until the retail order
screens are merged.

## Core (Opus reviews)
- [x] Migration: `retail_items.amount` can be NULL, with every reader of it handling that; `retail_orders.card_total`;
      `retail_entries`. Debug-bundle rules for all three.
- [x] Import: card totals, unpriced items, entries counted across overlapping pastes, and which source wins.
- [x] Matching: the card total, orders matched by their entries, refunds from two sources, suggestions without prices.
- [x] Settling: part charges that aren't rivals, when an order counts as matched, and what such a charge teaches.
- [x] Filling in an accepted order, and undoing that import.
- [x] Scorecard: the mock orders also arrive as pastes.
- [x] `packages/core/CLAUDE.md`: entries are evidence, not links; the new rival and undo rules.

## File parser
- [x] The rows a paste sends, read by `parseRetailFile`.

## Web
- [ ] Check what Safari and Firefox put on the clipboard. Not checked: only Chromium was at hand. A copy without HTML is
      told to copy the page itself.
- [x] Read the three pages in the browser, and open the order preview from a paste.
- [x] The screens on the `AmazonPaste` board, with the Needs prices tab.

## Later
- [ ] Returned, refunded and replaced deliveries on the Orders page were written without a real copy of one. Check how
      Amazon marks their headings: one after a cancelled delivery, without a heading element, is read as part of it, so
      its items are left out.
- [ ] Digital orders from their own tab, once someone has checked what a copy of it holds.
- [ ] Reading an order's page saved as a PDF, if pasting turns out not to be enough.
