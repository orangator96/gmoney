# Read-only MCP server

## Goal

An AI assistant (Claude Desktop, Claude Code, any MCP client) can answer questions about the user's money straight
from the ledger: accounts and how each compares with the bank, transactions with the Transactions screen's filters, an
account's running balance over a period, the bank's reported balance, and one transaction's detail and history. It is
off by default, strictly read-only, served by the same server on `/mcp` (plus `gmoney mcp` over stdio), and returns
only the fields listed below: never credentials, account numbers or bank ids.

Design doc basis: "AI is optional and off by default" (each feature states exactly what it sends; account numbers never
leave; AI never moves money). Nothing in "Decided against" covers this.

## Affected files

New:
- `packages/mcp/` (`@gmoney/mcp`): `package.json`, `src/index.ts`, `src/tools.ts` (transport-neutral tool definitions, `TOOLS` and `callTool`, each with a plain-language `shares` list, so in-app AI features reuse them), `src/server.ts` (the MCP wrapper), `src/project.ts`
  (the output shapes and `maskNumbers`), `src/read.ts` (the `ReadLedger` type), `test/tools.test.ts`,
  `test/readonly.test.ts`.
- `packages/core/src/balances.ts`: `accountBalanceSeries` (the only new SQL), with `packages/core/test/balances.test.ts`.
- `apps/server/src/mcp.ts`: the `/mcp` route; `apps/server/test/mcp.test.ts`.

Changed:
- `packages/core/src/ledger.ts` (a `balanceSeries` read method calling `balances.ts`), `packages/core/src/index.ts` (export).
- `apps/server/src/index.ts`: mount `/mcp` before the static web app; `apps/server/package.json`: add `@gmoney/mcp`.
- `apps/cli/src/index.ts`: `mcp` command (stdio); `apps/cli/package.json`: add `@gmoney/mcp`.
- `README.md`, `CLAUDE.md`, `docs/DESIGN.md`.

No migration, so no change to `bundle.ts` `RULES`, export or backup. No matching or sync change.

## Dependencies

- `@modelcontextprotocol/sdk` (1.32.2 on npm today; run `npm view @modelcontextprotocol/sdk version peerDependencies`
  before adding, and pin with `^`). Its `zod` peer goes in at the version the SDK's peer range accepts (look it up the
  same way). Keep `minimumReleaseAge` on; if the latest SDK is under a day old, take the previous one.
- HTTP transport: the SDK's Fetch-based `WebStandardStreamableHTTPServerTransport`
  (`@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js`), which takes a `Request` and returns a `Response`,
  so it mounts on Hono directly. If the pinned version doesn't have it, use `@hono/mcp`'s `StreamableHTTPTransport`
  (look up its version) rather than adapting Node's req/res.
- Import only `server/mcp.js`, the transport module above, `server/stdio.js` and (tests) `inMemory.js` and `client/*`.
  Never import the SDK's Express or auth modules, so esbuild doesn't pull Express into `dist/*.mjs`. The bundle stays
  self-contained (no `node_modules` at runtime).

## Schema and API changes

### Turning it on

- `GMONEY_MCP=1` mounts `/mcp` on the server. Otherwise `/mcp` answers 404 JSON for every method (registered before
  the static handler, so `GET /mcp` never falls through to `index.html`). Planned: an in-app setting with the env
  variable as the override (CLAUDE.md "Planned").
- `gmoney mcp` (stdio) needs no flag: the user launches it explicitly and it never listens on a network.
- The server logs `MCP: read-only tools on /mcp` at start when it's on.

### HTTP: `POST /mcp`

- Streamable HTTP, **stateless**: a new `McpServer` and transport per request (`sessionIdGenerator: undefined`,
  `enableJsonResponse: true`). `GET` and `DELETE` answer 405 (no sessions, no server-initiated stream).
- Household: the `x-gmoney-household` header, else the `household` query parameter (id, or name case-insensitively),
  else `households.defaultId()`. The cookie is ignored. Unknown household: 404 JSON `{ code: "not_found" }`.
- Uses `households.open(id)`, the same cached `Ledger` the API uses; never `createApi` (whose start-up
  `refreshWaiting` writes) and never `households.accept`. Blocked household: 503 `{ code: "migration_blocked" }`.
- `Origin` check (DNS rebinding, required by the MCP spec): a request carrying an `Origin` whose host differs from its
  `Host` header gets 403. Clients that send no `Origin` (every non-browser client) pass.
