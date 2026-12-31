# packages/mcp: tools for assistants

The tools an AI assistant can call, and what they reveal. Used over HTTP (`POST /mcp` on the server), over stdio (`gmoney mcp`) and by
gmoney's own AI features. Read tools are ready for Sonnet; a tool that suggests or writes, or reveals new data, needs an Opus
review. Tests: `pnpm test packages/mcp`.

What this module is and why: [DESIGN.md](DESIGN.md).

## Interface (`src/index.ts`)

- **In:** `callTool(name, args, context)`. The context carries a `ReadLedger` (reads only, never a writer), the caller and its access.
- **Out:** `{ ok: true, value }` or `{ ok: false, error }`. Errors are returned in plain language, not thrown.
- **Changes:** none directly. Suggest tools hand proposals to the host's `ctx.propose`.

## Rules and traps

- **App help** (`src/help.ts`, the `app_help` tool): one short topic per task, written from the screens, not from specs. A change that
  moves, renames or adds a feature updates its topic. `test/help.test.ts` fails when a **bold** screen or button name is gone from
  the web app; it can't tell that steps went stale.
- `in_and_out` is the report itself (`moneyReport`, projected line by line). For gmoney's own features its result also
  carries `forUser` (`ReportTileRef`: the settings, the days they meant, bars or over time) for the app's tile; an outside
  client gets numbers only (and a report about an income category, or a group holding one, has no tile here, though the app's own screens pin them), and Ask Glen takes it off before the model sees the result. `ctx.today` is what a preset
  means. An account id the report doesn't know is refused here, since the report itself would fall back to on budget.
- `what_changed` is core's `whatChanged`, projected: the largest changes by category and payee, with the rest counted and
  added up so the sums hold. Glen is told to repeat its reasons and add none. For gmoney's own features it also carries
  `forUser` for the tile, with the day asked and the range compared with unless it was an average.
- `spending_summary` and `in_and_out` use the reports' rule (`packages/core/design/reports.md`): money out is net
  of refunds and can be below zero, and likely transfers are left out. Their descriptions say so; keep them true. Both count a row not yet approved as uncategorized and give `notApproved`.
- `check_account`, `check_statement` and `find_duplicates` only expose what core works out (`reconcile.ts`,
  `duplicates.ts`). Change the answer there, not in the tool.
- `suggest_category_changes` answers with core's `categoryChanges`, projected. What may be suggested is core's
  `category-changes.ts`. `list_categories` gives what uses each category only with `usage`, which makes it much longer.
- `suggest_changes` is the one tool for changes to rows. `suggest-changes.ts` turns each item into what core stores, by
  whether the row is waiting (category and split go on as kind `category` or `split`) or approved (they wait as a
  `change`). A `categoryId` starting `new:` is a `change` either way. An item can be several suggestions, so `propose` is called in chunks of `itemsPerCall`. A second item in one
  call doing the same to one row is skipped, because core would let it silently replace the first. A memo core will cut
  (`PROPOSAL_LIMITS.memoMax`) is said in the result.
- It may replace a guess gmoney made itself (`guessedFrom` on a row, and as a `list_transactions` filter):
  core decides which (`design/suggestions.md` there).
- `suggest_fixes` is Ask Glen's only: a tool in `FEATURE_SUGGESTS` is left out for outside clients.
- Output is built field by field in `project.ts`. Never spread a row. `maskNumbers` hides runs of 6 or more digits.
- Never returned: credentials, `last4`, bank or record ids, raw records.
- Every tool declares its name, description, zod input, a plain-language `shares` list, `dataClasses` ids and `needs` (`read` by default,
  `suggest` or `write`). `callTool` is the one place that checks access, and `tools/list` leaves out what a token can't use.
- **A new tool joins `test/readonly.test.ts`,** which runs every listed tool and checks nothing changed.
- Suggest tools never write a user-owned field. Everything but a rule idea waits on the Suggestions screen. A category or split for a waiting row also shows in To review as Glen's guess, and a payee or memo change as a question under its row.
- A feature of gmoney's own only reads, apart from the suggest tools `FEATURE_SUGGESTS` names for it (`ask`:
  `suggest_fixes`). `toolsFor` and `callTool` both check the list; the host still has to hand over `propose`.
- In-app features never get `list_households`. `propose_changes` is for gmoney's own features only: an outside client has no
  screen to show its preview on. Outside calls are logged to `ai_calls`.
- Tools don't depend on MCP; only `server.ts` wraps them. Import only the SDK's `server/mcp`, stateless web transport and `stdio`
  modules, never its Express or auth ones, so the bundle stays self-contained.
