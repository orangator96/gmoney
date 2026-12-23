# Tasks: paste store orders

Spec: `spec.md` in this folder. Each section is its own pull request, in this order. Don't start until the spec is no longer
marked draft and the retail order screens are merged.

## Before building
- [ ] Settle every "to confirm" from a real copy of the Transactions page and of one order's page.
- [ ] Check what Safari and Firefox put on the clipboard.
- [ ] Mockup: the preview for a paste, and an order whose prices aren't known yet.

## Core (Opus reviews)
- [ ] Migration: `retail_items.amount` can be NULL, with every reader of it handling that.
- [ ] Reported charges from a file, and recognizing the same refund from two sources.
- [ ] Matching by reported charge, charges for part of an order, and suggestions without prices.
- [ ] Filling in prices on an accepted order.

## File parser
- [ ] The rows a paste sends, read by `parseRetailFile`.

## Web
- [ ] Read the copied pages in the browser, and open the order preview from a paste.
- [ ] Show an order whose prices aren't known yet.
