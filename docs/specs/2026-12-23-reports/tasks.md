# Tasks

Spec: [spec.md](spec.md), and for steps 6 and 7 [ring.md](ring.md) and [money-flow.md](money-flow.md). Seven pull requests, in this order; each is useful by itself. Sonnet builds; the reviewer is named on each.

## 1. One calculation (core, server, MCP descriptions; Opus review)

Useful alone: Glen's and MCP's totals stop counting card payments that wait for their other side.

- [x] `report.ts`: the counted rows, `moneyReport`, the list of intervals and presets
- [x] `summarize` on the same walk; the `counted` and `exactCategory` filters; `activityKind` as a SQLite function
- [x] `GET /api/reports/in-and-out`; the summary tools' descriptions
- [x] Tests 1 to 4
- [x] `packages/core/CLAUDE.md`, `apps/server/CLAUDE.md`, `packages/mcp/CLAUDE.md`, `docs/DESIGN.md`

## 2. The report's page (web; Sonnet review)

Useful alone: the whole report, linkable. Until step 3 the sidebar always opens the default settings.

- [ ] Route with its query, Reports in the sidebar, the rail and the phone's menu
- [ ] Dates, accounts, by; chart; table; lists behind the numbers; phone
- [ ] `--spend` in `styles.css`, `tailwind.css` and `docs/agents/ui.md`
- [ ] Test 6; compare with the boards at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [ ] `apps/web/CLAUDE.md`, `routing.md`, `README.md`, `packages/mcp/src/help.ts`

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

## 6. The ring, and going inside a category (core, web; Opus review)

- [ ] `detail` in `moneyReport` and its route (payees, amounts per interval, the whole); `"none"` in `payeeIds`
- [ ] The ring's card, pointing, choosing a category, payees at the deepest level
- [ ] The large page (`view=ring`), history entries, phone
- [ ] The six colors in `styles.css`, `tailwind.css` and `docs/agents/ui.md`
- [ ] `ring.md`'s tests; compare with the boards at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [ ] `packages/core/CLAUDE.md`, `apps/web/CLAUDE.md`, `routing.md`, `help.ts`

## 7. Money flow (web; Sonnet review)

- [ ] The tabs; the report's page and its layout function; phone
- [ ] Its tile
- [ ] `money-flow.md`'s tests; the same comparison with the boards
- [ ] `apps/web/CLAUDE.md`, `README.md`, `help.ts`

## Later, in the backlog

- Arranging Today
- Pinning a report by asking Glen
