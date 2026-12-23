# Tasks: Closest match

## Core and server
- [x] The `candidate` state: the matcher plans it for a decided row, keeps it when nothing changed, and swaps it with a suggestion when the row's state changed.
- [x] Every reader and release of `retail_charges` checked: left out as a match, released as a suggestion.
- [x] `attachOrder`, `dismissOrderMatch` on a candidate, history, undo and redo.
- [x] The views: account on charges, `closest`, `possible_order`, `possibleOrder`.
- [x] Tests, `packages/core/CLAUDE.md`, `docs/DESIGN.md`.

## Web
- [ ] Store orders: the account on charges, the closest match, Attach and Not this one, both widths and row heights.
- [ ] The "Order?" mark on rows and "Possible order" in the details.
- [ ] Tests, `apps/web/CLAUDE.md` and `transactions.md`, the help topic, `docs/mockups/README.md`, screenshots.
