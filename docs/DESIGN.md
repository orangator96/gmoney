# gmoney design

The public design of gmoney: what it is for, how it is built, the data model, open technical questions, and ideas
already turned down. This file is the source of truth for the decisions modules share; change it in the same pull request as the
code that changes the design. It holds only what modules share. Each module has a `DESIGN.md` (what it is, why, and ideas turned down),
with feature designs in its `design/` folder for how things work now, and most a `CLAUDE.md` with its interface and traps.
`docs/specs/` records what was planned when a feature was built. The root `CLAUDE.md` holds the working rules.

| Module | Design |
|---|---|
| `packages/core` | [DESIGN.md](../packages/core/DESIGN.md) |
| `packages/ai` | [DESIGN.md](../packages/ai/DESIGN.md) |
| `packages/mcp` | [DESIGN.md](../packages/mcp/DESIGN.md) |
| `packages/simplefin` | [DESIGN.md](../packages/simplefin/DESIGN.md) |
| `packages/fileimport` | [DESIGN.md](../packages/fileimport/DESIGN.md) |
| `packages/eval` | [DESIGN.md](../packages/eval/DESIGN.md) |
| `packages/corpus` | [DESIGN.md](../packages/corpus/DESIGN.md) |
| `apps/server` | [DESIGN.md](../apps/server/DESIGN.md) |
| `apps/web` | [DESIGN.md](../apps/web/DESIGN.md) |
| `apps/cli` | [DESIGN.md](../apps/cli/DESIGN.md) |
| `apps/mock-simplefin` | [DESIGN.md](../apps/mock-simplefin/DESIGN.md) |

## Product vision

gmoney is a self-hosted, open-source personal finance app. It starts as a budget built on automatically imported bank
transactions, in the spirit of YNAB, and grows into net worth, investments, and planning and forecasting.

- **Automated import is the point.** Transactions arrive from bank aggregators (SimpleFIN first, Plaid later) and are
  deduplicated, matched and paired without the user's help. File import (OFX, QFX, QBO, CSV) is the fallback for banks
  that can't connect safely. A site with no download at all is covered by pasting its transaction table anywhere in the
  app (Ctrl/Cmd+V outside a text field): the copied table becomes a CSV and goes through the same importer, mapping
  and import profile. In a brokerage export, rows with a share quantity are trades between cash and holdings inside the
  account (buys, sells, reinvested dividends), so they're left out until holdings are imported; what stays (transfers,
  cash dividends, interest) is the change in the account's total.
- **The bar to meet is YNAB:** clean importing and matching, near-automatic reconciling, very fast category changes
  (type to filter, keyboard first, with approving its own step), remembering a payee's category, and a sensible model
  for credit cards.
- **Where gmoney goes further:** the bank's original data is always visible next to the user's cleaned-up version;
  overspending and underfunding are reported rather than hidden; when an account doesn't reconcile, a helper finds why.
- **Your money, your way.** Choice at every level: where it runs (server, desktop, phone), how exposed it is, how it
  reaches the banks, and how you budget.
- **Start small, grow without starting over.** Phone, desktop and server editions share one database format and the
  same migrations, so moving between them is copying one file.

**Non-goals:** moving money (every bank connection is read-only), storing bank passwords, and robots that sign in to
banks on a server.

### Phases

The order of work is in [ROADMAP.md](../ROADMAP.md): accounts and transactions, then reports, then budgeting, then
investments and net worth, then long-term planning. The screens being built toward are in [mockups](mockups/README.md).

## Architecture

A modular monolith: apps talk to one HTTP API; the API runs commands against engines and the ledger core; only the
ledger core touches the database.

