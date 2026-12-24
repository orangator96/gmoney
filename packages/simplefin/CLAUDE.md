# packages/simplefin: SimpleFIN protocol and sync

Ready for Sonnet, with an Opus review when `sync.ts` changes. Depends on core only and never touches the database itself. Tests: `pnpm test packages/simplefin`; `pnpm mock`
runs a fake SimpleFIN server.

What this module is and why: [DESIGN.md](DESIGN.md).

## Interface (`src/index.ts`)

- **In:** a setup token, or a data source id with a ledger and the secrets store.
- **Out:** `connectSimplefin` returns the source id. `syncSimplefin` returns the import summary, SimpleFIN's own errors, the
  account count and the date window.
- **Errors:** `SimplefinError`, with a message a person can act on. A failed sync is recorded on the source, then thrown again.
  SimpleFIN's own errors (`errors`, and `errlist[].msg` from protocol 2) come with an answer that still brought data.
  This connection's login is cut out of them.
- **On the source:** `last_sync_at` is the day of the last sync that brought data; a failed one leaves it. `last_error` is
  what went wrong last time: a failure, or trouble SimpleFIN reported with its answer (one bank's login, say).
- **Changes:** only through ledger methods. A dry run imports no transactions and records no sync result, but it can still create
  accounts it hasn't seen.

## Rules and traps

- The access URL is a credential: stored encrypted, never logged or shown.
- Amounts become whole cents. Later syncs re-read 14 days, so the same row arriving again is normal.
- A sync reads from 14 days before `last_sync_at` only when the last one was complete (`lastSyncComplete`), and from 90
  days back after a failure or one that left something out.
- A bank that is cut off keeps answering with its old rows and balance day, while `last_sync_at` moves on. So an account
  is read from 14 days before the newest balance day it had reported (`lastReportedBalance`) when its balance day
  has moved on from a day earlier than 5 days after the start, and from 90 days back when it has reported none (new, or
  its imports undone). Never more than 90 days. `opts.startDate` turns this off.
- SimpleFIN warns above 45 days in one request and gives nothing beyond 90. A longer range is read in pieces, the oldest
  first; if one fails, nothing is imported.
- A piece that answers can still leave something out. An account's rows, and its own coverage window, end at the first
  older piece that lacks it, or has no rows for it and a message the newest piece doesn't; an account only an older piece
  has is skipped. Either makes the sync incomplete, with a message of ours when SimpleFIN gave none. So does an account
  that came back with a newer balance day and no row after its old one and before the usual start (some banks send rows
  late), and, in a range read in pieces, an account the newest piece has no rows for beside a message no older piece has.
  What did come is imported.
- Limits: an account whose balance day doesn't move can't be noticed as cut off, and rows lost before this was built
  aren't fetched again. Rows that come two or more days after their balance day, once a cut-off is over, are only asked
  for once more; past the usual 14 days they stay missing.
  When an account's very first read has a hole, its starting balance is worked out without the missing rows, so the
  account stays off by them once they arrive.
- SimpleFIN's `extra` field is undefined and varies by bank: at most a bonus (`gmoney simplefin probe` lists its field names).
- How a sync matches rows is the core's job. A change to that is a core change and needs Opus.
