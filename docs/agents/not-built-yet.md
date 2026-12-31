# Not built yet

Things already discussed that wait until the user asks. An item in `BACKLOG.md` counts as asking. Order of work:
[ROADMAP.md](../../ROADMAP.md): accounts and transactions (which includes aligning the app's screens with `docs/mockups`), reports,
the budget engine, investments, long-term planning. Design detail that exists is in [DESIGN.md](../DESIGN.md) ("Later ideas",
"Open questions") and [the sign-in design](../../apps/server/design/sign-in.md).

- **MCP write tools** that categorize and approve without the user reviewing were turned down: an assistant suggests and the
  person applies (`docs/specs/2026-12-31-assistant-suggestions/`, "Decided against").
- **The rest of sign-in:** pairing codes, a devices list, asking again before
  sensitive actions, idle lock, PIN quick unlock, a second step, OpenID Connect (`openid-client` with our own tables), login
  notices.
- **Running it elsewhere:** Litestream copies to S3, cloud deploy templates, a managed host (PikaPods-style) that keeps the app
  updated for people who aren't technical.
- **Settings in the app** for everything that is an environment variable today (`images-and-deploy.md`).
- **Excel and QIF exports, choosing dates for a CSV, an Excel live feed.** CSV, JSON and the gmoney file are built.
- **Receipts and HSA tracking.** Documents live in a content-addressed folder next to the database, encrypted, copied to the same
  bucket as Litestream. Email receipts come through a dedicated IMAP mailbox with one-time auto-forwarding. HSA receipt tracking is a
  priority module, with no HSA-specific tables. Modules add labels, JSON metadata and typed links to the core; their tables use
  foreign keys and never copy core facts.
- **Desktop edition:** a single executable (`node --build-sea`), localhost only, data in the user's app-data folder.
- **Phone edition:** one device, no server and deliberately no syncing between devices; an encrypted on-device database
  and encrypted cloud backup with a key the user holds; React Native with Expo, sharing the ledger core; one app with two modes,
  on this phone or connected to a server or desktop.
- **Moving between editions** is copying one file, with an in-app "Move to a server" and back.
- **Bank connections:** SimpleFIN only for institutions that offer OAuth. Banks it offers only with a stored password come in
  through file import, and later a Plaid adapter (Trial plan: free, 10 Items for life, includes Investments) for
  brokerages. Holdings come from Plaid Investments, which is documented; SimpleFIN's `extra` field is undefined and varies, at
  most a bonus. Also a SnapTrade adapter (Personal: free, 20 connections, the user's own read-only key).
- **Rebalancing:** targets, schedule and bands, asset location, tax-aware plans. Trading through a broker only much later, opt-in,
  every order confirmed.
- **Download robot:** a Chrome extension with declarative per-bank recipes and hard safety rules, in the user's own browser.
  Never on a server, never with stored bank passwords. And CSV presets shared between installs.
- **Joining a re-added bank to its old account:** a bank removed and added again at SimpleFIN comes with a new account id
  too, so gmoney makes a second account with 90 days of the same rows. Saying "this is the same account" needs a design
  and the user's yes.
- **Moving from other apps:** YNAB first, alongside the budget engine; then Actual, Monarch and Quicken (QIF).

## Budgeting

Designed, with the ledger side built on the first version: [the envelopes spec](../specs/2026-12-24-envelopes/spec.md), revised since, with its steps in `tasks.md`. Step 1b brings the ledger up to date and comes before anything else.
The model as built is in [the budgeting design](../../packages/core/design/budgeting.md). Only the list under "The owner decided" at the top of the spec is
decided. Everything else in it is a proposal, so ask before relying on one that is hard to change later.

After envelopes comes Plan, with its own spec, then Vibe. [budget-engine-review.md](../budget-engine-review.md) is an older review kept for its reasoning: its
separate allocation ledger lives on as `envelope_moves`, and its periods, opening and closing balances and rollover policies were dropped. Splitting
`approved` into several states was never decided.
