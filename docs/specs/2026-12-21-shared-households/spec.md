# Login, slice 2b: people, shared households and who changed what

## Goal

More than one person can use one gmoney server. The server owner invites people in person with a one-time code or
link (no email). A household owner shares a household with a role (owner, member, view-only), and anyone can keep a
household of their own that no other user can see in the app, not even the server owner. History says who changed
what: "You", or the other person's name.

The request: share households between users and keep track of who changed what. Two people share one household, while a
third person on the same server keeps their data private.

How that plays out: the server owner makes an invite for the second person, set to join "Home" as an owner, who opens the
link, picks a name, sets a passkey or password, and lands in Home. The server owner makes an invite with no household for
the third, who signs up, sees "Start your own household", and what they create belongs to them alone.

Two phases, one pull request each, both on this spec:

- **Phase A**: people and invites, sharing a household, enforced roles, private households, and undo limited to your
  own actions.
- **Phase B**: names in history and on file imports and re-applies.

## Decisions

Already decided (design doc "Signing in", "Households"; not decided again here): no email; pairing codes and recovery
codes are separate pieces of work (recovery codes are being built elsewhere right now, so this spec only refers to
them); roles are owner / member / view-only in `memberships`; a household you're not in answers 404; households are
private from each other, **not from the server admin**. Nothing in "Decided against" is touched. Better Auth stays out.

Decided in this spec:

- **Server owner** is still `Users.owner()`, the first user. They can't be removed and can't hand the role on (that
  comes later). It is the only role that applies to the whole server. Every other role belongs to one household.
- **Invites are only for new people**: single-use, kept as a SHA-256 hash only, valid for 24 hours, revocable. **Only
  the server owner** can create one. An invite can also carry a household and a role, but only for a household where
  the server owner is an owner.
- **Someone who already signs in here is added directly**, with no invite: any owner of a household picks the person and
  a role, and the household is in that person's top bar from then on. They can leave. The server owner picks from the
  list of people, which ends with "New person" (makes an invite). Any other owner types the person's exact name
  (ignoring case), so nobody but the server owner gets a list of who has an account.
- **Code and link**: the claim's generator, 16 characters of Crockford base32 shown as `XXXX-XXXX-XXXX-XXXX` (80 bits)
  and compared ignoring case and dashes. The app shows the code in large type plus a copyable link
  `<origin>/#join=<code>`. The code sits in the fragment, so it never reaches proxy or server logs. Checking a code
  uses the setup-code rate limits (5 failures per 15 minutes per IP, 20 per hour in total) and the same `insecure` gate
  as setup. The invite dialog also shows a **QR code** of the link with the whole of Glen holding an invitation (`glen-invite.svg`) in the middle, never cropped. gmoney draws it itself, in the
  browser, and never sends the link to an outside service, because the link is a key. Highest error correction (H) and at least version 8 (49 modules), where a Glen 19 modules tall leaves about half of the
  correction unused: only the modules his outline touches are left out (about 10%), not a rectangle. Dark on white in dark mode
  too, with the four-module quiet border, at least 240px wide. A test decodes it.
- **Handing it over**: the dialog is titled "Your gmoney invite is ready" for every invite, without the household's name, and one line says when the invite expires. It doesn't repeat the role just picked or say it
  works once: the owner found that unclear. Copying needs
  a secure page, so on plain HTTP the link is selected for the user to copy, and Share (phones) is shown only where the browser
  has it. At a `localhost` address the dialog asks them to open gmoney at the address others use instead of showing a link
  that only works on that computer. The sign-in page gains "I have an invite code" for a typed code.
- **No passkey note for people who can't act on it**: over plain HTTP the join, sign-in and recovery screens just offer the
  password. "Passkeys need HTTPS." stays only in Settings → Sign-in and tokens, where someone goes to add one. It
  changes a line shown today on the sign-in screens (`SignIn.tsx`), so update DESIGN and README with it.
- **Recovery codes**: a person who joins with an invite gets their own set, on the same screen the owner gets.
- **Using an invite** reuses the setup ticket flow. `POST /auth/setup/check` takes the code and returns
  `purpose: "invite"`. Then `/auth/setup/password` or `/auth/setup/passkey/*` creates the user (name 1–40 characters,
  unique ignoring case, 409 `name_taken`), adds the invite's membership if it has one, and signs them in. If the
  browser already has a session, the join screen says "You're signed in as X. Sign out to make a new account" and does
  nothing until they do.
