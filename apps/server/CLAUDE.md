# apps/server: the HTTP API

Hono routes over the core, sign-in (`src/auth/`), households, `/mcp`, the daily sync. Uses any package except corpus. Clients get data from GET
routes and change it only through commands. Tests: `pnpm test apps/server`.

What this module is and why: [DESIGN.md](DESIGN.md).

Ordinary routes: Sonnet, in small jobs, because `app.ts` doesn't check request bodies yet. **Anything in `src/auth/`, `mcp.ts`'s token check,
household access or API tokens needs Opus.** Changing a route's path, input or output is an interface change: the web app, the CLI and
people's scripts depend on it.

## Rules and traps

**Sign-in** (design: `apps/server/design/sign-in.md`)
- Every `/api` route needs a session, apart from the sign-in routes under `/api/auth` and a bare `/api/health`. A new route is behind it
  automatically; keep it that way.
- A Bearer header means the token alone decides: cookies are never read, CSRF is skipped, and it never reaches `/api/auth/*`. So a new
  `/api/auth` route is session-only automatically. Scopes are `read` < `suggest` < `write`; only hashes are stored.
- `GET /api/categories/changes?leaveOut=` reads the suggested category changes and writes nothing.
- `deleteAccount`, `applyFixes`, `applyCategoryChanges`, `applySuggestions` and `unlockTransaction` are refused to API tokens (`SESSION_ONLY_COMMANDS`); `/api/commands` refuses `proposeSuggestions`, and `addTransaction` with `approved`.
- `GET /api/suggestions?account=` lists what assistants suggested (every role, a read token too). What applying would come to is
  only `POST /api/suggestions/outcome` `{ leaveOut, leaveOutSteps, account? }`, which writes nothing: it is a dry run, too slow to
  sit in the list's way.
