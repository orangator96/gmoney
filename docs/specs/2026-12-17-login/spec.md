# Login, slice 1: claim, owner, sign in

## Goal

A gmoney server now has an owner and nobody else gets in. A new server is claimed with a one-time claim code, the owner
signs in with a passkey (recommended on a secure page) or a password, and every API route, the live stream and the
debug bundle need that sign-in. Over plain HTTP from another device gmoney first explains how to secure the
connection (Tailscale Serve), and never makes its own certificate.

## Decisions

Already made by the owner (design doc "Signing in"; not re-decided here): passkeys first on `@simplewebauthn/server` and
`@simplewebauthn/browser`; optional Argon2id password through Node's built-in `crypto.argon2`; no email; not Better
Auth; claim code from `GMONEY_CLAIM_CODE` or generated and logged; `users.db` beside `households.json`; recovery with
`gmoney users reset-owner`; login on everywhere once built. Made in this spec:

- **`users.db` uses the same `migrate()` with its own list** (`USERS_MIGRATIONS`, its own `schema_migrations` table
  inside `users.db`). It gets the same guard, checksums and `.pre-migration` copy as a household, and so the same
  protection against a dev build quietly upgrading real data. Its issues can't go to the web decision screen (nobody can
  sign in to decide), so a blocked `users.db` is decided headless only: the server logs the issue and its
  `GMONEY_ALLOW_*` override, and every `/api` route except `/api/health` answers 503 `users_blocked`. The web app shows a
  plain notice that points at the log. The CLI's `users` commands throw the guard's message.
- **Only the core touches SQLite**: the store is `packages/core/src/users.ts`. WebAuthn, hashing, cookies and rate limits
  are HTTP concerns in `apps/server/src/auth/`. `users.db` isn't a ledger: no undo and no `events` table. It does get
  an append-only `auth_log` (what happened, never a secret), which later slices need for login notices and the devices
  list. Rows the user may edit later (`users`, `passkeys`) carry `version`.
- **One sign-in name per user**: `users.name`, 1–40 characters, unique ignoring case. It is the password sign-in name
  and what the top bar shows. Passkeys are discoverable, so they need no name.
- **Event actor**: `user:<user id>` for the commands an API request runs (`/commands`, `/commands/batch`,
  `/batches/:id/undo`). Older events keep `user`. A new `isPersonActor(actor)` in core (`"user"` or `user:` prefix)
  replaces the `=== "user"` checks in `history.ts` (two) and `learnTransferPatterns` in `ledger.ts`. In slice 1 any person
  shows as "you". The user id gets to `createApi` through Hono's env (`api.fetch(req, { userId })`), never a header,
  so a client can't set it.
- **Sessions**: a 32-byte random token in the cookie `gmoney_session` (HttpOnly, SameSite=Lax, Path=/, Secure when the
  sign-in came over HTTPS; stored on the session row as `cookie_secure` so renewals match). The server keeps only its
  SHA-256 (a high-entropy token needs no slow hash). "Remember this device" ticked: `Max-Age` 90 days, extended with use
  (the row at most every 5 minutes, the cookie at most once a day). Unticked: a browser-session cookie, and the server
  ends it 12 hours after the last use (browsers restore session cookies, so the server needs its own limit). Every
  sign-in makes a new token. Expired rows are deleted at start and hourly.
- **Is this connection secure?** gmoney never terminates TLS itself. The browser decides what the screens show
  (`window.isSecureContext`: HTTPS, or localhost). The server decides from the request: the `Origin` scheme, or
  `X-Forwarded-Proto` when `GMONEY_TRUST_PROXY=1`. Loopback origins (`localhost`, `127.0.0.1`, `[::1]`) count as
  secure. **`GMONEY_TRUST_PROXY=1`** trusts `X-Forwarded-Proto`, `X-Forwarded-Host` and the rightmost
  `X-Forwarded-For` from whatever connects. It is off by default, and the README says to turn it on only when every
  request comes through a proxy.
- **Plain HTTP**: claim, setup and password sign-in from an insecure, non-loopback origin are refused (403
  `insecure`) unless `GMONEY_ALLOW_HTTP=1` or the request carries `x-gmoney-allow-http: 1`. The web app sends that
  header after the user clicks "Continue without HTTPS" (remembered in `localStorage`). The plain-HTTP banner stays up
  either way. This gate is guidance: what it guards against is a password typed in the clear.
