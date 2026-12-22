# MCP suggest tools: assistants propose, the user decides

Builds on the read-only MCP server (`docs/specs/2026-12-17-mcp-server/`, on main) and on two pull requests that must
merge first: the AI features foundation (PR 31) and login slice 1 (PR 35). **The build starts after both merge.**

Reused from PR 31: `category_source = 'model'` for a model's category guess (its plan: "a guess with confidence, after
rules and history, waiting in To review like any guess; never replaces the user's category or a rule/history guess"),
"suggestions record their origin in the event log", the `ai_calls` log (a proposal links to the call behind it), the
feature registry's list of tools a feature may call plus the one permission check in `callTool`, the caller in `ctx`,
and Settings → AI → Connected assistants. Reused from PR 35: the `GMONEY_MCP_TOKEN` bearer check in `mcpRoute`, which
the suggest tools sit behind unchanged; per-client tokens later get a scope (`read` or `suggest`).

**Alignment with PR 31 as it stands (from the AI features thread, Dec 2026):** `ToolContext.caller` is
`{ kind: "mcp", client? } | { kind: "feature", feature }` and `callTool` checks it in one place; `origin_kind` and
`origin_name` come from it. Every suggest tool carries `dataClasses` beside `shares` (ids from `@gmoney/ai`'s
data classes). PR 31 doesn't introduce `category_source = 'model'`: this spec owns that value. Origin in event data is
`{ feature, provider, model, call_id }` (plus the proposal keys) so `history.ts` can show "Guessed by <model>". Outside MCP
calls are logged to `ai_calls` through the logger in the context; a proposal links to that row. AI providers move to
install level later; proposals stay per household.

**Alignment with personal API tokens (login thread, spec `docs/specs/2026-12-17-api-tokens/`):** `mcpRoute` resolves
the Bearer token to `{ userId, tokenId, households }` and puts it in the context. Token scopes are `read` < `suggest` <
`write`; each suggest tool declares `needs: "suggest"` on `ToolDef` and `callTool` refuses it for a lower scope (the
`GMONEY_MCP_TOKEN` fallback is `read`). Proposal writes pass `ctx.actor` (`user:<userId>/token:<tokenId>`) straight to
`ledger.execute`; `parseActor()` in core recovers the token for "suggested by <client> (<token name>)", so no separate
`via` field. Until tokens land, the tools take an `actor` in the context and `GMONEY_MCP=suggest` is the switch.


## Goal

