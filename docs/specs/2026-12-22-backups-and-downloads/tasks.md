# Tasks

The boards are approved. Each phase is its own thread and pull request.

## Phase A: backups

- [x] Core: `Backups` makes, checks, lists and deletes; schedule and keep settings (tests 1, 2, 3, 8)
- [x] Core: restore one household, with every failure undone (tests 4, 5, 6)
- [x] Server: routes, roles, the schedule before the sync, busy and `restored` (test 7)
- [x] Web: the Backups part of the section, its dialogs and states, the line on Today, reloading after a restore (test 9)
- [x] Downloads of a whole backup are logged and shown; the privacy lines and DESIGN say so (test 7)
- [x] README: backups, `GMONEY_BACKUPS`, another disk, recovering a server; module `CLAUDE.md` files; DESIGN

## Phase B: downloads

- [ ] Core: CSV, JSON and the gmoney file (tests 10, 11)
- [ ] Core: open a gmoney file as a new household (tests 11, 12)
- [ ] Server: export routes and roles (test 7)
- [ ] Web: the Download part, "Open a file" in Households, and the download button on Transactions
- [ ] README: the formats; module `CLAUDE.md` files; `not-built-yet.md`