| Layer | What it holds |
|---|---|
| Apps | Web app (React 19 + Vite), CLI, later desktop and phone apps |
| API | Hono over HTTP: GET routes to read (lists are paged with a cursor the server makes for the list's order), POSTed commands to change data (`/api/commands/batch` runs up to 500, each keeping its own version check), `/api/changes?since=` plus server-sent events to stay current; `/mcp` is a separate endpoint for AI assistants, off unless `GMONEY_MCP=1`; what a client may do is its token's access level (read, or read and suggest). `/api/commands` refuses `proposeSuggestions` |
| Engines | Import and matching, categorization, file import, the budget engine (planned), modules |
| Ledger core | Accounts, transactions, splits, payees, categories, imported records, events; commands with per-row version checks |
| Database | SQLite through Node's built-in `node:sqlite`; one file per household |

- **Commands and versions.** Every change is a command. Rows carry a version; a stale version is rejected with HTTP 409
  so concurrent edits are never silently lost.
- **History and undo** come from an append-only event log every command writes ([core](../packages/core/design/history-and-undo.md)).
- **Field ownership.** The bank owns date, amount, description and pending; the user owns payee, category, splits, memo
  and approval; the core owns transfer and duplicate links. A sync never overwrites a user-owned field. When the bank
  changes something the user already approved or reconciled, the change is flagged for review, not applied silently.
  The one exception to "the bank owns date and amount" is a row the user typed in by hand that no bank row has matched:
  the user owns its date and amount and can edit or delete it, until a bank row matches it (then the bank owns them
  again and the row is locked). `cleared` is set by the bank when a row posts or matches; the user can change it
  until the row is reconciled, or once they unlock it.
- **The bank's original is kept.** `imported_records` stores every row a source ever reported, exactly as received, and
  is never edited.
- **Modules** extend the shared core with labels, per-module JSON metadata and typed links. They may add tables with
  foreign keys into the core but never copies of core facts, and everything they add is covered by export, backup and
  migrations.
- **Households.** Each household is its own SQLite file and private from the others, with owner, member and view-only roles
  ([core](../packages/core/design/households.md)).
- **Container.** Bundled with esbuild, run on a distroless Node image as uid 1000. A `:debug` tag adds a BusyBox shell.

## Core data model

Money is always integer cents. Dates are `YYYY-MM-DD`; timestamps are ISO 8601. SQL stays portable.

| Table | Purpose |
|---|---|
| `accounts` | Name, type (checking, savings, credit, cash, investment, loan, other) and a kind within it (`subtype`: 401(k), Roth IRA, mortgage...; the investment kinds say how it's taxed), on budget or tracking only, the bank's name (`institution`, copied from a synced account's connection), last four digits, notes, opened and closed dates (a closed account leaves the sidebar and is reopened from Settings), card and loan terms (credit limit in cents, interest rate in thousandths of a percent, payment due day), the bank's reported balance, sort order. Edited in the account details panel (`updateAccount`), opened from the account's page, the sidebar's Edit mode (⋯) or Settings → Closed accounts. Deleted there too (`deleteAccount`, after typing its name; signed-in sessions only, never an API token): the account and every transaction, split, imported record, file profile and bank link go in one undoable action, and a transfer's other side goes back to waiting. A bank that still shares a deleted account brings it back as a new one on the next sync |
| `transactions` | Bank-owned, user-owned and core-owned fields as above; transfer peer; review flags |
| `splits` | Parts of a transaction across categories; always sum to the transaction |
| `payees`, `payee_aliases` | Readable payee names (versioned, so a merge checks the version it was shown) and the cleaned bank descriptions learned to map to them; `split_at` marks a description that covers more than one payee. `hidden_at` marks a payee that isn't offered any more; a transaction that gets it shows it again |
| `categories` | A tree of any depth (`parent_id`, `sort`, `hidden`, `role`, `version`); any category can hold transactions, splits and rules. `role = 'ready_to_assign'` marks the category starting balances use; it and what is under it are income. Create, rename, move, hide and delete (merging what used it) are commands; envelopes (a level in this tree) and labels come with budgeting |
| `imported_records` | Every row each source reported, as received, with its fingerprint and the transaction it matched |
| `match_suggestions` | Possible duplicates and transfers waiting for the user, with scores and reasons |
| `proposals` | What an assistant (an MCP client or one of gmoney's own AI features) suggested and the user decides: a category or a split for one transaction, a rule idea, a set of category changes (`categories`, its steps in `parts`), or gmoney's own `payee_merge` question "same as Starbucks?" (origin `gmoney`/`lookalike`, the new payee, the existing one, how they match; a payee-rename kind comes later), its status (open, accepted, dismissed, superseded), the origin (kind, self-reported name and model, the `ai_calls` row) and a de-duplication key. A category proposal also sits on the row as a `model` guess; a split lives only here until accepted. Written only through the row writers, so accepting and dismissing undo |
| `rules`, `transfer_patterns` | User rules and learned transfer pairs |
| `data_sources`, `source_accounts` | Bank connections (credentials encrypted with AES-256-GCM) and how their accounts map |
| `import_category_settings`, `import_category_maps` | What a source's own categories (a CSV's Category column; later YNAB's) do, per source layout (`csv:<layout fingerprint>`): `map` turns them into guesses, `ignore` leaves them unused. The map pairs each source category name with a gmoney category (null: "no guess"). Written only by `setImportCategories`, so it undoes. `imported_records.source_category` and `category_key` keep what the source said, as received, and which setting reads it (written by the importer only) |
| `import_profiles` | Per-account file import settings: CSV column mapping, sign handling; the account key is a hash, never an account number |
| `import_batches`, `events` | Each import (undoable) and the append-only change log |

### Import and matching

Each source's rows are matched in the core: [matching](../packages/core/design/matching.md), [transfers](../packages/core/design/transfers.md) and
[payees](../packages/core/design/payees.md). Every matching change is measured against the scorecard.

### AI features

Design:

Spec: `docs/specs/2026-12-17-ai-features/` (design and phases). The user connects a model of their choice (one on their
own network, or a cloud service with their own key; OpenAI-compatible and Anthropic adapters), and switches features on
one by one. Each feature declares the data classes it sends; the settings screen shows them and a preview of a real
request before the first call, cloud providers need consent per feature, and every call is logged. Everything an AI reads
from the ledger goes through the MCP server's tools: external assistants over MCP, gmoney's own features in process,
under one permission check. Output is schema-checked and only ever suggested: guesses wait in To review, changes come as
reviewable batches. Each feature has an eval suite (made-up cases, and optionally the user's own approved history) so the
app shows how the linked model does against gmoney without AI.

How each part works: [ai](../packages/ai/DESIGN.md) and [mcp](../packages/mcp/DESIGN.md).

### Budgeting and reports

Envelopes on the existing category tree have their ledger side and the Budget screen ([budgeting](../packages/core/design/budgeting.md)); money in and out is one calculation
([reports](../packages/core/design/reports.md)).

## Security and privacy

- Bank access is read-only: no adapter can move money, and gmoney never asks for bank passwords.
- Stored bank links are encrypted with a key outside the database (`GMONEY_SECRET_KEY` or `data/secret.key`).
- Login is on everywhere: every `/api` route, the live stream and the debug bundle need a session (only the sign-in
  routes and a bare `/api/health` are open). Even so, keep the app off the public internet unless you've put HTTPS in
  front of it (home network, WireGuard or Tailscale).
- **Signing in** is on everywhere: passkeys first, with an optional password, and personal API tokens for assistants and scripts
  ([server](../apps/server/design/sign-in.md)).
- **AI is optional and off by default.** Each feature states exactly what data it sends, cloud use needs consent per
  feature, account numbers never leave, and AI never moves money or places trades. Every call is logged, and AI output
  is only ever a suggestion the user reviews (see "AI features").
- **Debug bundles** are scrubbed copies of a database for reproducing problems: amounts scaled and dates shifted by
  amounts never recorded, names and ids replaced, credentials removed. Every column needs a scrubbing rule, so a new
  column can't leak.

Upgrading a database and when it is refused: [migrations](../packages/core/design/migrations.md).

## Later ideas (not built)

A desktop edition (single executable, localhost only); a phone edition (a native app, one device, encrypted on-device
data and encrypted cloud backup); migrators from YNAB, Actual, Monarch and Quicken; a Plaid adapter; brokerage holdings;
a rebalancing module (targets, bands, asset location, tax-aware plans; any trading opt-in with every order confirmed);
receipts and HSA tracking as modules; a client-side download robot (a browser extension with declarative per-bank
recipes and hard safety rules); one-click deploy templates and managed hosting; app settings for everything that is
an environment variable today.

## Open questions

- **Loans and mortgages.** A loan payment is three things: principal (a transfer to the loan account, since net worth
  doesn't change), interest (spending) and, for many mortgages, escrow for property tax and insurance (spending). Until
  loan accounts exist, users categorize the whole payment as spending (Housing › Mortgage): there's no account for a
  transfer to land in, and the budget has to plan for the full payment either way. The `loan` account type exists but
  nothing uses it. Open: the bank reports one amount, so who splits it, the user (remembering last month's split) or
  gmoney from the loan's rate, balance and escrow (an amortization schedule), and how the loan's balance is kept
  (entered, from a lender statement, or later Plaid Liabilities). Transfers are whole transactions today (equal and
  opposite amounts), so the principal needs a split line that is itself a transfer. Payments categorized as spending
  before loan accounts exist must be convertible later (split, then link the principal line). Belongs with net worth
  (ROADMAP.md).
  The owner's direction (Dec 2026): enter the loan's terms (original amount, rate, term, start date, payment, escrow)
  and gmoney generates the payoff schedule, the way Quicken's loan accounts did; each payment's split into principal,
  interest and escrow comes from that schedule (so the bank's one amount splits itself), and extra payments recompute
  it. A loan can be linked to the asset it pays for (a home, a car), entered with its value, so net worth shows the
  equity. To discuss before speccing: how the schedule is kept in step with the lender's statements, rate changes on
  adjustable loans, how asset values are updated (by hand, or an estimate later), and whether assets are accounts or
  their own kind of thing.
- **Multi-currency.** US dollars only to start, or currencies in phase 1?

## Why it's built this way

The bigger choices and their reasons, so nobody has to ask or undo one by accident. Add a row when a pull request makes such a
choice. Choices that belong to one module are in that module's design files.

| Choice | Why |
|---|---|
| Licensed AGPL-3.0-only, not MIT | gmoney is self-hosted. Anyone can run and change it, but nobody can offer a changed version as a service and keep the changes closed. |
| SQLite through Node's built-in `node:sqlite`, one file per household | Nothing to run beside the app, and backing up, cloning or moving a household between editions is copying one file. |
| One app of separate modules, not separate services | One thing to install and one transaction per change, while each module can still be understood and changed on its own. |
| Every change is a command with a version check and an event | Two tabs, a sync or an assistant can't silently overwrite each other, and undo and history come from the same record. |
| The bank owns its fields, the user owns theirs | A sync can run at any time without undoing the user's work, and the bank's original can always be checked. |
| AI only suggests, and reads through the same tools as outside assistants | The user stays the one who decides, and there is one place that controls what a model sees. |
| Sonnet writes the code; Opus designs and reviews risky changes | Most of the work is typing within clear limits, which the cheaper model does well. The stronger one is spent where a mistake is costly: design, money, sign-in, data and interfaces. |
| An agent that didn't write a change reviews it, then it merges by itself | Fresh eyes catch what the author can't see, and finished work doesn't wait for a person. |
| Rules split into a short root `CLAUDE.md`, one per module, and docs read when needed | The root file is loaded into every session. A parser fix shouldn't pay for the sign-in notes. |
| Working rules and decisions live in the repo | Someone who only clones it can work the same way. |

## Decided against

Ideas considered and turned down, so they aren't proposed again without a new reason.
Each module's design files have their own table: check those for the modules a change touches.

| Idea | Why not |
|---|---|
| Extend or fork Actual Budget | Its bank-sync matching needs exact amounts and ignores descriptions, and its local-first CRDT sync is built around offline use. Import and matching are the hard part, so gmoney owns that engine. Actual's MIT code stays a reference. |
| Build on an existing open-source ledger such as GnuCash | None of them solve automated import, deduplication and transfer matching, which is where the work is. |
| Offline-first, local-first sync | Phones are almost always online, and a CRDT layer adds a lot of complexity. The server is authoritative; clients send commands with version checks and catch up from the event feed. The phone edition is one device with no syncing, not a sync client. |
| CSV or OFX import as the main path | The app is only worth building if automated import works. File import is a fallback. |
| Each module keeps its own separate data | Duplicates facts and breaks merges, undo and export. Modules extend the shared core. |
| A debug sidecar container for troubleshooting | Awkward in plain Docker and Portainer. A `:debug` image tag and in-app diagnostics (the debug bundle) are used instead. |
| Running TypeScript through tsx on Alpine in production | Ships a compiler and a full userland. The server is bundled with esbuild and runs on distroless Node. |
| Florida Gators branding (orange and blue, their mascot or logos) | Trademark risk. gmoney uses its own green, gold and cream and an original alligator. |
| Server-side robots that sign in to banks and download files | Banks block automated browsers, it would mean keeping session cookies that act as the user's login on the server, and it makes the container far heavier. The download robot runs on the user's own computer, in their own browser, signed in by them. |
| OFX Direct Connect | It works by storing the user's bank password, which gmoney never does. |
| Storing bank passwords, for any bank | Only connections that don't need gmoney to hold a bank password (OAuth through an aggregator) or file downloads. |
| Login, cloud hosting and deploy templates now | Deferred, not rejected: built later, in the order login, then Litestream, then deploy templates. |
| A separate debugging agent | It needs no different permissions and no independence from the author, unlike a reviewer. A debugger is a developer following steps (`docs/agents/debugging.md`), and whoever finds the cause is usually best placed to fix it. |
| One long-lived thread per area of the code | Its growing history costs more with every step. With clean modules, a fresh thread reads one short file and the code it's changing; small fixes are batched instead. |
