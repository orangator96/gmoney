# Personal API tokens (login slice 2a)

## Goal

Each user can make named API tokens in Settings → API tokens, for an AI assistant over MCP or a script calling the REST
API. A token acts as its user, only in that user's households (all of them or one), with `read` or `write` access, an
optional expiry, and can be revoked on its own. MCP stops relying on one shared server-wide secret, and the REST API
accepts the same tokens.

## Decisions

The login spec (`docs/specs/2026-12-17-login/spec.md`) still applies. Made here:

- **One token system for REST and MCP**, stored in `users.db` (`USERS_MIGRATIONS` version 2). It's an HTTP and identity
  concern, so no household schema changes and no `RULES` additions. `users.db` is never in a debug bundle.
- **Format**: `gm_` followed by 36 random base62 characters (about 214 bits, drawn from `randomBytes` with rejection
  sampling so there's no bias) and 6 base62 characters of the CRC32 (`zlib.crc32`) of those 36. That makes 45
  characters, matching `/\bgm_[0-9A-Za-z]{42}\b/`. The checksum lets secret scanners, and gmoney itself, reject a typo
  or a random string without a database lookup. Only the SHA-256 hex is stored (high entropy, so no slow hash, the same
  as sessions). Also stored: `prefix` = `gm_` plus the first 4 random characters, shown in the list so the user can
  recognise a token.
- **Scope**: `read`, `suggest` or `write`, labelled "Read only", "Read and suggest" and "Read and write", ordered
  `read` < `suggest` < `write` (`TOKEN_SCOPES`, checked in code, no SQL `CHECK`). `suggest` is for an assistant: it can
  use the MCP suggest tools (being built in parallel; they write proposals that wait in To review and need `suggest`),
  but REST treats it like `read` (no commands). `write` can do every write a REST command can make, and the suggest
  tools too. The MCP thread names the middle level "read+suggest" in its spec; the stored value is `suggest`. When roles are enforced (later slice), a request gets the lesser of the
  token's scope and the user's role.
- **Households**: `household_id` NULL means "all your households": the user's memberships at the time of each request,
  so households created later are included (the dialog says so). Otherwise it's one household, chosen at creation from
  the user's memberships. Every request checks the membership again, so a household the user has lost is never
  reachable. Removing a household revokes the tokens scoped to it.
- **REST writes with a `write` token are allowed.** Commands keep their version checks, the 409s, `x-gmoney-action` and
  undo. Household administration and the migration decision need a session (see the routes table).
- **A Bearer header means token-only.** When a request has `Authorization: Bearer …`, the `gmoney_session` and
  `gmoney_household` cookies are never read. A bad token is 401 and never falls back to the cookie. The CSRF check is
  skipped for these requests, because there's no ambient credential to abuse: a browser can't attach the header
  cross-site without a CORS preflight, and gmoney answers no CORS. Requests without a Bearer header keep the full CSRF
  rule. Every `/api/auth/*` request carrying a Bearer header is refused with 403 `session_required` before CSRF or
  session handling. That way a request with both a cookie and a header never reaches a session route with CSRF
  skipped, and a leaked token can't create or revoke tokens.
- **Event actor**: a token's writes record `user:<userId>/token:<tokenId>`. `isPersonActor` already accepts it (prefix
  `user:`), so no household migration is needed. A new `parseActor(actor)` in `users.ts` returns
  `{ userId?, tokenId? }`. History entries gain `via: string | null` (the token id). The web app turns that into
  "via <token name>" using `GET /api/auth/tokens`, which also lists revoked tokens, so old history keeps its names. MCP
  projections don't include `via`.
- **Expiry** is chosen at creation: 30, 90 (the default) or 365 days, or never. It can't be extended afterwards: make a
  new token instead. Expired and revoked rows are kept, not deleted, so history names still resolve.
- **Last used**: `last_used_at` is written at most every 5 minutes (the same as sessions). The first use is written at
  once and logged.
- **auth_log kinds**: `token_created` `{ tokenId, scope, householdId }`, `token_revoked` `{ tokenId }`,
  `token_first_used` `{ tokenId, via: "api" | "mcp" }`. Never the secret or its prefix.
