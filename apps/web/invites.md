# Joining and invites

- `Gate.tsx` owns `#join=` (and a typed code): `Join.tsx` for someone new, a choice for someone signed in. The fragment is dropped as
  soon as the account exists. `NoHousehold.tsx` sits between the Gate and the app, so the app can assume there is a household.
- `#reset=` works like `#join=`, and a link that arrives replaces the other kind. `ResetBanner` looks again on a page change, on window focus and after signing in again over the app, never on a timer (that
  would keep an idle session alive), and is also on the no-household screen.
- An invite's QR code is drawn here (`qrCode.ts`), never by an outside service: the link is a key. Glen covers only the modules in
  `GLEN_ROWS`; after changing `glen-invite.svg`, regenerate them with `scripts/brand/qr-glen-mask.cjs`. Anything shown once
  (`InviteReady`) is in a `Dialog` with `dismiss={false}`.
