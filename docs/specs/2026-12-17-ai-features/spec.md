# AI features: connect a model, switch features on one by one, see what each shares, measure how well it does

Design and phased plan, not yet a buildable spec. Phase A gets its own `tasks.md` once the choices at the end are
settled. Related: the read-only MCP server (BACKLOG.md, built in parallel), whose tools are the one data path for
anything an AI reads from the ledger.

## Goal

gmoney works fully without AI. A user who wants help connects a model of their choice (one running at home, or a
cloud service with their own key), switches on only the features they want, sees exactly which data each feature
sends before it sends anything, can read a log of every call afterwards, and can measure how well their model does at
each task before trusting it. AI suggests; the user decides. Nothing an AI produces is applied without review, and AI
never moves money, places trades or changes a bank connection.

## Principles

1. **Off by default, per feature.** No provider, no calls. Connecting a provider switches nothing on.
2. **Disclosure before the first call.** Every feature declares the data it sends (a manifest, below). Turning a
   feature on shows that list and an exact preview of a real request built from the user's own data.
3. **Location decides consent.** A provider whose address is this machine or the home network (loopback or private
   address, checked when the provider is saved and on every call) is "on your network". Anything else is "cloud":
   each feature needs its own consent for that provider, and the consent is tied to the feature's manifest version,
   so a feature that starts sending more asks again. The user can't mark a cloud address as local.
4. **Never sent, by any feature:** account numbers or masks, SimpleFIN access URLs, API keys, secret keys, the user's
   name, household ids, file contents beyond the rows a feature declares. A shared scrubber removes long digit runs
   (card and account numbers) from bank text before it leaves, whatever the feature.
5. **One data path.** Everything an AI reads from the ledger goes through the MCP server's tools (the user's
   direction, Dec 2026). External assistants reach them over MCP; gmoney's own features call the same tool handlers
   in process, through the same permission check. A feature that needs less than a tool returns asks for less (tool
   options that drop fields), never a side query.
6. **Untrusted text stays data.** Bank descriptions, memos and item titles can carry prompt injection. Every model
   output is parsed against a schema and checked (a category id must exist and be visible; a filter must be valid);
   tools are read-only; the chat renders no remote images or links, so a reply can't leak data through a URL. The
   worst case is a wrong suggestion waiting for review.
7. **Measured, not assumed.** Every feature ships with an eval suite, and the app shows how the linked model does
   against gmoney without AI on the same questions.

## Connecting a model

Two wire protocols cover almost everything, written as small adapters over `fetch` (no AI SDK dependency, in keeping
with the bundled, few-dependencies container):

| Adapter | Covers |
| --- | --- |
| OpenAI-compatible chat completions (JSON-schema output, tool calls) | Ollama, LM Studio, llama.cpp server, vLLM, OpenAI, OpenRouter, Groq, Mistral, Google's compatibility endpoint |
| Anthropic Messages | Claude models |

A provider is a name, adapter, base URL, optional API key (encrypted with `GMONEY_SECRET_KEY`, like SimpleFIN access
URLs), the models it offers (listed from the endpoint when it can, typed otherwise), optional prices per million tokens
(for the cost estimate) and limits (calls per day, tokens per month) that stop a feature before a surprise bill.
"Test connection" sends a fixed request with no user data. Docs recommend a local model (Ollama) as the privacy-first
setup; cloud is supported, never pushed.

Each feature picks its own provider and model, so a cheap local model can guess categories while a larger one answers
questions. Embeddings are not needed for anything below; add them only when a feature does.

### Models are set up once per server

The owner's call (Dec 2026): a model is configured once and shared, so other people on the same server never re-enter
an address or a key. Providers live at the install level, in the users database beside the households (login's
`users.db`, which every edition has), not in each household:

