# Tasks: Sam's Club

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. Build after
`docs/specs/2026-12-23-costco-receipts`.

## Core (Opus reviews)
- [ ] The store's settings in `RETAILERS`, with days before the order's date, and its order link.
- [ ] A later copy of the same order: replacing items and entries, the earlier date, and leaving an accepted order alone.
- [ ] Mock orders in the scorecard. `packages/core/CLAUDE.md`: the new setting.

## Reader
- [ ] Read a printed receipt and an order's page in the browser, and import them from a paste.
- [ ] The rows they send, with the tip as an item. `packages/fileimport/CLAUDE.md`.

## Later
- [ ] Fuel from the purchase history, to tell gas from groceries at the same store. Needs a check of the copied HTML first: the
      list shows a date and total for fuel but no number.
- [ ] Returns, fuel receipts and the printed receipt of a purchase in the club, once a real copy of each has been checked.
- [ ] Walmart, if its receipt turns out to have the same layout.
