# packages/ai: models and Ask Glen

Model adapters, the feature list, the runner, hardware and Ollama helpers, and Ask Glen's loop (`ask.ts`). Depends on core and mcp.
Adapters, hardware and Ollama are ready for Sonnet. **`runner.ts`, `features.ts`, `data-classes.ts`, `scrub.ts`, `location.ts` and `pinned-fetch.ts` (keeps a home-network
address from switching to a public one) need Opus:** they hold consent,
limits and what leaves the machine. Design: `docs/DESIGN.md` ("AI features"). Tests: `pnpm test packages/ai`.

## Interface (`src/index.ts`)

- **In:** `AiRunner.call(feature, request)`, with the data classes the request carries.
- **Out:** the model's answer, tokens used, where it ran and a log id. **Errors:** `AiError` with a code.
- **Changes:** one call log entry, and provider usage once a call is sent.

## Rules and traps

- **Every model call goes through `AiRunner`.** It refuses when the feature is off, a cloud provider lacks consent, a limit is reached or
  undeclared data is included, and it scrubs text before it leaves.
- AI is optional and off by default, and only ever suggests. Sums come from tools, never from the model.
- Whether a provider is on the network or in the cloud is decided from its address on every save and call.
- Loading Settings → AI never waits long on the network: `detectOllama` asks every candidate at once, and the `/api/ai`
  route gives a slow name lookup 300 ms before it answers with the stored location.
- Providers belong to a person and live in `users.db`, usable in a household when shared or when the owner is a member. AI settings
  change only through the server's `/api/ai` routes, never `/api/commands`.
- A tool result's `forUser` is for the app and never reaches the model: a preview of changes, or a report to draw as a
  tile. An answer carries the last two reports (`reports`).
- Ask Glen reads through `callTool` like any assistant. Asked for bulk changes it uses `propose_changes`: the user gets a preview and applies
  all, some or none.
- New `ai_*` columns need debug-bundle rules (`packages/fileimport/CLAUDE.md`).
