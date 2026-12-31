# packages/corpus: made-up banks

Scenarios that say what really happened in some accounts and how a bank would have reported it each day. The scorecard and the mock
SimpleFIN server replay them. Depends on nothing. Ready for Sonnet.

What this module is and why: [DESIGN.md](DESIGN.md).

- Add a scenario when a bank does something nobody has covered. Never change an existing one's truth to make the importer pass.
- Banks, people and merchants are invented. `store-orders` also holds order files (`orderFiles`) and, on each charge, the items
  it paid for (`orderItems`); a charge without them must never be matched.
- A scenario's `files` are bank files the user imports beside the feed; only rows worded alike enough to match belong there,
  since the scorecard counts an unanswered copy as an error.
- `pnpm corpus` writes the scenarios as JSON to `corpus/`. Tests: `pnpm test packages/corpus`, then `pnpm eval`.
