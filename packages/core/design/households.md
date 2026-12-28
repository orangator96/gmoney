# core: households, users and roles

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- **Households.** Each household is its own SQLite file, listed in `households.json` in the data folder. Households can
  be cloned (with or without bank connections), and a debug bundle can be opened as a household. Who belongs to which
  household is in `users.db` (beside `households.json`): a `memberships` table of user, household id and role (owner,
  member, view-only). The first claim gives the owner every household; create, clone and "open a file" make the
  person who did it its only owner; removing a household deletes its memberships. A household added by hand or copied in,
  one `users.db` has never seen (`known_households`), goes to the first owner at the next start; one that someone owns,
  or used to own, is never handed over. Households are private from each other, the server owner included: one you're not
  in answers 404, the list shows only yours, and a browser cookie naming it is ignored (you're served your own, so
  someone removed from a household isn't locked out). The cookie is shared by every tab, so each page also sends the
  household it was loaded for in `x-gmoney-household`, and a session whose page shows another one than the cookie picks
  is refused (409 `household_switched`) and the page starts over: a clone has the same ids and versions, so the edit
  would otherwise land in the wrong ledger. Privacy is from other users, not from whoever runs the server, who
  can read the files. Names only need to differ among your own households, so a refused name reveals nobody else's; where a
  name means two (`GMONEY_HOUSEHOLD`), gmoney asks for the id. Nothing inside a household database changes.
- **Roles.** A write needs member, a short list needs owner (bank connections, AI setup, debug bundles, the migration
  decision, renaming, syncing daily, cloning and removing the household), and a short list is personal (sign-in, your own
  AI providers). One middleware checks it (`OWNER_ONLY`, `PERSONAL_WRITES` in `apps/server/src/app.ts`), so a new write
  route needs member without anyone remembering. A token never goes beyond its user's role. Joining by invite,
  Settings → People, a household's members, resetting a sign-in and view only are built
  (`docs/specs/2026-12-21-shared-households/`).
- **People.** Invites are only for new people and only the server owner makes them; someone who already signs in is
  added directly, by exact name unless the server owner is picking from their list. Removing a person deletes every way
  in, their codes, tokens, memberships and AI models (their keys must not go on being used) and keeps the name. The
  server owner can pick the next owner of a household left without one, only from its members, so removal never opens a
  private household.

## Rules and traps

**Households and users**
- One SQLite file per household, listed in `households.json`: the original `ledger.db` is "home", others are `households/<id>.db`.
  Removing one moves its file to `households/removed`. Clones start with daily sync off and every AI feature off.
- `users.db` sits beside them with its own migration list under the same guard, and is never in a debug bundle.
- A household `users.db` has never seen (`known_households`) goes to the first owner at start; one that was ever owned is
  never handed over, so insert memberships only through `addMembership`. Roles are owner, member and view-only; the server
  enforces them (`capScope`, `roleAtLeast`). Households are private from each other, not from whoever runs the server.
- Making a household (`create`, `clone`, `openBundle`, `openFile`) claims its owner before listing it, and on any failure undoes file,
  listing and claim (`undoing` in `households.ts`). The claim goes only once the list no longer names the household.
- **People** (`Users`): invites make new people only (`createInvite`, `useInvite`); `addMember`, `setRole`, `removeMember` and
  `removeUser` take who is asking as `by` and check the right themselves. A household keeps an owner. Removing a person
  promotes only someone already in the household, and returns the households only they were in for the caller to remove
  (`Households.remove`, then `forgetHousehold`). The `invites.kind` column is unused (always `account`).
- `resetOwnerPassword` (the CLI's prompt) takes a hash, ends the owner's sessions and unused reset codes, and keeps every
  other way in.
- **Reset codes**: from the shell (`createResetCode`) or by the server owner for someone else (`createResetLink`,
  `reset_codes.created_by`). Only the second makes `useResetCode` remove passkeys, passwords, recovery codes and tokens.
  The person is told through `pendingResetLink` and `resets` (read from `auth_log`, which must stay).
- `visits` (per person and household) drives what Today calls new. `recordVisit` starts a new visit only after
  `VISIT_GAP_MS` away. The core's read helpers are passed the time and never read `users.db`.
- `report_settings` (per person and household, like `visits`) holds `last`, `tiles` and `budget` (how the person looks at
  the budget, checked by the server's `budget-settings.ts`) as JSON. The server checks their
  shape; the row goes with the person or the household, and `saveReportSettings` refuses a person who isn't a member.
- A removed person keeps their `users` row (`removed_at`); `owner`, `byName` and `list` skip it, `byId` doesn't.
- AI providers live in `users.db`, never in a household; consent stays per household, tied to the provider's `consent_epoch`. A provider's
  key never enters the event log.
- SimpleFIN access URLs are encrypted with AES-256-GCM (`secrets.ts`), using `GMONEY_SECRET_KEY` or `data/secret.key`.

## Why it's built this way

| Choice | Why |
|---|---|
| The server owner can make a one-time reset link for someone who can't sign in (Settings → People) | A lost password is far likelier than misuse. It is one of two ways the server owner can reach a private household through the app (the other is a backup), so it can't happen unnoticed: a link replaces every way in and all API tokens, the person sees a banner while it's waiting, and Settings lists every use. |

## Decided against

| Idea | Why not |
|---|---|
| Invites for people who already sign in | Adding them directly is one step instead of two. The server owner picks from a list; other owners type the exact name, so nobody else learns who has an account. |