- **CSRF**: every non-GET/HEAD `/api` request passes when `Sec-Fetch-Site` is `same-origin`. Without that header (plain
  HTTP sends no `Sec-Fetch-*`) it needs an `Origin` whose host equals `Host` (or the trusted `X-Forwarded-Host`), or an
  entry in `GMONEY_ORIGINS` (comma list, for proxies that rewrite `Host`), or a loopback origin with a loopback `Host`
  (the Vite dev proxy). Anything else is 403 `bad_origin`, with a message that names `GMONEY_ORIGINS`.
- **Passkeys**: the RP ID is the hostname of the request's `Origin` (checked by the CSRF rule first), stored with each
  passkey as `rp_id`. A passkey made on `localhost` doesn't work on the Tailscale name. Settings shows each passkey's
  address so the owner can add one per address. Options: `residentKey: "required"`, `userVerification: "preferred"`,
  `attestationType: "none"`. The WebAuthn user handle is the user id's UTF-8 bytes. Challenges live in memory for 5
  minutes, keyed by a random id returned with the options (a restart just means trying again).
- **Passwords**: Argon2id through async `crypto.argon2` (never the sync form). Parameters m=19456 KiB, t=2, p=1, 16-byte
  salt, 32-byte tag, stored as a PHC string (`$argon2id$v=19$m=…,t=…,p=…$salt$hash`) so stronger parameters can come
  later with a rehash at sign-in. Rules: 12 to 256 characters; not on the bundled list of common passwords (checked
  ignoring case); not the user's name. An unknown name still runs one hash, so timing doesn't say which names exist.
  The list is a text file in `apps/server/src/auth/`, about 10,000 entries from a permissively licensed source, credited
  in the file's header. The implementer checks the license. Nothing is ever sent out.
- **Claim code**: `GMONEY_CLAIM_CODE` when it's set and at least 12 characters, compared exactly after trimming. If it's
  shorter, it's ignored and a generated code is used instead, with a log line saying so (the short code is never
  logged). If it's unset, a code is generated at each start while there's no owner: 16 characters of Crockford base32
  shown as `XXXX-XXXX-XXXX-XXXX`, compared ignoring case and dashes, printed in the log. It's held only in memory.
  Comparison is constant time (SHA-256 of both, then `timingSafeEqual`). Once an owner exists, claiming is refused
  even if the variable is still set, and each start logs: "GMONEY_CLAIM_CODE is still set but this server already has
  an owner; it does nothing now, so you can remove it."
- **Setup tickets**: a claim code or a reset code is checked once, at `POST /auth/setup/check`, which returns a ticket
  (random, in memory, 15 minutes). The next step then doesn't send the code again. Claim and reset share the same three
  endpoints.
- **Rate limits** (in memory, fixed windows, reset by a restart; 429 with `Retry-After` and a plain message):
  - setup codes: 5 failures per 15 minutes per IP and 20 per hour in total (then setup is closed for the hour, with a
    warning in the log).
  - password sign-in: 10 failures per 15 minutes per name and 20 per IP.
  - passkey options: 30 per minute per IP. Passkey verify: 20 failures per 15 minutes per IP.
  - A success clears that IP's and that name's failures.
- **Households for the owner**: the claim gives the new owner an `owner` membership in every household in
  `households.json`. A household with no owner membership (added to `households.json` by hand, or copied in from another
  install) goes to the first owner, checked at start, after a claim and after a reset. Create, clone and "open a debug
  bundle" add an `owner` membership for whoever did it. Remove deletes the household's memberships. Nothing in any
  household database changes.
- **What's left out of a debug bundle and backups**: the debug bundle is one household's database, so `users.db` is
  never in it. It holds credentials (password hashes, passkey keys, session hashes) and names, and nothing in it helps
  reproduce a matching problem. No household table or column changes, so `RULES` needs nothing new. `events.actor` now
  holds random user ids, which reveal nothing (it stays `keep`). `users.db` sits in the data folder, so backing up the
  folder covers it. Litestream (later) must include it. Moving one household file to another install works: the orphan
  rule gives it to that install's owner.

