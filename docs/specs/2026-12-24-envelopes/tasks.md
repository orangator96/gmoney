# Tasks

Spec: [spec.md](spec.md). Waits for the owner's yes to the boards and for the stabilization round to end. One pull request per step, in this order.
Steps 1 and 2 are core changes with an Opus review; the screens are Sonnet's.

- [ ] **1. The ledger side** (Opus review): migration, envelopes, categories, moves, `budgetView` with overspending, cards and money on the way, balances that stay put, bundle rules, JSON download, server routes. Tests 1 to 8 and 10
- [ ] **2. Targets, goals and the suggested split** (Opus review): the usual, everyday, next money, periods, `suggestSplit`. Test 9
- [ ] **3. The Budget screen:** first time, the list, details, new and edit, move money, settings; a phone board first
- [ ] **4. Distribute**
- [ ] **5. Card payments in the list and details,** Leave on the card, more than is owed, on the way
- [ ] **6. Left to spend on Today**
- [ ] **7. Speaking up when ahead** (core, Opus review, then the two screens)
- [ ] **8. Assistants:** a read tool for the budget in `packages/mcp`, Ask Glen, `help.ts`

With each step: the module's `CLAUDE.md`, `README.md` where people see a change, and `docs/mockups/README.md` when a board is built.
If Ready to Assign is renamed, also `docs/brand/README.md`, which lists it as a kept name.
Then a new spec for Plan.
