# Tasks

Spec: [spec.md](spec.md). Five pull requests, in this order; each is useful by itself. Sonnet builds; the reviewer is named on each.

## 1. One calculation (core, server, MCP descriptions; Opus review)

Useful alone: Glen's and MCP's totals stop counting card payments that wait for their other side.

- [x] `report.ts`: the counted rows, `moneyReport`, the list of intervals and presets
- [x] `summarize` on the same walk; the `counted` and `exactCategory` filters; `activityKind` as a SQLite function
- [x] `GET /api/reports/in-and-out`; the summary tools' descriptions
- [x] Tests 1 to 4
- [x] `packages/core/CLAUDE.md`, `apps/server/CLAUDE.md`, `packages/mcp/CLAUDE.md`, `docs/DESIGN.md`

## 2. The report's page (web; Sonnet review)

Useful alone: the whole report, linkable. Until step 3 the sidebar always opens the default settings.

- [x] Route with its query, Reports in the sidebar, the rail and the phone's menu
- [x] Dates, accounts, by; chart; table; lists behind the numbers; phone
- [x] `--spend` in `styles.css`, `tailwind.css` and `docs/agents/ui.md`
- [x] Test 6; compare with the boards at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [x] `apps/web/CLAUDE.md`, `routing.md`, `README.md`, `packages/mcp/src/help.ts`

## 3. Tiles on Today (`users.db`, server, web; Opus review)

- [ ] Migration, the settings routes, `last`
- [ ] The list of reports, the Bars tile in three widths, Pin to Today, tile settings, Remove
- [ ] Test 5; the same comparison with the boards
- [ ] The docs as in step 2, and `docs/mockups/README.md`

## 4. Over time and Running total (web; Sonnet review)

- [ ] Both visuals, "By" in tile settings, the period before
- [ ] No money in, none out, too many bars, dark, phone

## 5. Ask Glen (MCP, AI, web; Opus review)

- [ ] `in_and_out` in place of `net_change` everywhere it's named (Glen's prompt, `AskGlen.tsx`, `README.md`, the server's, MCP's and the eval's tests); `categoryId` and its chip on the report
- [ ] Tiles in answers, with Pin to Today
- [ ] Test 7; the Ask Glen eval before and after
- [ ] `packages/mcp/CLAUDE.md`, `packages/ai/CLAUDE.md`, `help.ts`, `docs/DESIGN.md`

## Later, in the backlog

- Arranging Today
- Pinning a report by asking Glen
