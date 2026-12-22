# Modules

Which module owns what, what it may use, and how ready it is for Sonnet. From the audit of December 22, 2026; update the row when a
cleanup lands.

| Module | Owns | Public entry | May depend on |
| --- | --- | --- | --- |
| `packages/core` | ledger, matching, categories, undo, households, users, migrations | `src/index.ts`, `src/config.ts` | nothing |
| `packages/corpus` | made-up bank scenarios | `src/index.ts` | nothing |
| `packages/simplefin` | SimpleFIN protocol and sync | `src/index.ts` | core |
| `packages/fileimport` | OFX and CSV parsing, import profiles, scrubbing, debug bundle | `src/index.ts` | core |
| `packages/mcp` | assistant tools and what they reveal | `src/index.ts` | core |
| `packages/ai` | model adapters, the runner every call goes through, Ask Glen | `src/index.ts` | core, mcp |
| `apps/mock-simplefin` | fake SimpleFIN server | `src/app.ts` | corpus |
| `packages/eval` | matching scorecard, AI tests and ratings | `src/index.ts`, `src/ai/index.ts` | every package above except fileimport, plus mock-simplefin |
| `apps/server` | HTTP routes, sign-in, scheduling | HTTP: `/api`, `/mcp` | packages, except corpus |
| `apps/cli` | terminal commands | `gmoney <command>` | packages, except corpus |
| `apps/web` | screens | the browser; calls the server through `api.ts` and `auth.ts` | HTTP only |

Tests may also use corpus, eval and the mock server.

`test/boundaries.test.ts` holds this map: public entries, dependencies, no new import loops, SQL only in the core, and every event type
shown in history or hidden on purpose. If it fails, fix the change. Changing the map or adding to its exception lists is a
design decision for Opus, and the lists should only get shorter.

**Known exceptions.** `packages/fileimport` (`service.ts`, `bundle.ts`) and `packages/eval` read core tables with their own
SQL. `service.ts` should move behind ledger methods; the debug bundle and the scorecard stay exceptions.

## Who can change what

**Sonnet**: works inside it now. **Prepare**: Sonnet can work there but has to read more, so keep jobs small. **Opus**: Opus
designs the change and reviews it, even when Sonnet writes the code.

| Area | Rating | Why |
| --- | --- | --- |
| SimpleFIN protocol, probe and errors; file parsers (`csv`, `ofx`, `values`, `account-type`, `scrub`); MCP read tools; AI adapters, Ollama, hardware; corpus and mock server | Sonnet | clean entry points, good tests |
| SimpleFIN `sync.ts` | Sonnet, Opus review | decides which days are fetched again; a change to how rows are matched is a core change and starts with a spec |
| Core read helpers (`txquery`, `summary`, `balances`) | Sonnet | read only |
| Small web pieces (dates, paste table, undo stack, category paths) | Sonnet | plain functions with tests |
| Core `categories`, `category-schemes` | Sonnet, Opus review | deleting a category moves transactions |
| File import `service.ts` and `bundle.ts` | Prepare | own SQL against core tables |
| Server routes (`app.ts`) | Prepare | request bodies aren't checked |
| Web screens | Prepare | tests cover the main screens and what Transactions does with its rows, not most other screens |
| CLI | Prepare | mostly one file, few tests |
| Scorecard (`packages/eval`) | Opus | a wrong change can hide matching errors |
| AI safety (`runner.ts`, `features.ts`, `data-classes.ts`, `scrub.ts`, `location.ts`, `pinned-fetch.ts` in `packages/ai/src`) | Opus | decides consent, limits and what leaves the machine |
| Sign-in, users, API tokens, providers | Opus | security boundary |
| Households and migrations | Opus | a mistake can damage the user's file |
| Ledger, commands, importer and matching, category guesses, undo, history | Opus | money, and 12 files that import each other in a loop |

A feature that crosses modules is cut in two: the core first, then the screen against the finished interface.
