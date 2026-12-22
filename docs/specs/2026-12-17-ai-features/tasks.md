# Tasks, Phase A: the AI foundation

Spec: `spec.md` in this folder (read "Principles", "Connecting a model", "Feature registry and data manifests",
"Every call is logged", "Running a small model at home", "Data model sketch"). Phase A ends with a model connected
(local or cloud) and **no feature sending anything yet**: the only request that leaves is "Test connection", which
carries no user data. Ask Glen is Phase B (it needs the MCP server's `packages/mcp/src/tools.ts`, PR 32).

Owner's choices taken (Dec 2026): own small adapters over `fetch` (no AI SDK); request bodies kept 30 days by default;
settings per household; exact grading only (Phase B).

## Mockup first

- [x] Read `docs/mockups/README.md` and `TopBar.dc.html` for the format. Add `docs/mockups/AISettings.dc.html`
      (Settings → AI) with made-up data:
      - "Models" card: two providers, "Ollama (this stack)" with an "On your network" badge and a cloud one with a
        "Cloud" badge; add-provider form (kind: "OpenAI-compatible (Ollama, LM Studio, OpenAI, OpenRouter…)" or
        "Anthropic"; address with presets; key; Test connection; result line with the models found);
      - "This computer" card: memory and cores gmoney can use, GPU if Ollama reports one, the recommended class in a
        sentence, and "Download granite4.2:3b (2.2 GB)" with a progress bar state;
      - "Features" card: Ask Glen (Phase B, shown "Coming next" and not switchable yet) as the one row, with its
        purpose, a "What this shares" list in the data-class words, provider and model pickers, and a Preview button;
      - the cloud consent dialog: the feature, the provider, the data classes, "Never sent: account numbers, keys…",
        Allow / Not now;
      - "Activity" card: the call log (time, feature, model, where, tokens, status), a row opened to show the request
        and response, and the retention setting.
      Glen: once, small, waving, in an empty state of the Models card ("No model connected yet. gmoney works fine
      without one."). Add the board to `canvas.json` (after `Categories.dc.html`) and to the README table.

## Core (`packages/core`)

- [x] Migration 14 in `migrations.ts`:
      ```sql
      CREATE TABLE ai_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, adapter TEXT NOT NULL, -- openai | anthropic
        base_url TEXT NOT NULL, api_key_enc TEXT, location TEXT NOT NULL, -- network | cloud
        models TEXT, prices TEXT, limits TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE ai_features (feature TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0,
        provider_id TEXT REFERENCES ai_providers(id) ON DELETE SET NULL, model TEXT, options TEXT,
        consent_provider_id TEXT, consent_manifest_version INTEGER, consented_at TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE ai_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE ai_calls (id TEXT PRIMARY KEY, feature TEXT NOT NULL, provider_id TEXT, model TEXT,
        location TEXT, client TEXT, started_at TEXT NOT NULL, duration_ms INTEGER, tokens_in INTEGER,
        tokens_out INTEGER, cost_estimate REAL, status TEXT NOT NULL, error TEXT, data_classes TEXT,
        request_body TEXT, response_body TEXT, body_expires_at TEXT);
      CREATE INDEX idx_ai_calls_started ON ai_calls(started_at);
      ```
      (`ai_eval_runs` and `ai_eval_results` come with Phase B's migration.) `models`, `prices`, `limits`, `options`,
      `data_classes` are JSON.
- [x] `ledger.ts`: `ai_providers` and `ai_features` join `updateRow`'s versioned tables. Commands in `types.ts` /
      `commands.ts`, all through `insertRow`/`updateRow`/`deleteRow` so they undo: `saveAiProvider` (create or update;
      receives an already-encrypted key or `keep`/`clear`), `deleteAiProvider` (features using it are switched off in
      the same action), `setAiFeature` (enabled, provider, model, options, consent fields), `setAiSetting`.
      Turning a feature on for a cloud provider is refused unless the consent fields match that provider and the
      feature's current manifest version (code `consent_required`).
- [x] `ai_calls` is a log, not user data: written with plain inserts outside the event log and undo; a
      `pruneAiCalls(now)` clears bodies past `body_expires_at` (run at start and daily with the sync timer).
- [x] Events must never carry a key: strip `api_key_enc` from event data for `ai_providers` (store `"set"` or
      `null` instead), and check undo still restores the key (undo re-reads the row's `before`, so keep the
      encrypted value in `undo.before` only if undo needs it; otherwise make key changes not undoable and say why).
- [x] `households.ts`: `clone` without connections also runs `UPDATE ai_providers SET api_key_enc = NULL`; every
      clone and `openBundle` runs `UPDATE ai_features SET enabled = 0` (as daily sync starts off).

## Debug bundle (`packages/fileimport/src/bundle.ts`)

- [x] Rules for every new column: `ai_providers` (`api_key_enc` "null", `base_url` "text", `name` "text", JSON
      columns "keep" for prices/limits and "json" for models), `ai_features` (all "keep" except stamps and
      `options` "json"), `ai_settings` (keep), `ai_calls` (`request_body`/`response_body` "null", `error` "text",
      stamps, the rest keep). JSON key `api_key_enc` is dropped wherever it appears in `events.data`. Test: a bundle
      of a ledger with a provider holding a key contains neither the key nor its ciphertext.

## AI package (new `packages/ai`, workspace package `@gmoney/ai`)

- [x] `data-classes.ts`: the classes from the spec's table, each `{ id, label, example }`; `NEVER_SENT` words.
- [x] `features.ts`: the registry. `FeatureDef { id, name, purpose, dataClasses, manifestVersion, trigger: "ask" |
      "auto", available: boolean }`. Register `ask` (name "Ask Glen", available false until Phase B).
- [x] `location.ts`: `classify(baseUrl, lookup?)` → `network | cloud`. Network only when every address the host
      resolves to is loopback, RFC 1918, 100.64.0.0/10 (Tailscale), link-local, `::1`, `fc00::/7` or `fe80::/10`;
      `localhost` and single-label names count only through what they resolve to. Unresolvable → cloud. Tests with an
      injected lookup.
- [x] `adapters/openai.ts` and `adapters/anthropic.ts` over an injectable `fetch`: `chat({ model, system, messages,
      tools?, jsonSchema?, maxTokens, signal })` → `{ text, toolCalls, usage: { input, output } }`, and
      `listModels()`. OpenAI-compatible: `POST {base}/chat/completions` (base ends in `/v1`), `response_format`
      json_schema when given, `tools`; `GET {base}/models`. Anthropic: `POST {base}/v1/messages` with
      `x-api-key`, `anthropic-version: 2023-06-01`; `GET {base}/v1/models`. Errors become `AiError` with a plain
      message (unreachable, 401 bad key, 404 unknown model, timeout). Tests against canned responses, no network.
- [x] `scrub.ts`: mask runs of 6+ digits (allowing spaces and dashes inside) in any outgoing string, the same rule
      as the MCP server's (switch to its helper when PR 32 merges).
- [x] `runner.ts`: `AiRunner(ledger, secrets, { fetch, now })` with `call(featureId, request)`: refuses unless the
      feature is available and enabled, its provider exists, the provider's location is re-checked now and, if
      cloud, consent matches; enforces the provider's limits (calls per day, tokens per month, counted from
      `ai_calls`); scrubs; calls the adapter; writes the `ai_calls` row (bodies with `body_expires_at` from the
      `log_retention_days` setting, default 30, 0 = never keep) for success and failure alike. Also
      `testConnection(providerId)` (a fixed "reply with OK" prompt, logged as feature `test`) and
      `preview(featureId)` (the request it would send, built but not sent).
- [x] `hardware.ts`: memory gmoney can use (`/sys/fs/cgroup/memory.max` when set, else `os.totalmem()`), cores
      (`os.availableParallelism()`), and for an Ollama provider, GPU in use when `GET /api/ps` shows a loaded model
      with `size_vram > 0`. `recommendClass(info)`: under 6 GB → cloud; 6–14 GB → small; 14–30 GB or a GPU → medium;
      30 GB+ with a GPU → large.
- [x] `models.json`: suggested Ollama models per class, data not code, provisional until Phase B's benchmarks:
      small `granite4.2:3b`, medium `qwen3.5:9b`, large `qwen3.6:27b`. `ollama.ts`: detect `http://ollama:11434`
      and `http://localhost:11434` (`GET /api/version`), `pull(model)` streaming `POST /api/pull` progress.

## Server (`apps/server`)

- [x] Routes under `/api/ai` in a new `ai.ts`, mounted per household like the ledger API:
      `GET /ai` (providers without keys, `hasKey`, location; features with their definitions and data-class labels;
      settings), `POST /ai/providers` and `PATCH /ai/providers/:id` (key encrypted here with `Secrets`; location
      classified here), `DELETE /ai/providers/:id`, `POST /ai/providers/:id/test`, `GET /ai/providers/:id/models`,
      `POST /ai/features/:id` (enable, provider, model, consent), `GET /ai/features/:id/preview`,
      `GET /ai/calls?before=&limit=` and `GET /ai/calls/:id`, `PATCH /ai/settings`, `GET /ai/hardware`,
      `GET /ai/ollama` (detected?), `POST /ai/ollama/pull` (SSE progress). Writes accept `x-gmoney-action` like the
      rest.

## Web (`apps/web`)

- [x] Settings → AI (`AISettings.tsx`, a section on the Settings screen, as on the board): Models, This computer,
      Features, Activity. The consent dialog opens when a cloud provider is picked for a feature or its manifest
      version grew. The API key field never shows a stored key (only "Key saved · Replace · Remove"). Glen only in
      the Models empty state. `api.ts` gets the calls.

## Deploy and docs

- [x] `docker-compose.yml` and `deploy/portainer-stack.yml`: an `ollama` service (`ollama/ollama`, look up the
      current tag) under `profiles: ["ai"]`, no `ports`, a named `ollama-models` volume, a memory limit, commented to
      say it's optional. README section "Run a model at home": the profile, the Mac route (the native Ollama app,
      then add `http://host.docker.internal:11434/v1`), what each class is good for (command blocks hold commands
      only).
- [x] CLI: `gmoney ai` prints providers (no keys), features and the last 20 calls.
- [x] `docs/DESIGN.md` "AI features": what Phase A built. CLAUDE.md: one line under Decisions with where things live.

## Checks

- [x] `pnpm typecheck`; tests for core commands and consent refusal, location, adapters, runner (refusals, limits,
      logging, retention, scrubbing), bundle rules, households clone. Leave the full suite and scorecard to CI.

## Notes from the build (Phase A)

- Keys and undo: a provider's encrypted key is written with a direct statement after `insertRow`/`updateRow` (which never
  see it), so it stays out of events. Key changes can't be undone; undoing a provider's deletion restores it without its key.
