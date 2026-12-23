# Tasks

Spec: [spec.md](spec.md). Two pull requests, in this order, once the board is approved. Sonnet builds.

## 1. The switch (core, server; Opus review: sign-in and a migration)

- [ ] Core: the `server_settings` migration, reading and setting `mcp` in `users.ts`, the `auth_log` entries
- [ ] Server: `mcpEnabled(users)`, the two routes, the start log
- [ ] Tests 1 to 5; `CLAUDE.md` of core and server; `docs/DESIGN.md` (the MCP server, the tables)
- [ ] `README.md`: what `GMONEY_MCP` means now

## 2. The block (web; Sonnet review)

Start after step 3 of `docs/specs/2026-12-23-model-category-guesses` is merged: it changes the same page.

- [ ] The block, Connect, Copy it now with tabs, the link and the line in Sign-in and tokens
- [ ] Test 6; compare with the board at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [ ] `apps/web/CLAUDE.md`, `README.md` (turning it on is a switch), `packages/mcp/src/help.ts` (the sign-in topic), `docs/mockups/README.md`, `BACKLOG.md`