- **Rate limit**: a failed Bearer attempt (bad format, bad checksum or unknown hash) counts against `bearerIp`: 20 per 15
  minutes per IP, shared by `/api` and `/mcp`, then 429 with `Retry-After`. A success doesn't clear the count. Expired
  and revoked tokens don't count, since they're real tokens and their errors say what's wrong. `createLimits()` moves
  to `index.ts` and is passed to both apps.
- **Shared `GMONEY_MCP_TOKEN`** stays as a fallback on `/mcp` only. It acts as the owner, read-only, in all of the
  owner's households. The first use after each start logs: "[mcp] a client used the shared GMONEY_MCP_TOKEN; make a
  personal token in Settings → API tokens and switch to it." It's never accepted on `/api`.
- **Creating a token** is refused over plain HTTP to a public address (403 `insecure`, the same `insecureRefused` as
  passwords), because the secret would travel in the clear. A token sent that way is accepted, but the README warns
  against it.
- **Limits**: names are 1 to 60 characters, unique among the user's active tokens, ignoring case (409 `name_taken`).
  A user can have at most 50 active tokens (400 `too_many_tokens`).

## Affected files

- `packages/core/src/users-migrations.ts`: version 2.
- `packages/core/src/users.ts`: token types, `TOKEN_SCOPES`, `makeToken`, `checkTokenFormat`, store methods,
  `parseActor`, new `AuthLogKind`s, revoking on `forgetHousehold`. `packages/core/src/index.ts`: exports.
- `packages/core/src/history.ts`: `via` on entries.
- `apps/server/src/auth/session.ts`: `requireAuth` (session or token), the `Auth` type, `userOf` returns it.
  `requireSession` stays for `/auth`.
- `apps/server/src/auth/bearer.ts` (new): parse the header, look up the token, record the failure and the first use.
- `apps/server/src/auth/origin.ts`: `checkOrigin` passes Bearer requests outside `/auth`.
- `apps/server/src/auth/ratelimit.ts`: `bearerIp`.
- `apps/server/src/auth/routes.ts`: the `/tokens` routes. `apps/server/src/households.ts`: the Bearer refusal on
  `/auth`, `requireAuth`, household picking for tokens, session-only routes, the scope check, `tokenId` in the env.
  `apps/server/src/app.ts`: `actorOf` adds `/token:<id>`, and `alive` works for tokens.
- `apps/server/src/mcp.ts`: `mcpRoute(households, users | undefined, limits)`, token resolution, the fallback, the hint.
  `apps/server/src/index.ts`: shared limits, the new MCP log line.
- `packages/mcp/src/tools.ts`: `ToolContext.scope`, `ToolDef.needs` (`"read"` by default), and `callTool` refuses a tool
  whose `needs` is above the token's scope (`read` < `suggest` < `write`). `packages/mcp/src/server.ts`: the annotations come from `needs`.
- `apps/web/src/auth.ts`: token calls. `apps/web/src/ApiTokensSettings.tsx` (new). `apps/web/src/App.tsx`: the section
  after Sign-in. `apps/web/src/TransactionDetail.tsx`, `api.ts`: "via <name>". `styles.css`.
- `docs/mockups/ApiTokens.dc.html` (new), `canvas.json`, `README.md`.
- Tests: `packages/core/test/users.test.ts`, `apps/server/test/tokens.test.ts` (new), `auth-routes.test.ts`,
  `mcp.test.ts`, `packages/mcp/test/readonly.test.ts`, `packages/core/test/detail.test.ts`.
- Docs: `README.md`, `docs/DESIGN.md`, `CLAUDE.md`.

## Schema and API changes

`USERS_MIGRATIONS` version 2:

```sql
CREATE TABLE api_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, scope TEXT NOT NULL,
  household_id TEXT, created_at TEXT NOT NULL, expires_at TEXT, last_used_at TEXT, revoked_at TEXT,
  version INTEGER NOT NULL DEFAULT 1);
CREATE INDEX idx_api_tokens_user ON api_tokens(user_id);
```

Core (`Users`):
- `createToken(userId, { name, scope, householdId, expiresInDays }, now)` returns `{ token, info }`. It checks the
  limits and logs `token_created`, all in one transaction.
- `tokens(userId)` returns `TokenInfo[]`, active ones first: `{ id, name, prefix, scope, householdId, createdAt,
  expiresAt, lastUsedAt, revokedAt, version }`.
