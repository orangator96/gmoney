# Tasks: personal API tokens

Spec: `spec.md` in this folder. The decisions there and in `docs/specs/2026-12-17-login/spec.md` stand.

## Core (`packages/core`)

- [x] 1. `users-migrations.ts`: version 2 creates `api_tokens` and `idx_api_tokens_user`, exactly as in the spec.
- [x] 2. `users.ts`: add `TOKEN_SCOPES` (`["read", "suggest", "write"]`, in order), `makeToken()` (`gm_` + 36 base62 characters
      by rejection sampling + 6 base62 characters of `zlib.crc32`) and `checkTokenFormat(s)` (the regex plus the
      checksum).
- [x] 3. `users.ts`: add `createToken`, `tokens`, `lookupToken`, `touchToken`, `revokeToken`,
      `revokeTokensForHousehold` and `tokenHouseholds`. Add the three new `AuthLogKind`s and the `UsersError` codes
      `name_taken` and `too_many_tokens`. Make `forgetHousehold` revoke the household's tokens.
- [x] 4. `users.ts`: add `parseActor(actor)` returning `{ userId?, tokenId? }` for `user:<id>` and
      `user:<id>/token:<tid>`. Check `isPersonActor` still accepts both. Export the new names from `index.ts`.
- [x] 5. `history.ts`: add `via: tokenId | null` to both entry builders, using `parseActor`.

## Server (`apps/server`)

- [x] 6. `auth/ratelimit.ts`: add `bearerIp: new Window(20, 15 * MIN)`. In `index.ts`, create the limits once and pass
      them to `createHouseholdApp` (`opts.limits`) and to `mcpRoute`.
- [x] 7. `auth/bearer.ts` (new): `bearerOf(c)` (the header, or undefined) and
      `resolveBearer(c, users, limits, via)`. It returns the token's auth, or a ready 401/429 Response. It counts
      failures, skips the database when the format is wrong, and calls `touchToken`.
- [x] 8. `auth/session.ts`: add the `Auth` type (`{ kind: "session", userId, token }` or
      `{ kind: "token", userId, tokenId, scope, householdId }`) and `requireAuth(users, limits)`. With a Bearer header
      it uses the token only and never the cookie. Without one it behaves exactly like `requireSession`. `userOf`
      returns `Auth`.
- [x] 9. `auth/origin.ts` and the middleware order in `households.ts`: first, any `/auth/*` request with a Bearer header
      gets 403 `session_required`. Then `checkOrigin` is skipped only for Bearer requests. Then `/auth`, `/health`
      (a valid token gets the household's answer, a bad one gets the bare answer with no failure counted), then
      `requireAuth`.
- [x] 10. `households.ts`: one `pick(c)` that uses the cookie for sessions and `x-gmoney-household` within
      `tokenHouseholds` for tokens. Add the session-only guard on the listed household and migration routes. Make
      `GET /households` show only the token's households. Add the `read` scope check (403 `read_only_token` on
      anything but GET and HEAD) before the catch-all. Pass `{ userId, tokenId, alive }` to the inner API, where
      `alive` checks the token for token requests.
- [x] 11. `app.ts`: `actorOf` returns `user:<id>/token:<tid>` when the env has `tokenId`.
- [x] 12. `auth/routes.ts`: add `GET /tokens`, `POST /tokens` (with `insecureRefused`, validation, the household
      membership check, the secret returned once) and `DELETE /tokens/:id`, on the `signed` sub-app.