- A new server needs a claim code only if `GMONEY_CLAIM_CODE` is set or the first visit comes from a public address.
- Passwords (Argon2id through Node's `crypto`) have no strength rule, only advice under the field: it's the user's own data. Plain HTTP at a private or
  Tailscale address is fine for a password. At a public address the app first shows how to secure it.
- Recovery codes work like a reset code on the sign-in page. No email anywhere. gmoney never makes a self-signed certificate.
- Built with `@simplewebauthn/server` on our own tables, not Better Auth.

- **Reset links** (`POST /api/auth/people/:id/reset`): using one removes every way in, so a route under `signed` that
  waits on something (a hash, a passkey check, the body) and then gives a way in asks `ended(c)` first, and a sign-in
  checks its password or passkey still exists after verifying it.

**Requests**
- `POST /api/today/visit` is the one write outside the commands: it records the visit in `users.db`, only for a browser
  session (a token gets an empty answer), and every role may make it.
- `GET /api/accounts/:id/statement-check?date=&balance=` takes the balance as whole cents, digits only, in the ledger's sign:
  `Number("")` is 0, which would be a wrong answer. `notCounted=id,id` (at most 200) names the uncleared rows left out; missing, the
  ledger chooses. It only reads, so every role and a read token may call it.
- API commands record `user:<id>` as the actor, or `user:<id>/token:<tid>` for a token.
- One request is one undoable action, or several share the `x-gmoney-action` header.
- Each household has its own ledger API. A signed-in browser picks it with the `gmoney_household` cookie. Its `x-gmoney-household` header never chooses: when
  it names another household than the one picked (another tab switched), the ledger routes and `/migration` answer 409
  `household_switched` before anything is read or written; `/households`, `/auth` and `/health` never do. An API token
  with the `x-gmoney-household` header, or its default household (a cookie is ignored). A household the user isn't in
  answers 404, so its existence isn't revealed.
- **Roles** (`app.ts`): the household app passes `role` on the env, never a header. A write needs member; `OWNER_ONLY` paths
  need owner on every method; `PERSONAL_WRITES` are open to every role. A new owner-only route goes on the list (or, on the
  household app's own routes, uses `owned()`). `/mcp` caps a token's scope by role.
- A cookie naming a household the user isn't in is ignored (their own is served). Someone with no household gets
  `{ current: null }` from `/api/households` and 404 `no_household` elsewhere. An error message never names a household
  the reader isn't in: compare a new name only with the caller's own (`newFor` in `households.ts`).
- **People** (`auth/people.ts`, members routes in `households.ts`): who may do what is checked in core's `Users`, whose
  errors the household app turns into responses. A new person joins through the setup ticket (`purpose: "invite"`).
  Wrong names when adding someone, and taken names when
  joining, have their own rate limit (`nameMiss`). A household whose people are all gone doesn't sync (`isAbandoned`).
- A household whose migration needs a decision answers 503 `migration_blocked`; the others keep working.
- `/api/ai` is the only way to change AI settings. Its provider routes act for the signed-in user.

**Backups** routes are in `households.ts`, before the catch-all, because they cross households: making, settings, download
and delete are the server owner's, restore is the open household's owner's, and none answers a token. A download is written to
`auth_log` before the first byte. After a restore the household's cached API is dropped and its streams get a `restored`
event. The hourly tick (`index.ts`) backs up before it syncs, also with `AUTO_SYNC=0`.

**Downloads:** `GET /export/csv` (the transaction list's query; `account` picks accounts), `/export/json` and `/export/file`.
CSV and JSON are for every role and a read token; `/export/file` is on `OWNER_ONLY` and refuses tokens. Each is written to a
private folder beside the household's database, opened, unlinked and streamed. A gmoney file being copied counts as `busy()`,
which holds off a restore. `POST /households/bundle` takes a gmoney file or a debug bundle, told apart by the first bytes,
streamed to disk (500 MB, a bundle 200 MB).

**Daily sync** (`syncDue`): a source is skipped once it has brought data today, even with trouble at a bank, since
SimpleFIN allows 24 requests a day. A request that failed leaves `last_sync_at`, so it is tried again every hour.

**Reports:** `GET /api/reports/in-and-out` takes a report's settings as the page's address holds them (`dates`, `accounts`,
`by`, `category`, `payees`, `levels`, `chart`), plus the person's local `today` (else the server's day), `before=1` for the running total
and `detail=1` for payees, amounts per interval and, inside a category, the whole report's totals. The list
behind a number is `/api/transactions` with `counted` and `exact`. `GET /api/reports/what-changed` takes `dates`, `accounts`,
`against` and `today` the same way and answers core's `whatChanged`. `GET` and `PUT /api/reports/settings`
(`report-settings.ts`) keep the person's pinned tiles and last settings in `users.db`. The shape is checked both ways: a
stored tile that can't be read isn't shown but survives every save. Each report has its own visuals (`VISUALS`); `last` is
kept without a category and a tile without `payees`, `levels` or `chart`. `PUT` writes only the fields sent, and names the
household and person it read (`for`), so a tab left open on another household gets 409. A view-only member may save and
an API token may not. `POST /api/ai/ask` takes the person's local `today` too, so "this month" in Glen's answer and in the
report tile under it are the same month.

**Budget:** `GET /api/budget`, `/api/budget/categories/:id` and `/api/budget/cards/:accountId` take `today`, `from` and `to`.
`/api/budget/suggestion` takes `today` and `until`. The budget's daily run (`fillBudget`) goes hourly after `SYNC_HOUR`,
synced or not, and after a sync or an import.
Changes are commands.

**Payees:** `GET /api/payees`, `/api/payees/:id` and `/api/payees/lookalikes` (registered before `:id`). Changes are
commands (`renamePayee`, `setPayeesHidden`, `mergePayees`, `keepPayeesApart`); merging several is `/api/commands/batch`.

**Store orders:** `POST /api/retail/import` (and `/:token/commit`) takes order files, with its own 100 MB cap;
`GET /api/retail/orders` lists them, and `GET /api/retail/orders/:id/transactions?q=` the rows one could be matched to
by hand. Matching, attaching and dismissing are the core's (`matchOrder`, `attachOrder` and `dismissOrderMatch` go through
`/api/commands`).

**Category guesses** (`guess-job.ts`, `docs/specs/2026-12-23-model-category-guesses`): one job per household, in the
background. It starts a moment after imported rows (found in the event log, so a new way to import needs no call) and after
`poke`: the end of a sync, switching on, permission, and a change of model. A new way to sync calls `poke`. An edit or an
approval never starts one. An order import starts one too: after the rows, the same job asks about new order items
(`itemsForModel`), which make no suggestions of their own, so a full room for row guesses doesn't stop them. `DELETE /api/ai/features/categorize/job` stops it; `GET /api/ai` carries its progress (`due` while a start is scheduled).
Allowing a follower sends `consentProviderId` and `consentEpoch`, and gets 409 `consent_stale` if Ask Glen moved since.
`POST /api/ai/evals` takes `source`: `builtin`, or `history` for category guesses, which for a cloud provider not allowed
yet needs the same two fields as this run's yes (409 `consent_required`, `consent_stale`). `GET /api/ai/evals?feature=categorize`
also gives the rows a history test would have and the without-a-model figures; a run's `GET` lists its misses in words.
`POST /api/transactions/:id/ask-guess` (member) asks about one row, changes nothing and records only the call.

**`/mcp`** is off (404) until switched on. `mcpEnabled(users)` (`auth/assistants.ts`) is the only place that decides, on every request:
`GMONEY_MCP=0` wins, then the stored switch (`GET`/`PUT /api/auth/assistants`; `PUT` is the server owner's), and before anyone has
used it `GMONEY_MCP=1`. Off revokes no token. `GET` works out what an assistant reads from its tools' data classes. Every request passes through `mcpRoute` (`mcp.ts`), the one place that checks the token. The shared
`GMONEY_MCP_TOKEN` (24 or more characters) is a read-only fallback that acts as the owner.
