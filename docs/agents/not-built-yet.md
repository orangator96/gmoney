# Not built yet

Things already discussed that wait until the user asks. An item in `BACKLOG.md` counts as asking. Order of work:
[ROADMAP.md](../../ROADMAP.md): accounts and transactions (which includes aligning the app's screens with `docs/mockups`), reports,
the budget engine, investments, long-term planning. Design detail that exists is in [DESIGN.md](../DESIGN.md) ("Later ideas",
"Open questions", "Signing in").

- **MCP write tools** that categorize and approve without the user reviewing. Suggest tools exist.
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
- **Moving from other apps:** YNAB first, alongside the budget engine; then Actual, Monarch and Quicken (QIF).
- **Reconcile helper:** the balance history it needs is kept, and core says why an account is off; the screen is in the backlog.

## The budget engine

Don't start without the user. Read [budget-engine-review.md](../budget-engine-review.md) first, an architecture review the user
brought in, and reconcile it with DESIGN.md "Budgeting", raising the differences instead of picking silently:

- It assumes PostgreSQL. gmoney is SQLite, decided.
- Its "bucket" is the budgeting unit; DESIGN.md uses "savings buckets" for parts of one account. Pick distinct names.
- It maps categories to buckets; DESIGN.md budgets at one level per branch of the category tree. Likely the same idea.
- Its rollover policies and cadences answer the open "running totals" and "budgeting horizon" questions differently.
- It splits the single `approved` flag into classification, review and allocation states.

Its main ideas: categories describe spending and each maps to one default bucket that funds it; splits for mixed purchases; a
separate allocation ledger beside the financial one, so moving money between buckets is never spending; explicit cadences,
periods and rollover; a deterministic "Vibe" safe-to-spend number.

Decided so far: envelope (the default, built first) and tracking (targets as the budget, no assigning) run on one engine; other
styles are presets of buckets, assign-or-compare, a headline number and the period; one budget level per branch, with spending at or below
it rolling up; labels cut across the tree; carried card balances are uncovered debt paid down from the payment category. Still
open, decide with the user first: whether card overspending is plain category overspending or becomes card debt as in YNAB
(leading idea: a setting per card).