- `/api/commands` and `/api/commands/batch` refuse the four AI command types: only `/api/ai` encrypts keys and sets the
  location, so the browser can never claim a cloud address is local. Undo still works through `undoAction`.
- `setAiFeature` takes the feature's current `manifestVersion` (core doesn't know the registry) and `consent: true` to record
  permission; the server fills the version in.
- `AiRunner.preview` returns no request while no feature builds one ("Nothing is sent yet"); features register a builder
  in the runner's `previews` option in later phases. The runner's tests switch `ask.available` on temporarily.
- The scrubber keeps dates written with dashes (they are also runs of digits). Switch to the MCP server's helper when it merges.
- The hardware check reports a GPU only once Ollama has a model loaded (`/api/ps`); until then it says "unknown".
- Ollama image pinned to `ollama/ollama:0.40.23` (latest stable on Docker Hub, Dec 2026).
- Glen appears in the Models empty state only when the Settings screen has no other Glen (the connect card shows one before
  the first bank, and a failed connection shows a puzzled one).
- Pruning of call bodies runs when a household's API starts and with each daily sync check.

# Tasks, Phase B: Ask Glen, evals and benchmarks

Spec sections: "Ask Glen, and how it shares the MCP server", "Evals", "Ready-made benchmarks", "Which features suit
this model". Builds on Phase A and the MCP server (`packages/mcp/src/tools.ts`). Login (separate work) will put every
`/api` route behind a session; nothing here depends on it.

