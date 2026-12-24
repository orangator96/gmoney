# Tasks

Spec: [spec.md](spec.md). The boards are approved (12/24/2026). Building waits for the stabilization round to end. One pull request per step, in this order.
Steps 1 and 2 are core changes with an Opus review; the screens are Sonnet's.

- [x] **1. The ledger side** (Opus review): migration, levels in the category tree, moves, `budgetView` with overspending, cards and money on the way, windows, balances that stay put, bundle rules, JSON download, server routes. Tests 1 to 8, 10 and 11
- [ ] **2. Goals, the suggested split and filling automatically** (Opus review): the usual, everyday, payday, `suggestSplit`, the daily run. Test 9. The fill can be a pull request of its own
- [ ] **3. The Budget screen:** the columns on `report_settings` (users database), first time, the tree, typing amounts, Show by, details with goals and levels, move money, settings; a phone board first
- [ ] **4. Distribute**
- [ ] **5. Card payments in the list and details,** Leave on the card, more than is owed, on the way
- [ ] **6. Available to spend on Today**
- [ ] **7. Speaking up when ahead** (core, Opus review, then the two screens)
- [ ] **8. Assistants:** a read tool for the budget in `packages/mcp`, Ask Glen, `help.ts`

With each step: the module's `CLAUDE.md`, `README.md` where people see a change, and `docs/mockups/README.md` when a board is built.
If Ready to Assign is renamed, also `docs/brand/README.md`, which lists it as a kept name.
Then a new spec for Plan.
