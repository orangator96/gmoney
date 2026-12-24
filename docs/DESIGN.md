# gmoney design

The public design of gmoney: what it is for, how it is built, the data model, open technical questions, and ideas
already turned down. This file is the source of truth for design decisions; change it in the same pull request as the
code that changes the design. `CLAUDE.md` holds the working rules for contributors and agents, and each module's
`CLAUDE.md` its interface and traps.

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
  (type to filter, keyboard first, approve in the same motion), remembering a payee's category, and a sensible model
  for credit cards.
  Category guesses (`packages/core/src/categorize.ts`, Dec 2026) go in a fixed order and record where they came from
  (`category_source`): the user's rules (`rule`); then an inflow to an on-budget checking, savings or cash account
  goes to Ready to Assign (`inflow`); then the payee's default (`history`), YNAB's rule: the default starts as the
  payee's first categorized row and moves only when 2 of its 3 most recent rows agree on a different category, so one
  odd purchase doesn't move it. Only reviewed rows count (approved, or categorized by hand), never split rows,
  transfers, starting balances or inflows to cash accounts. The add row's guess uses the same default. A guess always
  waits in To review. One categorized row is enough to start a default, and picking a category or approving a row
  refreshes the guesses on that payee's other rows waiting for review (the server runs `reguessPayees` two seconds after the last one,
  so a bulk categorize or a quick run of picks never trips the version checks of the rows it's about to send).
  The fourth step is a local guess from similar rows (`similar`, `packages/core/src/similar.ts`, Dec 2026, no LLM; always on, like the look-alike payee check: neither uses a model or sends anything, so they have no switch and aren't listed in Settings → AI. A `similar_guess` or `lookalike_payees` row an older version left in `ai_settings` is ignored):
  multinomial naive Bayes over the user's own training rows (the same rows the payee default counts, the most recent
  50,000) using the description's words, the payee, the account and the sign and size of the amount. It lives in
  memory and is rebuilt from the database when approved rows or accounts change (no migration, cached per database);
  importing unapproved rows doesn't retrain it. It abstains below 30 training rows, below 3 similar rows (rows in
  the winning category sharing a description word or the payee) or below a 0.8 posterior, so a new merchant with
  nothing like it stays uncategorized. Only after this does an LLM (Ask Glen's suggest tools) see a row. It shows as
  Glen's guess (gold ✦) with the reason "like N similar rows you approved"; the count is kept in the event data
  (`similar_count`). `gmoney ai eval --feature categorize` compares it with payee history, with no provider. With `--provider` it tests a
  model's guesses: on made-up rows, or on the person's own with that run's permission, always beside what the similar-rows
  guess does with the same payee left out.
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
| API | Hono over HTTP: GET routes to read (lists are paged with a cursor on date, created_at and id), POSTed commands to change data (`/api/commands/batch` runs up to 500, each keeping its own version check), `/api/changes?since=` plus server-sent events to stay current; `/mcp` is a separate endpoint for AI assistants, off unless `GMONEY_MCP=1`; what a client may do is its token's access level (read, or read and suggest). `/api/commands` refuses `proposeSuggestions` |
| Engines | Import and matching, categorization, file import, the budget engine (planned), modules |
| Ledger core | Accounts, transactions, splits, payees, categories, imported records, events; commands with per-row version checks |
| Database | SQLite through Node's built-in `node:sqlite`; one file per household |

- **Commands and versions.** Every change is a command. Rows carry a version; a stale version is rejected with HTTP 409
  so concurrent edits are never silently lost.
- **Event log.** Every committed change appends to an append-only `events` table. Subscribers (learned payees, transfer
  patterns, live clients) follow it by sequence number.
  The history shown on a transaction's details panel comes only from recorded events (`packages/core/src/history.ts`),
  never from guesses; an event type with no mapping there is left out. Events carry what the history needs: since Dec
  2026 `transaction.imported` records the initial `description`, `pending`, `payee_id`, `payee_by` (`rule`, `alias` or
  `name`), `category_id`, `category_source` (`rule`, `inflow`, `history` or `similar`), `category_confidence` and `rule_id`; `transaction.reguessed` and a re-derive
  inside `transaction.bank_updated` record `payee_by` and `rule_id`; `transaction.split` records `parts`; and
  `batch.started` records `file_name` for file imports, and `started_by` (the actor) when a person imported or re-applied. Older events lack these keys, and the panel then leaves the
  detail out (or rebuilds the first values from the `undo.before` data of later events when no batch was undone).
- **Undo and redo** (Dec 2026, `packages/core/src/undo.ts`). Every event written while one user action runs carries the
  same `events.action_id`; the client sends one in the `x-gmoney-action` header per user motion (a category pick and its
  approve, or a 2,000-row bulk action over several `/commands/batch` chunks), else the server makes one per request.
  Imports, syncs and subscriber follow-ups carry none and are never undone this way (imports keep "Undo last import").
  `undoAction { actionId }` reverses the action's recorded writes (`undo.before` / inserted row / deleted row), newest
  first, as an action of its own and returns its id; redo is undoing that action, and each action can be undone once.
  Every write in a command path therefore goes through `insertRow`, `updateRow` or `deleteRow`, never raw SQL. A newer
  change blocks it, checked per field: an update conflicts when a column it wrote no longer holds that value, an add
  when the row changed or something outside the action refers to it, a delete when the row is back; any conflict
  and nothing is written (409 `undo_conflict` with the transaction ids). The stack of what to undo next is per browser
  tab (`sessionStorage`, last in first out), not on the server: one household can be open in several
  browsers (and, with several people, by several users) and Ctrl+Z in one must not undo another's work. An action can only be
  undone by the person who made it (409 `not_yours`; their API tokens count as them, and changes from before sign-in are
  open to anyone). Event-log readers that treat an event as a lasting fact (the
  user named this payee, declined as a transfer) read the latest of the event and its `undo.applied` (`eventStands`).
  In the app: Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z, the toast's Undo, and Undo and Redo buttons in the top bar.
- **The top bar.** One bar above every screen for what isn't about one screen: sync status (click to sync, amber with
  Retry when a connection failed), Undo and Redo, the household switcher, and the signed-in user on the right (name with
  initial; Sign-in settings and Sign out); later search on the left. A screen's own controls (the budget's period, a register's filters) stay in that screen's header.
- **Field ownership.** The bank owns date, amount, description and pending; the user owns payee, category, splits, memo
  and approval; the core owns transfer and duplicate links. A sync never overwrites a user-owned field. When the bank
  changes something the user already approved or reconciled, the change is flagged for review, not applied silently.
  The one exception to "the bank owns date and amount" is a row the user typed in by hand that no bank row has matched:
  the user owns its date and amount and can edit or delete it, until a bank row matches it (then the bank owns them
  again and the row is locked). `cleared` is set by the bank when a row posts or matches; the user can change it
  until the row is reconciled.
- **Manual accounts.** An account can be kept entirely by hand: created with a type, on budget or tracking only (the
  default follows the type: investments and loans are tracking only, everything else on budget) and an optional
  starting balance (what is owed, for cards and loans). The balance becomes the account's starting balance row,
  dated the day it was struck and covering that whole day (`starting_balance_from` is the next day), by the same
  Ready to Assign rule as an imported account's, so linking a bank later never counts anything twice. The balance is
  as of when it was entered: a row typed by hand always counts on its own, even when dated that same day, and a bank
  row that later matches it never moves the starting balance. (A bank that dates such a row before the starting date
  can count it twice; the user fixes that by hand. Chosen as what people do with a new account.)
- **The bank's original is kept.** `imported_records` stores every row a source ever reported, exactly as received, and
  is never edited.
- **Undoing a bank or file import hides rows rather than deleting them.** A row exists while an import that hasn't been
  undone reports it, a person edited it or an imported history added it, and importing it again brings back the same row. So a charge two sources
  reported survives undoing one, and the order of undos doesn't matter.
- **Modules** extend the shared core with labels, per-module JSON metadata and typed links. They may add tables with
  foreign keys into the core but never copies of core facts, and everything they add is covered by export, backup and
  migrations.
