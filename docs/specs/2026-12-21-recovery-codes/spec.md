# Recovery codes

## Why

Someone on a one-click managed host can't run `docker exec`, so `gmoney users reset-owner` can't help them. If they
forget their password and have no passkey on hand, they are locked out of their own data. Recovery codes let them back
in from the sign-in page with nothing but a code they saved. (Email resets were turned down: every install would need
its own mail server. A deploy setting that prints a reset code was not agreed to and is left out.)

## What

- `users.db` migration 4: `recovery_codes (code_hash PK, user_id, created_at, used_at)`. Only the SHA-256 of the
  normalized code is kept.
- A set is 10 codes, `XXXXX-XXXXX` in Crockford base32 (50 bits each). Typing is forgiving: case, spaces and dashes are
  ignored, O reads as 0 and I/L as 1. Making a set deletes the old one.
- Claiming the server (password or passkey) returns the new owner's codes once; the app shows "Save your recovery
  codes" (Download, Copy, "I've saved these codes", Continue) before opening.
- `POST /auth/setup/check` takes a recovery code where it takes a reset code. The ticket is a reset ticket with
  `via: "recovery"`; the answer says how many codes will be left. Finishing spends the code (once, inside the same
  transaction that checks it), ends every session, and logs `recovery_code_used` and a `signed_in` with method
  `recovery_code`. Wrong codes count against the existing setup rate limits.
- `GET /auth/methods` includes `recoveryCodes: { left, total, createdAt }`. `POST /auth/recovery-codes` (session only;
  refused over plain HTTP to a public address) makes a new set and returns it once.
- Settings → Sign-in: a Recovery codes card ("7 of 10 left, made …", Make new codes with a confirm when codes remain).
- Sign-in: the link is "Use a recovery or reset code"; that page leads with recovery codes and keeps the reset command
  under "No recovery codes?".
- `gmoney users` lists how many codes each user has left.

Accounts that exist already have no codes until they make a set in Settings.

## Not now

Asking again before making new codes (re-auth is a later slice; adding a passkey already needs only a session),
a reminder for accounts with no codes, TOTP (the backlog item; a recovery code should stand in for the TOTP step).
