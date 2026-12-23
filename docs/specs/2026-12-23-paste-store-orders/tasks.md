# Tasks: paste store orders

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. Don't start until the retail order
screens are merged.

## Core (Opus reviews)
- [ ] Migration: `retail_items.amount` can be NULL, with every reader of it handling that; `retail_orders.card_total`;
      `retail_entries`. Debug-bundle rules for all three.
- [ ] Import: card totals, unpriced items, entries counted across overlapping pastes, and which source wins.
- [ ] Matching: the card total, orders matched by their entries, refunds from two sources, suggestions without prices.
- [ ] Settling: part charges that aren't rivals, when an order counts as matched, and what such a charge teaches.
- [ ] Filling in an accepted order, and undoing that import.
- [ ] Scorecard: the mock orders also arrive as pastes.
- [ ] `packages/core/CLAUDE.md`: entries are evidence, not links; the new rival and undo rules.

## File parser
- [ ] The rows a paste sends, read by `parseRetailFile`.

## Web
- [ ] Check what Safari and Firefox put on the clipboard.
- [ ] Read the three pages in the browser, and open the order preview from a paste.
- [ ] The screens on the `AmazonPaste` board, with the Needs prices tab.

## Later
- [ ] Digital orders from their own tab, once someone has checked what a copy of it holds.
- [ ] Reading an order's page saved as a PDF, if pasting turns out not to be enough.