- **Households.** Each household is its own SQLite file, listed in `households.json` in the data folder. Households can
  be cloned (with or without bank connections), and a debug bundle can be opened as a household. Who belongs to which
  household is in `users.db` (beside `households.json`): a `memberships` table of user, household id and role (owner,
  member, view-only). The first claim gives the owner every household; create, clone and "open a file" make the
  person who did it its only owner; removing a household deletes its memberships. A household added by hand or copied in,
  one `users.db` has never seen (`known_households`), goes to the first owner at the next start; one that someone owns,
  or used to own, is never handed over. Households are private from each other, the server owner included: one you're not
  in answers 404, the list shows only yours, and a browser cookie naming it is ignored (you're served your own, so
  someone removed from a household isn't locked out). The cookie is shared by every tab, so each page also sends the
  household it was loaded for in `x-gmoney-household`, and a session whose page shows another one than the cookie picks
  is refused (409 `household_switched`) and the page starts over: a clone has the same ids and versions, so the edit
  would otherwise land in the wrong ledger. Privacy is from other users, not from whoever runs the server, who
  can read the files. Names only need to differ among your own households, so a refused name reveals nobody else's; where a
  name means two (`GMONEY_HOUSEHOLD`), gmoney asks for the id. Nothing inside a household database changes.
- **Roles.** A write needs member, a short list needs owner (bank connections, AI setup, debug bundles, the migration
  decision, renaming, syncing daily, cloning and removing the household), and a short list is personal (sign-in, your own
  AI providers). One middleware checks it (`OWNER_ONLY`, `PERSONAL_WRITES` in `apps/server/src/app.ts`), so a new write
  route needs member without anyone remembering. A token never goes beyond its user's role. Joining by invite,
  Settings → People, a household's members, resetting a sign-in and view only are built
  (`docs/specs/2026-12-21-shared-households/`).
- **People.** Invites are only for new people and only the server owner makes them; someone who already signs in is
  added directly, by exact name unless the server owner is picking from their list. Removing a person deletes every way
  in, their codes, tokens, memberships and AI models (their keys must not go on being used) and keeps the name. The
  server owner can pick the next owner of a household left without one, only from its members, so removal never opens a
  private household.
- **Container.** Bundled with esbuild, run on a distroless Node image as uid 1000. A `:debug` tag adds a BusyBox shell.

## Core data model

Money is always integer cents. Dates are `YYYY-MM-DD`; timestamps are ISO 8601. SQL stays portable.

| Table | Purpose |
|---|---|
| `accounts` | Name, type (checking, savings, credit, cash, investment, loan, other) and a kind within it (`subtype`: 401(k), Roth IRA, mortgage...; the investment kinds say how it's taxed), on budget or tracking only, the bank's name (`institution`, copied from a synced account's connection), last four digits, notes, opened and closed dates (a closed account leaves the sidebar and is reopened from Settings), card and loan terms (credit limit in cents, interest rate in thousandths of a percent, payment due day), the bank's reported balance, sort order. Edited in the account details panel (`updateAccount`), opened from the account's page, the sidebar's Edit mode (⋯) or Settings → Closed accounts. Deleted there too (`deleteAccount`, after typing its name; signed-in sessions only, never an API token): the account and every transaction, split, imported record, file profile and bank link go in one undoable action, and a transfer's other side goes back to waiting. A bank that still shares a deleted account brings it back as a new one on the next sync |
| `transactions` | Bank-owned, user-owned and core-owned fields as above; transfer peer; review flags |
| `splits` | Parts of a transaction across categories; always sum to the transaction |
| `payees`, `payee_aliases` | Readable payee names (versioned, so a merge checks the version it was shown) and the cleaned bank descriptions learned to map to them; `split_at` marks a description that covers more than one payee. `hidden_at` marks a payee that isn't offered any more; a transaction that gets it shows it again |
| `categories` | A tree of any depth (`parent_id`, `sort`, `hidden`, `role`, `version`); any category can hold transactions, splits and rules. `role = 'ready_to_assign'` marks the category starting balances use. Create, rename, move, hide and delete (merging what used it) are commands; envelopes (a level in this tree) and labels come with budgeting |
| `imported_records` | Every row each source reported, as received, with its fingerprint and the transaction it matched |
| `match_suggestions` | Possible duplicates and transfers waiting for the user, with scores and reasons |
| `proposals` | What an assistant (an MCP client or one of gmoney's own AI features) suggested and the user decides: a category or a split for one transaction, a rule idea, or gmoney's own `payee_merge` question "same as Starbucks?" (origin `gmoney`/`lookalike`, the new payee, the existing one, how they match; a payee-rename kind comes later), its status (open, accepted, dismissed, superseded), the origin (kind, self-reported name and model, the `ai_calls` row) and a de-duplication key. A category proposal also sits on the row as a `model` guess; a split lives only here until accepted. Written only through the row writers, so accepting and dismissing undo |
| `rules`, `transfer_patterns` | User rules and learned transfer pairs |
| `data_sources`, `source_accounts` | Bank connections (credentials encrypted with AES-256-GCM) and how their accounts map |
| `import_category_settings`, `import_category_maps` | What a source's own categories (a CSV's Category column; later YNAB's) do, per source layout (`csv:<layout fingerprint>`): `map` turns them into guesses, `ignore` leaves them unused. The map pairs each source category name with a gmoney category (null: "no guess"). Written only by `setImportCategories`, so it undoes. `imported_records.source_category` and `category_key` keep what the source said, as received, and which setting reads it (written by the importer only) |
| `import_profiles` | Per-account file import settings: CSV column mapping, sign handling; the account key is a hash, never an account number |
| `import_batches`, `events` | Each import (undoable) and the append-only change log |

### Import and matching

1. A source's own rows are recognized by its ids. Each row also gets a fingerprint (account, day, amount, cleaned
   description, pending, occurrence) so the same row is recognized when a source has no stable ids. A bank feed can give
   rows it already sent new ids, so there a posted row with an unknown id that says exactly the same (day, amount,
   description as sent) as a posted one whose id the feed stopped sending is that row. A pending row never counts as
   another: one that drops out goes away by itself (or is flagged, if the person worked on it), and taking it over could
   lose a second real charge. A posted row that also differs a little (another day, a
   slightly different description) may be a second purchase, so it is asked about. Merging two real, identical charges
   without a word is worse than a duplicate that is flagged: whenever gmoney can't tell, both rows stay and it asks.
2. Pending rows are matched to their posted versions even when the amount or description changes (tips, holds).
   **Bought and posted:** a file can date a charge when it was bought and the bank when it posted, further apart than
   two sources are matched by date. A posted row is matched by its day of purchase when a pending copy or the source says
   it, and the transaction ends dated when it posted. With no purchase day known, the same amount a few days apart may be
   one purchase or two, so it is asked about and never merged. When a file could be
   dated either way, it asks. A row only an imported history knows is asked about whatever it is called, since its name
   is the person's own.
3. Transfers are paired across accounts by amount and timing, helped by learned patterns; uncertain pairs and possible
   duplicates go to review rather than being merged.
   **Finding the other side** (`FindMatch.dc.html`, Dec 2026): a row still waiting has "Find it", which lists likely
   other sides with reasons and lets the search widen. Only equal and opposite amounts link; a near amount (a wire fee)
   is shown with its difference and can't be linked, unlike the board, because a transfer is a whole transaction on each
   side (see "Loans and mortgages"; splitting the fee off is in the backlog). The user can also say the other account
   isn't in gmoney yet, the other side is older than its history, or it isn't a transfer.
   **Older than history:** a waiting row dated more than the pairing window before the first row of every account it
   could pair with (a card's payment: bank accounts; a bank's card payment: cards; otherwise any other; starting
   balances don't count) is a transfer with no category and isn't waiting. It is worked out on each read, so older
   history, an undone import or a changed account can't leave it stale, and it still pairs if that history arrives.
   **Payment apps and cash:** the name of an app (Venmo, Zelle) is not evidence of a transfer, as "ATM" isn't: the row
   starts as ordinary spending and the person says which it is. What still counts is the bank's wording ("transfer"), an
   equal and opposite row in another account (a payment app's row is asked about as readily as one worded as a transfer,
   without ever waiting on its own), and a pair the person has linked before. A learned pair never links over a category
   the person gave or approved, nor two rows they unlinked or undid. Turned down: treating the app's name as a transfer, which left money
   paid to people waiting and uncategorized. Rows already waiting are left as they are (they are never marked "before
   history" on their own).
   When gmoney doesn't see a transfer (a bare company name with no transfer wording), the user marks it: the category picker
   ends with "Transfer to/from <account>" for every other open account (`markTransfer`, Dec 2026). It links the
   unlinked row there with the equal and opposite amount, closest in date within the transfer window; without one it
   adds that side by hand (event `transaction.transfer_side_added`, approved, uncleared), and the bank's copy later
   matches it like any hand-entered row, or is asked about as a duplicate when its description doesn't read alike
   (merging keeps the link). A side added before the other account's starting balance was already in that balance,
   so `recomputeStartingBalance` counts it there, and deleting it or moving its date recomputes again. Picking it
   approves like a category does; one Undo takes it all back. The details panel's "Unlink" undoes a wrong link.
4. Every matching change is measured against a scorecard over a corpus of simulated banks, replayed at several sync
   intervals; the scorecard must stay at zero errors.
5. Cards on one account (authorized users, replacement cards) are one account, never one account per card: one bill,
   one balance, one payment. Any issuer can do it and it reaches gmoney in several shapes: a CSV whose account or card
   column holds several numbers, a card member column, an OFX statement per card, or a bank connection that lists a
   card as its own account. The rule is the same for all of them: each card number is mapped to an account (several
   cards to one), the mapping is remembered, and every transaction keeps which card it was on (bank-owned, from the
   imported record) so it can be filtered and totalled by card or person. When a file holds several card or account
   numbers, the import asks once whether they're cards on one account or separate accounts. A new number in a file
   whose other numbers all map to one account (a replaced card) goes to that account, with a note in the preview.
   Nothing about this is specific to one issuer.
6. Look-alike payees (`packages/core/src/lookalike.ts`, `docs/specs/2026-12-17-payee-merge/`): when an import creates a
   payee from a bank description, it is compared with the payees the user already has, locally and without a model. Names
   are reduced to a key (no "The", store numbers, places or company endings); equal keys, a name that extends another
   by a filler word or two, or the same number of words spelled almost alike (Jaro-Winkler) make a `payee_merge`
   proposal, shown as "Same as Starbucks?" under the payee in To review. Merge (`mergePayees` in `payee-merge.ts`, one
   undoable action) moves rows, aliases and rules to the existing payee and learns the bank descriptions; Keep separate
   blocks the pair for good. Only new payees are asked about. For the ones already there, the payees page lists the
   pairs when it's opened (`listLookalikes`, worked out on each read, nothing stored) and merges with the same command;
   keeping a pair apart there records it as a dismissed question (`docs/specs/2026-12-23-payees/`).
7. Categories that come with a source (a file's Category column, as in an Empower export) are a per-source setting, asked
   once: map them to gmoney categories or ignore them. They are only ever guesses, ranked after the payee's history and
   before the similar-rows guess, waiting in To review with their own mark; they never approve a row and never replace a
   category the user chose. Changing the map redoes only unapproved, guess-only rows of that source.
8. A source without ids (a CSV export) re-sent with a row changed (a tip added, a date moved) brings the changed row in
   as new, since its fingerprint changed. After a file is read, a new row that looks like an earlier record of that source
   the file didn't return again (inside the dates the file spans, same sign, same amount or a similar description) is
   suggested as a duplicate of it, never merged. A row missing from a newer file stays as it was: file rows are never
   marked gone, because an aggregator can drop rows for its own reasons. Flagging them is left for later.
9. An aggregator export (one file, many accounts, a name for each) says nothing about what kind each account is, so the
   preview guesses it for a new account (`packages/fileimport/src/account-type.ts`): words most banks use in the name
   first ("Visa", "Card", "401k", "Savings", "Loan"; "Debit", "Checking" and "Savings" win over "Card", and "Credit Union" is a bank, not a card; a name that could go either
   way, like "Cash Card", is left to the rows), then the rows (mostly trades and investment income; only loan payments
   coming in; mostly spending with the money in being card payments). It is a suggestion in the type menu with a note
   saying why. An account the file already goes to keeps its type; when the guess differs, the preview says so in a note
   and never asks. Each account in the file is remembered by a hash of its name (`import_profiles`), so the next export
   goes to the same accounts with no questions.
8. One description can cover two payees (wages and repaid expenses from one employer). Changing back a row that a rename
   moved, or one that arrived under the new name, marks the description split: it keeps a usual payee, and a local chooser
   (no model) names each new row from the amount, the schedule, the raw words and the direction of money, only when it is
   sure, and learns only from names a person set or approved (`packages/core/src/payee-split.ts`,
   `docs/specs/2026-12-22-payee-learning/`). Nothing is approved.
9. A new row's payee comes from the bank's own payee field (SimpleFIN's) when that says more than the description, which
   for some banks is only a terminal number and a town. Each row is judged by what it holds, with no list of banks. A
   person's rename of the description and a rule win. A rename also teaches the bank's payee (a `bank:` key in
   `payee_aliases`), so other descriptions follow. Cash from an ATM is one payee, "ATM Withdrawal", however it is said
   (payee, memo, OFX's TRNTYPE or the description); money in, fees and rebates don't count. ATM rows still waiting are
   renamed after the next import, outside its batch (so undoing that import can't strip the category from a row approved
   since). Other rows stored earlier keep their names: a bad name on thousands of rows would be hard to reverse, so that
   waits for a count on real data. A CSV's extra columns aren't read, only its description.
   A name read from a description stops where a spelled-out ACH entry's labels begin.


**History from another app** (`history-import.ts`, `docs/specs/2026-12-22-ynab-import`; YNAB first) is its own path, not
the importer. It has both complete lists in hand and settles pairs together: same amount with alike names, then groups
with as many rows on each side. The importer decides row by row and would ask thousands of questions about years of
overlap, since other apps keep payee names, not bank text. A row already brought in is never touched again; a matched
row only takes what the user hasn't set; older rows arrive approved with the user's own past categories; and what the
bank's history doesn't have is left out unless the user asks to review it, so an account's total stays what the bank says.
Its records carry a `history:` source, which the rest of the core treats as "what the user knew", never as a bank.

### Retail orders (matching built; no routes or screens yet)

Spec: `docs/specs/2026-12-16-retail-orders/`. A retailer-neutral orders module (Amazon first) keeps orders, items and card charges in its own tables linked to transactions. Amazon charges per shipment, so the unit matched to a bank row is a charge, not an order: charges are inferred from orders and items (whole order, one shipment, or a subset of items). Whether a store charges in parts is a setting per store: Costco matches only a whole card amount or a listed payment, because some set of a long receipt's items often fits an unrelated charge such as gas. A charge whose item totals are all known can also be filed item by item, since a long receipt rarely belongs to one category. A pasted copy of Amazon's own Transactions page is to be kept apart as evidence that guides those links, not as charges of its own, which would double the ones already inferred. A matched charge suggests a split by item, scaled to the cent, with categories remembered per product. The suggestion is a proposal, like an assistant's, so review, approval and undo work the same way; it always waits for review and never overwrites the user's category, split or memo. A gift card balance is its own account, so orders paid partly by gift card add up. Order data comes from files the user exports or pages they copy and paste, never from gmoney or any tool of its reading the retailer's site. When several orders or transactions fit, the first version suggests nothing: a guess would put items and a split on the wrong charge, and letting the user pick needs its own screen and command, which wait. The split editor keeps each part's item names as its memo, so a saved split still says what was bought. Undecided matches are recomputed after every import, so later data can settle such a tie or take a suggestion back.

### AI features (foundation and Ask Glen built Dec 2026)

Built (Phase A): `packages/ai` (OpenAI-compatible and Anthropic adapters over `fetch`, the feature registry with data-class manifests, `classify` for network versus cloud decided from the address on every save and call, the scrubber, `AiRunner` which refuses unless a feature is available, on, consented for a cloud provider at the current manifest version and within the provider's limits, and logs every call, the hardware check and Ollama helpers). Migration 14 adds `ai_providers`, `ai_features`, `ai_settings` and `ai_calls`; settings change through commands (undoable) but a provider's encrypted key is written directly and never enters the event log, so key changes can't be undone and undoing a provider's deletion restores it without its key. `ai_calls` is a log written outside the event log; request and response bodies are cleared after `log_retention_days` (default 30, 0 never keeps them). The browser can't change AI settings through `/api/commands`: `/api/ai` routes encrypt keys and set the location. Clones and opened bundles start with every feature off; bundles drop keys, bodies and the address. Settings → AI shows models, this computer (with an optional Ollama Compose profile and a download only on click), features and activity. 

Settings → AI polish (Dec 2026, from trying it on a small computer with no graphics card): Settings is split into sections shown one at a time (Banks and files, Categories, AI, Sign-in and tokens, Households, Troubleshooting). On the AI section a local Ollama's row holds "this computer" and the one suggested download, which disappears once Ollama has the model (`GET /api/ai/hardware` reads Ollama's `/api/tags`); after a download the row tests the connection again so the model list refreshes. The hardware check weighs speed as well as memory (`recommend` in `packages/ai/src/hardware.ts`): with a graphics card, medium or large; on the processor alone, small at most, and under 8 cores it says plainly that the computer is too slow for a useful local model (a download is still offered as "Try it anyway" while the graphics card is unknown). After a good connection test to a model on your network the page runs `POST /api/ai/providers/:id/speed` (`AiRunner.speedCheck`: a fixed prompt with none of your data, logged as a test call) and shows the measured speed in words a second, with "too slow" under about 6 tokens a second or when two minutes pass. Where a provider is gets classified again whenever the page loads (and after a test), so an Ollama saved before its container resolved stops saying Cloud; "agreeing to cloud use" is said only for a cloud model. Features use on/off switches; what a feature shares and the request preview fold away; the built-in test runs from Test results with question count, time so far and time left, and can be stopped (a stopped run is discarded, never rated); it runs on the server, one at a time per household, so leaving Settings or closing the tab doesn't stop it (`POST /api/ai/evals` starts and follows it, `GET /api/ai/evals/running` picks it up again, `DELETE` stops it); the open Activity list checks for new calls every few seconds; Test results and Activity are folded. "Edit" on a model is "Configure", which also holds sharing and usage. Adding a model starts with where it runs (OpenAI, Anthropic, OpenRouter, an Ollama found on your network, the local presets, or something else): a preset fills the address and name and asks only for a key, with a link to make one on the vendor's site. Each provider row offers a few models to try with one click for Ask Glen (cloud suggestions per provider host in `packages/ai/src/models.json`, returned as `suggested` on each provider; for a model on your network, the models it has), and picking a provider for a feature leaves the model for you to choose (unless the provider has only one). The pick goes through the feature's own choose, so a cloud model still asks for consent first. The model picker is a search box over the provider's live list (`GET /api/ai/providers/:id/models`, any provider the household can use), suggested models first, with each model's price in dollars per million tokens where the provider reports it (OpenRouter's `pricing`; `ModelInfo` from `Adapter.listModelInfo`) and blank where it doesn't; a name the list doesn't have can still be typed. Test results has its own provider and model picker to test any model without changing which one a feature uses, and a run with no saved prices takes them from that list. The built-in test waits out a rate limit instead of stopping: it honours Retry-After (else 5 s, 10 s, 20 s... up to a minute), spaces later questions out, says "waiting for the rate limit" in the progress line, and stops with a plain message only after six tries on one question or five minutes of waiting in all.

Built (Phase B2, Dec 2026): models are set up once per server. Providers moved from each household's database to `users.db` (`ProviderStore`, `packages/core/src/providers.ts`; users migration 3: `ai_providers`, `ai_provider_usage`; household migration 16 rebuilds `ai_features` without its foreign key and adds `consent_provider_epoch`; the household `ai_providers` table stays, empty, so old bundles open). A provider belongs to the person who added it (anyone signed in), starts private, and is usable in a household when it is shared or its owner is a member there, checked at call time and when a feature is switched on; nothing is switched off eagerly, so a feature whose model stopped being usable says "no longer shared" and its calls are refused with `provider_unavailable`. Only the owner edits, shares, tests or sees usage of a provider; the server's owner may also remove a shared one; nobody gets the key back. Consent stays per household in `ai_features`, tied to the provider's `consent_epoch`, which is bumped whenever its address or location changes (the runner also bumps it when the address now resolves somewhere else). Limits count across households (`ai_provider_usage`), and the owner sees calls and tokens per household by name, never the requests. At server start (and in `gmoney ai`) providers still in household databases move to the server's owner, private, with identical adapter, address and key collapsed into one. Provider changes are not undoable (users.db has no event log).

Built (Phase B): **Ask Glen**, evals, benchmarks and ratings. `packages/mcp` tools carry the caller (`mcp` with a client name, or `feature`), a `dataClasses` list per tool (ids from the AI data classes; a test keeps the two in step) and one check in `callTool`: in-app features never get `list_households`, and outside MCP calls are logged to `ai_calls` (feature `mcp`, the client in `client`, the tool in `model`, the data classes returned). New tools `spending_summary` and `in_and_out` (which replaced `net_change`) add up exactly in the core (`packages/core/src/summary.ts`, on the same walk as the reports (`report.ts`): splits counted by split category, refunds lowering money out, starting balances left out, and linked or likely transfers left out unless asked), so a model never sums rows itself. `packages/ai/src/ask.ts` is the loop: Glen's system prompt, at most 8 tool calls per question through `callTool` as caller `feature: ask`, every model round trip through `AiRunner` (one call row each), up to 4096 output tokens a reply (thinking models spend part of it first, and 1024 cut answers off mid-word; a reply cut off by the limit is continued up to twice, or retried with twice the room when nothing usable came back, and a still-cut answer says so), a final turn with tools declared but `tool_choice: none` whenever the lookups are used up or the model stops after them without writing anything (instead of "I couldn't put an answer together"), independent lookups asked for in one turn, tool results shown to the model with cents turned into dollar text (a six-digit run would be scrubbed as an account number) and the scrubber leaves UUIDs alone, answers cleaned to paragraphs, lists, bold and tables with links and images stripped, citations kept only when the id appeared in a tool result. Ask's data classes are the union of its tools'; `POST /api/ai/ask` streams steps then the answer and answers 409 with a plain reason when the feature is off, has no model or lacks cloud consent. The panel (`AskGlen.tsx`, board `AskGlen.dc.html`) opens from the words "Ask Glen" in the top bar or the G key. Migration 15 adds `ai_eval_runs` and `ai_eval_results` (a log like `ai_calls`; outputs kept only for the built-in suite). `packages/eval/src/ai` holds a seeded synthetic household with about 45 questions whose answers are computed by SQL and graded exactly (numbers within a cent, counts, names), `runSuite` (accuracy, confident wrong, invalid, p50 and p95 latency, tokens, cost per hundred; `AiRunner.call` has an eval mode that needs neither the switch nor cloud consent because the data is made up, logged as feature `eval:<id>`), `runBenchmark` (writes `packages/eval/ai-benchmarks.json`, which the app ships, and `docs/ai-benchmarks.md`; empty until a maintainer runs it), and `rateModel` (own run, then the exact model's benchmark, then the benchmark for its size class; Ask: Good at 85% or more, Okay at 65% or more; advice only, and switching on a Not recommended pair asks once). Category guesses can also be tested on the person's own transactions, beside what similar rows alone would get; Ask has neither.

Category guesses from a model (`docs/specs/2026-12-23-model-category-guesses/`): for rows no built-in way could answer, a model the person
picked proposes a category. It follows Ask Glen's provider and model unless given its own, consent stays per feature, and
rows alike are asked as one question. The answers are ordinary proposals from the origin `feature`, with caps of their
own. Migration 27 adds `ai_asked`, so a row the model had no answer for isn't paid for at every sync.

Ask Glen keeps its conversation (Dec 2026, so that closing the panel loses nothing): the turns live in
the tab's sessionStorage (`apps/web/src/askConversation.ts`), like the undo stack, never on the server and never shared
with another tab, so closing and reopening the panel or reloading the page picks it up again. A question still being
answered keeps going while the panel is closed; only Cancel stops it, so Escape always closes. "New conversation" in the
panel's header starts over; showing another household or signing out empties it. The last 60 turns are kept (the model
sees the last 12). A bulk-change preview's outcome (applied, with its result, or discarded) is kept on its turn, so a
reopened panel never offers an applied preview again.

Ask Glen answers how-to questions (Dec 2026) from a read tool, `app_help` (`packages/mcp/src/help.ts`): short topics, one
per task, sent only when asked for. They aren't in the system prompt, which every question would pay for and a small local
model has little room for. The text is gmoney's own, so the tool carries no data class and asks for no new consent. A
topic says where something is and what gmoney can't do; answers carry no links of the model's own (the app links the screen names it knows).

Bulk changes through Ask Glen (Dec 2026): asked to change transactions (rename payees, recategorize, set memos,
approve), Glen calls `propose_changes` (`PLAN_TOOLS` in `packages/mcp/src/tools.ts`, for gmoney's own features only:
an outside MCP client has no screen to show a preview on). The tool writes nothing. It returns a before-and-after
preview (`forUser`) that `ask.ts` takes out of the result, so the model is told only how many changes are in the preview
and which were left out and why; the app shows the preview under Glen's answer with a checkbox per transaction, all
ticked, plus Apply and Discard. Apply sends core's `applyChanges` (`packages/core/src/bulk-edit.ts`) with each field's
before and after: one command, so one Undo reverts the lot. Every row is checked before anything is written; a row whose
payee, category or memo is no longer what the preview showed is left alone and listed, never overwritten, and a field
already at its new value is skipped. The changes go through the same commands as the Transactions screen (payee,
category, memo, approve, in that order). Rows that share a bank description but get different names (a check number
each) don't teach that description a payee, or each rename would rename the others.

Design:


Spec: `docs/specs/2026-12-17-ai-features/` (design and phases). The user connects a model of their choice (one on their
own network, or a cloud service with their own key; OpenAI-compatible and Anthropic adapters), and switches features on
one by one. Each feature declares the data classes it sends; the settings screen shows them and a preview of a real
request before the first call, cloud providers need consent per feature, and every call is logged. Everything an AI reads
from the ledger goes through the MCP server's tools: external assistants over MCP, gmoney's own features in process,
under one permission check. Output is schema-checked and only ever suggested: guesses wait in To review, changes come as
reviewable batches. Each feature has an eval suite (made-up cases, and optionally the user's own approved history) so the
app shows how the linked model does against gmoney without AI.

### Budgeting (planned)

The first part is specified in `docs/specs/2026-12-24-envelopes/`. An older architecture review, `docs/budget-engine-review.md`, was input to it; where they differ, the spec holds.

- **One ledger, two views.** Accounts say where money is and envelopes say what it's for; both are sums over the same rows. Cash always equals To distribute plus what's available in the envelopes.
- **No period in the ledger.** Envelope balances run on and never reset. The period picked on the budget screen (a week to a year, or the last 30 days) is only a window for looking. Plan is the one style that needs one.
- **Envelopes are the category tree.** In each branch the person picks the level that is an envelope. Everything below is grouped into it, at any depth, and levels above only add up. Rows filed above the envelopes have an "other" envelope. To begin with, every top-level category is one.
- **Overspending** stops the envelope at zero and lowers To distribute, which may go negative. The envelope keeps saying how much it is over until money is moved in or the next money is distributed.
- **Credit cards:** each card's payment is an envelope that spending on the card fills and payments empty. Debt is what is owed on the card less that envelope, calculated and never stored. There is no setting for how someone pays.
- **Goals** are a setting on a category: an amount every so often or by a date. One can be filled automatically, which never takes To distribute below zero.
- **Styles:** Envelopes first, filled fully or lightly; then Plan, which budgets income before it arrives and compares; Vibe and None are smaller. No style is forced.
- **Categories** are a tree of any depth (built). Reports show a parent's own transactions as an extra line beside its children. Labels that cut across the tree are still planned.
- **Starter category schemes:** four ready-made trees (Simple, Everyday detail, Envelope starter, Needs wants savings;
  `packages/core/src/category-schemes.ts`, original names). Envelope starter seeds a new database. Settings →
  Categories applies one with `applyCategoryScheme`: `replace` on a fresh start (nothing but Ready to Assign in use),
  `add` (only the paths not there yet, any case) once categories are in use; one undoable action either way.
- **Creating a category from a picker:** every category picker offers "+ New category" for typed text that matches no
  path, with an "Under:" step (default: the row's current category; a typed path like "Dining out › Lunch" skips it).
  Top level always stays on that step's list, and a name typed there that no category has is offered as a new
  top-level parent ("Reimbursement › Acme" makes both; so does typing that path when Reimbursement doesn't exist yet).
  The category is created and applied in one action, so one undo takes both back.
- **Savings buckets:** goals that divide one savings account, for people who don't use envelopes. Not used together with envelopes.
- **A first budget from history:** suggested amounts from past spending.
- **Reports** show overspent and underfunded categories plainly.

### Reconciling

One click when gmoney's balance agrees with the bank's. When it doesn't, a helper finds the cause: rows that changed or
disappeared, missing days, duplicates. That needs a per-account history of the bank's reported balances (`bank_balances`; what was
kept starts when it was added, so an older break can't be dated).

## Security and privacy

- Bank access is read-only: no adapter can move money, and gmoney never asks for bank passwords.
- Stored bank links are encrypted with a key outside the database (`GMONEY_SECRET_KEY` or `data/secret.key`).
- Login is on everywhere: every `/api` route, the live stream and the debug bundle need a session (only the sign-in
  routes and a bare `/api/health` are open). Even so, keep the app off the public internet unless you've put HTTPS in
  front of it (home network, WireGuard or Tailscale).
- **Signing in (slice 1 built Dec 2026):** passkeys first; an optional password (Argon2id via Node's built-in
  `crypto.argon2`) with an optional second step; optional OpenID Connect for people who run an identity provider; a PIN
  only as a quick unlock on a trusted device; a claim code (`GMONEY_CLAIM_CODE`) to claim a new server; pairing codes
  for new devices; recovery codes plus a server command; no email. HTTPS is required in front of a public address and offered
  gently at home (needed for passkeys), and gmoney never makes its own self-signed certificate.
  - *Built in slice 1:* claiming (Dec 2026: a claim code only if one was set at deploy). With `GMONEY_CLAIM_CODE`
    (any length; 12+ characters to be used as is, else a generated one) the code is always required. Without it, the first
    visit from the user's own network creates the owner with no code (`POST /auth/setup/open`, `fromOwnNetwork`): the
    connection (socket, or `X-Forwarded-For` with `GMONEY_TRUST_PROXY=1`) must be a local or private literal and not the
    container's default gateway, no forwarding header may be present unless the proxy is trusted, every address named
    (Origin, Host, trusted X-Forwarded-Host) must be local or private, and Tailscale Funnel counts as public; each such
    setup is logged; otherwise a generated `XXXX-XXXX-XXXX-XXXX` logged at each start is
    required. Setup closes once an owner exists. Also: one owner, passkeys (`@simplewebauthn`; discoverable,
    the RP ID is the page's hostname, so one per address) and an optional Argon2id password (1 to 256 characters; no strength rule, the owner, Dec 2026: it's
    the user's own data, so the app advises a long one under the field and never refuses one; stored as a PHC string), sessions (random 32-byte token in an HttpOnly cookie, only
    its SHA-256 stored; "Remember this device" is 90 days extended with use, otherwise 12 hours after last use), per-IP
    and per-name rate limits in memory, and `gmoney users reset-owner` for the owner who is locked out. Since Dec 2026 it
    asks for the new password at the terminal (hidden, twice; never an argument or environment variable, which other
    processes and shell history would see), ends every session and unused reset code, and keeps passkeys, recovery
    codes and API tokens. With `--code`, or without a terminal, it prints the one-time reset code it always did, which
    is the way to add a passkey. So password hashing lives in `packages/core`, shared by the server and the CLI. It
    can't reach the running server's rate limits; a restart clears them. Event actor is now
    `user:<id>` for API commands (`isPersonActor` accepts that and the old `user`).
  - *Secure connections:* gmoney never terminates TLS. The browser decides what screens show (`isSecureContext`); the
    server decides from the `Origin` scheme (or `X-Forwarded-Proto` with `GMONEY_TRUST_PROXY=1`). Addresses are
    local, private (RFC 1918, link-local, Tailscale's 100.64.0.0/10 and fd7a::/48, `*.ts.net`, `.local`, `.lan`,
    `.home.arpa`, single-label names) or public (`auth/network.ts`, copied in `apps/web/src/network.ts`). Plain HTTP at
    home (Dec 2026: Tailscale already encrypts, so it's only really needed when exposed to the internet) takes
    a password with no warning. Where passkeys can't work, the sign-in screens and Settings don't offer one. Settings says
    why in one short line (Dec 2026: with nothing said, it wasn't clear they were unsupported; the longer explanation stays in the README).
    "Passkeys need HTTPS." shows only there, not on the screens before the app (it's simply not supported on
    that install, no need to tell every user); a browser without passkeys is still told so on those screens. Plain HTTP to a public address first shows "Let's secure
    this first" (Tailscale Serve), and claim, setup and password sign-in there are refused (403 `insecure`) unless
    `GMONEY_ALLOW_HTTP=1` or the user chose "Continue without HTTPS". Every write needs
    `Sec-Fetch-Site: same-origin`, or an `Origin` matching the host, a `GMONEY_ORIGINS` entry, or loopback to loopback
    (403 `bad_origin`).
  - *`users.db`* (`packages/core/src/users.ts`, `users-migrations.ts`) has its own migration list but the same
    guard, checksums and `.pre-migration` copy as a household; a blocked one is decided headless only (503
    `users_blocked`). It is never in a debug bundle (credentials and names, nothing that helps reproduce matching) and
    is covered by backing up the data folder. It has an append-only `auth_log` for later login notices.
  - *Recovery codes* (Dec 2026, `docs/specs/2026-12-21-recovery-codes/`): the way back in for someone who can't run a
    command on the server (a one-click managed host). Claiming an account makes a set of 10 one-time codes
    (`XXXXX-XXXXX`, Crockford base32, 50 bits; only their SHA-256 kept, `recovery_codes` in `users.db`, migration 4),
    shown once with Download and Copy before the app opens. On the sign-in page, "Use a recovery or reset code" takes
    either kind: a recovery code goes through the same reset ticket as a server reset code (set a new password or add a
    passkey; every session ends) and the same setup rate limits. Settings → Sign-in shows how many are left and makes a
    new set, which replaces the old one (session only, never an API token; refused over plain HTTP to a public address).
    Accounts made before this have no codes until they make a set there. No email resets: every install would need its
    own mail server. A setting that prints a reset code in the log was considered and left out for now.
  - *Later slices:* pairing codes for new devices; the devices list and sign out
    everywhere; asking again before sensitive actions; idle lock; PIN quick unlock; OpenID Connect and
    trusted proxy identity headers; login notices (including a token's first use, already in `auth_log`).
  - *Names in history:* the household's database holds only user ids; the server turns them into names when the history is
    read ("You" for the viewer, "Someone" for an id it doesn't know, the server owner for a change from before sign-in).
    A file import's rows stay the bank's (`sync`), so the person is recorded on the batch (`started_by`). Removed people
    keep their names.
  - *Personal API tokens* (slice 2a, Dec 2026): Settings → API tokens makes named tokens for an AI assistant (MCP) or a
    script (REST), stored in `users.db` (`api_tokens`, only the SHA-256 and a short prefix). Format `gm_` + 36 random
    base62 characters + 6 of their CRC32 (45 characters, so a typo or a secret scanner's hit is judged without a lookup).
    Access is `read` < `suggest` < `write`: REST treats `suggest` like `read` (GET and HEAD only, else 403
    `read_only_token`); `suggest` and `write` are for MCP tools that propose or change things, which declare `needs`.
    A token reaches all its user's households (memberships checked on every request, so new ones are included and lost
    ones aren't) or one; removing a household revokes its tokens. A Bearer header means the token alone: cookies are never
    read, a bad token is 401 and never falls back, CSRF is skipped (no ambient credential), and every `/api/auth/*` request
    with a Bearer header is 403 `session_required`, so a leaked token can't make or revoke tokens. Household administration
    and the migration decision are session only. Event actor `user:<id>/token:<tokenId>` (`parseActor`); history entries
    carry `via`. Optional expiry (30, 90, 365 days or never, fixed at creation), `last_used_at` written at most every 5
    minutes, `token_created`, `token_revoked` and `token_first_used` in `auth_log`. Failed tokens share one per-IP limit
    (20 per 15 minutes) across `/api` and `/mcp`. The shared `GMONEY_MCP_TOKEN` remains a read-only owner fallback on
    `/mcp` only, with a log hint. Creating a token is refused over plain HTTP to a public address.
- **AI is optional and off by default.** Each feature states exactly what data it sends, cloud use needs consent per
  feature, account numbers never leave, and AI never moves money or places trades. Every call is logged, and AI output
  is only ever a suggestion the user reviews (see "AI features").
  - **MCP server** (Dec 2026): `POST /mcp` (stateless Streamable HTTP, off until switched on, and every request needs a personal API token as a Bearer token, or the read-only shared `GMONEY_MCP_TOKEN` fallback) and `gmoney mcp` (stdio)
    give an assistant eleven read-only tools (the ten below, plus `list_suggestions`): households, accounts with the bank-balance difference, categories, payees,
    filtered transactions, one transaction's detail and history, spending totals, net change, an account's balance series, the bank's reported balance.
    Tools receive a `ReadLedger` with no writer; outputs are field-by-field projections that never include credentials,
    `last4`, bank or record ids or raw records, and any run of six or more digits is masked as `••••`. What a tool returns
    goes to the assistant's provider; turning it on is the consent.
    **The switch** (Dec 2026, `docs/specs/2026-12-23-connect-assistant/`) is one for the server, kept in `users.db` (`server_settings`, users migration 9), set by whoever runs it through `PUT /api/auth/assistants` and written to `auth_log`. `GMONEY_MCP=1` is only its starting value, so an install that already has it keeps working and can still be switched off; `GMONEY_MCP=0` keeps it off and locks the switch. It isn't per household, because `/mcp` is one address and a token is already limited to its person's households. Switching off revokes no token, because that can't be undone and the switch should be. `gmoney mcp` (stdio) ignores it: whoever can start that can read the data folder.
    **Suggest tools** (Dec 2026, `docs/specs/2026-12-17-mcp-suggestions/`): a token with the `suggest` scope also gets `suggest_categories`, `suggest_split` and `suggest_rule` (Settings → API tokens offers "Read and suggest"; `gmoney mcp --suggest` for stdio) (`needs: "suggest"`; `callTool` refuses them for a read token and `tools/list` leaves them out). They write nothing of the user's: each hands items to the host's `propose` (`proposer` in core), which runs the internal `proposeSuggestions` command as the token's actor (`user:<id>/token:<tid>`) and leaves rows in `proposals`; a category proposal is also the row's `model` guess. In the app there is no separate suggestion screen: every `model` guess, whatever client or model made it, is Glen's, shown in To review like any guess (dashed, with a small mark for where it came from: ↺ last time, § a rule, gold ✦ Glen; the client and model appear only as a note in the details panel and history). A split proposal shows in the category cell as the split, and S opens the editor prefilled. Approving the row accepts it (core's `approve` applies an open, current split proposal first, one undoable action); picking another category or editing the split supersedes it. History reads "Category guessed by Glen: Coffee", "Split guessed by Glen: 3 categories", "You kept Glen's split", "You changed Glen's guess". A rule idea (`suggest_rule`: pattern, contains or equals, a category and/or a payee) has no transaction: it shows as Glen's "Make it a rule" card above To review (gold ✦, the reason and model in its tooltip, the count of matching rows; gmoney makes no rule ideas of its own since Dec 2026, because the payee's history already guesses the category the user filed it under, and the user only approves it); "Make it a rule" runs `acceptProposal`, which creates the rule through `createRule` (applied to waiting rows, one undoable action), and × dismisses it (`dismissProposals`, and an idea dismissed for a pattern never returns). It is out of date, and hidden, once an equal rule exists or its category is gone. Dismissing a whole batch stays as `dismissProposals` for a later Settings screen. Their own approve, categorize or split settles the proposals on the row. Skips come back with a reason (approved, transfer, already categorized or split, dismissed before, limits per call, origin, day and household). Direct write tools come later.
    The tool definitions don't depend on MCP, so gmoney's own AI features reuse them, each with a plain-language list
    of the data it shares.
- **Debug bundles** are scrubbed copies of a database for reproducing problems: amounts scaled and dates shifted by
  amounts never recorded, names and ids replaced, credentials removed. Every column needs a scrubbing rule, so a new
  column can't leak.

### Upgrades and the migration guard

Released builds upgrade data silently. Dev builds (branch images, local builds) ask before applying unreleased
migrations to data a release created, and any build asks before opening data from a newer or rewritten schema. Each
household decides on its own; an accepted risky upgrade leaves one `.pre-migration` copy. See `packages/core/src/migrate.ts`
and the README ("Is this the build you meant to run?").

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
choice.

| Choice | Why |
|---|---|
| What an envelope is short by is worked out from the rows, never written by a sync (`docs/specs/2026-12-24-envelopes`) | A written correction has to be found and changed again whenever a purchase arrives late, changes or is deleted. Calculated, the same rows give the same answer in any order, and imports write no budget rows. |
| Each branch of the category tree has one envelope level, stored as a flag on the categories that are split | One list for categories and budget. Money moves name a category, so changing the level needs no table of who holds what. |
| A card's payment is an envelope, and debt is what's owed less that envelope | One rule covers paying in full, carrying a balance, interest and refunds, with no setting per card and nothing to keep in step. |
| Proposal: a payment seen on only one side is held out of the budget for up to 14 days, until the other side arrives | The bank shows a card payment days before the card does. Counting one side alone would make the money to distribute drop and come back. |
| The server owner can make a one-time reset link for someone who can't sign in (Settings → People) | A lost password is far likelier than misuse. It is one of two ways the server owner can reach a private household through the app (the other is a backup), so it can't happen unnoticed: a link replaces every way in and all API tokens, the person sees a banner while it's waiting, and Settings lists every use. |
| A downloaded gmoney file is the household's database with bank links, models and the AI call log taken out and AI off, rewritten so nothing deleted stays in it. A file opened here is stripped the same way before it is listed, and refused if it holds a trigger, view or virtual table | The file travels between people and servers. It must not carry a way to someone's bank, and one made to do harm could otherwise sync a stranger's link or plant a model address on this server |
| A backup holds every household and the key, and only the server owner can download it; each download is logged first and shown to every household owner, even after the backup is deleted | A backup that left private households out would fail the people in them, and the server owner can already copy the files from disk. Making it visible keeps the app's promise honest. |
| A household whose database is damaged or missing is left out of new backups, which say so; its file is never changed, and cleanup keeps the last backup that holds it | Failing the whole backup left every other household with no backups and no restores. |
| Restore is per household, by that household's owner, and never turns on anything that shares data or reconnects a removed bank | Rolling back someone else's money isn't the server owner's to do, and an old file must not undo a later choice to share less. `users.db` is never restored, so removed people and old passwords don't come back. |
| Licensed AGPL-3.0-only, not MIT | gmoney is self-hosted. Anyone can run and change it, but nobody can offer a changed version as a service and keep the changes closed. |
| SQLite through Node's built-in `node:sqlite`, one file per household | Nothing to run beside the app, and backing up, cloning or moving a household between editions is copying one file. |
| One app of separate modules, not separate services | One thing to install and one transaction per change, while each module can still be understood and changed on its own. |
| Every change is a command with a version check and an event | Two tabs, a sync or an assistant can't silently overwrite each other, and undo and history come from the same record. |
| No import loops in the core; a command that runs other commands is handed `run` | A file in a loop can't be read, tested or changed on its own, and passing `run` in keeps one action id without the file importing `commands.ts` again. |
| The bank owns its fields, the user owns theirs | A sync can run at any time without undoing the user's work, and the bank's original can always be checked. |
| The other screens follow the sidebar to Tailwind, one at a time, and `styles.css` is deleted at the end | The sidebar trial worked. Order: Transactions, Today, Settings. The look is in `docs/agents/ui.md`. |
| Menus and dialogs use the browser's own `popover` and `<dialog>` | They bring focus, Escape and layering without a library. |
| Matching is measured by a scorecard over made-up banks | Matching bugs lose or duplicate money and are hard to spot by eye; the scorecard shows them before a merge. |
| Tailwind with shadcn/ui, tried on the sidebar first (`tw:` prefix, no preflight, old stylesheet in a lower layer) | One spacing scale, styles on the element they affect, and components copied into the repo so they can be changed. The cost is two ways of styling until the move is finished; the prefix and the missing reset keep the screens that haven't moved exactly as they were. |
| Every page has a path (`/accounts/<id>`, `/settings/ai`), from a small router of our own (`apps/web/src/route.ts`) | Back, Forward, reload and bookmarks work. There are a dozen pages and no nested data loading, so a routing library would add more than it saves. Paths leave the fragment free for invite codes. |
| An address names a page within the open household, never the household | Switching households stays an explicit choice: following a bookmark can't move you to another one. Account ids are random but copied by Clone and by opening a debug bundle, so an old account bookmark can open that same account in the copy; the household picker says which you're in. |
| SimpleFIN first, OAuth banks only | It can only read, and gmoney never has to hold a bank password. |
| AI only suggests, and reads through the same tools as outside assistants | The user stays the one who decides, and there is one place that controls what a model sees. |
| Sonnet writes the code; Opus designs and reviews risky changes | Most of the work is typing within clear limits, which the cheaper model does well. The stronger one is spent where a mistake is costly: design, money, sign-in, data and interfaces. |
| An agent that didn't write a change reviews it, then it merges by itself | Fresh eyes catch what the author can't see, and finished work doesn't wait for a person. |
| Rules split into a short root `CLAUDE.md`, one per module, and docs read when needed | The root file is loaded into every session. A parser fix shouldn't pay for the sign-in notes. |
| Working rules and decisions live in the repo | Someone who only clones it can work the same way. |
| Every date is mm/dd/yyyy, typed into one box that also takes shorter forms (no year means the closest one) and rewrites them in full | Shown and typed dates match, nobody has to guess the form, and the person sees how theirs was read. The browser's own date box can't do either, so it only supplies the calendar. |
| The Bank column marks every row with a letter in a circle: outlined C uncleared, filled C cleared, dashed P pending, a lock when reconciled | Words only for open rows left the column mostly blank, which read as missing information. Hover text and labels say what each letter means. With nothing blank, a first tap on touch now clears or unclears right away. |
| A bold screen name in Ask Glen's answer links there, from a fixed table in the app | Glen's text still can't carry an address, so a reply can't send anything anywhere. Links written by the model stay stripped. |
| Store orders is in the sidebar, beside Settings | Reached only from a matched transaction or the import preview, people couldn't find their imported orders again. |
| Adding by hand keeps the Out and In buttons, starting on Out, and typing + or - in the amount flips them | Most rows typed by hand are spending. The buttons show which way it will go and work on a phone's number pad, which has no + key; the keys save reaching for them. |
| While adding by hand, details float over the table instead of sitting beside it, and adding again closes them | The add row needs the table's full width. One value in the code decides beside or over; three separate style rules had drifted apart. |
| In the category picker, Tab first completes the highlighted category, and a second Tab picks and moves on | A subcategory can be typed straight after its parent. Enter stays the one-key pick. |
| "New in your investment accounts" means new to gmoney since the person's previous visit, where a visit ends after 4 hours away; visits are kept per person and household in `users.db` | Nothing to dismiss or review, a reload doesn't clear the card, and each person in a shared household sees their own news. Judging by the bank's date would miss rows that arrive late. |
| Tracking-only rows are left out of categories, review and totals by reading the account's setting, and nothing is written to them | No migration, rows already waiting leave the queue as soon as the account is switched, nothing they held becomes approved history, and switching back restores it all. A routine review of dividends and fees teaches nothing and hides what does need a decision. |
| History from another app is imported by its own pass (`importHistory`), not the importer, and arrives approved | It carries the user's own past choices, not guesses. The importer asks about each uncertain row, which for years of overlap would be thousands of questions; with both full lists, rows can be paired together. It fills only what the user hasn't set, and never changes a bank fact. |
| Rows another app has but the bank doesn't are left out unless the user asks for them | The bank decides what happened. An imported row can't be deleted, so adding a balance adjustment or a typing mistake would leave the account's total wrong. The same file can be imported again with the other answer. |
| Only typed rows and rows from a file can move to another account, and a file row's record moves with it | A synced row is the bank's word on whose it is; moving one would leave both accounts off for good. A file's ids are only unique within its account, so a record left behind could make the old account's own file overwrite the moved row or skip one of its own. |
| A sync decides how far back to read from each account's reported balance day, not only from the last sync's date | SimpleFIN answers as usual while one bank's login is broken, so the date moves on while that account stands still. Reading 90 days every time would be three requests a sync out of 24 a day. It does read 90 days again after a failure, or after an answer that left something out, which the event log records (no new column). |
| Every report has a full page and a small summary tile, and each person pins the tiles they want to Today | Which numbers matter at a glance differs by person. A tile carries its own dates and accounts, so one report can be pinned twice, and opening it shows the same numbers (`docs/specs/2026-12-23-reports/`). |
| Money in and out is one calculation, read by the report, its tiles, Ask Glen and later the budget | Two would disagree. Possible transfers wait outside it, because a card payment would count on top of the card's purchases; refunds lower their category instead of looking like income. |
| Glen answers with the report's own tile, drawn from the days asked about | The number in the words and the number in the tile come from one calculation, and the model never writes a link or a chart. An old answer keeps its meaning after the month turns; pinning keeps the preset, so the pinned tile moves on. |
| Every report opens on the top-level categories, and deeper levels come one category at a time | Everything at once was too much to take in. A button that stays on screen leads back out, the same on every report; a small ✕ above the charts scrolled out of sight on a phone. |
| A report's settings are in its address | It can be reloaded, linked and opened from a tile or an answer of Glen's the same way. |
| A chart opened large is a page with its own address, not a dialog | Back, reload, bookmarks and a new tab work, and a phone gets the whole screen. Pop-ups are for small choices such as dates. |
| Charts are drawn by hand as SVG, without a chart library | The few shapes needed (bars, a ring, streams in fixed columns) are small functions that can be tested, follow the app's colors and add nothing to download. |
| Why spending changed is worked out from the transactions (how often, how much each time, new payees), not written by an AI model | The reasons add up to the change to the cent, can be opened and checked, and work without AI. Glen repeats them. |
| A month in progress is compared with the same days of another month | Against a whole month, spending would always look lower until the last day. |
| Charts move between states, but at rest every number is a real one | Movement shows what turned into what. A figure from halfway between two months would be made up. |
| An order whose only fitting charge the user already decided is stored as a `candidate` and offered to attach, never linked by itself | Showing "No match" hid an order gmoney could explain. Linking it would change a row the user finished, so they choose. It is a state of its own, left out of everything that asks what is matched, so it takes nothing from another order and the matcher's rules stay as they are. |

## Decided against

Ideas considered and turned down, so they aren't proposed again without a new reason.

| Idea | Why not |
|---|---|
| Months in the budget's ledger, with rollover rules | Not everyone is paid or plans by the month. A running balance needs no rollover, and a period can still be used for looking. |
| Envelopes as a list of their own, each holding any set of categories | Two lists to set up and keep in step. The category tree already groups spending, and "other" catches what is filed above the level. |
| Goals as a separate kind of envelope | Most are spent from in the end, and something like a yearly tax is both. A goal on a category covers every case. |
| A dialog for distributing money, and a setting for the next payday | Amounts are typed where they are shown, and few people could answer the question. Payday is worked out from past income. |
| A "pays in full" or "carries a balance" setting for each card | The payment envelope makes it unnecessary. |
| Circles or pictures for the cleared state | Not intuitive; words were (`docs/mockups/ClearedMarks.dc.html` has the options). |
| Words such as "last time" beside a guessed category | The small icons are enough; the words are in their hover text. |
| Asking "Rename the others too?" after a payee rename | Names wait in To review anyway. Changing one row back covers the odd case (`docs/specs/2026-12-22-payee-learning/`). |
| An "Only this one" button in the rename toast | One more thing on screen for a rare case; changing a row back says the same and also teaches the difference. |
| Payees in the sidebar, or a payee's usual category on the payees page | People tidy payees now and then, so they sit in Settings beside Categories, and a transaction leads to both the same way. Categories are guessed from the payee's recent transactions, so there is nothing to set there (`docs/specs/2026-12-23-payees/`). |
| A rule the user writes to tell two such payees apart | Amounts and dates vary too much to write down, and gmoney can learn them from the names already given. |
| Radix or Base UI under the shadcn/ui components | One more dependency for things the browser now does. |
| A Pending chip beside the category | The Bank column already says it. |
| Deleting undone rows, then pairing re-imported ones to them by date and amount | The pair breaks as soon as the bank corrects a row; keeping the row's identity needs no pairing. |
| Storing every guesser's answer when a row is imported, to compare them later | It would need a table and go stale; asking again is quick and needs none. |
| Applying a pick from the guess comparison | The category picker already does that; this would be a second way to categorize. |
| Invites for people who already sign in | Adding them directly is one step instead of two. The server owner picks from a list; other owners type the exact name, so nobody else learns who has an account. |
| Copying Ask Glen's model when category guesses are switched on | The two would drift apart as soon as one is changed; following looks it up at each call. |
| One permission for Ask Glen and category guesses | They send different data at different times, one of them by itself. |
| A confidence limit for a model's category guess | Models state confidence badly; "none" does the job with no setting. |
| A model checking or replacing built-in guesses | Those come from the person's own choices, are free and stay at home. |
| A wider date window between sources | It would merge two real purchases of one amount. The day of purchase says which it is, and without it the person is asked. |
| Extend or fork Actual Budget | Its bank-sync matching needs exact amounts and ignores descriptions, and its local-first CRDT sync is built around offline use. Import and matching are the hard part, so gmoney owns that engine. Actual's MIT code stays a reference. |
| Build on an existing open-source ledger such as GnuCash | None of them solve automated import, deduplication and transfer matching, which is where the work is. |
| Pull data through a consumer finance app as a middleman | No supported API; scraping a consumer app is brittle and against its terms. Aggregators built for apps (SimpleFIN, later Plaid) are the route. |
| Offline-first, local-first sync | Phones are almost always online, and a CRDT layer adds a lot of complexity. The server is authoritative; clients send commands with version checks and catch up from the event feed. The phone edition is one device with no syncing, not a sync client. |
| CSV or OFX import as the main path | The app is only worth building if automated import works. File import is a fallback. |
| Each module keeps its own separate data | Duplicates facts and breaks merges, undo and export. Modules extend the shared core. |
| Receipt email on the user's own domain | Most people don't have a domain. A dedicated mailbox with one-time auto-forwarding is used instead. |
| Sharing an email account or forwarding receipts by hand | Too manual to keep up. Same answer: a dedicated mailbox plus auto-forwarding. |
| A debug sidecar container for troubleshooting | Awkward in plain Docker and Portainer. A `:debug` image tag and in-app diagnostics (the debug bundle) are used instead. |
| Running TypeScript through tsx on Alpine in production | Ships a compiler and a full userland. The server is bundled with esbuild and runs on distroless Node. |
| Florida Gators branding (orange and blue, their mascot or logos) | Trademark risk. gmoney uses its own green, gold and cream and an original alligator. |
| Server-side robots that sign in to banks and download files | Banks block automated browsers, it would mean keeping session cookies that act as the user's login on the server, and it makes the container far heavier. The download robot runs on the user's own computer, in their own browser, signed in by them. |
| OFX Direct Connect | It works by storing the user's bank password, which gmoney never does. |
| Storing bank passwords, for any bank | Only connections that don't need gmoney to hold a bank password (OAuth through an aggregator) or file downloads. |
| Signing in to stores (Amazon and others) for order history | Same reasons as for banks: no stored passwords or session cookies on the server. Order data comes from files the user exports or pages they copy and paste themselves. |
| A browser extension or bookmarklet that reads Amazon orders | Amazon's terms ban data-gathering tools and let it close accounts, a risk not worth taking with someone's account. The user copies the pages instead (`docs/specs/2026-12-23-paste-store-orders`). |
| The household in the address (`/h/<id>/accounts/<id>`) | A link would switch households by itself, and the choice would have to reach the server and the cookie. It could be revisited if people work in two households side by side. |
| Better Auth for login | Manages its own tables outside gmoney's migrations and export, assumes email, and is far more code to trust. Passkeys, passwords and OpenID Connect are built from focused libraries on gmoney's own tables. |
| A proxy so cloned households share one bank sync | Aggregator limits are generous for daily syncs; clones start with daily sync off, and a separate aggregator token keeps a long-lived second household independent. |
| Login, cloud hosting and deploy templates now | Deferred, not rejected: built later, in the order login, then Litestream, then deploy templates. |
| A separate debugging agent | It needs no different permissions and no independence from the author, unlike a reviewer. A debugger is a developer following steps (`docs/agents/debugging.md`), and whoever finds the cause is usually best placed to fix it. |
| One long-lived thread per area of the code | Its growing history costs more with every step. With clean modules, a fresh thread reads one short file and the code it's changing; small fixes are batched instead. |
| A report's settings kept in the browser, or a tile that follows the report's last settings | A computer and a phone would show different tiles, and trying other dates on the report would change Today. Tiles are stored per person and household on the server. |
| Red bars for money out | Green beside red can't be told apart by some people, so money out is ochre in charts. Amounts in text keep their colors and their minus. |
| Several categories open at once in a report | The figures, ring and bars all describe what is open, so with two there is no clear total or way back. The stacked bars already show categories side by side. |
| Accounts as streams in Money flow | Most people pay for the same categories from two or three accounts, so every category would split into thin streams with repeated names, in place of its subcategories. The Accounts setting shows one account's flow. |
