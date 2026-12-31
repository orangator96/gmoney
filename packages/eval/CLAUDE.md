# packages/eval: the scorecard and AI tests

Replays made-up banks through the real import and scores the result; also the AI features' tests, ratings and benchmarks
(`src/ai`, shipped results in `ai-benchmarks.json`).

What this module is and why: [DESIGN.md](DESIGN.md).

**Changes here need Opus.** This is the safety net for matching: a wrong change can hide real errors. Never loosen a score or drop a
scenario to get a clean run.

- `pnpm eval --every 1`, `2`, `3` and `5`: every scenario stays clean at all four. They all run before every merge.
- The `orders` columns score store-order matching: a match that pays anything but the charge's own items is wrong. With
  orders replayed as pasted pages, a charge for part of an order may name no items (prices unknown); it's right when its
  order holds what was paid for. Export replays keep the strict rule.
- `pnpm eval --detail` lists the truth ids behind a failure; `--oracle` plays a careful user who answers every suggestion.
- `replay(..., { files: true })` also imports files dated by the day of purchase; their rows carry their truth id in
  `raw`, which is how `truthMap` reads a record without an id.
- A scenario's `files` are imported when due, dated the day posted, with their truth id and layout in `raw`.
- Public entry: `src/index.ts` (scorecard) and `src/ai/index.ts` (AI). It reads core tables directly on purpose, a listed exception.
- The AI tests use a made-up household, never the user's data, unless the user picks their own history. A test on their own
  rows sends those rows to the model being tested, so a cloud provider needs the feature's permission or a yes for that run.
- **Category guesses** (`guess-cases.ts`, `run-guesses.ts`): `runSuite` with `categorize` asks in the batches and through the
  request real use has (`guessRequest`), with the batch's payees left out of the examples. `source` is `builtin` (60 made-up
  rows on their own made-up ledger) or `history` (the newest approved row of up to 100 payees, at least 20). Right means the
  row's own category; a parent or sibling is wrong. What is kept per row is ids for the person's rows, names for made-up
  ones, never a description. `withoutModel` is the similar-rows guess on the same rows with each payee left out, worked out
  on the spot.
- **Ratings** (`ratings.ts`): category guesses need 75% right and 15% wrong or less for Good, 55% right for Okay. A run on the
  person's rows counts before a made-up one, then shipped benchmarks. The limits are a first guess, not yet checked against
  real runs.
- Tests: `pnpm test packages/eval`.