- [x] 13. `mcp.ts`: take `users | undefined` and `limits`. Resolve `gm_` tokens through `resolveBearer(…, "mcp")`.
      Fall back to `GMONEY_MCP_TOKEN` (owner, `read`, the owner's households, the hint logged once). Pick the household
      within the token's households, and return 503 `users_blocked` without `users`. `index.ts`: the new MCP start log
      lines.

## MCP package (`packages/mcp`)

- [x] 14. `tools.ts`: add `scope` to `ToolContext` and `needs?: "read" | "suggest" | "write"` to `ToolDef` (read by default).
      `callTool` returns an error for a `write` tool in a `read` context. `server.ts`: set `readOnlyHint` from `needs`.
      Make `gmoney mcp` (stdio) pass `scope: "read"`.

## Web (`apps/web`)

- [x] 15. `auth.ts`: add `tokens()`, `createToken()` and `revokeToken()` with their types.
- [x] 16. `ApiTokensSettings.tsx` (new): the list, the folded "Revoked and expired" list, the "New token" dialog
      (defaults: Read only, All households, 90 days) and the "Copy it now" dialog with the `claude mcp add` and
      `curl` lines for `location.origin`. Mount it after `SignInSettings` in `App.tsx`, with an `id="api-tokens"`
      heading. Add the styles in `styles.css` (brand colours only).
- [x] 17. `api.ts` `HistoryEntry.via`. In `TransactionDetail.tsx`, show "via <token name>" from the tokens list
      (fetched once while the panel is open), or "via an API token" when the name isn't found.

## Mockups

- [x] 18. `docs/mockups/ApiTokens.dc.html` (new, in the style of `SignIn.dc.html`): the tokens list with one active
      and one revoked token, the "New token" dialog, and the "Copy it now" dialog. Add it to `canvas.json` and to the
      `docs/mockups/README.md` table. Publish only after checking that the canvas wasn't edited by hand.

## Tests

- [x] 19. `packages/core/test/users.test.ts`: acceptance criteria 1 to 3. The migration from a slice-1 `users.db`,
      the format and checksum, the secret not being in the file, expiry, revoking, revoking on household removal,
      `auth_log` and `last_used_at` with fake timers, and `parseActor`.
- [x] 20. `apps/server/test/auth-routes.test.ts`: a `read` token on every non-GET route walked from `routes` (criterion
      4). Check that the unauthenticated walk still gives 401 everywhere.
- [x] 21. `apps/server/test/tokens.test.ts` (new): criteria 5 to 8. A write through a token with its actor and 409,
      CSRF with and without Bearer, cookie plus Bearer, `/auth/*` refusing Bearer, household scope, session-only
      routes, and the rate limit.
- [x] 22. `packages/core/test/detail.test.ts`: `via` in history. `apps/server/test/mcp.test.ts` and
      `packages/mcp/test/readonly.test.ts`: criterion 9.

## Docs

- [x] 23. `README.md`: rewrite "Ask an AI assistant about your money" around personal tokens (Settings → API tokens,
      then `claude mcp add --transport http gmoney https://<host>/mcp --header "Authorization: Bearer <token>"`).
      Keep `GMONEY_MCP_TOKEN` as the read-only fallback. Add a short "Use the REST API" section: a table for the
      `curl` lines (`-H "Authorization: Bearer <token>"`, `x-gmoney-household`), with read and write scopes, expiry,
      revoking, "never over plain HTTP on the internet", and "revoke after an owner reset if a token might have
      leaked". Command blocks hold commands only, with no `#` comments.
- [x] 24. `docs/DESIGN.md` "Signing in": move per-client API tokens from "Later slices" into a built bullet with the
      decisions (format, scopes, households, Bearer is token-only, the actor `user:<id>/token:<tid>`, the fallback).
      Update the MCP bullet, which still says the shared token is used "until per-client tokens".
- [x] 25. `CLAUDE.md`: in the Security and MCP bullets, say that tokens are built and where they live
      (`api_tokens` in `users.db`, `auth/bearer.ts`, `requireAuth`). Note that a new `/api/auth` route stays
      session-only automatically and that a new MCP write tool sets `needs: "write"`. Remove "API tokens" and
      "per-client tokens on `/mcp`" from "Not built yet".

## Checks

- [x] 26. `pnpm typecheck` and the targeted tests (`pnpm vitest run packages/core/test/users.test.ts
      apps/server/test/tokens.test.ts apps/server/test/auth-routes.test.ts apps/server/test/mcp.test.ts
      packages/mcp/test`). Leave the full `pnpm test` and `pnpm eval` at `--every 1/2/3/5` to CI and read the `test`
      check run before merging. Do the manual check (criterion 10).
      (Typecheck and the full `pnpm test` pass; the browser walk-through in criterion 10 is still to do by hand.)
