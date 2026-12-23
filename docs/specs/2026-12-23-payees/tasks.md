# Tasks

Spec: [spec.md](spec.md). Two pull requests, in this order.

## 1. Core and server (Opus review)

- [x] Migration, `Payee` types, bundle rule, JSON download
- [x] `renamePayee`, with the learning shared with `mergePayees`
- [x] `setPayeesHidden`, and showing a payee again when a row gets it
- [x] `keepPayeesApart`; `listLookalikes`
- [x] `listPayees` and `getPayee`; the server's routes
- [x] History wording (the new events are about payees and rules, so none shows in a transaction's history)
- [x] Tests 1 to 7, the full suite and the scorecard
- [x] `packages/core/CLAUDE.md`, `apps/server/CLAUDE.md`; `docs/DESIGN.md` (the `payees` row, look-alikes on demand)

## 2. Screen

- [ ] The Payees section: list, tabs, details
- [ ] Merge dialog, rename to a name that exists, look-alikes, hide
- [ ] The shared payee list in the row, details and add row; Manage payees and Manage categories
- [ ] Phone
- [ ] Undo labels for the new commands (`labelFor`, `apps/web/src/undo.ts`)
- [ ] Test 8; compare with the boards at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [ ] `apps/web/CLAUDE.md`, `docs/agents/ui.md` (Settings' width, the Manage link), `README.md`, `packages/mcp/src/help.ts`,
  `docs/mockups/README.md` (built); tick the item in `BACKLOG.md`