- Body limit 1 MB (`hono/body-limit`), 413 beyond.
- No login exists, so anyone who can reach the app can read through `/mcp`, exactly as through the web app; it stays
  on the same network (LAN, WireGuard, Tailscale). With login, `/mcp` requires it (spec'd with login).

### CLI: `gmoney mcp`

- `StdioServerTransport` over the household from `GMONEY_HOUSEHOLD` (default first). Before anything opens,
  `console.log`/`console.info` are pointed at stderr, since stdout carries the protocol. A blocked household prints the
  migration message on stderr and exits 1 (today's CLI behaviour).

### Read layer

- `ReadLedger = Pick<Ledger, "listAccounts" | "getAccount" | "listCategories" | "listPayees" | "pageTransactions" |
  "transactionDetail" | "balanceSeries">`. Tools receive only this, so `execute`, `db` and row writers don't type-check.
- New core read `Ledger.balanceSeries(accountId, { from, to, granularity })` in `balances.ts`: one query for the sums
  before `from`, one grouped by day (or month) within the range; non-deleted rows only. Three lines, defined exactly as
  `listAccounts` defines them: `balance` (every row, pending included), `cleared` (`cleared != 'uncleared'`), `posted`
  (`pending = 0`). The starting-balance row counts on its date like any row; future-dated rows count on their date.
  Limits: `day` spans at most 366 days, `month` at most 120 months.
- Filters reuse `normalizeTransactionQuery` (same allow-list and errors as `GET /api/transactions`) and
  `pageTransactions` (same keyset cursor). Detail reuses `transactionDetail`. No new SQL in the tools.

### Tools

All carry annotations `readOnlyHint: true, idempotentHint: true, openWorldHint: false`. Money is integer cents plus a
display string (`"-$1,234.56"`); dates `YYYY-MM-DD`. Every output is built field by field in `project.ts` (never by
spreading a row). `maskNumbers` replaces every run of 6 or more digits with `••••` in bank descriptions, imported
record descriptions, source labels and history strings.

| Tool | Input | Returns |
|---|---|---|
| `list_households` | none | `{ id, name, current }[]` (`current` = the one this connection reads) |
| `list_accounts` | none | per open account: `id, name, type, onBudget, balance, clearedBalance, postedBalance, unapproved, connection` (`simplefin`, `file` or `manual`), `lastSyncAt, syncFailed, bank: { balance, asOf } \| null, difference` (posted minus bank, or null), `agrees` (difference is 0, or null) |
| `list_categories` | none | `{ id, name, path, parentId, hidden, isReadyToAssign }[]` |
| `find_payees` | `search?`, `limit?` (default 25, max 50) | `{ id, name, transactions }[]`, most used first |
| `list_transactions` | `show, accountId, search, dateFrom, dateTo, payeeIds, categoryIds, accountIds, amountDirection, amountMin, amountMax, status` (as the Transactions screen), `cursor?`, `limit?` (default 50, max 100) | `{ total, rows, next }`; a row is `id, date, amount, amountText, account { id, name }, payee, category, splits [{ category, amount, memo }], memo, bankDescription, pending, cleared, approved, toReview, transferAccount, isStartingBalance, handEntered` |
| `get_transaction` | `id` | `{ transaction` (row as above), `mergedInto, records` (`sourceLabel, date, amount, description, pending, gone, matchKind, importedAt, lastSeenAt`), `history` (the `HistoryEntry` list as the details panel shows it), `historyCut }` |
| `get_account_balance_history` | `accountId, dateFrom, dateTo, granularity` (`day` or `month`, default `day`) | `{ opening: { date, balance, cleared, posted }, points: [{ date, balance, cleared, posted, inflow, outflow }] }`, one point per period end |
| `get_bank_balance` | `accountId?` (all when omitted) | per account `{ accountId, balance, asOf, ledgerPosted, difference, historyStored: false }` |

Never returned: `data_sources.credentials` or any SimpleFIN URL, `last4`, `external_id`, `external_account_id`,
imported records' `raw` and `source`, `import_profiles`, record and batch ids, `version`, category confidence,
events beyond the history projection. The bank-reported balance **history** comes with its own backlog item; then
`get_bank_balance` gains `history` and `historyStored` turns true.

Errors: a bad filter (`CommandError` `bad_query`/`bad_cursor`), an unknown account or transaction, or a span over the
limit returns a tool result with `isError: true` and the plain-language message; never a stack trace.

## Edge cases

- **Off by default:** without `GMONEY_MCP=1`, `/mcp` is 404 for GET and POST; tested.
- **Static fallthrough:** `/mcp` registered before `serveStatic`, so it never returns `index.html`.
- **A tool writes by accident:** prevented by `ReadLedger`, a source scan, and a test that runs every listed tool and
  compares `total_changes()`, `latestSeq()` and a hash of every table before and after.
- **Opening a ledger runs subscriber catch-up** (existing Ledger behaviour, writes `subscribers.last_seq`): not caused by a
  tool; the read-only test opens the ledger first and measures only the tool calls.
- **First open by MCP skips `refreshWaiting`:** fine; it runs when the web API first opens that household.
- **Unbounded pulls:** transactions max 100 per call with a cursor; payees max 50; series max 366 or 120 points;
  history capped at 500 by core; body limit 1 MB.
- **Account numbers in text** (transfer descriptions, file names, SimpleFIN account names): masked by `maskNumbers`.
  Search still runs on the real text server-side, so a query can learn a number exists, never read it back.
- **Data leaves through the assistant:** gmoney never calls out, but whatever a tool returns goes to the assistant's
  provider. README states this and lists the data; turning on `GMONEY_MCP` and connecting an assistant is the consent.
- **Migration-blocked household:** 503 on HTTP, exit 1 on stdio; never accepts migrations.
- **Closed accounts:** left out (as `listAccounts`); their transactions still appear in `list_transactions`.
- **Stale cursor** after new imports: keyset paging continues correctly, as on the Transactions screen.
- **Bank balance never reported** (manual accounts, files without a balance): `bank: null`, `difference: null`.
- **stdout pollution on stdio:** console output redirected to stderr before opening.

## Acceptance criteria

1. Without `GMONEY_MCP`, `POST /mcp` and `GET /mcp` are 404 JSON (`apps/server/test/mcp.test.ts`).
2. With it on, an MCP client over HTTP initializes and `tools/list` returns exactly the eight tools, each read-only
   annotated (`mcp.test.ts`).
3. `x-gmoney-household` and `?household=` pick the household by id or name; unknown is 404; none means the default
   (`mcp.test.ts`).
4. A blocked household returns 503 `migration_blocked` (`mcp.test.ts`); a foreign `Origin` returns 403; `GET` is 405.
5. Running every tool from `tools/list` with valid arguments leaves `total_changes()`, `latestSeq()` and every table's
   hash unchanged (`packages/mcp/test/readonly.test.ts`), and `packages/mcp/src` contains no `execute(`,
   `insertRow`, `updateRow`, `deleteRow`, `appendEvent`, `.transaction(` or `.db` (same test).
6. `list_transactions` with each filter returns the same ids, total and next cursor as `pageTransactions` with the same
   query; `limit: 500` is clamped to 100 (`tools.test.ts`).
7. Serialized output of every tool on a seeded ledger with a SimpleFIN source contains no access URL, no `last4`, no
   external or source-account id and no `raw` key; a 9-digit number in a description comes back as `••••`
   (`tools.test.ts`).
8. `balanceSeries`'s last point on today equals `listAccounts`' `balance`, `cleared_balance` and `posted_balance`; pending
   and uncleared rows move only the lines they should; deleted rows never count; spans over the limit are refused
   (`packages/core/test/balances.test.ts`).
9. `list_accounts` reports `difference` and `agrees` against `bank_balance` and `bank: null` for a manual account
   (`tools.test.ts`).
10. `gmoney mcp` answers `initialize` and `tools/list` over stdio with nothing but JSON-RPC on stdout (`tools.test.ts`
    spawning the CLI through `tsx`, or a manual check if spawning proves flaky in CI).
11. Manual: `pnpm bundle`, then `GMONEY_MCP=1 node dist/server.mjs` from a folder without `node_modules`; `claude mcp
    add --transport http` to it and ask for last month's spending in one category.

## Out of scope

- Write tools (categorize, approve), prompts and resources; output schemas.
- The in-app setting for `GMONEY_MCP`; authentication on `/mcp` (comes with login).
- Storing the bank's balance history (its own backlog item) and the reconcile helper.
- Reports, budget figures, net worth and investments as tools (added as those engines arrive).
- Any AI feature inside gmoney itself.