- `lookupToken(secret, now)` returns `{ ok: true, token }`, `{ ok: false, reason: "expired" | "revoked" }`, or
  `undefined` for an unknown hash.
- `touchToken(id, via, now)`: the 5-minute rule, plus `token_first_used` when the token had never been used.
- `revokeToken(userId, id, now)` throws `not_found` for another user's token. Revoking twice is a no-op.
- `revokeTokensForHousehold(householdId, now)`, called from `forgetHousehold`.
- `tokenHouseholds(token)`: the household ids the token reaches now (its own, if the user is still a member, or all the
  user's memberships).

Routes. Everything under `/api/auth` needs a session and refuses Bearer:

| Route | What |
|---|---|
| `GET /auth/tokens` | `{ tokens: [TokenInfo & { household: { id, name } \| null, state: "active" \| "expired" \| "revoked" }] }` |
| `POST /auth/tokens` `{ name, scope, householdId: string \| null, expiresInDays: 30 \| 90 \| 365 \| null }` | `{ token, info }`. The only time the secret is sent. |
| `DELETE /auth/tokens/:id` | revokes it: `{ ok: true }` |

With a token, every other `/api` route behaves as it does with a session, except:
- `read` and `suggest` scopes: any method other than GET and HEAD is 403 `read_only_token`.
- Session only (403 `session_required`): `POST /households`, `POST /households/switch`, `POST /households/:id/clone`,
  `POST /households/bundle`, `PATCH` and `DELETE /households/:id`, `POST /migration`.
- `GET /households` lists only the token's households. `current` is the one this request reads.
- The household comes from `x-gmoney-household` (an id, or a name ignoring case). It must be one of the token's
  households, else 404. Without the header: a single-household token uses its household, and an all-households token
  uses the same default a session gets with no cookie.
- `/health` with a valid token gives the household's answer. With a bad token it gives the bare `{ ok: true }` and
  counts no failure.

Errors: 401 `bad_token` ("That token isn't right."), 401 `token_expired`, 401 `token_revoked`, 403 `read_only_token`,
403 `session_required`, 404 for a household outside the token's scope, 429 `rate_limited`, 400 `bad_name`, 409
`name_taken`, 400 `too_many_tokens`, 403 `insecure`.

`/mcp` (still off unless `GMONEY_MCP=1`):
- A `gm_` Bearer token resolves to `{ userId, tokenId, scope, householdIds }`. The household is picked with
  `x-gmoney-household` or `?household=` among those households. `createMcpServer` gets
  `households: { list: tokenHouseholds, current }` and `scope`. `list_households` shows only the token's households.
- Anything else is compared with `GMONEY_MCP_TOKEN` when one is set (the fallback above). Otherwise it's 401
  `bad_token` and counts a failure.
- `users.db` blocked: 503 `users_blocked`, the shared token included.
- The start log: "MCP: on /mcp (personal API tokens from Settings → API tokens)", plus "; the shared GMONEY_MCP_TOKEN
  is also accepted, read-only" when one is set.

Web, Settings → API tokens (board `ApiTokens.dc.html`):
- List of active tokens: name, `gm_abcd…`, an access badge, "All households" or the household's name, created, "last
  used …" or "never used", "expires …" or "never expires", and Revoke (with a confirm naming the token).
- "Revoked and expired (n)" folded below the list.
- "New token" dialog: name, access (Read only, the default / Read and write, each with one plain sentence), household
  (All your households, including new ones / one of them), expires (30 days / 90 days, the default / 1 year / Never).
- "Copy it now" dialog: the token in a monospace field with Copy, "You won't see this again. gmoney keeps only a
  fingerprint of it.", and two ready-to-paste lines filled with this server's address: the `claude mcp add` command and
  a `curl` call.
- No Glen: this is a working settings view.

## Edge cases

- **A request with both a cookie and a Bearer header** acts as the token alone. On `/api/auth/*` it's 403
  `session_required`. Tested.
- **Bearer to `/api` from the web app**: the web app never sends one. Its 401 handler only reacts to `signed_out`, so a
  `bad_token` can't bounce a signed-in tab.
- **A token for a household that was removed**: it's revoked when the household goes. A token for a household the user
  merely left (later slices) answers 404 on every request, and Settings shows "no longer a member".
- **Owner reset** (`gmoney users reset-owner`): ends sessions and keeps tokens. Settings lists them for revoking. The
  README says to revoke any token that might have leaked.
- **Expiry while a stream is open**: `/stream`'s `alive()` checks the token at each ping and closes.
- **Undo**: a token client can undo its own action with `undoAction` and its `x-gmoney-action` id. The web tab's stack
  never holds token actions. Conflicts refuse it as usual.
- **Transfer-pattern learning** counts token writes as the person's (`isPersonActor`). That's intended: the token acts
  for its user.
- **Garbage, a pasted session cookie, or a `gm_` string with a bad checksum**: 401 `bad_token` with no database
  lookup, counted against the rate limit.
- **Clock and timing**: the lookup is by hash, so there's no secret comparison loop. Expiry is compared as ISO strings,
  the same as sessions.
- **`gmoney mcp` over stdio**: unchanged. It's local and runs with the container's own access.
- **Matching and sync**: untouched. `pnpm eval` stays at zero errors at `--every 1/2/3/5` (CI).

## Acceptance criteria

1. Migration 2 applies to an existing `users.db` from slice 1, under the guard. `createToken` returns a 45-character
   `gm_` token that passes `checkTokenFormat`. Only its SHA-256 and prefix are stored (the secret isn't found anywhere
   in the database file). Changing one character fails the checksum. Test: `packages/core/test/users.test.ts`.
2. Expiry choices give the right `expires_at` (90 days by default in the web app, NULL for never). Expired and revoked
   tokens get the right `lookupToken` reason. Removing a household revokes its tokens. Test: users.test.ts.
3. `auth_log` gets `token_created`, `token_revoked`, and exactly one `token_first_used` per token. `last_used_at` moves
   at most every 5 minutes (fake timers). Test: users.test.ts.
4. A `read` token gets 200 on GETs. On every non-GET route of the household app and of `createApi` (walked from Hono's
   `routes`) it gets 403 `read_only_token`. Test: `apps/server/test/auth-routes.test.ts`.
5. A `write` token runs `/commands` without any `Origin` or `Sec-Fetch-Site`. The event's actor is
   `user:<id>/token:<tokenId>`, a stale version is 409, and the transaction's history has `via` set to the token id.
   Test: `apps/server/test/tokens.test.ts`, `packages/core/test/detail.test.ts`.
6. A request without a Bearer header and from a cross-site origin is still 403 `bad_origin`. A request with a valid
   cookie and a bad Bearer token is 401 `bad_token`. Any `/api/auth/*` request with a Bearer header (with or without a
   cookie) is 403 `session_required`, including `POST /auth/tokens`. Test: tokens.test.ts.
7. A single-household token can't reach another household through the header or a `gmoney_household` cookie (404). An
   all-households token picks one with `x-gmoney-household` and lists only the user's households. The session-only
   routes are 403 `session_required`. Test: tokens.test.ts.
8. Twenty-one bad tokens from one IP get 429 with `Retry-After`, on `/api` and `/mcp` together. Expired tokens don't
   count. Test: tokens.test.ts (fake timers).
9. On `/mcp`, a personal token's `list_households` returns only its households, and another household is 404. A `read`
   context is refused by `callTool` for a tool marked `needs: "write"`. The shared `GMONEY_MCP_TOKEN` still works,
   read-only, as the owner, and logs the hint once. Test: `apps/server/test/mcp.test.ts`,
   `packages/mcp/test/readonly.test.ts`.
10. In a browser: create a token in Settings → API tokens, copy it from the dialog, connect Claude Code with the README
    command and ask it something, run the README `curl` line, see "last used" update, revoke it and see both calls
    refused. A change made with a write token shows "via <name>" in the details panel. Manual check.

## Out of scope

- Members, invites and enforced roles (the scope will combine with roles then).
- OAuth for MCP clients, and per-tool consent screens.
- MCP write or suggest tools. This slice only adds the `needs` hook and the scope plumbing.
- Renaming or extending a token, IP allow-lists, and per-token rate limits for successful calls.
- Asking for a password or passkey again before creating a token (that comes with "re-auth for sensitive actions").
- Login notices for a token's first use (`auth_log` records it for later).
- Showing other people's names in history.
