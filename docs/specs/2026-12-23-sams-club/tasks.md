# Tasks: Sam's Club

Spec: `spec.md` in this folder. Core and reader were built in one pull request. Build after
`docs/specs/2026-12-23-costco-receipts`.

## Core (Opus reviews)
- [x] The store's settings in `RETAILERS`, with days before the order's date, and its order link.
- [x] A later copy of the same order: replacing items, entries and both payment amounts (0 included), the later date, and leaving an accepted order alone.
- [x] Mock orders in the scorecard. `packages/core/CLAUDE.md`: the new setting.

## Reader
- [x] Read a receipt's text and an order's page in the browser, and import them from a paste.
- [x] The rows they send, with the tip as an item. `packages/fileimport/CLAUDE.md`.

## Later
- [ ] Fuel from the purchase history, to tell gas from groceries at the same store. Needs a check of the copied HTML first: the
      list shows a date and total for fuel but no number.
- [ ] Reading a receipt's PDF from a file, if sending its text from the phone (`BACKLOG.md`) turns out not to be enough.
- [ ] Returns, fuel receipts, the receipt of a purchase in the club and the "Print receipt" page, once a real copy of each has been checked.
- [ ] Walmart, if its receipt turns out to have the same layout.
