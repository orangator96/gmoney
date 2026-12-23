import { randomUUID } from "node:crypto";
import { addEvalResult, categoryPaths, discardEvalRun, finishEvalRun, startEvalRun } from "@gmoney/core";
import { AiError, GUESS_BATCH, RateLimits, classify, guessRequest, readGuesses } from "@gmoney/ai";
import { guessCases, MIN_HISTORY_PAYEES, type GuessCase } from "./guess-cases.ts";
import { FATAL, percentile, type EvalMetrics, type EvalRun, type RunSuiteOptions } from "./run-shared.ts";

/**
 * Tests a model's category guesses, in the batches and through the request real use has. An answer is right when it is
 * the row's own category; a parent or sibling is wrong. What is kept per row is ids and category names of made-up rows,
 * or only ids for the person's own, never a description.
 */
export async function runGuessSuite(o: RunSuiteOptions): Promise<EvalRun> {
  const source = o.source ?? "builtin";
  const provider = o.runner.provider(o.providerId);
  if (!provider) throw new AiError("Provider not found.", "refused");
  const { ledger: data, cases: every } = guessCases(source, o.ledger);
  if (source === "history" && every.length < MIN_HISTORY_PAYEES) {
    throw new AiError(`A test on your transactions needs ${MIN_HISTORY_PAYEES} payees with an approved, categorized row; there are ${every.length}.`, "refused");
  }
  const cases = o.limit ? every.slice(0, o.limit) : every;
  const now = o.now ?? (() => new Date());
  const location = await classify(provider.base_url, o.lookup);
  const id = randomUUID();
  startEvalRun(o.ledger, { id, feature: "categorize", provider_id: o.providerId, model: o.model, location, suite: `categorize-${source}-v1`, source, started_at: now().toISOString(), gmoney_version: o.version ?? null });

  // What is kept for a row: ids for the person's own, names for made-up ones, whose ids differ every time.
  const paths = categoryPaths(data.db);
  const kept = (categoryId: string | null) => (categoryId == null || source === "history" ? categoryId : (paths.get(categoryId) ?? null));
  const limits = new RateLimits({ sleep: o.sleep, signal: o.signal, onWait: o.onWait, what: "test" });
  const saved = provider.prices as { input?: number; output?: number } | null;
  const pr = saved && (saved.input != null || saved.output != null) ? saved : (o.prices ?? null);
  let done = 0, right = 0, wrong = 0, none = 0, invalid = 0, timedOut = 0, tin = 0, tout = 0, ms = 0, batches = 0, timedOutBatches = 0;
  const times: number[] = [];
  const summarize = (): EvalMetrics => {
    const n = done || 1;
    const sorted = [...times].sort((a, b) => a - b);
    return {
      cases: cases.length,
      passed: right,
      accuracy: right / n,
      confidentWrong: wrong / n,
      noGuess: none / n,
      invalid: invalid / n,
      timedOut: timedOut / n,
      p50Ms: percentile(sorted, 0.5),
      p95Ms: percentile(sorted, 0.95),
      msPer100: Math.round((ms / n) * 100),
      tokensIn: Math.round(tin / n),
      tokensOut: Math.round(tout / n),
      costPer100: pr && (pr.input != null || pr.output != null) ? (((pr.input ?? 0) * tin + (pr.output ?? 0) * tout) / 1_000_000 / n) * 100 : null,
    };
  };
  const stopped = () => {
    discardEvalRun(o.ledger, id);
    return new AiError("The test was stopped.", "failed");
  };
  o.onProgress?.(0, cases.length);
  for (let at = 0; at < cases.length; at += GUESS_BATCH) {
    if (o.signal?.aborted) throw stopped();
    const batch: GuessCase[] = cases.slice(at, at + GUESS_BATCH);
    const { request, categoryIds } = guessRequest(data, batch, { leaveOut: batch.map((c) => c.payee) });
    await limits.space();
    let t0 = Date.now();
    let guesses: (string | null)[] | null = null;
    let usage = { input: 0, output: 0 };
    let late = false;
    try {
      const r = await limits.run(
        () => o.runner.call("categorize", { ...request, signal: o.signal }, { eval: { providerId: o.providerId, model: o.model, data, allowed: o.allowed } }),
        () => (t0 = Date.now()), // the wait isn't the model's time
      );
      usage = r.usage;
      guesses = readGuesses(r.text, batch.length, categoryIds);
    } catch (e) {
      // Stopped by the person, or a failure every batch would meet: a half-run must not become a rating.
      if (o.signal?.aborted || (e instanceof AiError && FATAL.has(e.code))) {
        discardEvalRun(o.ledger, id);
        throw e;
      }
      late = e instanceof AiError && e.code === "timeout";
      if (late && ++timedOutBatches === batches + 1 && timedOutBatches >= 2) {
        discardEvalRun(o.ledger, id);
        throw new AiError(`The first ${timedOutBatches} requests each ran out of time without an answer, so the test stopped. ${o.model} is too slow to be useful here.`, "timeout");
      }
    }
    if (o.signal?.aborted) throw stopped();
    const took = Date.now() - t0;
    ms += took;
    times.push(took);
    batches++;
    tin += usage.input;
    tout += usage.output;
    batch.forEach((c, i) => {
      const guess = guesses?.[i] ?? null;
      const passed = guess === c.categoryId;
      const missed = !!guess && !passed;
      if (passed) right++;
      else if (missed) wrong++;
      else if (guesses) none++;
      else invalid++;
      if (late) timedOut++;
      // Time and tokens are the batch's, shared over its rows.
      addEvalResult(o.ledger, id, { case_id: c.id, passed, confident: missed, invalid: !guesses, latency_ms: Math.round(took / batch.length), tokens_in: Math.round(usage.input / batch.length), tokens_out: Math.round(usage.output / batch.length), output: { guess: kept(guess), right: kept(c.categoryId) } }, true);
    });
    done += batch.length;
    o.onProgress?.(done, cases.length, summarize());
  }
  const metrics = summarize();
  finishEvalRun(o.ledger, id, metrics, now().toISOString());
  return { id, feature: "categorize", providerId: o.providerId, model: o.model, source, metrics };
}