- **What each role can do** in a household. One rule decides it: a write needs `member`, a short list needs `owner`,
  and a short list is personal.

  | What | view-only | member | owner |
  |---|---|---|---|
  | Every GET except those on `OWNER_ONLY`, the live stream, Ask Glen (`POST /ai/ask`) | yes | yes | yes |
  | Commands (`/commands`, `/commands/batch`, `/batches/:id/undo`), file import (`/import*`, import profiles), `POST /transactions/resolve`, manual sync (`POST /sources/:id/sync`) | 403 `view_only` | yes | yes |
  | Connect a bank (`POST /sources/simplefin`); AI features, settings, evals, Ollama pull (`/ai/features/*`, `/ai/settings`, `/ai/evals*`, `/ai/ollama/pull`); debug bundle (`/debug-bundle*`, every method); migration decision (`POST /migration`); rename, daily sync, clone, remove; adding and changing members | 403 `owner_only` | 403 `owner_only` | yes |
  | Personal, any role: `/auth/*`, AI providers (`/ai/providers*`, kept in `users.db` and owned by the person) | yes | yes | yes |

  The household app puts `role` on the inner API's env, next to `userId`, never in a header. `createApi` checks it in
  one middleware, using `OWNER_ONLY` (path patterns, every method, GETs included: a member can't fetch a bundle or
  eval results by id) and `PERSONAL_WRITES`. Any write route not on either list needs
  `member`, so a new route is covered without anyone remembering to add it.
- **Tokens never go beyond their user's role.** A token's REST rights are the lower of its scope and the role: a
  view-only user's `write` token is refused on writes (403 `view_only`), and owner-only routes check the role whatever
  the scope. On `/mcp` the scope is capped per household: for view-only it is `read`, so suggest and write tools are
  refused by `callTool` and left out of `tools/list`. The shared `GMONEY_MCP_TOKEN` is unchanged (read, as the server
  owner).
- **Membership changes**: any owner can add someone who signs in here, change a member's role, or remove a
  member. Anyone can leave a household. A household always keeps at least one owner: demoting, removing or leaving
  as the last owner is 409 `last_owner`, checked inside `BEGIN IMMEDIATE`. Role changes carry the membership's
  `version` (409 `stale` if it's out of date). Removing someone or a leave also revokes that user's tokens scoped to
  the household (tokens for all of a user's households lose it on their own through `tokenHouseholds`). An `alive`
  check on the live stream also checks the membership, so a removed person's stream closes at its next ping.
- **Private households**: whoever creates a household, clones one or opens a bundle is its only owner, as today. The
  orphan rule (`assignOrphans`) changes: it only gives the server owner households that `users.db` has **never seen**
  (added to `households.json` by hand, or copied in), using a new `known_households` table. A household that someone
  owns, or used to own, is never given to the server owner. Every membership insert records the household as known
  (`addMembership`, and `createOwner`, which inserts memberships with its own SQL today), and `assignOrphans` first
  marks every household that has a membership as known before it looks for orphans, so no insert path can miss one. In the app the server owner can't list, switch to, clone,
  rename or remove a household they aren't in (404, as for anyone), and can't bundle one either: a bundle always comes
  from the caller's own household (the cookie fallback below).
- **What the server owner can do about another person**: see their name, when they were added, their last sign-in and
  how many households they're in (a count, no names), reset their sign-in (below), and remove them. If they are the only owner of a
  household that others share, the server owner picks its new owner as part of the removal. **Removal must never become a
  way into someone's private household**: the new owner can only be someone already in that household, so the server
  owner can pick themselves only if they're a member. The choice shows the other members' names, never the
  household's name or contents. A choice counts only for a household where the removed person is the only owner and
  others are members; any other entry is ignored, so it can't change a role anywhere else. Without a choice for each such household the removal is refused (409 `sole_owner`)
  and nothing changes. Households where they are the only member go with them: removing a person who has any is refused (400
  `confirm_households`) unless the server owner ticks "Also remove their 2 private households", and always needs the
  person's name typed. A household is never left with no members. Removing a household moves its file to
  `households/removed` as it does today. Nothing is ever handed to the server owner without asking. The account
  becomes a tombstone (below). **Their AI models and keys are deleted too**, shared ones included, with only those
  models' usage counts (designed by Claude Opus 5.6: a removed person's key must not go on being billed, and a model
  with a blank key would only look broken). Removal is refused (400 `last_household`), before
  anything changes, if their households are the only ones on the server. If one can't be removed afterwards, the
  answer counts it in `householdsKept` (not `householdsRemoved`), it stops syncing, and the screen says it was left. A household that used one of their models is left with a model it can't use and is never
  switched to another by itself. The Remove dialog says "Their AI models are removed too." only when there are any.
- **Resetting someone's sign-in**: the server owner can make a one-time link for a person who can't sign in (not for
  themselves: they have recovery codes and `gmoney users reset-owner`). It's the existing reset code (an hour, once, a new one
  replaces the last), as `<origin>/#reset=<code>`, handed over in the invite dialog. The server owner could use it to get
  into that person's account and so into their private household. That was accepted, because a lost password is far
  likelier, on the condition that **it can't happen without the person finding out**:
  - Using it replaces every way in: their password, passkeys, recovery codes and **API tokens** go, and their sessions end.
    So the person can't go on signing in as before, unaware, and no token made in between keeps reading their household. They
    get a new set of recovery codes, shown once. A code from the CLI or a recovery code keeps today's behavior: it ends
    sessions and leaves the rest, and makes no new codes.
  - From the moment the link is made, a banner says so on every device where they're signed in, until the link is used or
    expires. They can't dismiss it.
  - **Every use is told, not just the last**, because the server owner could use one link and hand over a second. Settings →
    Sign-in and tokens has a line with date and time for each server-owner link that was used, for good. Right after a reset, the
    screen also names any other use in the last 30 days: "Your sign-in was also reset today at 6:02 PM."
  - Opened while signed in, it asks to sign out first, like an invite, and isn't used up. Making a link is refused over plain
    HTTP at a public address, like recovery codes and tokens.
