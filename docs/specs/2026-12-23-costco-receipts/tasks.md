# Tasks: Costco

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. Build after
`docs/specs/2026-12-23-paste-store-orders`.

## Core (Opus reviews)
- [x] Accept a second retailer: settings per store in `RETAILERS`, the order link, the proposal's origin, and undoing an import
      when a later one touched other orders.
- [x] One part for items without a category, and `splitByItem`, with its history line.
- [x] Mock receipts in the scorecard. `packages/core/CLAUDE.md`: how to add a store.

## File parser
- [x] The rows a pasted receipt sends, with the store in them. `packages/fileimport/CLAUDE.md`.

## Web
- [x] Read a receipt in the browser, and import it from a paste.
- [ ] Read a Costco.com order in the browser (spec, "A Costco.com order": what it has to clear first).
- [x] Store names instead of "Amazon", and the Store column.
- [x] Choosing categories item by item (board `CostcoReceipts`).

## Later
- [ ] Returns and gas receipts, once a real copy of each has been checked.