An assistant (outside over MCP, or gmoney's own AI features through `callTool`) can propose a category for a
transaction, a split, a rule, and a payee rename or merge. Every proposal waits in To review marked with who suggested
it (the MCP client or feature, and the model if known); nothing changes the user's data until the user accepts it in
the app, and accepting or dismissing is one undoable action, keyboard first.

Built in three phases, each its own pull request: **1. categories and splits** (the table, the tools, To review),
**2. rules**, **3. payee rename and merge**.

## Decisions

- **One `proposals` table for every kind**, plus PR 31's guess for categories. The table holds the origin, status,
  dedupe and limits for all kinds in one place. A category proposal is also written onto the row as a guess
  (`category_id`, `category_source = 'model'`, `category_confidence`), exactly like a rule or history guess today, so
  the existing To review flow works unchanged (Enter/A approves it). A guess on an unapproved row is how gmoney already
  shows "proposed, not chosen"; it never touches approved rows. Splits, rules and payee changes have no guess form and
  live only in the table until accepted.
- **Not `match_suggestions`**: that table is shaped for two transactions and a score, and is gmoney's own matching.
  The table is named `proposals` (events `proposal.*`) so it can't be confused with it; backlog item "Suggest merging
  look-alike payees" can later reuse it with `origin_kind = 'gmoney'`.
- **Suggest tools never write user-owned fields.** They call `ctx.propose(...)`, a closure the host builds from core's
  proposal command; `packages/mcp/src` still contains no `execute(`, `insertRow`, `.db` and so on (the source scan in
  `readonly.test.ts` keeps passing). Only core writes, through `insertRow`/`updateRow`.
- **Opt-in, separate from reading.** `GMONEY_MCP=1` stays read-only. `GMONEY_MCP=suggest` serves the read tools plus
  the suggest tools on `/mcp`; `gmoney mcp --suggest` does the same on stdio. In-app features get a suggest tool only if
  their PR 31 registry entry lists it and the feature is switched on. When login adds per-client tokens, each gets a
  scope; until then the shared token grants what `GMONEY_MCP` allows.
- **Who suggested it.** `origin_kind` (`mcp` or `feature`), `origin_name` (MCP: `clientInfo.name` when the transport
  has it, as on stdio, else the `x-gmoney-client` header, else "An MCP client"; feature: the feature's name),
  `origin_model` (feature: the configured model; MCP: the tool's optional `model` argument, self-reported) and
  `ai_call_id` (PR 31's call row, when one exists). MCP names and models are self-reported and shown as such.

## Affected files

Phase 1
- `packages/core/src/migrations.ts`: new migration (household version 17) creating `proposals`.
- `packages/core/src/proposals.ts` (new): `proposeItems`, `acceptProposal`, `dismissProposals`, `settleProposals`,
  `listProposals`, `PROPOSAL_LIMITS`, eligibility and dedupe.
- `packages/core/src/types.ts`, `commands.ts`: commands below; `approve`, `categorize`, `split`,
  `deleteManualTransaction` and `acceptSuggestion` (duplicate merge) call `settleProposals`.
- `packages/core/src/categorize.ts`: `reguessWaiting` supersedes the open category proposal when a rule or history
  guess replaces a `model` guess; `CategoryGuess.source` gains `"model"`.
- `packages/core/src/ledger.ts`: `reviewQueue()` gains `proposals`; `listProposals` exposed on `ReadLedger`.
- `packages/core/src/history.ts`: mappings below.
- `packages/fileimport/src/bundle.ts`: `RULES.proposals`, `SAFE_KEYS` += `origin_kind match_type`.
- `packages/mcp/src/tools.ts`: `SUGGEST_TOOLS`, `list_suggestions` (read), `ToolContext.propose?`, `callTool` looks
  in both lists and refuses a suggest tool when `ctx.propose` is absent.
- `packages/mcp/src/project.ts`: `projectProposal`. `packages/mcp/src/server.ts`: `createMcpServer(ctx, { suggest })`;
  suggest tools annotated `readOnlyHint: false, destructiveHint: false, idempotentHint: true`.
- `apps/server/src/mcp.ts`: `mcpEnabled()` accepts `1` or `suggest`; with `suggest`, `ctx.propose` runs on the
  household's live ledger API (`apps/server/src/households.ts`) so SSE reaches open browsers.
- `apps/server/src/app.ts`: `reviewCounts.proposals`.
- `apps/cli/src/index.ts`: `gmoney mcp --suggest`.
- `apps/web/src/Transactions.tsx`, `api.ts`: AI-suggested rows, split proposal row, origin bar (below).
- `docs/mockups/Transactions.dc.html`, `TransactionDetail.dc.html`: mockup first (no board shows AI proposals yet).
- Tests: `packages/core/test/proposals.test.ts`, `packages/mcp/test/suggest.test.ts`, `readonly.test.ts`
  (add `list_suggestions`), bundle and history tests.

Phase 2: `proposals.ts` (rule kind), `tools.ts` (`suggest_rule`), `Transactions.tsx` (the "Make it a rule" card).
Phase 3: migration adding `payees.version`; `commands.ts` `renamePayee`, `mergePayees`; `tools.ts`
(`suggest_payee_rename`, `suggest_payee_merge`); ideas cards; `bundle.ts`.

## Schema and API changes

```sql
CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,              -- category | split | rule | payee_rename | payee_merge
  status TEXT NOT NULL DEFAULT 'open', -- open | accepted | dismissed | superseded
  transaction_id TEXT REFERENCES transactions(id),
  category_id TEXT REFERENCES categories(id),
  payee_id TEXT REFERENCES payees(id),
  other_payee_id TEXT REFERENCES payees(id), -- merge target
  parts TEXT,                      -- split: JSON [{category_id, amount, memo}]
  pattern TEXT, match_type TEXT,   -- rule
  name TEXT,                       -- rename: new name; rule: payee to set
  confidence REAL,
  reason TEXT,                     -- the assistant's one-line why, at most 280 characters
  dedupe_key TEXT,                 -- sha256 of kind + target + normalized payload; always written by code
  origin_kind TEXT NOT NULL, origin_name TEXT NOT NULL, origin_model TEXT, ai_call_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_proposals_status ON proposals(status, kind);
CREATE INDEX idx_proposals_tx ON proposals(transaction_id);
CREATE UNIQUE INDEX idx_proposals_open ON proposals(dedupe_key) WHERE status = 'open';
```

Bundle rules: ids, kind, status, match_type, confidence, origin_kind, ai_call_id `keep`; stamps `stamp`; `parts`
`json` (amounts scaled, memos scrubbed); `pattern`, `name`, `reason`, `origin_name`, `origin_model` `text` (they are
self-reported free text); `dedupe_key` `null`. Phase 3: `payees.version` `keep`.

Commands (through `POST /api/commands` and the batch route, version-checked, one action each):
- `proposeSuggestions { origin, items }`: internal, called only through `ctx.propose`; never accepted from
  `/api/commands` (the route refuses it with 400). Runs as one action with actor `assistant`.
- `acceptProposal { id, version }`: category: approve the row (the guess must still be this proposal's); split:
  `split` with the parts, then approve; rule: `createRule`; rename: `renamePayee`; merge: `mergePayees`. Marks it
  `accepted`. One action, so one undo reverses both.
- `dismissProposals { ids }`: up to 500; each `dismissed`; a category proposal whose guess is still on the row clears
  it (`category_id`, `category_source`, `category_confidence` to null). One action.
- Phase 3: `renamePayee { id, version, name }` (refuses a name another payee has: "Merge them instead"),
  `mergePayees { id, version, intoId }` (rows, aliases and rules' `set_payee` follow; the old name's description key
  becomes an alias of the target; the old payee is deleted). Backlog items "Suggest merging look-alike payees" and "A
  payees page" reuse these; if either lands first, this phase reuses theirs instead.

Events: `proposal.created` (extra: `kind`, `transaction_id`, `origin_kind`, `origin_name`, `origin_model`,
`ai_call_id`), `proposal.accepted`, `proposal.dismissed`, `proposal.superseded`, and on the row
`transaction.suggested` (the guess write, extra: `proposal_id` and the origin keys).

History (`history.ts`): `transaction.suggested` maps to `category_guessed` with `how: "model"` and `by` (origin
name, model); `proposal.*` events for proposals on this transaction (looked up by `proposals.transaction_id`, then
`idx_events_entity`) map to `proposed` (kind, parts count), `proposal_accepted`, `proposal_dismissed`;
`proposal.superseded` stays hidden on purpose (the user action that caused it has its own line). Readers use
`eventStands`.

MCP tools (results are per item: `created`, `already_suggested`, or `skipped` with a reason code and sentence):
- `list_suggestions { status?, limit? }` (read, in `TOOLS`): proposals with kind, target, status, origin, reason.
- `suggest_categories { items: [{ transactionId, categoryId, confidence?, reason? }] (1 to 50), model? }`
- `suggest_split { transactionId, parts: [{ categoryId, amount, memo? }] (2 to 20), reason?, model? }`
- Phase 2: `suggest_rule { pattern, matchType?, categoryId?, payee?, reason?, model? }`
- Phase 3: `suggest_payee_rename { payeeId, name, reason?, model? }`,
  `suggest_payee_merge { payeeId, intoPayeeId, reason?, model? }`

Each suggest tool's `shares` says what it sends back (ids and statuses only) and its description says plainly that it
proposes and the user decides.

`GET /api/review`: `proposals: [{ id, version, kind, transactionId?, categoryPath?, parts?, pattern?, matches?,
payee?, otherPayee?, name?, reason, origin: { kind, name, model, location? }, stale, createdAt }]` (open only).

## Eligibility, limits and staleness

A proposal is **skipped** (not an error) when:
- category or split: the row is missing, deleted, approved, a starting balance, a transfer or transfer-like (only
  rules categorize those), already has splits, has any category (the user's, a rule, history, inflow or another open
  proposal), or the user's last standing `transaction.categorized` event set it to uncategorized on purpose;
- the category is missing or hidden; split parts don't add up to the amount (exact cents);
- the same kind on the same target was dismissed before, from any origin (a dismissed idea doesn't come back);
- rule: an equal rule (pattern, case-insensitive, and match type) exists; pattern under 3 or over 100 characters;
- rename: the name is empty, over 100 characters or another payee's; merge: same payee, or either is missing;
- a limit is reached (`PROPOSAL_LIMITS`): 50 items per call, 200 open per origin, 1000 open per household, 500 created
  per origin per UTC day.

An identical open proposal returns `already_suggested` with its id. A different open proposal of the same kind for the
same target from the **same** origin is superseded by the new one; from another origin the new one is skipped.
Text arguments are trimmed, control characters removed and lengths capped; the app renders them as plain text.

**Settled by user actions** (`settleProposals`, same action as the user's change): approving a row accepts its open
category proposal if the category still matches, otherwise supersedes it; `categorize` accepts on the same category,
else supersedes; `split` accepts an equal split proposal, else supersedes both kinds; deleting or merging the row away
supersedes; a rule or history guess replacing a `model` guess supersedes.

**Stale by bank or other changes** (checked on read and on accept, never written on read): the amount changed (split),
the category or payee was deleted or hidden, an equal rule now exists. Stale proposals show "Out of date" with Dismiss
only; `acceptProposal` refuses them with a plain message.

## App (minimal)

The owner's direction (Dec 2026, after the first mockup): no separate suggestion UI. Every AI guess is **Glen's**
(the AI is Glen's brain), whichever model or connected assistant produced it, and it fills the same fields as any
other guess. Boards: `docs/mockups/Transactions.dc.html` (Corner Hardware and Target rows) and
`TransactionDetail.dc.html` (history).

- Category: the guessed category sits in the category cell, dashed like every guess. A small mark before it says
  where it came from: ↺ last time, a rule mark, or a gold ✦ for Glen. The mark's tooltip has the detail ("Guessed by
  Glen"; the model and, for an outside assistant, its name only as a small note in the details panel). The old
  text labels ("last time", "from history") become these marks for every guess, not only Glen's.
- Split: a proposed split shows as the split itself in the category cell ("Groceries · Household · Kids", dashed, ✦),
  with its parts in the tooltip; S opens the split editor prefilled. The row's own splits are not written until the
  user approves.
- Accepting is approving the row (A, Enter, Approve all); choosing another category or editing the split replaces
  the guess (the proposal is superseded). No Accept or Dismiss buttons, no banner, no Backspace shortcut; clearing a
  batch from one assistant stays available as `dismissProposals` for later (Settings), not on this screen.
- History lines are short: "Category guessed by Glen: Coffee", "Split guessed by Glen: 3 categories", "You kept
  Glen's split", "You changed Glen's guess".
- Rules (phase 2, decided with the owner): Glen's rule ideas use the existing "Make it a rule" card above the table,
  in the same words with a gold ✦ ("Always file **Blue Bottle** under **Coffee**? ✦ 12 matching"), the reason and
  model in the ✦ tooltip. "Make it a rule" accepts it (runs `createRule`, applying it to waiting rows, one action);
  a small × dismisses it. A Glen idea and a local idea for the same payee show once (Glen's). No more cards than the
  local ideas already allow. Out-of-date rule proposals are not shown.
- Payee rename or merge (phase 3): after the payee cleanup item lands, reusing its "Same as …?" prompt on the row,
  with Glen's ✦; no separate screen.
- Settings → API tokens offers "Read and suggest" once this screen ships.
- Glen appears only as the name on the mark and in history here, not as a picture (dense working view).

## Edge cases

- **Assistant floods the queue**: per-call, per-origin, per-day and household caps; extra items come back `skipped:
  limit_reached`; Dismiss all clears one origin's batch.
- **Prompt injection in bank text tells the assistant to propose something odd**: worst case is a wrong proposal
  waiting for review; nothing applies without the user.
- **Self-reported origin is false**: shown as reported ("says it's ..."); trustworthy names come with per-client
  tokens. Debug bundles scrub it as text.
- **Row changes between proposal and review**: settled or stale as above; accept re-checks eligibility in the same
  transaction, and the proposal's own `version` gives 409 on a stale accept.
- **Undo after accept**: one action, so undo reopens the proposal and reverses the change; undoing a `categorize` that
  superseded a proposal restores the `model` guess and reopens it. Assistants have no undo stack; their proposals are
  dismissed, not undone.
- **stdio writer and server on one file**: SQLite locking handles it; browsers see stdio proposals on their next
  refresh or change poll, not instantly.
- **Clones and opened debug bundles**: proposals come along as data; a clone's assistants are whatever its server
  allows.
- **Reports and payee defaults**: an unaccepted `model` guess counts nowhere a guess doesn't count today
  (`countedHistory` needs approval or `category_source = 'user'`).
- **Matching and sync**: untouched apart from `settleProposals` on duplicate merges; the scorecard must stay at zero
  errors at `--every 1/2/3/5`.

## Acceptance criteria

1. With `GMONEY_MCP=1`, `tools/list` has no suggest tools and `readonly.test.ts` (now including `list_suggestions`)
   passes unchanged in spirit: running every listed tool changes nothing. (test)
2. With suggest on, running every suggest tool changes only `proposals`, `events`, and on transactions only
   `category_id`, `category_source`, `category_confidence`, `version`, `updated_at` of rows that got a category
   proposal; no approved row or user-set field changes. (`suggest.test.ts`, table diff like `readonly.test.ts`)
3. The source scan still finds no write tokens in `packages/mcp/src`. (existing test)
4. Each skip reason above returns `skipped` with its code; an identical repeat returns `already_suggested`; a dismissed
   idea is never recreated. (`proposals.test.ts`)
5. Limits: the 51st item of a call, the 201st open per origin and the 501st per day are skipped. (test)
6. `acceptProposal` for category and split is one action; `undoAction` reverses it entirely and reopens the proposal.
   Same for `dismissProposals` on 3 proposals. (test)
7. Approve, categorize, split, delete and duplicate merge settle proposals as described; `reguessWaiting` supersedes a
   replaced `model` guess. (test)
8. A stale split (amount changed by the bank) is refused on accept and shown as stale. (test)
9. The transaction's history shows "Category guessed by Glen: …", "You kept Glen's split" and "You changed Glen's guess" lines. (`history.test.ts`)
10. A debug bundle of a database with proposals builds (every column has a rule) and scrubs `reason`, `origin_name`
    and event keys of the same names. (bundle test)
11. `/api/commands` refuses `proposeSuggestions` with 400. (server test)
12. In To review, an AI-suggested row shows its origin; Enter accepts, Backspace dismisses, Dismiss all clears one
    origin; Ctrl/Cmd+Z undoes each. (manual check against the board)
13. Phase 2 and 3: rule, rename and merge proposals accept and undo as one action; merge moves rows, aliases and rule
    payees and is refused on a stale version with 409. (tests)
14. `pnpm typecheck`, `pnpm test`, and `pnpm eval` at `--every 1/2/3/5` with zero errors (CI).

## Out of scope

- Direct write tools (categorize, approve, anything that changes data without review): still not built.
- The payees page, look-alike payee detection, retail-order splits (they may reuse `proposals` later).
- The AI features themselves (category suggestions, payee names, rule suggestions from PR 31's phase D): this builds
  the path they will use.
- Per-client MCP tokens and scopes (later login slice), a household setting to replace `GMONEY_MCP=suggest`
  (the planned settings-in-app work), live-quality metrics ("how many suggestions you kept") beyond the statuses kept.
