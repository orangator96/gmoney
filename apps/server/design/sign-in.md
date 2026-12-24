# server: signing in and API tokens

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- **Signing in (slice 1 built Dec 2026):** passkeys first; an optional password (Argon2id via Node's built-in
  `crypto.argon2`) with an optional second step; optional OpenID Connect for people who run an identity provider; a PIN
  only as a quick unlock on a trusted device; a claim code (`GMONEY_CLAIM_CODE`) to claim a new server; pairing codes
  for new devices; recovery codes plus a server command; no email. HTTPS is required in front of a public address and offered
  gently at home (needed for passkeys), and gmoney never makes its own self-signed certificate.
  - *Built in slice 1:* claiming (Dec 2026: a claim code only if one was set at deploy). With `GMONEY_CLAIM_CODE`
    (any length; 12+ characters to be used as is, else a generated one) the code is always required. Without it, the first
    visit from the user's own network creates the owner with no code (`POST /auth/setup/open`, `fromOwnNetwork`): the
    connection (socket, or `X-Forwarded-For` with `GMONEY_TRUST_PROXY=1`) must be a local or private literal and not the
    container's default gateway, no forwarding header may be present unless the proxy is trusted, every address named
    (Origin, Host, trusted X-Forwarded-Host) must be local or private, and Tailscale Funnel counts as public; each such
    setup is logged; otherwise a generated `XXXX-XXXX-XXXX-XXXX` logged at each start is
    required. Setup closes once an owner exists. Also: one owner, passkeys (`@simplewebauthn`; discoverable,
    the RP ID is the page's hostname, so one per address) and an optional Argon2id password (1 to 256 characters; no strength rule, the owner, Dec 2026: it's
    the user's own data, so the app advises a long one under the field and never refuses one; stored as a PHC string), sessions (random 32-byte token in an HttpOnly cookie, only
    its SHA-256 stored; "Remember this device" is 90 days extended with use, otherwise 12 hours after last use), per-IP
    and per-name rate limits in memory, and `gmoney users reset-owner` for the owner who is locked out. Since Dec 2026 it
    asks for the new password at the terminal (hidden, twice; never an argument or environment variable, which other
    processes and shell history would see), ends every session and unused reset code, and keeps passkeys, recovery
    codes and API tokens. With `--code`, or without a terminal, it prints the one-time reset code it always did, which
    is the way to add a passkey. So password hashing lives in `packages/core`, shared by the server and the CLI. It
    can't reach the running server's rate limits; a restart clears them. Event actor is now
    `user:<id>` for API commands (`isPersonActor` accepts that and the old `user`).
  - *Secure connections:* gmoney never terminates TLS. The browser decides what screens show (`isSecureContext`); the
    server decides from the `Origin` scheme (or `X-Forwarded-Proto` with `GMONEY_TRUST_PROXY=1`). Addresses are
    local, private (RFC 1918, link-local, Tailscale's 100.64.0.0/10 and fd7a::/48, `*.ts.net`, `.local`, `.lan`,
    `.home.arpa`, single-label names) or public (`auth/network.ts`, copied in `apps/web/src/network.ts`). Plain HTTP at
    home (Dec 2026: Tailscale already encrypts, so it's only really needed when exposed to the internet) takes
    a password with no warning. Where passkeys can't work, the sign-in screens and Settings don't offer one. Settings says
    why in one short line (Dec 2026: with nothing said, it wasn't clear they were unsupported; the longer explanation stays in the README).
    "Passkeys need HTTPS." shows only there, not on the screens before the app (it's simply not supported on
    that install, no need to tell every user); a browser without passkeys is still told so on those screens. Plain HTTP to a public address first shows "Let's secure
    this first" (Tailscale Serve), and claim, setup and password sign-in there are refused (403 `insecure`) unless
    `GMONEY_ALLOW_HTTP=1` or the user chose "Continue without HTTPS". Every write needs
    `Sec-Fetch-Site: same-origin`, or an `Origin` matching the host, a `GMONEY_ORIGINS` entry, or loopback to loopback
    (403 `bad_origin`).
  - *`users.db`* (`packages/core/src/users.ts`, `users-migrations.ts`) has its own migration list but the same
    guard, checksums and `.pre-migration` copy as a household; a blocked one is decided headless only (503
    `users_blocked`). It is never in a debug bundle (credentials and names, nothing that helps reproduce matching) and
    is covered by backing up the data folder. It has an append-only `auth_log` for later login notices.
  - *Recovery codes* (Dec 2026, `docs/specs/2026-12-21-recovery-codes/`): the way back in for someone who can't run a
    command on the server (a one-click managed host). Claiming an account makes a set of 10 one-time codes
    (`XXXXX-XXXXX`, Crockford base32, 50 bits; only their SHA-256 kept, `recovery_codes` in `users.db`, migration 4),
    shown once with Download and Copy before the app opens. On the sign-in page, "Use a recovery or reset code" takes
    either kind: a recovery code goes through the same reset ticket as a server reset code (set a new password or add a
    passkey; every session ends) and the same setup rate limits. Settings → Sign-in shows how many are left and makes a
    new set, which replaces the old one (session only, never an API token; refused over plain HTTP to a public address).
    Accounts made before this have no codes until they make a set there. No email resets: every install would need its
    own mail server. A setting that prints a reset code in the log was considered and left out for now.
  - *Later slices:* pairing codes for new devices; the devices list and sign out
    everywhere; asking again before sensitive actions; idle lock; PIN quick unlock; OpenID Connect and
    trusted proxy identity headers; login notices (including a token's first use, already in `auth_log`).
  - *Names in history:* the household's database holds only user ids; the server turns them into names when the history is
    read ("You" for the viewer, "Someone" for an id it doesn't know, the server owner for a change from before sign-in).
    A file import's rows stay the bank's (`sync`), so the person is recorded on the batch (`started_by`). Removed people
    keep their names.
  - *Personal API tokens* (slice 2a, Dec 2026): Settings → API tokens makes named tokens for an AI assistant (MCP) or a
    script (REST), stored in `users.db` (`api_tokens`, only the SHA-256 and a short prefix). Format `gm_` + 36 random
    base62 characters + 6 of their CRC32 (45 characters, so a typo or a secret scanner's hit is judged without a lookup).
    Access is `read` < `suggest` < `write`: REST treats `suggest` like `read` (GET and HEAD only, else 403
    `read_only_token`); `suggest` and `write` are for MCP tools that propose or change things, which declare `needs`.
    A token reaches all its user's households (memberships checked on every request, so new ones are included and lost
    ones aren't) or one; removing a household revokes its tokens. A Bearer header means the token alone: cookies are never
    read, a bad token is 401 and never falls back, CSRF is skipped (no ambient credential), and every `/api/auth/*` request
    with a Bearer header is 403 `session_required`, so a leaked token can't make or revoke tokens. Household administration
    and the migration decision are session only. Event actor `user:<id>/token:<tokenId>` (`parseActor`); history entries
    carry `via`. Optional expiry (30, 90, 365 days or never, fixed at creation), `last_used_at` written at most every 5
    minutes, `token_created`, `token_revoked` and `token_first_used` in `auth_log`. Failed tokens share one per-IP limit
    (20 per 15 minutes) across `/api` and `/mcp`. The shared `GMONEY_MCP_TOKEN` remains a read-only owner fallback on
    `/mcp` only, with a log hint. Creating a token is refused over plain HTTP to a public address.

## Decided against

| Idea | Why not |
|---|---|
| Better Auth for login | Manages its own tables outside gmoney's migrations and export, assumes email, and is far more code to trust. Passkeys, passwords and OpenID Connect are built from focused libraries on gmoney's own tables. |