Changes made while building (the simplest safe alternative where the spec didn't fit):

- **Common-password list is a `.ts` module** (`apps/server/src/auth/common-passwords.ts`, a template string), not a `.txt`: the
  esbuild bundle has no text loader and the dev server (tsx) can't import `.txt`, and the bundle must run with no files
  next to it. It holds the first 9,995 entries of 12 or more characters from SecLists' `xato-net-10-million-passwords-1000000.txt`
  (MIT License, credited in the file's header); shorter entries can't pass the 12-character minimum anyway.
- **Owner = the first user** (`Users.owner()`), since slice 1 has one owner; `assignOrphans` gives unowned households to it.
- **A cookie naming a household the user isn't in** is 404, but one naming a household that doesn't exist at all falls back to
  the user's default (a removed household must not lock the browser out).
- `createHouseholdApp(households, secrets, users, opts)` takes `users` positionally; the inner API gets `{ userId, alive }` as
  Hono env (`alive` is how `/stream` notices a signed-out session at its next ping).
- `GET /auth/status` also returns `trustProxy`, which the web app ignores.

## Affected files

- `packages/core/src/users.ts` (new): `Users` store over `users.db`. Users, passkeys, passwords, sessions, memberships,
  reset codes, `auth_log`. Every multi-row change runs in one `BEGIN IMMEDIATE`.
- `packages/core/src/users-migrations.ts` (new): `USERS_MIGRATIONS`.
- `packages/core/src/config.ts`: `openUsersFromEnv()` (separate, so ledger CLI commands never open `users.db`).
- `packages/core/src/index.ts`: exports. `packages/core/src/history.ts`, `ledger.ts`: `isPersonActor`.
- `apps/server/src/auth/` (new): `routes.ts` (the `/auth` routes), `session.ts` (cookie, lookup, renewal,
  `requireSession` middleware), `origin.ts` (secure, CSRF, client IP, trust proxy), `ratelimit.ts`, `passwords.ts`
  (hash, verify, rules), `common-passwords.txt`, `webauthn.ts`, `claim.ts` (code, tickets, logging).
- `apps/server/src/households.ts`: takes `users`. Mounts `/auth` and an unauthenticated `/health` first, then CSRF and
  `requireSession` on everything else. `current()` picks only member households. Membership on create, clone, bundle
  and remove. Passes `{ userId }` to `apiFor(id).api.fetch`.
- `apps/server/src/app.ts`: actor from `c.env.userId` on the three execute calls. `/stream` checks the session at each
  25-second ping and closes when it's gone.
- `apps/server/src/index.ts`: open users, the claim log lines, the orphan rule, hourly session cleanup, the
  `users_blocked` mode.
- `apps/cli/src/index.ts`: `users` and `users reset-owner`, handled before `openFromEnv()` so a blocked household
  doesn't stop them. HELP text.
- `apps/web/src/auth.ts` (new): status and auth calls, plus WebAuthn through `@simplewebauthn/browser`.
- `apps/web/src/Gate.tsx` (new): picks the screen before the app shell (blocked, secure first, claim, create owner,
  sign in, reset).
- `apps/web/src/SignIn.tsx`, `SecureFirst.tsx` (new): the screens. `SignInSettings.tsx` (new): Settings → Sign-in.
  `UserMenu.tsx` (new): the top bar's user.
- `apps/web/src/main.tsx` (Gate around App), `api.ts` (a 401 sends the Gate back to sign-in), `TopBar.tsx` (UserMenu
  on the right), `App.tsx` (the plain-HTTP banner; Sign-in section on the Settings page), `styles.css`.
- `apps/server/package.json`, `apps/web/package.json`, `pnpm-lock.yaml`: the two `@simplewebauthn` packages.
- `docs/mockups/SignIn.dc.html` (new), `docs/mockups/canvas.json`, `docs/mockups/README.md`, `docs/mockups/TopBar.dc.html`.
- Docs: `docs/DESIGN.md`, `README.md`, `CLAUDE.md`.

## Schema and API changes

`users.db`, `USERS_MIGRATIONS` version 1:

```sql
CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE passkeys (id TEXT PRIMARY KEY /* credential id, base64url */, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT, rp_id TEXT NOT NULL, device_type TEXT,
  backed_up INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT,
  version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE passwords (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remember INTEGER NOT NULL, cookie_secure INTEGER NOT NULL, user_agent TEXT, created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE memberships (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, household_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','member','view-only')), created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, household_id));
CREATE TABLE reset_codes (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE auth_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id TEXT, kind TEXT NOT NULL, data TEXT);
```

`household_id` has no foreign key (households live in `households.json`). `auth_log.kind`: `claimed`, `signed_in`
(data: `method`), `signed_out`, `passkey_added`, `passkey_removed`, `password_set`, `password_removed`,
`reset_code_created`, `reset_used`. `users.db` is created with mode 0600. `user_agent` is cut to 200 characters, for
the devices list later. No IP addresses are stored.

Routes, all under `/api` (CSRF applies to every non-GET):

| Route | Session | What |
|---|---|---|
| `GET /health` | no | `{ ok: true }`; with a session, the household's answer as today |
| `GET /auth/status` | no | `{ claimed, user: { id, name } \| null, httpAllowed, blocked?: "users" }` |
| `POST /auth/setup/check` `{ code }` | no | claim code (when unclaimed) or reset code → `{ ticket, purpose: "claim" \| "reset", name? }` |
| `POST /auth/setup/password` `{ ticket, name?, password, remember }` | no | creates the owner (claim) or replaces the password (reset); signs in |
| `POST /auth/setup/passkey/options` `{ ticket, name? }` | no | registration options + `challengeId` |
| `POST /auth/setup/passkey/verify` `{ ticket, challengeId, response, remember, label? }` | no | creates the owner or adds the passkey; signs in |
| `POST /auth/passkey/options` | no | authentication options + `challengeId` |
| `POST /auth/passkey/verify` `{ challengeId, response, remember }` | no | signs in |
| `POST /auth/password` `{ name, password, remember }` | no | signs in |
| `POST /auth/signout` | yes | deletes the session, clears the cookie |
| `GET /auth/methods` | yes | `{ passkeys: [{ id, label, rpId, createdAt, lastUsedAt }], hasPassword }` |
| `POST /auth/passkeys/options`, `POST /auth/passkeys` `{ challengeId, response, label }` | yes | adds a passkey |
| `DELETE /auth/passkeys/:id` | yes | 409 `last_method` if it's the only one |
| `PUT /auth/password` `{ current?, password }` | yes | sets or changes the password (needs `current` when one exists); ends the user's other sessions |
| `DELETE /auth/password` | yes | 409 `last_method` if it's the only one |

Errors: 401 `signed_out` (no or expired session, on every other route), 404 for a household the user isn't a member of
(so it isn't revealed), 409 `already_claimed`, 400 `bad_code` / `bad_ticket` / `weak_password` (with the reason) /
`bad_name`, 401 `bad_credentials` (one message for an unknown name or a wrong password), 403 `insecure`, 403
`bad_origin`, 429 `rate_limited`, 503 `users_blocked`.

Environment: `GMONEY_CLAIM_CODE`, `GMONEY_ALLOW_HTTP`, `GMONEY_TRUST_PROXY`, `GMONEY_ORIGINS`.

CLI: `gmoney users` lists name, households and roles, passkey count, password yes/no, last sign-in, created.
`gmoney users reset-owner` writes a one-time reset code (hash only, valid 1 hour, replaces any earlier unused one). It
prints the code and "On the sign-in screen, choose Use a reset code". Using it sets a new password or adds a passkey,
and ends every session of the owner. Existing passkeys stay, listed in Settings to remove. With no owner yet it
says to use the claim code from the server log.

## Edge cases

- **Two claims at once**: the owner insert checks "no owner yet" inside `BEGIN IMMEDIATE`. The second gets 409
  `already_claimed`, and its screen moves on to sign in.
- **Claim code still set after the claim**: refused, plus the log suggestion at every start. A user-chosen code is never
  logged, not even when it's ignored for being too short.
- **Server restarts mid-claim**: the generated code changes (new log line), and tickets and challenges are dropped. The
  screen says "That took too long, start again".
- **Existing install upgrading**: until the claim, every `/api` route except auth and health is 401 and the web app shows
  the claim screen. The claim opens no household database (checked by a test), and the households then belong to the
  owner.
- **`users.db` deleted by someone with the data folder**: the server is unclaimed again and logs a new code. The next
  owner gets every household. That's the same trust as the files themselves (households are private from each other,
  not from the server admin).
- **`users.db` needs a guard decision**: 503 `users_blocked` everywhere but health, the log names the override, the web
  shows a plain notice, and households are untouched.
- **A household whose data needs a migration decision**: unchanged, but `/api/migration` now needs a session and a
  membership.
- **Removing the last sign-in method**: 409 `last_method`. The Settings button is disabled with the reason.
- **Passkey on another address**: refused by the browser. Sign-in suggests the password, or the address the passkey was
  made on (Settings lists it).
- **Lockout by guessing**: the per-name password limit can hold the owner's password sign-in off for 15 minutes.
  Passkeys and the reset code still work. Accepted, and noted in the README.
- **Session ends while the app is open**: the next request is 401, the Gate shows sign-in, and the stream closes at its
  next ping. After signing in, the same screen comes back (view state is kept, since the Gate sits around `App`).
- **Over plain HTTP from another device**: "Let's secure this first". Passkeys aren't offered over HTTP at all (the
  client checks `isSecureContext` and `PublicKeyCredential`). After "Continue without HTTPS", password is the way in and
  the banner stays.
- **Proxy rewrites `Host`** (CSRF refuses): the 403 message names `GMONEY_ORIGINS`, and so does the README.
- **Undo across users**: stacks stay per tab and actions per id, so nothing changes in slice 1.
- **Matching and sync** are untouched: `pnpm eval` must stay at zero errors at `--every 1/2/3/5` (CI).

## Acceptance criteria

1. A fresh data folder logs a generated code, and claiming with it creates the owner and signs in. A second claim, even
   with the same code or `GMONEY_CLAIM_CODE` still set, is 409, and the start log suggests removing the variable. A
   short `GMONEY_CLAIM_CODE` is ignored and never appears in captured logs. Test: `apps/server/test/auth.test.ts`.
2. Wrong codes past the limit get 429 with `Retry-After`, per IP and in total. The password and passkey-verify limits
   behave the same, and a success clears the failures. Test: auth.test.ts (fake timers).
3. Passwords under 12 characters, on the common list (any case) or equal to the name are refused with the reason. A
   valid one hashes to a PHC `argon2id` string and verifies. Test: `apps/server/test/passwords.test.ts`.
4. A remembered sign-in sets `Max-Age` 90 days and renews it after a day of use. An unremembered one sets no `Max-Age`
   and is refused 12 hours after its last use. Sign out and a password change end sessions as specified. Only the
   token's hash is in `sessions`. Test: auth.test.ts.
5. Every route in the household app and in `createApi` (walked from Hono's `routes`), called without a session, is 401
   `signed_out`. The only exceptions are `/auth/*` (except the session ones) and `/health`. Test:
   `apps/server/test/auth-routes.test.ts`.
6. A user who is a member of only A can't list, switch to or reach B through the cookie (404), and a created or cloned
   household is theirs. Test: `apps/server/test/membership.test.ts`.
7. A data folder with three households and data in each: after the claim the owner has all three, and no household file
   changed (hash before and after). A household added to `households.json` later goes to the owner at the next start.
   Test: membership.test.ts.
8. Cross-site `Sec-Fetch-Site`, a mismatched `Origin` and no origin information are 403 `bad_origin`. Same-origin, a
   `GMONEY_ORIGINS` entry and loopback-to-loopback pass. Insecure-origin password sign-in is 403 `insecure` without the
   override. `X-Forwarded-*` is honored only with `GMONEY_TRUST_PROXY=1`. Test: auth.test.ts.
9. With `verifyRegistrationResponse`/`verifyAuthenticationResponse` mocked: a passkey is stored with the origin's
   hostname as `rp_id`, the counter updates on sign-in, and the last method can't be removed. Test: auth.test.ts.
10. Commands sent with a session record `user:<id>` as the actor, and history shows them as "you". Test:
    `apps/server/test/undo.test.ts` (or a new actor test), `packages/core/test/detail.test.ts`.
11. `USERS_MIGRATIONS` apply to a new `users.db`, and a dev build on a release `users.db` with pending migrations is
    blocked unless overridden. `reset-owner` codes work once and expire after an hour. Test:
    `packages/core/test/users.test.ts`.
12. In a browser: on `http://<lan-ip>:3000` the secure-first screen shows the Tailscale command. Through Tailscale Serve
    or on localhost: claim, create the owner with a passkey, sign out, sign in with the passkey. Add a password in
    Settings and sign in with it. The top bar shows the name and Sign out. "Continue without HTTPS" shows the banner and
    no passkey option. `gmoney users reset-owner` lets the owner back in. Manual check.

## Not in this slice

- Members, invites and enforcing roles (view-only).
- Pairing codes for new devices.
- Devices list and sign out everywhere.
- Recovery codes.
- Asking again before sensitive actions.
- Idle lock.
- PIN quick unlock on a trusted device.
- OpenID Connect and trusted proxy identity headers.
- Per-client API tokens with scopes (read-only per household first) for MCP clients and scripts. `requireSession`
  becomes `requireAuth`, accepting a session or a bearer token, so the MCP server's routes can require one.
- Login notices.
- Telling users apart in history ("you" vs another member's name), and recording the user on file imports and
  re-applies (they keep `user`).
- A board for Settings → Sign-in (it uses the existing Settings section style).
