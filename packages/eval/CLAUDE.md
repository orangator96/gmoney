# packages/eval: the scorecard and AI tests

Replays made-up banks through the real import and scores the result; also the AI features' tests, ratings and benchmarks
(`src/ai`, shipped results in `ai-benchmarks.json`).

**Changes here need Opus.** This is the safety net for matching: a wrong change can hide real errors. Never loosen a score or drop a
scenario to get a clean run.

- `pnpm eval --every 1`, `2`, `3` and `5`: every scenario stays clean at all four. They all run before every merge.
- The `orders` columns score store-order matching: a match that pays anything but the charge's own items is wrong. With
  orders replayed as pasted pages, a charge for part of an order may name no items (prices unknown); it's right when its
  order holds what was paid for. Export replays keep the strict rule.
- `pnpm eval --detail` lists the truth ids behind a failure; `--oracle` plays a careful user who answers every suggestion.
- Public entry: `src/index.ts` (scorecard) and `src/ai/index.ts` (AI). It reads core tables directly on purpose, a listed exception.
- The AI tests use a made-up household, never the user's data, unless the user picks their own history (which stays on the machine).
- Tests: `pnpm test packages/eval`.
