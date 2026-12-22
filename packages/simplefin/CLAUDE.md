# packages/simplefin: SimpleFIN protocol and sync

Ready for Sonnet, with an Opus review when `sync.ts` changes. Depends on core only and never touches the database itself. Tests: `pnpm test packages/simplefin`; `pnpm mock`
runs a fake SimpleFIN server.

## Interface (`src/index.ts`)

- **In:** a setup token, or a data source id with a ledger and the secrets store.
- **Out:** `connectSimplefin` returns the source id. `syncSimplefin` returns the import summary, SimpleFIN's own errors, the
  account count and the date window.
- **Errors:** `SimplefinError`, with a message a person can act on. A failed sync is recorded on the source, then thrown again.
- **Changes:** only through ledger methods. A dry run imports no transactions and records no sync result, but it can still create
  accounts it hasn't seen.

## Rules and traps

- The access URL is a credential: stored encrypted, never logged or shown.
- Amounts become whole cents. Later syncs re-read 14 days, so the same row arriving again is normal.
- SimpleFIN's `extra` field is undefined and varies by bank: at most a bonus (`gmoney simplefin probe` lists its field names).
- How a sync matches rows is the core's job. A change to that is a core change and needs Opus.