## Mockup first

- [x] `docs/mockups/AskGlen.dc.html`: the Ask Glen panel over Today (a right-hand panel; the greeting Glen behind it
      hidden). States: welcome (Glen with his books, three example questions, "Glen is using <model> on your
      network"); an answer with a small table, cited transactions as links, and a "What Glen looked at" disclosure
      listing the tools that ran and the data classes sent; thinking; no model connected (Glen puzzled, "Connect a
      model in Settings → AI"); a Not recommended model warning line. Top bar entry: the words "Ask Glen" (no picture)
      (a keyboard shortcut only if one is free: check `TopBar.tsx` and the app's key handlers). Add the "Suits this model" rating
      (Good / Okay / Not recommended, and its source) to `AISettings.dc.html`'s feature row. Update `canvas.json` (keep
      any `SignIn.dc.html` entry from main) and the README table.
      Built as one board with five panel states. The G key is free everywhere (Transactions uses / n j k a c s x d e).
      The mockup's Today backdrop is schematic, and the AI settings board got the rating row and a How it's doing card.

## MCP tools (`packages/mcp`)

- [x] `ToolContext` gains `caller: { kind: "mcp"; client?: string } | { kind: "feature"; feature: string }`;
      `callTool` checks it in one place: features never get `list_households`; MCP calls are logged to `ai_calls`
      (feature `mcp`, client, tool, data classes) through a logger passed in the context (no core write access).
- [x] Each tool's `shares` becomes `dataClasses: string[]` (ids from `@gmoney/ai`'s data classes; move the catalog to a
      tiny shared place if a dependency cycle appears) plus the existing sentence.
- [x] Totals tools: `spending_summary` (sum of outflows/inflows grouped by category, payee, account or month over a
      date range, with the same filters as `list_transactions`, splits counted by split category, transfers excluded
      unless asked) and `net_change` (income, spending and net for a range). Exact integer cents. Add both to
      `readonly.test.ts`.

## Ask Glen (`packages/ai`)

- [x] `ask.ts`: the tool loop. System prompt in Glen's voice (brief, warm, plain; answers only from tool results;
      says when it doesn't know; never gives investment advice; cites transaction ids it used). Up to 8 tool calls per
      question, each through `callTool` with caller `feature: ask`; every model round trip goes through `AiRunner`
      (one `ai_calls` row each). Returns `{ text, citations: txId[], tools: {name, dataClasses}[], model, location }`.
      Markdown limited to paragraphs, lists, bold and tables; links and images stripped before returning.
- [x] `ask` feature: `available: true`, data classes = the union of its tools'. Preview shows the system prompt, the
      tool list and an example question.
      Note: the manifest version went to 2, since Ask's tools can also return memos.
- [x] Server: `POST /api/ai/ask` (question, optional prior turns; SSE for tool steps then the answer). 409 with a
      plain reason when the feature is off or consent is missing.
- [x] Web: `AskGlen.tsx` panel as on the board, opened from the top bar; answers render the allowed markdown; cited ids
      open the transaction details panel; the conversation lives in the tab only (not stored).

## Evals and benchmarks (`packages/eval`)

- [x] Migration 15: `ai_eval_runs`, `ai_eval_results` as in the spec, bundle rules (your-history outputs dropped).
- [x] Synthetic household: a deterministic builder (fixed seed) with accounts, a category tree, a year of
      transactions, planted subscriptions and odd charges for Phase C, and ~40 questions whose answers are computed
      by SQL (totals by category and month, largest charge, count at a payee, balance on a date). Graded exactly:
      numbers within a cent, named items by id or name.
- [x] Runner: `runSuite(feature, provider, model, source)` stores a run and its results; metrics: accuracy, confident
      wrong, invalid output, p50/p95 latency, tokens, cost per hundred. `gmoney ai eval --feature ask --provider <name>
      [--model m]` and `POST /api/ai/evals` (built-in source only from the app for now).
      Note: the "your history" source and the without-AI comparison are not built (Ask has no non-AI twin); `runSuite` refuses
      other sources with a plain message. `POST /api/ai/evals` streams progress as SSE. Evals and benchmarks live in
      `packages/eval/src/ai` (subpath `@gmoney/eval/ai`).
- [x] `gmoney ai benchmark --providers a,b,c --class small|medium|large|fast-cloud|frontier-cloud` writes
      `packages/eval/ai-benchmarks.json` and `docs/ai-benchmarks.md`; the app ships the JSON (empty list until a maintainer runs it).
- [x] Ratings: `rateModel(feature, provider, model)` from own runs, then exact-model benchmarks, then class (from the
      model's reported size). Thresholds per feature in one table (Ask: Good ≥ 85% accuracy, Okay ≥ 65%). Shown on
      the feature row and the connect result; turning on a Not recommended pair asks once.
- [x] Settings → AI → How it's doing: runs per feature and model next to the benchmark classes; "Run the built-in
      test" button.

## Docs and checks

- [x] DESIGN.md, CLAUDE.md line, README "Ask Glen". Typecheck and targeted tests (mcp, ai, eval, server, web).

# Tasks, Phase B2: models set up once per server, shared by anyone

Spec: "Models are set up once per server" (the owner's calls, Dec 2026: anyone signed in can add a model and share it
with everyone on the server; choosing particular people or households comes later).

## Rules

- A provider lives in `users.db` and belongs to the user who added it (`owner_user_id`). It is **usable in household H**
  when it is shared, or its owner is a member of H. This is checked at call time and when a feature is switched on;
  nothing is switched off eagerly, so the UI says "No longer shared" on a feature whose provider stopped being usable.
- Only its owner edits it, shares or unshares it, or sees its usage; the server's owner (role owner in any household
  in slice 1, i.e. `Users.owner()`) may also remove a shared one. Nobody ever gets the key back.
- Consent stays per household in `ai_features`. A provider gains `consent_epoch`, bumped whenever its address or
  location changes; `ai_features.consent_provider_epoch` must equal it, else consent is needed again (replaces Phase A's
  eager clearing, which can't reach other households).
- Limits count across every household: `ai_provider_usage` in `users.db`.
- Provider changes are not undoable (users.db has no event log); say so in the UI copy where it matters.

## Tasks

- [x] `users-migrations.ts`: next migration adds
      `ai_providers (id TEXT PRIMARY KEY, owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, name, adapter,
      base_url, api_key_enc, location, models, prices, limits, shared INTEGER NOT NULL DEFAULT 0, consent_epoch INTEGER
      NOT NULL DEFAULT 1, created_at, updated_at, version)` and `ai_provider_usage (provider_id, household_id, day,
      calls, tokens_in, tokens_out, PRIMARY KEY (provider_id, household_id, day))`. A provider whose owner was deleted
      stays usable only if shared; the server's owner can remove it.
- [x] Household migration 16 (`foreignKeysOff`): rebuild `ai_features` without the foreign key to `ai_providers` and
      add `consent_provider_epoch INTEGER`. The household `ai_providers` table stays (empty after the move) so old
      bundles still open; its bundle rules stay.
- [x] One-time move at server start (and in the CLI's open), after both databases are migrated: for each household,
      copy its `ai_providers` rows into `users.db` (owner = the server's owner, `shared = 0`; identical adapter +
      base_url + decrypted key collapse into one row, keeping the first id and repointing `ai_features.provider_id`),
      then delete the household rows. Idempotent; a test with two households holding the same provider.
- [x] `packages/core`: a `ProviderStore` over `users.db` (list for a user and household: mine + shared + usable,
      get, create, update, delete, setShared, recordUsage, usage per household for the owner). The AI commands for
      providers leave the household ledger; `setAiFeature` takes the epoch for consent.
- [x] `AiRunner`: reads providers through `ProviderStore`, refuses a provider not usable in this household (code
      `provider_unavailable`), checks the consent epoch, enforces limits from `ai_provider_usage`, records usage.
- [x] `/api/ai`: provider routes act for the signed-in user (owner-only edits, `PATCH .../share`), `GET
      /ai/providers/:id/usage` (owner: calls and tokens per household by day, household names only), the server's
      owner can `DELETE` a shared provider. `GET /ai` lists "yours" and "shared with you" (with the sharer's name).
- [x] Settings → AI: Models card split into "Your models" and "Shared with you"; a "Share with everyone on this
      server" switch on yours (explaining that others can use it, never see its key, and that a cloud key's cost is
      yours); "Shared by <name>" on others; usage per household for your shared ones; a feature row whose provider is
      no longer usable says so. Update `AISettings.dc.html` to match.
- [x] CLI `gmoney ai`: providers from `users.db` with owner and shared flag (never keys).
- [x] DESIGN.md, CLAUDE.md line; tests for usability rules, consent epoch, cross-household limits, the move, and that
      no route returns a key. Typecheck and targeted tests (local Node 22 can't run the argon2-based auth tests).

Notes from the build:

- `setAiFeature` takes `providerLocation` and `providerEpoch` from the route (the ledger can't see users.db); the old
  `saveAiProvider` and `deleteAiProvider` commands are gone but stay in the server's refused list.
- A private provider is usable by any feature of a household its owner belongs to (the spec's rule), but is only offered
  in the picker to its owner; others see its name on a feature row that uses it.
- Test connection and the model list are owner-only (they spend the owner's key); anyone it is usable for can run the
  built-in eval and use the feature. The runner also records usage for tests and failed calls.
- Local Node 22 can't load the argon2-based auth tests (auth, auth-routes, membership, migration-gate, passwords), so the
  household-app wiring of the AI options was checked by typecheck only; the AI route tests pass the user as `c.env.userId`.
