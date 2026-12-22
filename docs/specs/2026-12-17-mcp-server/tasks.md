# Tasks: read-only MCP server

- [x] Look up current versions (`npm view @modelcontextprotocol/sdk version peerDependencies`, the `zod` version its
      peer range accepts; `@hono/mcp` only if the SDK lacks `WebStandardStreamableHTTPServerTransport`). Keep
      `minimumReleaseAge` on.
- [x] Core: `packages/core/src/balances.ts` with `accountBalanceSeries(db, accountId, { from, to, granularity })`
      (opening sums plus grouped sums; `balance`/`cleared`/`posted` as `listAccounts`; span limits 366 days / 120
      months; `CommandError("…", "bad_query")` beyond, `not_found` for an unknown account). Add `Ledger.balanceSeries`
      and export the types from `index.ts`.
- [x] `packages/core/test/balances.test.ts` (acceptance 8).
- [x] Create `packages/mcp` (`@gmoney/mcp`, depends on `@gmoney/core`, the SDK and zod): `src/read.ts` with
      `ReadLedger`.
- [x] `src/project.ts`: `maskNumbers`, `money`, and one projection per output (account, transaction row, detail
      record, history entry strings, category, payee, series point, bank balance), field by field.
- [x] `src/tools.ts`: `createMcpServer({ ledger: ReadLedger, households: { list, current } })` registering the eight
      tools with zod input schemas, read-only annotations, clamped limits, `normalizeTransactionQuery` for filters,
      errors as `isError` results. Output as JSON text content.
- [x] `apps/server/src/mcp.ts`: `mcpRoute(households)`: 404 unless `GMONEY_MCP=1`; household from header, then query,
      then `defaultId()`; `households.open` (503 when blocked); Origin check (403); body limit; 405 for GET/DELETE; a
      fresh server and stateless transport per POST.
- [x] `apps/server/src/index.ts`: `app.route("/mcp", …)` before the static handler; start-up log line when on. Add
      `@gmoney/mcp` to `apps/server/package.json`.
- [x] `apps/cli/src/index.ts`: `mcp` command with `StdioServerTransport`; send `console.log`/`info` to stderr when
      `args[0] === "mcp"` before `openFromEnv`; add it to `HELP`. Add `@gmoney/mcp` to `apps/cli/package.json`.
- [x] `packages/mcp/test/tools.test.ts` via `InMemoryTransport` and the SDK client (acceptance 6, 7, 9, 10).
- [x] `packages/mcp/test/readonly.test.ts` (acceptance 5): iterate `tools/list` so a future tool is covered
      automatically; plus the source scan.
- [x] `apps/server/test/mcp.test.ts` (acceptance 1 to 4), env passed explicitly per test.
- [x] `pnpm bundle` and check `dist/server.mjs` and `dist/gmoney.mjs` run without `node_modules` and don't contain
      Express (acceptance 11, manual).
- [x] README: section "Ask an AI assistant about your money" after "Command line": turning it on (`GMONEY_MCP=1` in
      the stack), connecting over HTTP (`claude mcp add --transport http gmoney http://<host>:3000/mcp`, `?household=`
      for another household), over stdio (`claude mcp add gmoney -- docker exec -i <container> /nodejs/bin/node
      /app/gmoney.mjs mcp`), a table of the tools and exactly what each returns, what's never returned, and that what
      the tools return goes to the assistant's provider. Command blocks hold commands only; explanations in a table
      or sentence.
- [x] `docs/DESIGN.md`: API row mentions `/mcp` (read-only, off by default); a bullet under "AI is optional" naming
      the MCP server, its data and the masking rule.
- [x] `CLAUDE.md`: a "Decisions" bullet (read-only MCP on `/mcp` and `gmoney mcp`, `GMONEY_MCP=1`, `ReadLedger`,
      tools get no writer, outputs are field-by-field projections, a new tool must be covered by the read-only test);
      "Not built yet": MCP write tools and auth on `/mcp`; add `GMONEY_MCP` to the "Planned" settings list.
- [x] Checks: `pnpm typecheck` and the targeted tests locally (`packages/mcp`, `balances`, `apps/server/test/mcp`);
      leave the full `pnpm test` and `pnpm eval` to CI and read its result.
