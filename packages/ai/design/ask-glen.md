# ai: Ask Glen, evals and ratings

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

Built (Phase B): **Ask Glen**, evals, benchmarks and ratings. `packages/mcp` tools carry the caller (`mcp` with a client name, or `feature`), a `dataClasses` list per tool (ids from the AI data classes; a test keeps the two in step) and one check in `callTool`: in-app features never get `list_households`, and outside MCP calls are logged to `ai_calls` (feature `mcp`, the client in `client`, the tool in `model`, the data classes returned). New tools `spending_summary` and `in_and_out` (which replaced `net_change`) add up exactly in the core (`packages/core/src/summary.ts`, on the same walk as the reports (`report.ts`): splits counted by split category, refunds lowering money out, starting balances left out, and linked or likely transfers left out unless asked), so a model never sums rows itself. `packages/ai/src/ask.ts` is the loop: Glen's system prompt, at most 8 tool calls per question through `callTool` as caller `feature: ask`, every model round trip through `AiRunner` (one call row each), up to 4096 output tokens a reply (thinking models spend part of it first, and 1024 cut answers off mid-word; a reply cut off by the limit is continued up to twice, or retried with twice the room when nothing usable came back, and a still-cut answer says so), a final turn with tools declared but `tool_choice: none` whenever the lookups are used up or the model stops after them without writing anything (instead of "I couldn't put an answer together"), independent lookups asked for in one turn, tool results shown to the model with cents turned into dollar text (a six-digit run would be scrubbed as an account number) and the scrubber leaves UUIDs alone, answers cleaned to paragraphs, lists, bold and tables with links and images stripped, citations kept only when the id appeared in a tool result. Ask's data classes are the union of its tools'; `POST /api/ai/ask` streams steps then the answer and answers 409 with a plain reason when the feature is off, has no model or lacks cloud consent. The panel (`AskGlen.tsx`, board `AskGlen.dc.html`) opens from the words "Ask Glen" in the top bar or the G key. Migration 15 adds `ai_eval_runs` and `ai_eval_results` (a log like `ai_calls`; outputs kept only for the built-in suite). `packages/eval/src/ai` holds a seeded synthetic household with about 45 questions whose answers are computed by SQL and graded exactly (numbers within a cent, counts, names), `runSuite` (accuracy, confident wrong, invalid, p50 and p95 latency, tokens, cost per hundred; `AiRunner.call` has an eval mode that needs neither the switch nor cloud consent because the data is made up, logged as feature `eval:<id>`), `runBenchmark` (writes `packages/eval/ai-benchmarks.json`, which the app ships, and `docs/ai-benchmarks.md`; empty until a maintainer runs it), and `rateModel` (own run, then the exact model's benchmark, then the benchmark for its size class; Ask: Good at 85% or more, Okay at 65% or more; advice only, and switching on a Not recommended pair asks once). Category guesses can also be tested on the person's own transactions, beside what similar rows alone would get; Ask has neither.

Ask Glen suggests fixes (Dec 2026, `docs/specs/2026-12-29-assistant-fixes`). It reads with the same tools as an outside
assistant and may use one suggest tool, `suggest_fixes`: `FEATURE_SUGGESTS` in `packages/mcp` lets that one in for `ask`
alone, checked by both `toolsFor` and `callTool`, while the feature keeps the `read` scope. `ask()` is handed a `propose`
only for a person who can edit; without it the tool isn't offered and the prompt doesn't name it. The fixes wait in the
account's Reconcile like anyone's, recorded with the model and the call. The tool's `forUser` carries the accounts and
counts, which `ask.ts` takes out before the model sees the result, and the app draws one **Review … fixes** button per
account, gone once nothing waits there. The data is of kinds Ask Glen already had permission for, so the manifest version
didn't change. The built-in test has one question about it, on a household of its own with doubled payments
(`buildDoubled`), graded on the fixes left waiting and not on the words.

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

## Why it's built this way

| Choice | Why |
|---|---|
| A bold screen name in Ask Glen's answer links there, from a fixed table in the app | Glen's text still can't carry an address, so a reply can't send anything anywhere. Links written by the model stay stripped. |
