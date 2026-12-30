# packages/ai: models and Ask Glen

Model adapters, the feature list, the runner, hardware and Ollama helpers, and Ask Glen's loop (`ask.ts`). Depends on core and mcp.
Adapters, hardware and Ollama are ready for Sonnet. **`runner.ts`, `features.ts`, `data-classes.ts`, `scrub.ts`, `location.ts` and `pinned-fetch.ts` (keeps a home-network
address from switching to a public one) need Opus:** they hold consent,
limits and what leaves the machine. Design: [DESIGN.md](DESIGN.md) and its `design/` folder. Tests: `pnpm test packages/ai`.

## Interface (`src/index.ts`)

- **Category guesses** (`categorize.ts`): `guessQuestions` (rows alike are one question), `guessRequest` (categories and
  examples by short number, never an id) and `readGuesses` (anything but a listed number is no guess).
  `itemRequest` is the same for order items: names and numbered categories only, read back with `readGuesses`.
  `featureModel` (`following.ts`) is the one lookup of the provider and model a feature uses. `RateLimits` waits out a rate
  limit, for tests and jobs alike. `AiRunner.ready` says whether a call would go out, without making or logging one.
- **In:** `AiRunner.call(feature, request)`, with the data classes the request carries.
- **Testing a model** (`call(..., { eval })`, `EvalCall`): runs even before the feature can be switched on. Made-up data
  (`markSynthetic`) needs no permission. Real data is taken for `categorize` only, and a cloud provider then needs the
  stored permission or `allowed`, the person's yes for one run naming the provider and its consent epoch, never stored.
- **Out:** the model's answer, tokens used, where it ran and a log id. **Errors:** `AiError` with a code.
- **Changes:** one call log entry, and provider usage once a call is sent.

## Rules and traps

- **Every model call goes through `AiRunner`.** It refuses when the feature is off, a cloud provider lacks consent, a limit is reached or
  undeclared data is included, and it scrubs text before it leaves.
- A feature row with no provider and no model follows Ask Glen (only `categorize` may). Following isn't consent: permission
  is per feature and provider, so moving Ask Glen to a cloud service pauses its followers until they're allowed.
- AI is optional and off by default, and only ever suggests. Sums come from tools, never from the model.
- Whether a provider is on the network or in the cloud is decided from its address on every save and call.
- Loading Settings → AI never waits long on the network: `detectOllama` asks every candidate at once, and the `/api/ai`
  route gives a slow name lookup 300 ms before it answers with the stored location.
- Providers belong to a person and live in `users.db`, usable in a household when shared or when the owner is a member. AI settings
  change only through the server's `/api/ai` routes, never `/api/commands`.
- For why spending changed Glen calls `what_changed`; the reasons are worked out from the rows, never by the model.
- A tool result's `forUser` is for the app and never reaches the model: a preview of changes, a report to draw as a
  tile, or the accounts Glen left fixes on (`fixes` in the answer). An answer carries the last two reports (`reports`).
- Passing `ask()` a `propose` is what lets Glen use `suggest_fixes` (no other suggest tool). Pass it only for someone who
  can edit the household; without it the tool isn't offered.
- Ask Glen reads through `callTool` like any assistant. Asked for bulk changes it uses `propose_changes`: the user gets a preview and applies
  all, some or none.
- New `ai_*` columns need debug-bundle rules (`packages/fileimport/CLAUDE.md`).
