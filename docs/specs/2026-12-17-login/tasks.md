# Tasks: login, slice 1

Spec: `spec.md` in this folder.

## Design board

- [x] `docs/mockups/SignIn.dc.html`, in the style of `TopBar.dc.html` (same head, fonts, palette, made-up names only).
      Four screens side by side:
      - "Let's secure this first": Glen puzzled (`/_blob/ea34f1eefe1e4caa18a7936b6425e66e`), the one Tailscale Serve
        command, "On this computer? Use localhost", a small "Continue without HTTPS".
      - Claim: `splash.svg`, the heading "Keeping an eye on your money", the claim code field and where to find the
        code (the server log). No Glen, since the splash gator is already on it.
      - Create the owner: name, then "Use a passkey" (recommended) or "Use a password" (12+ characters), "Remember this
        device".
      - Sign in: Glen waving (`/_blob/71512361cd57790b5fdefe5c3360b31a`), "Welcome back", passkey button, password,
        "Use a reset code".
      Plus a strip showing the plain-HTTP banner (gold on cream, never orange).
- [x] `canvas.json`: add `SignIn.dc.html` (`expand: fill`, `is_interactive: true`, w 1440, h about 1000, x 12790, y 0,
      title "Sign in: secure first, claim, create the owner, sign in") and append it to `order`. `docs/mockups/README.md`:
      a table row. `TopBar.dc.html`: the "You" row goes from "With login" to now (name with initial, menu with Sign-in
      settings and Sign out). Publishing to the canvas is left to the owner (not done by the implementer).

## Core

- [x] `packages/core/src/users-migrations.ts`: `USERS_MIGRATIONS` version 1 (the spec's SQL).
- [x] `packages/core/src/users.ts`: `Users.open(dataDir, opts)` opens `<data>/users.db` through `openDbRaw` and
      `migrate(db, USERS_MIGRATIONS, { path, ...opts })`, and sets mode 0600 on creation.
      - Store methods: `hasOwner`, `createOwner` (refuses if an owner exists, inside `BEGIN IMMEDIATE`), `byName`,
        `byId`, `list`.
      - Passkeys: add, list, `touch` (counter, last used), remove (refuses the last method).
      - Password: get, set, remove (refuses the last method).
      - Sessions: create, `lookup`, `renew`, delete, `deleteForUser` (optionally keeping one), `deleteExpired`.
      - Memberships: `memberships(userId)`, `addMembership`, `forgetHousehold`, `assignOrphans(householdIds)`.
      - Reset codes: `createResetCode`, `useResetCode`.
      - `log(kind, userId, data)`.
- [x] `packages/core/src/config.ts`: `openUsersFromEnv()`. `index.ts`: export `Users`, `USERS_MIGRATIONS`, `isPersonActor`.
- [x] `isPersonActor` in core. Use it in `history.ts` (both `by:` lines) and `learnTransferPatterns` in `ledger.ts`.

## Server

- [x] Add `@simplewebauthn/server` to `apps/server` at its current version (`npm view @simplewebauthn/server version`;
      keep `minimumReleaseAge`). Check that the esbuild bundle (`scripts/bundle.mjs`) still builds with no runtime
      `node_modules`.
- [x] `apps/server/src/auth/origin.ts`: `isSecure(c)`, `checkOrigin(c)` (the CSRF rule), `clientIp(c)`, all honoring
      `GMONEY_TRUST_PROXY` and `GMONEY_ORIGINS` as the spec says.
- [x] `apps/server/src/auth/ratelimit.ts`: fixed-window counters with `hit`, `clear` and `retryAfter`, and the limits from
      the spec.
- [x] `apps/server/src/auth/passwords.ts` and `common-passwords.txt` (source and license in its header): `hashPassword`
      (async `crypto.argon2`, PHC string), `verifyPassword` (constant time, a dummy hash for unknown names),
      `checkPassword(pw, name)` with the reasons.
- [x] `apps/server/src/auth/claim.ts`: pick or generate the code, the log lines (never a user-chosen code),
      constant-time check, setup tickets (15 minutes).
- [x] `apps/server/src/auth/session.ts`: `startSession(c, userId, remember)` (cookie flags, hash stored),
      `requireSession` middleware (401 `signed_out`, renewal rules, sets the user on the context), `endSession`.
- [x] `apps/server/src/auth/webauthn.ts`: registration and authentication options and verify, RP ID from the origin,
      in-memory challenges (5 minutes).
- [x] `apps/server/src/auth/routes.ts`: every `/auth` route in the spec's table, with rate limits, the insecure-origin
      rule and `auth_log` entries.
- [x] `apps/server/src/households.ts`: take `users`. Order: `/auth`, an unauthenticated `/health` (just `{ ok: true }`
      without a session), `checkOrigin` on non-GET, `requireSession`, then the existing routes. `current()` limited to
      memberships (404 otherwise). Membership on create, clone and bundle; `forgetHousehold` on remove. `/households`
      lists only member households, with `role`. Pass `{ userId }` as Hono env to `api.fetch`.
- [x] `apps/server/src/app.ts`: actor `user:<id>` from `c.env.userId` on `/commands`, `/commands/batch` and
      `/batches/:id/undo`. `/stream` rechecks the session at each ping and closes when it's gone.
- [x] `apps/server/src/index.ts`: open users (on a guard issue, log it and serve 503 `users_blocked` except health),
      the claim log, the "still set" warning, `assignOrphans` at start, `deleteExpired` at start and hourly.

## CLI

- [x] `apps/cli/src/index.ts`: handle `users` and `users reset-owner` before `openFromEnv()`. List as the spec says;
      reset prints the code and the next step, or the claim hint when there's no owner. HELP gets a "Users" section.

## Web

- [x] Add `@simplewebauthn/browser` to `apps/web` at its current version.
- [x] `apps/web/src/auth.ts`: `status`, the setup, sign-in, methods and sign-out calls, `x-gmoney-allow-http` once the
      user chose it, `passkeysAvailable()` (`isSecureContext` and `PublicKeyCredential`).
- [x] `apps/web/src/Gate.tsx` and `main.tsx`: show the loading splash, then the blocked notice, secure first, claim
      (code, then create the owner), reset, or sign in. Otherwise render `App`. `api.ts`: a 401 `signed_out` tells the
      Gate to show sign-in without unmounting `App`'s state.
- [x] `apps/web/src/SecureFirst.tsx` and `SignIn.tsx`: the board's screens (copy, Glen as on the board, at most one per
      screen; the passkey option only when available; plain errors for each code; Retry-After shown in words).