- **The server's shell is the admin, and the spec says so in plain words.** Household files aren't encrypted on disk,
  so anyone with the data folder or a shell can read every household, private ones included. `gmoney users` already
  lists each user's households and roles, and still does: someone with a shell can see those names anyway. The CLI
  gets nothing new in this slice. "Encryption at rest" (BACKLOG) is what could change this later, with a key per household;
  it isn't designed here. Copy in the app (exact):
  - Creating a household, and under the member list of a household with one member: "You choose who joins this
    household. Whoever runs this server can still read its files and backups." (changed with backups)
  - Settings → People: "You can add and remove people. Their own households aren't shown to you, but backups include them."
- **Adding a household of your own later**: Settings → Households has "Start a new household" (today's "Start empty", renamed) for
  everyone, whatever their role in the open household. It asks for a name and makes them its only owner.
- **A user with no household** (the third person on day one): `GET /households` answers `{ current: null, households: [] }`,
  and other household routes answer 404 `no_household`. The web app shows "Start your own household" with a name field,
  where Glen waves (a welcome moment, the only Glen on that screen).
- **Household names** (added during the build, designed by Claude Opus 5.6): a name has to differ only from the other
  households the caller belongs to, so a refused name never reveals anyone else's. Nothing over HTTP says whether a
  household you're not in exists, by message or status code; so removing is refused when it's **your** only household
  (not the server's). Joining by invite or being added never fails or renames over a clash: a person may be in two households both
  called "Home", and lists that show both tell them apart with a small detail such as the owner's name. Identity is
  always the id. The CLI stops on a `GMONEY_HOUSEHOLD` that matches two and lists the
  ids. The server starts anyway, picks no default from it and logs
  the ids (one person naming a household must never stop the server for everyone) and, over HTTP and `/mcp`, looks the setting and any household name up only among the
  caller's own; a header or `?household=` name matching two of theirs is 400 `ambiguous`.
- **The household cookie**: a `gmoney_household` cookie naming any household the user isn't in (never was, or no
  longer is: the server doesn't tell the two apart) now falls back to their default, as a missing household already
  does, instead of answering 404. Otherwise someone removed from a household would be locked out, and the fallback
  reveals nothing: the request is served from the caller's own household, never the named one. `POST /households/switch` to a household you're not in is still 404.
- **AI usage names**: a provider owner's usage view shows another household's name only if the provider owner is a
  member of it. Otherwise it shows "Another household" (a shared provider used by the third person's household must not reveal
  its name). `householdName(hid)` becomes `householdName(hid, userId)`.
- **Undo is your own** (phase A): `undoAction` refuses an action whose events name another user (409 `not_yours`,
  "Only the person who made this change can undo it."). Events from the same user through a token count as theirs, and
  old `user` events (from before login) can be undone by anyone. Undo stacks stay per tab, so this only ever matters
  for an action id that was sent by hand. Undoing your own change after someone else changed the same field is still
  refused as `undo_conflict`, as it is today. "Undo last import" (`undoBatch`) stays open to any member.
- **Removed people keep their names** (tombstone): `users.removed_at`. Removing someone deletes their passkeys,
  password, sessions, tokens, memberships and unused invites, but keeps their `users` row, so history can still name
  them. Their name stays taken (it is a unique column). `byName`, `list` and sign-in skip removed rows.
- **Names in history** (phase B): core's `history.ts` keeps reading only the household's database. Each entry gets
  `userId` (from `parseActor`, `null` otherwise). The `/transactions/:id/detail` route turns ids into names with a
  `people` callback that the household app passes into `createApi`: `who` is `null` for the viewer ("You") and a name
  for anyone else. An unknown id shows as "Someone" (a bundle opened as a household, or a file copied in from another
  server). A bare `user` actor counts as the server owner. "via <token>" stays as it is: the viewer's own token by name,
  anyone else's as "via an API token" (token names are personal).
- **Imports and re-applies record the person** (phase B): a file import's row events keep the actor `sync`, because
  they are the bank's facts and history still shows them that way. `batch.started` gains `started_by: "user:<id>"`
  (or `user:<id>/token:<tid>`). The history's "Imported" line then reads "Imported from OFX file x.ofx by Dana" (or
  "by you"). A re-apply runs as the caller's actor instead of the bare `user`. SimpleFIN syncs, manual or daily, stay
  `sync`, shown as the bank.

## Affected files

Phase A:

- `packages/core/src/users-migrations.ts`: the next `USERS_MIGRATIONS` version. Recovery codes are being added
  elsewhere at the same time, so use the next free number when building, never edit an applied migration.
- `packages/core/src/users.ts`: invites (`createInvite`, `checkInvite`, `useInvite`, `revokeInvite`, `invites`);
  `members(householdId)`, `setRole`, `removeMember`, `leave` (last-owner rule); `removeUser` (tombstone; `sole_owner`; new owners;
  returns the household ids to remove); `isServerOwner`; `known_households` in `addMembership`, `createOwner` and `forgetHousehold`, and `assignOrphans` marking every household with a membership known first;
  `assignOrphans` limited to households never seen; `ROLE_RANK` and `roleAtLeast`; `capScope(scope, role)`; new
  `AuthLogKind`s; `byName`, `list` and `owner` skip removed users.
- `apps/server/src/auth/routes.ts`: `setup/check` handles invite codes; the setup create steps handle
  `purpose: "invite"`; `GET /auth/status` adds `serverOwner`.
- `apps/server/src/auth/people.ts` (new): the people and invite routes below, mounted under `/auth`, so they are
  session-only automatically.
- `apps/server/src/auth/claim.ts`: export the code generator and normaliser for invites.
- `apps/server/src/households.ts`: `role` on the API env; members routes; owner-only checks on household admin; the
  no-household answers; cookie fallback; `alive` checks membership; `householdName(hid, userId)`; remove-with-user calls
  `households.remove`.
- `apps/server/src/app.ts`: the role middleware (`OWNER_ONLY`, `PERSONAL_WRITES`); passes the caller to `undoAction`.
- `apps/server/src/ai.ts`: `householdName(hid, userId)` in the usage route.
- `apps/server/src/mcp.ts`: `scope: capScope(who.scope, users.roleIn(who.userId, id))`.
- `packages/core/src/undo.ts`, `packages/core/src/ledger.ts`: `undoAction` gets the caller's actor and enforces
  `not_yours`.
- `apps/web/src/Gate.tsx`, `apps/web/src/Join.tsx` (new): the `#join=` screen (new person: name, then passkey or
  password; already signed in: sign out first), and the typed-code screen.
- `apps/web/src/SignIn.tsx`, `apps/web/src/RecoveryCodes.tsx`: "I have an invite code"; no passkey line over plain HTTP; Copy that
  works on plain HTTP.
- `apps/web/src/Households.tsx`, `apps/web/src/HouseholdMembers.tsx` (new): members, roles, adding someone, remove, leave,
  the privacy line; the no-household start screen.
- `apps/web/src/PeopleSettings.tsx` (new): Settings → People, shown to the server owner only (people, open invites,
  invite someone, remove).
- `apps/web/src/App.tsx`, `apps/web/src/TopBar.tsx`, `apps/web/src/api.ts`, `apps/web/src/auth.ts`: role of the current
  household from `GET /households`; a "View only" chip in the top bar; in view-only, hide the main entry points (Add
  transaction, Import, Connect, editing in the table, write sections of Settings); a 403 `view_only` or `owner_only`
  shows one plain message and reloads the role.
- `docs/mockups/People.dc.html`, `Households.dc.html`, `Join.dc.html`, `SharingPhone.dc.html` (new), `docs/mockups/TopBar.dc.html` (View only chip), `docs/mockups/canvas.json`,
  `docs/mockups/README.md`.

Phase B:

- `packages/core/src/history.ts`: `userId` on entries; `startedBy` on the import entry from `batch.started`.
- `packages/core/src/importer.ts`: `ImportOptions.startedBy` written into `batch.started`; `reapplyRecords(…, actor)`.
- `packages/fileimport/src/service.ts`: `commit(token, choices, { actor })`, `updateProfile(…, reapply, actor)`.
- `packages/fileimport/src/bundle.ts`: `started_by` in `SAFE_KEYS` (its value is an actor, already kept as `events.actor`).
- `apps/server/src/app.ts`: pass the actor to import commit and re-apply; detail route names people through
  `opts.people`.
- `apps/server/src/households.ts`: `people` callback (`Users.byId`, the viewer, the server owner for bare `user`).
- `packages/core/src/types.ts`, `apps/web/src/api.ts`: `HistoryEntry` gains `userId` (core) and `who` (API).
- `apps/web/src/TransactionDetail.tsx`: "You" / name / "Someone", "by Dana" on transfers and imports.

Both: `docs/DESIGN.md` (Households, Signing in, Undo), `CLAUDE.md` (Households bullet, Not built yet), `README.md`
(adding people, and what private does and doesn't mean).

## Schema and API changes

`users.db`, next `USERS_MIGRATIONS` version:

```sql
CREATE TABLE invites (id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('account','household')), -- always 'account': household invites were dropped
  household_id TEXT, role TEXT CHECK (role IN ('owner','member','view-only')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  used_at TEXT, used_by TEXT REFERENCES users(id) ON DELETE SET NULL, revoked_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((household_id IS NULL) = (role IS NULL)), CHECK (kind = 'account' OR household_id IS NOT NULL));
CREATE INDEX idx_invites_household ON invites(household_id);
CREATE TABLE known_households (household_id TEXT PRIMARY KEY, first_seen_at TEXT NOT NULL);
INSERT INTO known_households (household_id, first_seen_at)
  SELECT household_id, MIN(created_at) FROM memberships GROUP BY household_id;
ALTER TABLE memberships ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN removed_at TEXT;
```

Reset links need a version of their own after that one, which is already released:

```sql
ALTER TABLE reset_codes ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL; -- null: made by the CLI
```

No household database changes, so there is one format for every edition. `users.db` is never in a debug bundle, so it
needs no `RULES`. The one new event data key, `started_by` (phase B), goes in the bundle's `SAFE_KEYS`. Backups of
the data folder already cover `users.db`.

New `auth_log` kinds (`user_id` = who did it; `data.subject` = the person it was done to): `invite_created`
(`inviteId`, `householdId`, `role`), `invite_revoked`, `invite_used` (`inviteId`, `subject`), `member_added`,
`role_changed` (`householdId`, `from`, `to`), `member_removed`, `member_left`, `user_removed` (`householdsRemoved`:
a count). Never a code. The existing `reset_code_created` and `reset_used` gain `data.by` (the server owner's id) when the server owner made the
link; for these two `user_id` stays the person whose sign-in it is. The lines in Settings need a query per person, since
`authLog()` returns only the newest rows of the whole server.

Routes (all session-only; `/api/auth/*` refuses a Bearer token already):

| Route | Who | What |
|---|---|---|
| `POST /auth/setup/check` `{ code }` | anyone | also takes invite codes: `{ ticket, purpose: "invite", invitedBy, household?: { name, role } }` |
| `POST /auth/setup/password`, `/auth/setup/passkey/*` | ticket | with an invite ticket: `name` required; makes the user and the membership, uses the invite, signs in |
| `GET /auth/status` | anyone | adds `serverOwner: boolean` and `resetLink: { by, expiresAt }` (only while a link made by the server owner is waiting; `by` is a name) to `user` |
| `GET /auth/methods` | signed in | adds `resets: [{ by, at }]`, every server-owner link used on this account, newest first |
| `GET /auth/people` | server owner | `{ people: [{ id, name, createdAt, lastSignIn, households: n, you }], invites: [...] }` (open invites) |
| `POST /auth/invites` `{ householdId?, role? }` | server owner; with a household, they must own it | `{ id, code, expiresAt }`; the code is returned this once |
| `DELETE /auth/invites/:id` | server owner | revokes |
| `GET /auth/people/:id/removal` | server owner, not themselves | what the Remove dialog needs, changing nothing: `{ privateHouseholds: n, shared: [{ id, members: [{ userId, name }] }], aiModels: n }`; `shared` is only households where they are the sole owner, with no names |
| `POST /auth/people/:id/reset` | server owner, not themselves | `{ code, expiresAt }`; the code is returned this once |
| `DELETE /auth/people/:id` `{ confirm, removeHouseholds, newOwners }` | server owner, not themselves | 400 `confirm` comes first, before anything about their households; then tombstone, in one transaction with the role changes; `newOwners` is `{ [householdId]: userId }`, ignored for any household not in `shared`; 409 `sole_owner` with `{ households: [{ id, members: [{ userId, name }] }] }` (no household names) when a shared household would be left without an owner, or a picked person isn't in it; 400 `confirm_households` when they have households of their own and `removeHouseholds` isn't set |
| `GET /households/:id/members` | any member | `[{ userId, name, role, version, you }]` |
| `POST /households/:id/members` `{ userId, role }` or `{ name, role }` | owner; `userId` only from the server owner | adds someone who signs in here; 409 `already_member`; 404 `no_such_person` ("No one here has that name. Whoever runs this server can invite them."), limited with a counter of its own per signed-in person (10 misses per 15 minutes), so guessing names can't block invites or resets |
| `PATCH /households/:id/members/:userId` `{ role, version }` | owner | 409 `last_owner`, 409 `stale` |
| `DELETE /households/:id/members/:userId` | owner, or yourself (leave) | 409 `last_owner` |

Errors: 403 `view_only` ("You can view this household, not change it."), 403 `owner_only` ("Only an owner of this
household can do that."), 400 `bad_code` (unknown, used, revoked or expired invite, all one message: "That invite
doesn't work any more. Ask for a new one."), 404 `no_household`, 409 `not_yours`, 400 `confirm_households`.

## Edge cases

- **Invite used twice at once**: `useInvite` checks `used_at IS NULL` and sets it inside `BEGIN IMMEDIATE`, so the
  second attempt gets `bad_code`. The ticket from `setup/check` doesn't reserve the invite; it is used when the account
  is created.
- **The inviter loses the right before the code is used** (no longer an owner of the household, or the household was
  removed): checked again when the code is used, and the invite is `bad_code`. Removing a household deletes its
  invites (`forgetHousehold`).
- **Name taken, including a removed person's name**: 409 `name_taken` on the create step, and the ticket stays valid
  so they can pick another name.
- **Guessing codes**: 80 bits, plus the setup rate limits shared with claim and reset codes.
- **Last owner**: they can't leave, be demoted or be removed (409 `last_owner`). The Settings controls are disabled
  with the reason.
- **Two owners editing the member list at once**: `version` on memberships gives 409 `stale`, and the list reloads.
- **Demoted to view-only with the app open**: the next write is 403 `view_only`; the app reloads the role, hides the
  entry points and shows the message once. Undo and redo are writes, so they are refused too.
- **Removed while the app is open**: the next request falls back to their default household (or the no-household
  screen), the live stream closes at its next ping, and their tokens scoped to it are revoked.
- **The server owner removes someone who shares a household**: their memberships go and the household stays
  with its other people. If they were its last owner, the server owner picks one of those people as the new owner first.
- **The only owner can't be reached** (lost device, no password): another member can't take over by themselves. The owner
  gets back in with a recovery code or a reset link from the server owner, or the server owner removes them and picks a
  new owner from the members. `gmoney users reset-owner` is for the server owner only.
- **`users.db` deleted** by someone with the data folder: unchanged from slice 1. The next claim owns every household,
  private ones too. The README says so (privacy is from other users, not from whoever holds the files).
- **A household copied in by hand**: never seen, so it goes to the server owner as today. A household moved out of
  `households/removed` by hand is forgotten (`forgetHousehold` removes it from `known_households`), so it goes to the
  server owner too: a deliberate admin act.
- **Migration decision on a shared household**: only an owner can accept it. Members and view-only see "This household
  needs an owner to open it after an upgrade" in place of the buttons.
- **Shared AI provider used by a private household**: its usage counts as today, but the provider owner sees
  "Another household" in place of the name.
- **Undo across people**: your own undo still conflicts field by field with someone else's later edit (409
  `undo_conflict`). Their action can't be undone by you (409 `not_yours`).
- **Bundles and copied files** (phase B): actors stay `user:<uuid>`, which reveals nothing, and their names show as
  "Someone", since a bundle never includes `users.db`.
- **Matching and sync** don't change: `pnpm eval` stays at zero errors at `--every 1/2/3/5` (CI). Phase B only adds a
  key to `batch.started` and an actor to re-applies.

## Acceptance criteria

Phase A:

0. Two people can each have a "Home", and no request's answer depends on a household the caller isn't in.
   Test: `apps/server/test/roles.test.ts`, `packages/core/test/households-names.test.ts`.
1. With an invite from the server owner (carrying Home as owner), a new person picks a name and a password, is
   signed in, and is an owner of Home. Using the code again, after 24 hours, after it's revoked, or after the server
   owner stops owning Home, is `bad_code`. Only the server owner can create an invite (403 for anyone else).
   Test: `apps/server/test/people.test.ts` (new, fake timers).
2. Home's owner adds someone who already signs in, by id (server owner) or exact name (any owner), and Home shows up
   for them with that role. `already_member` for a member, `no_such_person` for an unknown or removed name, 403 for
   `userId` from an owner who isn't the server owner, and a member or view-only person can't add anyone. The 11th
   wrong name in 15 minutes is 429, and codes still work. Test:
   people.test.ts.
3. Walking every route of the household app and `createApi` (from Hono's `routes`) with each role: a view-only session
   gets 403 `view_only` on every non-GET route except `PERSONAL_WRITES`, `/ai/ask` and `OWNER_ONLY` (where
   `owner_only` takes precedence); a member and a view-only
   person get 403 `owner_only` on every method of `OWNER_ONLY` (GETs such as `GET /debug-bundle/:id/part/:n` and
   `GET /ai/evals/running` included) plus household admin; an owner gets neither. Starting a household, switching and leaving work for every role. A view-only user's `write` token gets the same
   result as their session. Test: `apps/server/test/roles.test.ts` (new).
4. On `/mcp`, a view-only user's `suggest` token sees no suggest tools in `tools/list`, and calling one is refused.
   Test: `apps/server/test/mcp.test.ts`.
5. A household created by the third person is 404 for the server owner on switch, `PATCH`, `DELETE`, clone and members, and
   is missing from the server owner's `GET /households`. With the cookie set by hand to the third person's household, the server
   owner's requests (`/debug-bundle`, transactions) are served from the server owner's own household and never contain
   the third person's data. After a restart, `assignOrphans` doesn't give it to the server owner. On a server claimed after the
   migration, a Home that the server owner shared with a second owner and then left is not handed back at the next
   start (and right after a claim, before any restart, `known_households` already lists every household the claim gave the
   server owner: the `createOwner` path). A household added by hand to `households.json` still goes to the server owner.
   Test: `apps/server/test/membership.test.ts`.
6. The last owner can't leave, be demoted or be removed (409 `last_owner`). A second owner can demote the first. A
   stale `version` is 409 `stale`. Removing someone, or a leave, revokes only that user's tokens scoped to the
   household (a new per-user variant of `revokeTokensForHousehold`; other members' tokens keep working), and their
   stream's `alive` turns false. Test: `packages/core/test/users.test.ts`, membership.test.ts.
7. Removing a person who is the last owner of a shared household is 409 `sole_owner`, without household names, unless
   `newOwners` names a current member for each. Naming anyone else, the server owner included, is refused and nothing
   changes. An entry for any other household is ignored: a server owner who is view-only in Robin's household can't become
   its owner by removing someone else. The removal preview changes nothing and names no household. With a valid choice, that member becomes owner and the removal goes through, with a `role_changed` entry. Their AI models, keys and usage counts go; two households that used one are left
   without it and neither switches to another model. With `removeHouseholds`, their
   households with no other members move to `households/removed`; without it, a person who has such a household is
   400 `confirm_households` and nothing changes. Their `users` row stays with `removed_at`, they can't
   sign in, and their name can't be reused. Test: people.test.ts.
8. `undoAction` on another user's action is 409 `not_yours`. The same user's token action can be undone by their
   session. A bare-`user` action can be undone by anyone. Test: `apps/server/test/undo.test.ts`.
9. Smaller rules: a user with no household gets `{ current: null, households: [] }` and 404 `no_household` elsewhere;
   `POST /households/switch` to a household you're not in is 404; `POST /migration` is `owner_only`; the provider
   usage view says "Another household" for one the provider owner isn't in; any member can "Undo last import"
   (`undoBatch`). Test: membership.test.ts, roles.test.ts, `apps/server/test/ai.test.ts`.
10. The `auth_log` has the listed kinds with the doer and subject, and never a code. Test: people.test.ts.
11. A new migration applied to a slice-1 `users.db` fills `known_households` from `memberships`, and no household file
    changes (hash before and after). Test: users.test.ts.
12. In a browser on two devices: invite a second person into Home, who signs up on their phone with a passkey and sees
    Home; invite a third with no household, who creates their own; the server owner's switcher doesn't show it and
    Settings → People shows "1 household" for them; set the second person to view-only and check that the table can't
    be edited and the top bar says View only. Manual check.
12a. The QR code of an invite link decodes back to that exact link, with Glen in the middle, at 240px. Test: a web test that
    renders and decodes it.
12b. On plain HTTP, Copy selects the text and says which keys to press, for the invite link and for recovery codes. At a
    localhost address the invite dialog shows the message instead of a link. "Passkeys need HTTPS." shows in Settings
    and on no sign-in, join or recovery screen. Test: web tests where the logic is a function, otherwise a manual check.
12c. A reset link made by the server owner lets that person set a new password, once and within the hour. Their old password,
    passkeys, recovery codes, API tokens and sessions stop working at that moment and not before, and they get new recovery
    codes. `GET /auth/status` tells their signed-in devices about a waiting link. With two links used one after the other, the
    second reset's screen and `GET /auth/methods` both show the first. Anyone but the server owner gets 403, and so does the
    server owner for themselves or for a removed person. A CLI code or a recovery code still leaves passkeys and tokens alone. Test:
    people.test.ts; the banner and the lines in Settings by hand.

Phase B:

13. History of a row categorized by user B, viewed by user A, says "Dana"; viewed by B, "You". A removed user's
    changes keep their name. An unknown id shows "Someone". A bare `user` shows the server owner's name (or "You" for
    them). Test: `packages/core/test/detail.test.ts` (`userId`), `apps/server/test/transactions.test.ts` (`who`).
14. A file import by B writes `started_by: "user:<B>"` on `batch.started`, and the Imported line says "by Dana". A
    re-apply by B records `user:<B>`. Test: `packages/fileimport/test/` (service), detail.test.ts.
15. A debug bundle of a household with `started_by` events builds (no missing rule) and keeps the key. Test:
    `packages/fileimport/test/bundle.test.ts`.
16. `pnpm eval` stays at zero errors at `--every 1/2/3/5`. CI.

## Out of scope

- Pairing codes for a second device of an existing user; recovery codes (built elsewhere; this spec only refers to
  them); the devices list; re-authentication before sensitive actions; idle lock; PIN; OpenID Connect; login notices.
- Handing the server owner role to someone else.
- Choosing an invite's lifetime.
- An activity feed per household or per person (history stays per transaction).
- Hiding every write control for view-only on every screen beyond the main entry points (the server refuses anyway).
- Encryption at rest, and with it privacy from the server admin (BACKLOG "Encryption at rest").
- Per-user check-in streaks and other per-user preferences.

## Open questions for the owner

Each one has a pick already in the spec; the owner can overrule it.

1. **Invite lifetime**: fixed 24 hours (picked). Alternative: a choice of 1 hour, 24 hours or 7 days.
2. **Can view-only people Ask Glen?** Picked yes: it only reads, though it uses the provider owner's quota. Say no and
   `/ai/ask` joins the member list.
3. **Debug bundles: owner only** (picked). Members already see everything, but a bundle is made to be sent outside the
   household.
4. **When the only owner of a shared household is gone for good**: decided. The server owner removes them and picks a
   new owner from the household's own members. The server owner can also make a one-time
   reset link for someone who can't sign in (see Decisions).
5. **A removed person's name stays reserved** (picked, simplest with the tombstone). Alternative: free it, and history
   shows "Dana (removed)".
6. **Old actions from before sign-in existed** (`user`) are credited to the server owner (picked). Alternative:
   "Someone".
