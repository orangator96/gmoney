# Tasks: people, shared households and who changed what

Spec: `docs/specs/2026-12-21-shared-households/spec.md`. Built as several small pull requests; phase A (`feature/shared-households`),
then phase B (`feature/history-names`), each merged after review.

## Phase A: people, invites, roles, private households

- [x] Mockup first: add `docs/mockups/People.dc.html` (Settings → People for the server owner; Settings → Households
      members list with roles, invite, remove, leave and the privacy line; the `#join=` screen for a new person; the
      no-household "Start your own household" screen with Glen waving, the only Glen on it).
      Add the View only chip to `TopBar.dc.html`. Made-up names only. Update `canvas.json` and `docs/mockups/README.md`;
      check the canvas wasn't edited by hand before publishing.
- [x] `users-migrations.ts`: the next free `USERS_MIGRATIONS` version (check whether recovery codes took one first)
      with `invites`, `known_households` (filled from `memberships`), `memberships.version`, `users.removed_at`.
- [x] `users.ts`: `ROLE_RANK`, `roleAtLeast`, `capScope`; `byName`, `list` and `owner` skip removed
      users; `isServerOwner`.
- [x] `users.ts`: `addMembership` and `createOwner` record `known_households` (and `assignOrphans` marks every household
      with a membership known first); `forgetHousehold` also deletes its invites and its `known_households` row;
      `assignOrphans` only for households never seen.
- [x] `users.ts`: a per-user `revokeTokensForHousehold`.
- [x] `users.ts`: invites (`createInvite`, `checkInvite`, `useInvite` in `BEGIN IMMEDIATE`, `revokeInvite`, `invites`),
      with the inviter's right checked again when the code is used.
- [x] `users.ts`: `members`, `setRole` (version, last owner), `removeMember` and `leave` (last owner; revoke scoped
      tokens), `removeUser` (tombstone, `sole_owner`, `newOwners` from current members only and only for households they alone own, returns the households to remove). auth_log entries for each.
- [x] `auth/claim.ts`: export the code generator and normaliser. `auth/routes.ts`: invite codes in `setup/check`,
      invite tickets in the setup create steps (name required, membership, use the invite), `serverOwner` in status.
- [x] `auth/people.ts` (new), mounted under `/auth`: people list, invites create/list/revoke, the read-only removal preview,
      remove person (typed confirm; remove their own households through `households.remove`).
- [x] `households.ts`: members routes (add by id for the server owner, by exact name for other owners, with its own wrong-name counter).
- [x] `households.ts`: pass `role` on the API env; owner-only on rename, daily sync, clone, remove and
      `POST /migration`; `{ current: null, households: [] }` and 404 `no_household`; cookie fallback for a household
      you aren't in (never was or no longer are), served from your own; `alive` checks membership; `householdName(hid, userId)`.
- [x] `app.ts`: role middleware with `OWNER_ONLY` and `PERSONAL_WRITES` (writes need member by default); `ai.ts` usage
      names; `mcp.ts` caps the scope by role.
- [x] `undo.ts` / `ledger.ts`: `undoAction` takes the caller's actor and refuses another user's action
      (`not_yours`); bare `user` allowed.
- [x] Web: `Join.tsx` and the Gate's `#join=` handling (new person; already signed in asks them to sign out);
      typing a code, from "I have an invite code" on the sign-in page.
- [x] Reset someone's sign-in, server: `reset_codes.created_by` (a new `USERS_MIGRATIONS` version); a server-owner code replaces
      password, passkeys, recovery codes and API tokens in one transaction and returns new recovery codes;
      `POST /auth/people/:id/reset`; `resetLink` in `/auth/status`; `resets` in `/auth/methods`. `/setup/passkey/options` excludes no old
      passkey for this kind, since they're about to go.
- [x] Reset someone's sign-in, web: the dialog, the banner, `#reset=` in the Gate (sign out first when signed in), "also reset" after
      a reset, and the lines in Settings.
