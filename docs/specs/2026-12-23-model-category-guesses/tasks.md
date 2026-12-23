# Tasks

Spec: [spec.md](spec.md). Three pull requests, in this order. Sonnet builds; Opus reviews 1 and 2.

## 1. Guessing (core, ai, server; Opus review)

Not reachable from the screen yet: the feature stays `available: false` until step 3, and tests switch it on.

- [ ] Core: `rowsForModel` with the checks shared with `proposeOne`; the `ai_asked` migration; limits for the `feature` origin; `follow` in `setAiFeature`
- [ ] ai: the feature, the lookup of a followed model, the request builder and answer check
- [ ] Server: the job after changes, its progress and Stop, the preview, the state line
- [ ] Bundle rule, export, backup, clone
- [ ] Tests 1 to 7, 10 and 12; `CLAUDE.md` of core, ai, server and fileimport; `docs/DESIGN.md`

## 2. Testing models (eval, ai, server, CLI; Opus review)

- [ ] The made-up rows, your own rows, Without a model, metrics and ratings
- [ ] Consent for one run in `AiRunner`; results without text; `gmoney ai eval --source history` with a model, and the benchmark
- [ ] The routes: start with a source, results with their misses, Ask for one row
- [ ] Tests 8 to 10; `packages/eval/CLAUDE.md`

## 3. The screen (web; Sonnet review)

- [ ] The feature rows, Test results, consent, Use, and Ask in Compare guesses; `available: true`
- [ ] Test 11; compare with the board at 1440, 1280, 1024 and 390px, light and dark, and by keyboard
- [ ] `apps/web/CLAUDE.md`, `README.md`, `packages/mcp/src/help.ts`, `docs/mockups/README.md`, `BACKLOG.md`