- [x] `apps/web/src/UserMenu.tsx` and `TopBar.tsx`: name with initial on the right, menu with Sign-in settings and Sign
      out (update the TopBar comment). Plain-HTTP banner above the top bar in `App.tsx` when `!isSecureContext`.
- [x] `apps/web/src/SignInSettings.tsx`, plus a "Sign-in" section on the Settings page (`App.tsx`):
      - passkeys with label, address, added and last used, and Remove;
      - "Add a passkey" (only when available; label prefilled from the platform);
      - set or change the password (current password when one exists);
      - remove the password.
      Remove is disabled on the last method, with the reason. Styles in `styles.css`, brand colors.

## Tests

- [x] `packages/core/test/users.test.ts`: migrations, guard on release data in a dev build, store methods, last-method
      refusal, `assignOrphans`, reset codes once and expiring.
- [x] `apps/server/test/helpers/auth.ts`: `signedInApp()` (creates the owner directly in `Users`, returns the app and a
      cookie). Update `migration-gate.test.ts` and any other `createHouseholdApp` test to use it.
- [x] `apps/server/test/passwords.test.ts`, `auth.test.ts`, `auth-routes.test.ts` (walks `routes` of both apps),
      `membership.test.ts` (including the three-household upgrade with file hashes): acceptance criteria 1–9.
- [x] Actor: a command through the household app records `user:<id>`, and `detail.test.ts` shows it as "you" (criterion
      10).

## Docs and checks

- [x] `docs/DESIGN.md`:
      - "Signing in": built for slice 1 (claim, owner, passkeys and password, sessions, HTTPS gate, trust-proxy and
        origins rules, `users.db` with its own migrations under the same guard), with the later slices listed.
      - "Households": memberships.
      - "Security and privacy": drop "Until login exists…" and say login is on everywhere.
      - "The top bar": the signed-in user is there now.
      - Undo's "with no login" rationale: still per tab.
- [x] `README.md`:
      - Replace the "no login yet" lines (around lines 57, 171, 339 and 450).
      - A short "Signing in" section: the claim code from the container log (or `GMONEY_CLAIM_CODE`); HTTPS with
        Tailscale Serve (`tailscale serve --bg 3000`, HTTPS certificates on in the tailnet); `GMONEY_ALLOW_HTTP`,
        `GMONEY_TRUST_PROXY`, `GMONEY_ORIGINS` in a table; `gmoney users reset-owner` through `docker exec`; the
        password lockout note.
      - Command blocks with no `#` comments.
- [x] `CLAUDE.md`:
      - The Security line ("no login yet"), the Households line ("without login"), the top bar line (the signed-in
        user is in it).
      - "Not built yet": login slice 1 is built, and the remaining slices are listed.
      - The debug workflow: sign in first in the browser.
- [x] Run `pnpm typecheck` and the targeted tests (`users`, `passwords`, `auth`, `auth-routes`, `membership`,
      `migration-gate`, `undo`, `detail`). Build the bundle once (`scripts/bundle.mjs`). Leave the full suite and
      `pnpm eval` at `--every 1/2/3/5` to CI and read its result.
