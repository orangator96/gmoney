# Tasks

Spec: [spec.md](spec.md), and from step 6 on [ring.md](ring.md), [stacked-bars.md](stacked-bars.md), [money-flow.md](money-flow.md), [what-changed.md](what-changed.md), [play.md](play.md) and [year-in-review.md](year-in-review.md). Twelve pull requests, in this order; each is useful by itself. Sonnet builds; the reviewer is named on each.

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

## 3. Tiles on Today (core, `users.db`, server, web; Opus review)

- [x] The preset Year to date (`year-to-date`), and "All" as the label of `all-time`, in the core, the address and the labels, here and in Transactions' dates; tests 4 and 6 for them, and its period before
- [x] Migration, the settings routes, `last`
- [x] The list of reports, the Bars tile in three widths, Pin to Today, tile settings, Remove
- [x] Test 5; the same comparison with the boards
- [x] The docs as in step 2, and `docs/mockups/README.md`

## 4. Over time and Running total (web; Sonnet review)

- [x] Both visuals, "By" in tile settings, the period before
- [x] No money in, none out, too many bars, dark, phone

## 5. Ask Glen (MCP, AI, web; Opus review)

- [x] `in_and_out` in place of `net_change` everywhere it's named (Glen's prompt, `AskGlen.tsx`, `README.md`, the server's, MCP's and the eval's tests); `categoryId` and its chip on the report
- [x] Tiles in answers, with Pin to Today
- [x] Test 7
- [ ] The Ask Glen eval before and after (needs a reachable model)
- [x] `packages/mcp/CLAUDE.md`, `packages/ai/CLAUDE.md`, `help.ts`, `docs/DESIGN.md`

## 6. The ring, and going inside a category (core, server, web; Opus review)

- [x] `payees` and `chart` in the core's `ReportSettings`, `parseReportSettings` (it drops what it doesn't know) and the address; the visuals `stacked` and `flow` and the report `money-flow` in the server's check of tiles; `last` without a category; "More than 62 bars"
- [x] `detail` in `moneyReport` and its route (payees, amounts per interval, the whole); `"none"` in `payeeIds`
- [x] The ring's card, pointing, choosing a category, payees at the deepest level
- [x] The way back out, in place of the category chip: the row that sticks, the ring's middle, Back, Escape; checked on a phone's size, scrolled down
- [x] The large page (`view=ring`), history entries, phone
- [x] The Payees switch and the outer ring
- [x] The six colors in `styles.css`, `tailwind.css` and `docs/agents/ui.md`
- [x] `ring.md`'s tests; compare with the boards at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [x] `packages/core/CLAUDE.md`, `apps/server/CLAUDE.md`, `apps/web/CLAUDE.md`, `routing.md`, `help.ts`

## 6b. Stacked bars (web; Sonnet review)

- [x] The switch, the bars, going inside, phone
- [x] The tile's visual `stacked`, and pinning it
- [x] `stacked-bars.md`'s tests; the same comparison with the boards
- [x] `apps/web/CLAUDE.md`, `README.md`, `help.ts`

## 7. Money flow (web; Sonnet review)

- [x] The tabs; the report's page and its layout function; going inside; the Payees switch; phone
- [x] Its tile
- [x] `money-flow.md`'s tests; the same comparison with the boards
- [x] `apps/web/CLAUDE.md`, `README.md`, `help.ts`

## 8. What changed: the numbers (core, server, MCP; Opus review)

Useful alone: Glen can say why spending changed.

- [x] The two ranges, `whatChanged`, its route; `against` in a report's settings and the server's check of them
- [x] The `what_changed` tool and Glen's prompt (its tile comes with step 9)
- [x] `what-changed.md`'s tests 1 to 4; test 6 as a question in the Ask Glen eval
- [ ] The Ask Glen eval before and after (needs a reachable model)
- [x] The three packages' `CLAUDE.md`, `help.ts`, `README.md`

## 9. What changed: the page (web; Sonnet review)

- [x] The tab, Against, the steps chart, the table, phone, the tile, also in Glen's answer
- [x] Test 5; compare with the boards at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [x] `apps/web/CLAUDE.md`, `routing.md`, `help.ts`

## 10. Motion and Play (web; Sonnet review)

- [x] The glide between states, on every report (its own pull request, before the player)
- [x] The player on In and out and Money flow
- [x] `play.md`'s tests; reduced motion; a real phone's size and a slow processor (6x in the browser's tools)
- [x] `docs/agents/ui.md` (motion), `apps/web/CLAUDE.md`, `help.ts`

## 11. Year in review (web; Sonnet review)

- [ ] The rules as plain functions, the cards, the year's menu
- [ ] `year-in-review.md`'s tests; phone, dark, keyboard
- [ ] `README.md`, `help.ts`

## Later, in the backlog

- A calendar of spending by day

- Arranging Today
- Pinning a report by asking Glen