- **Who sets them up:** anyone signed in (the owner's call, Dec 2026, widened from owner-only). A provider belongs to
  the person who added it, and starts private to them. Its owner can share it with everyone on the server (choosing
  particular people or households comes later, low priority) and stop sharing at any time (features using it in other households switch off and say why).
  Others see its name, model list, where it runs and who shared it; nobody, the server's owner included, sees its key
  after it's saved. The server's owner can remove any shared provider (a key someone left behind, a cost problem).
  Whoever shares a cloud key pays for its use, so they set its limits, and see usage per household but never the
  requests themselves.
- **What stays per household:** which features are on, the provider and model each feature uses, cloud consent
  (each household agrees for itself, since the data is its own) and the call log. A household can only pick a provider
  offered to it.
- **Limits and cost** are counted per provider across every household (one key, one bill), and the activity view
  shows each household only its own calls; the owner also sees totals per household.
- **Moving over:** on first start after this change, providers already in household databases move to the install
  level (one copy per identical address, adapter and key, offered to the households that had it) and the household
  tables keep only references. Clones and debug bundles carry the reference, never the key.
- Without login (single-user installs, the future desktop and phone editions) the same table simply has one household.

## Feature registry and data manifests

Each feature is a module in `packages/ai` registering: id, name, one-line purpose, the data classes it sends, the MCP
tools it may call, its output schema, its eval suite, and whether it runs on its own (after a sync) or only when the
user asks.

Data classes (shown to the user in these words):

| Class | Examples |
| --- | --- |
| Category names | the user's category tree, names only |
| Bank descriptions | "SQ *BLUE BOTTLE 0412", digit runs scrubbed |
| Payee names | "Blue Bottle Coffee" |
| Amounts | -4.75 (optionally rounded by the feature's option) |
| Dates | 2026-12-03 |
| Memos | the user's notes on a transaction |
| Account names and types | "Everyday checking", checking (never numbers) |
| Balances | an account's balance on a date |
| Order items | "USB-C cable, 2-pack" (retail orders module) |
| File samples | a CSV's header and first five rows, scrubbed |

The settings screen builds every disclosure from the manifest, so the words can't drift from the code: a test fails
if a feature's request contains a field outside its declared classes.

## Every call is logged

`ai_calls` (household database): feature, provider, model, location (network or cloud), time, duration, tokens in and
out, estimated cost, status, the data classes sent, and the request and response bodies. Bodies are kept 30 days by
default (setting: 0 to 365 days, or never kept); the summary row is kept. Settings → AI → Activity lists them, and any
transaction that received an AI suggestion links to the call behind it. Tool calls from outside assistants over MCP
are logged in the same table (feature `mcp`, the client's name, the tool and the data classes it returned). Call rows
are a log, not user data: written directly, outside the event log and undo, and pruned by age. Debug bundle rules:
bodies dropped, `ai_providers.api_key_enc` dropped like SimpleFIN access URLs, `base_url` scrubbed, the rest scrubbed
like other text.

## The features, in the order they'd be built

| Feature | Sends | Output, and where it lands |
| --- | --- | --- |
| Category suggestions for rows no rule or history covers | bank description, payee, amount, date, category names | a guess with confidence, after rules and history in `categorize` (source `model`), waiting in To review like any guess; never replaces the user's category or a rule/history guess |
| Payee names from bank descriptions | bank descriptions | a readable payee name suggestion, applied like a rename the user accepts |
| Order item categories (after retail orders) | order items, category names | the per-item category behind a suggested split, remembered per product as today |
| CSV column mapping for an unknown file | file samples | a proposed import profile shown in the existing preview, never imported without the user |
| Ask (natural language) | whatever the MCP tools it calls return, listed per answer | a read-only answer that cites transactions (each opens its details panel); numbers come from tools that add up, never the model's own arithmetic |
| Rule suggestions | payee names, category names, counts | proposed rules in a reviewable list |
| Later: proposals and summaries | per feature | changes proposed as one batch the user reviews and applies as one undoable action; monthly summaries; budget features once the budget engine exists |

Suggestions record their origin in the event log (feature, provider, model, call id), so a transaction's history says
"Guessed by llama3.1 (on your network)" and `history.ts` maps the new event data.

## Watching for you: subscriptions, odd charges, watch tiles, reports

Ideas from the owner (Dec 2026). They share one rule: **gmoney finds and computes; the model explains, names and
turns words into definitions.** The finding is deterministic code that works with AI off, so these are useful to
everyone, and better with a model.

| Feature | Without AI | With AI (sends) |
| --- | --- | --- |
| Leaky subscriptions | recurring charges found from the ledger (same merchant, steady cadence, similar amount): a Subscriptions list with cadence, last and next charge, yearly cost; flags for a price rise, two subscriptions to the same thing, a trial that turned paid, a new recurring charge, one that stopped | names the service behind a cryptic description, groups aliases, writes why each flag matters (payee names, bank descriptions, amounts, dates of the recurring charges only) |
| Odd charges | signals: a charge well above the merchant's usual, the same amount twice from one merchant within days, a tiny charge at a new merchant (card testing), a new merchant at an unusual size, a refund that never came | ranks the flagged few and says in a sentence why each looks odd (the flagged rows and the merchant's summary: count, typical amount) |
| Watch tiles | a tile on Today for a saved, editable watch: a filter (the Transactions screen's), a period and a limit or a comparison with the usual ("Dining out this month: $212 of $300") | "I'd like to keep an eye on dining" becomes that definition, shown for the user to check before saving (the request, category, account and payee names; no transactions) |
| Glen noticed | a card on Today listing what the passes above found since last time, each with "Looks fine" (remembered, so it doesn't come back) or "Show me" | the same card, with the model's one-line explanations |
| Reports from a description | the reports module (ROADMAP, next phase) | "How much did we spend on the kids each month this year?" becomes a report definition (measures, grouping, filters, period, chart), previewed, editable and saved like any report (the request and names only) |
| Search in plain words | | the question becomes a Transactions filter shown as chips (names only) |

Definitions (filters, watches, reports) are the privacy win: the model never sees the transactions, only the request
and the names it needs to build the definition, and the numbers are always computed by gmoney. Each definition is
validated (categories, accounts and fields must exist) and shown before it's saved. "Glen noticed" shares Today with the
greeting Glen, so it adds no second Glen. Nothing here acts on its own: no alerts leave the app (push or email can come
later, opt-in), nothing is cancelled or disputed for the user.

Each has an eval suite: planted subscriptions and odd charges in the synthetic household (found or missed, false
alarms per hundred rows), and requests with their expected definitions (exact match after normalizing).

## Ask Glen, and how it shares the MCP server

Ask is presented as Glen, the mascot (the owner's call, Dec 2026): the bookkeeper you ask about your books. The usual
Glen rules hold: no drawing of him in the app chrome (the top bar entry is the words "Ask Glen", no picture), never more
than one Glen on a screen (while the panel shows him, a Glen already on the screen behind it is hidden), and he appears
in the panel's welcome and empty states and its gentle problems ("I couldn't reach your model"), not beside every
answer. His voice is brief, warm and plain, never sporty. Glen is a face, not a model: under every answer the panel
says which model answered and where it runs ("Glen is using llama3.1 on your network"), and with no model connected
Glen explains how to connect one instead of pretending to answer.


The Ask Glen panel (opened from the top bar's search box when search arrives: type a question, choose "Ask") is an MCP
client of gmoney's own tool layer, in process. The same tool list, the same permission check, the same per-tool data
classes; the only difference is who calls them. The panel shows, under each answer, which tools ran and which data
classes went to the model. Read-only while the MCP server is read-only; when write tools come, they produce proposals
for review, never direct changes.

The MCP server (`docs/specs/2026-12-17-mcp-server/`) keeps its tools transport-neutral in `packages/mcp/src/tools.ts`:
`TOOLS` (name, description, zod input schema, a plain-language `shares` string, handler) and `callTool(name, args, ctx)`;
`server.ts` only wraps them for MCP. Ask calls `callTool` directly. Phase A adds the caller to `ctx` (an external MCP
client or an in-app feature) and one permission check in `callTool`, and turns each tool's `shares` into a list of the data
classes above so one vocabulary describes every disclosure. Phase B adds the totals tools Ask needs (spending by
category, payee or account over a period; income; net change), since answers must come from tools that add up, not
from the model summing a page of rows. Today's tools: households, accounts, categories, payees, transactions (the
Transactions screen's filters), one transaction with its records and history, an account's balance over time, the
bank's reported balance. In-app features see only the current household: `list_households` is
left out of their tool list, so household ids and other households' names never reach a model. None return credentials, last four digits or bank ids, and long digit runs are masked.
Settings → AI also lists "Connected assistants"
(external MCP clients) with the same on/off and data list, with the plain note that what an outside assistant does
with the data is up to that assistant.

## Evals: how well does my model do?

`packages/eval` gains AI suites beside the matching scorecard. Each case is an input, the expected answer and how to
grade it. Grading is exact wherever possible (the right category id, the right number, the right filter); no model
grades another by default.

Two sources of cases:

- **Built-in** (shipped, made-up data): merchants with known categories mapped onto the starter category schemes,
  bank-description noise from the corpus, CSV samples from `test/fixtures`, and a synthetic household with questions
  whose answers are computed by SQL. Safe to send to any provider.
- **Your history** (opt-in, never leaves except to the model being tested): a held-out sample of the user's approved
  rows. The model gets exactly what the feature would send, without the answer, and is graded against what the user
  chose. Running it against a cloud provider needs that feature's consent for that provider, since it sends the same
  data the feature would.

The results page (Settings → AI → How it's doing) shows, per feature and model: accuracy, how often it was confidently
wrong (the costly kind), invalid output, speed (median and slow end), tokens and estimated cost per hundred rows, and
the same numbers for gmoney without AI, so the lift is visible. For suggestion features it proposes a confidence
threshold below which suggestions are hidden. Runs are kept (`ai_eval_runs`, `ai_eval_results`) so models can be
compared over time. CLI: `gmoney ai eval --feature categorize --provider <name> [--source builtin|history]`.

Live quality is tracked too, without sending anything: of the AI suggestions the user reviewed, how many they kept.

### Ready-made benchmarks

So a user can compare before connecting anything, the project publishes results of the built-in suites (made-up data
only) for a few classes of model, each run on a representative model chosen when the benchmark is run:

| Class | Typical hardware |
| --- | --- |
| Small local (about 3 to 4 billion parameters) | 8 GB of memory, no GPU |
| Medium local (about 7 to 14 billion) | 16 to 32 GB, or a GPU with 8 GB or more |
| Large local (30 billion and up) | a GPU with 24 GB or more, or a Mac with 64 GB |
| Fast cloud | the cheap, quick tier of a cloud provider |
| Frontier cloud | the strongest tier of a cloud provider |

`gmoney ai benchmark` runs every built-in suite against a list of providers and writes
`packages/eval/ai-benchmarks.json` (model, class, date, gmoney version, every metric) and a readable `docs/ai-benchmarks.md`.
The app ships the JSON, so Settings → AI shows the table beside the user's own runs ("your model" next to the classes)
and the connect screen says what each class is good enough for. Results are refreshed when a suite or prompt changes
in a way that moves scores (run by a maintainer with their own keys, not in CI, which would spend cloud credits and
Actions minutes), and every row says when it was run. Specific model names appear only in these dated results, never
as a hard-coded recommendation, since models change every few months.

### Which features suit this model

So nobody has a bad first experience (Dec 2026), every place a model is picked for a feature shows how
well it suits that feature: **Good**, **Okay** (works, with more misses) or **Not recommended**, with one line on
why ("small models often miss tool calls, so Ask Glen answers may be incomplete"). The rating comes from, in order:
the user's own eval run of that model on that feature, then the ready-made benchmark for that exact model, then the
benchmark for its class (from its size, when the endpoint reports one), and says which it used. A model with no
rating at all says so and offers a quick built-in eval (made-up data, so safe on any provider) before switching on.
Switching on a Not recommended pair asks once ("Turn it on anyway?"); it is advice, never a block. When a feature
has been on for a while, the share of its suggestions the user kept can lower the rating and suggest a bigger model.
The connect screen sums it up per model: "Good for: watch tiles, search. Okay for: Ask Glen. Not recommended: …".

## Running a small model at home

For users whose hardware allows it, a local model should be a few clicks, not a project:

- **A hardware check** in Settings → AI: memory and CPU cores available to the container (cgroup limits, not the
  host's totals), and, once an Ollama is reachable, whether it found a GPU (Ollama reports this). It recommends a class
  from the table above, or says plainly that this machine is better served by a cloud model or a bigger computer.
- **An optional Ollama service** in the example Compose file and Portainer stack, behind a Compose profile so nothing
  changes for users who don't want it: no published port (only gmoney reaches it, on the stack's internal network), a
  named volume for models, memory limits. gmoney looks for it at `http://ollama:11434` and offers it as an
  "on your network" provider in one click.
- **Download a recommended model** from the settings screen through Ollama's pull API, with its size shown before the
  download starts and progress while it runs; nothing downloads without the click. Recommendations come from the
  ready-made benchmark results for the machine's class.
- **Macs:** containers on a Mac can't use its GPU, so the README recommends the native Ollama app there and connecting
  gmoney to it, with the same one-click detection on the usual local address.
- README section "Run a model at home": the Compose profile, the Mac route, and what to expect from each class.

## Data model sketch (Phase A migration)

```sql
CREATE TABLE ai_providers (id, name, adapter, base_url, api_key_enc, location, models JSON, prices JSON, limits JSON,
  created_at, updated_at, version);
CREATE TABLE ai_features (feature TEXT PRIMARY KEY, enabled, provider_id, model, options JSON,
  consent_manifest_version, consented_at, updated_at, version);
CREATE TABLE ai_calls (id, feature, provider_id, model, location, started_at, duration_ms, tokens_in, tokens_out,
  cost_estimate, status, data_classes JSON, request_body, response_body, body_expires_at);
CREATE TABLE ai_eval_runs (id, feature, provider_id, model, suite, source, started_at, finished_at, metrics JSON,
  gmoney_version);
CREATE TABLE ai_eval_results (run_id, case_id, passed, confident, latency_ms, tokens_in, tokens_out, output JSON);
```

Per household, like everything else, so a household's privacy choices are its own; clones and opened debug bundles
start with every feature off, and a clone without connections drops provider keys. Settings rows are written through
`insertRow`/`updateRow` so they can be undone. Export and backup cover them; bundle rules cover every column (eval outputs from the
your-history suite are dropped, built-in ones kept).

## Phases

| Phase | Builds | Ends with |
| --- | --- | --- |
| A. Foundation | `packages/ai` (adapters, registry, the call runner that checks enabled + consent + limits and logs every call, scrubber), migration, Settings → AI (providers, test connection, hardware check, feature list with "what this shares" and a request preview, activity log), the optional Ollama service and model download, mockup first | a connected model, local or cloud, and no feature sending anything yet |
| B. Ask Glen | Ask Glen over the MCP tools with cited answers; the eval harness with the question suite (exact numeric answers over the synthetic household); `gmoney ai benchmark` and the first ready-made results | the user can ask questions in plain words and see how their model compares with each class |
| C. Watching for you | subscriptions and odd charges (deterministic first, then the model's names and explanations), watch tiles from plain words, the Glen noticed card on Today, search in plain words; mockup first | Today shows what's worth a look |
| D. Suggestions | category suggestions with the your-history suite and results page, then payee names, order item categories, CSV mapping, rule suggestions, each with its suite | |
| E. Reports and proposals | reports from a description (once the reports module exists), reviewable batches of changes, summaries, budget-engine features | |

Ask first (the owner's choice, Dec 2026). Ask needs tool calling, which small models do poorly; the ready-made
benchmarks make that visible, and the connect screen says which classes are good enough for Ask.

Phase A waits for the MCP server's tool module to merge, so the call runner and the tools share one permission check.

## Choices for the owner

Recommended answers in bold; each can be changed in a word.

1. When to build: decided, Ask first (Phase B), after the foundation; ready-made benchmarks and an easy local
   model added (Dec 2026).
2. Providers: **OpenAI-compatible plus Anthropic, own small adapters**, or a library such as the AI SDK (more
   providers, more dependency).
3. Request bodies in the log: **kept 30 days**, kept forever, or never kept.
4. Settings scope: **per household**, or one provider list for the whole install with per-household feature switches.
5. Grading Ask answers: **exact answers only**, or also let a model grade open-ended answers.
