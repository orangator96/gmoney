# simplefin design

What this module is and why. Its interface and traps: [CLAUDE.md](CLAUDE.md). What all modules share: [docs/DESIGN.md](../../docs/DESIGN.md).

The SimpleFIN protocol and the sync that fetches from it. Rows are matched in [core](../core/design/matching.md).

## Why it's built this way

| Choice | Why |
|---|---|
| SimpleFIN first, OAuth banks only | It can only read, and gmoney never has to hold a bank password. |
| A sync decides how far back to read from each account's reported balance day, not only from the last sync's date | SimpleFIN answers as usual while one bank's login is broken, so the date moves on while that account stands still. Reading 90 days every time would be three requests a sync out of 24 a day. It does read 90 days again after a failure, or after an answer that left something out, which the event log records (no new column). |

## Decided against

| Idea | Why not |
|---|---|
| Pull data through a consumer finance app as a middleman | No supported API; scraping a consumer app is brittle and against its terms. Aggregators built for apps (SimpleFIN, later Plaid) are the route. |
| A proxy so cloned households share one bank sync | Aggregator limits are generous for daily syncs; clones start with daily sync off, and a separate aggregator token keeps a long-lived second household independent. |
