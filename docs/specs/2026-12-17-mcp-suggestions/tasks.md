# Tasks: MCP suggest tools

Start only after PR 31 (AI features foundation) and PR 35 (login slice 1) are on main. One pull request per phase.

## Phase 1: categories and splits

- [x] Mockups: add an AI-suggested category row, a split proposal row and the origin bar ("N suggestions from X ·
      Dismiss all") to `docs/mockups/Transactions.dc.html`; the suggested, accepted and dismissed history lines to
      `TransactionDetail.dc.html`; publish per `docs/mockups/README.md` and get the owner's OK before the UI tasks
      (edited, not published to the canvas; the owner's OK is still needed)
- [x] Migration: `proposals` table and indexes (household version 17), exactly as in spec.md
- [x] `bundle.ts`: `RULES.proposals`; `SAFE_KEYS` += `origin_kind`, `match_type`
- [x] `types.ts`: commands `proposeSuggestions`, `acceptProposal`, `dismissProposals`; `CategoryGuess.source` += `"model"`
- [x] `proposals.ts`: `PROPOSAL_LIMITS`, text cleaning, dedupe key, eligibility for category and split (every skip
      reason in spec.md), `proposeItems` (guess write with `transaction.suggested` for category kind), all through
      `insertRow`/`updateRow`
- [x] `proposals.ts`: `acceptProposal` (category: approve; split: split then approve), `dismissProposals` (clears a
      still-standing guess), stale checks, `listProposals` with origin labels and the `stale` flag
- [x] `proposals.ts` `settleProposals`, called from `approve`, `categorize`, `split`, `deleteManualTransaction` and
      the duplicate branch of `acceptSuggestion` in `commands.ts`; `reguessWaiting` supersedes a replaced `model` guess
- [x] `ledger.ts`: `reviewQueue().proposals`; add `listProposals` to `ReadLedger` (`packages/mcp/src/read.ts`)
- [x] `history.ts`: `transaction.suggested` and `proposal.*` mappings (superseded hidden on purpose), via `eventStands`
- [x] `packages/mcp`: `ToolContext.propose?`, `list_suggestions` in `TOOLS`, `SUGGEST_TOOLS` with
      `suggest_categories` and `suggest_split`, `projectProposal`, `callTool` refusing suggest tools without
      `propose`; `createMcpServer(ctx, { suggest })` with the annotations from spec.md
- [x] `apps/server/src/mcp.ts` (built on main's token scope: no `GMONEY_MCP=suggest`, a token with scope suggest gets the tools, the actor is the token's); origin from `clientInfo` or `x-gmoney-client`; `propose` on
      the household's live ledger API; keep PR 35's token check first. `/api/commands` refuses `proposeSuggestions`
- [x] `apps/server/src/app.ts`: `reviewCounts.proposals`; `apps/cli/src/index.ts`: `gmoney mcp --suggest`
- [ ] PR 31 hookup: the feature registry may list suggest tools; the in-app runner builds `propose` with
      `origin_kind = 'feature'`, the model and `ai_call_id`; Connected assistants shows whether suggesting is on
- [x] Web (owner's direction, spec "App (minimal)"): source marks on every guess in `Transactions.tsx` (↺ last time,
      rule, gold ✦ Glen) replacing the text labels, tooltip with the detail; a proposed split shown in the category
      cell as the split (dashed, ✦, parts in the tooltip; S opens the editor prefilled); approving accepts (category:
      approve; split: split then approve, one undoable action); picking another category or editing the split
      supersedes; history lines "guessed by Glen" in `history.ts`/`TransactionDetail.tsx`; `api.ts` types;
      "Read and suggest" back in `ApiTokensSettings.tsx` CHOICES; README and DESIGN.md say what the screen does
- [x] Tests: `packages/core/test/proposals.test.ts` (skips, dedupe, limits, settle, stale, undo of accept and
      dismiss), `packages/mcp/test/suggest.test.ts` (table diff: only proposals, events and guess columns),
      `readonly.test.ts` (`list_suggestions`; no suggest tools without the flag), history, bundle, server 400
- [x] Docs: `docs/DESIGN.md` (data model row for `proposals`, API row and the MCP paragraph: suggest tools, proposals
      only), `CLAUDE.md` (MCP bullet; "Not built yet" keeps direct write tools only), README (`GMONEY_MCP=suggest`,
      `gmoney mcp --suggest`, in a table, no `#` comments in command blocks)
- [ ] Checks: `pnpm typecheck` and the targeted tests locally; read CI's `test` run (full suite and `pnpm eval` at
      `--every 1/2/3/5`, zero errors)

## Phase 2: rules

- [x] `proposals.ts`: rule kind (eligibility, stale when an equal rule exists or the category is gone, match count of
      existing transactions); accept runs `createRule`
- [x] `tools.ts`: `suggest_rule`; add it to `suggest.test.ts`
- [x] `Transactions.tsx`: Glen's rule ideas in the existing "Make it a rule" card with a ✦ (reason in the tooltip),
      "Make it a rule" accepts, × dismisses; one card per payee (Glen's wins); stale ones hidden
- [x] Tests: rule skips, accept plus undo as one action; docs: DESIGN.md MCP paragraph; checks as above

## Phase 3: payee rename and merge

- [ ] Migration: `ALTER TABLE payees ADD COLUMN version INTEGER NOT NULL DEFAULT 1`; `RULES.payees.version = "keep"`
      (skip both if the payees page item already added them)
- [ ] `commands.ts`: `renamePayee` and `mergePayees` (rows, aliases, rules' `set_payee`, alias for the old key,
      delete the old payee, supersede proposals on it), each version-checked, with history mappings
- [ ] `proposals.ts`: rename and merge kinds; `tools.ts`: `suggest_payee_rename`, `suggest_payee_merge`; add both to
      `suggest.test.ts`
- [ ] `Transactions.tsx`: rename and merge cards with the transaction count
- [ ] Tests: rename collision refused, merge moves everything and undoes as one action, 409 on a stale version
- [ ] Docs: DESIGN.md data model (payee rename and merge), CLAUDE.md if the payees backlog items now reuse these
      commands; checks as above