- [x] Web: the invite dialog: QR code drawn in the browser with `glen-invite.svg`, and a test that decodes it; copy that works on
      plain HTTP (recovery codes too); Share only where the browser has it; the localhost message.
- [x] Web: "Passkeys need HTTPS." only in Settings, not in `SignIn.tsx`; update DESIGN and README.
- [x] Web: "Start empty" becomes "Start a new household", for every role.
- [x] Web: `HouseholdMembers.tsx` in Settings → Households (list, role select, add someone from the list or by name, "New person" makes an invite,
      remove, leave, last-owner reasons, the privacy line). (The no-household start screen came with `Join.tsx`.)
- [x] Web: `PeopleSettings.tsx` (server owner only): people with last sign-in and household count, open invites,
      invite someone (optionally into one of your households with a role), remove with typed name and the "Also
      remove their N private households" tick, and a new owner per household they alone own, from
      `GET /auth/people/:id/removal`.
- [x] Web: role of the current household from `GET /households`; View only chip in `TopBar.tsx`; hide Add transaction,
      Import, Connect, table editing and Settings write sections in view-only; one message for 403 `view_only` /
      `owner_only`, then reload the role; migration screen for non-owners.
- [x] Tests: `packages/core/test/users.test.ts` (invites, last owner, tombstone, orphans, migration);
      `packages/core/test/people.test.ts`, `apps/server/test/people.test.ts` (new), `remove-person.test.ts`, `reset-link.test.ts`, `roles.test.ts` (new, every route by role, token cap),
      `membership.test.ts` (private households, cookie fallback), `mcp.test.ts` (view-only scope cap),
      `undo.test.ts` (`not_yours`); update `auth-routes.test.ts` for the new routes.
- [x] Docs: `docs/DESIGN.md` (Households bullet: invites, roles, private households, orphan rule; Signing in: move
      "members, invites and enforced roles" from later slices to built; Undo: own actions only); `CLAUDE.md`
      (Households bullet; Not built yet list); `README.md` (adding people; resetting someone's sign-in, and that it can open their account but never unnoticed; what private means and doesn't: the
      server's files are readable by whoever runs it, see Encryption at rest).
- [x] Checks: `pnpm typecheck`, tests and the scorecard at `--every 1/2/3/5`, run locally (CI couldn't run); the manual
      check in acceptance criterion 12.

## Phase B: names in history, imports and re-applies

- [x] `history.ts`: `userId` on every entry; `startedBy` on the Imported entry from `batch.started`. `types.ts`:
      `HistoryEntry.userId`.
- [x] `importer.ts`: `ImportOptions.startedBy` written as `started_by` on `batch.started`; `reapplyRecords` takes the
      actor. `fileimport/service.ts`: `commit(…, { actor })`, `updateProfile(…, reapply, actor)`.
- [x] `bundle.ts`: `started_by` in `SAFE_KEYS`.
- [x] Names come from `users.byId`, which includes removed people. `households.ts`: the `people` callback (viewer, server
      owner for bare `user`, "Someone" for unknown). `app.ts`: actor into import commit and re-apply; `who` on the
      detail route.
- [x] Web: `api.ts` `HistoryEntry.who`; `TransactionDetail.tsx` shows You / name / Someone, "by Dana" on transfers and
      imports; others' tokens as "via an API token".
- [x] Tests: `packages/core/test/detail.test.ts`, `apps/server/test/people.test.ts`, fileimport service and
      `bundle.test.ts`.
- [x] Docs: `docs/DESIGN.md` (event log: `started_by`; Signing in: telling users apart in history is built);
      `CLAUDE.md` (Not built yet: drop per-user history).
- [x] Checks: `pnpm typecheck`, tests and the scorecard at `--every 1/2/3/5`, run locally (CI couldn't run); the manual
      check in acceptance criterion 12.
