import { featureSuggestionRoom, itemsForModel, recordAsked, recordItemGuesses, PROPOSAL_LIMITS, type Ledger, type ProposalItem } from "@gmoney/core";
import { AiError, AiRunner, GUESS_BATCH, RateLimits, guessQuestions, guessRequest, itemRequest, readGuesses, type GuessQuestion } from "@gmoney/ai";

/** Guesses written per command: smaller than what one call may suggest, so each write stays short. */
const PROPOSE_BATCH = 50;

/** The name on a model's guesses. */
const GUESSER = "Glen";
/** The events that mean new rows came in. An edit, an approval or the job's own writes start nothing. */
const IMPORTED = ["transaction.imported", "transaction.reimported", "transaction.restored", "retail.imported"];

export interface GuessJobOptions {
  /** How long after the last trigger a job starts (tests: shorter). */
  delayMs?: number;
  /** Tests: how a rate limit is waited out. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface GuessState {
  /** While a job runs: rows and order items asked about, out of those it has to ask */
  running: { done: number; total: number } | null;
  /** A job is set to start in a moment */
  due: boolean;
  /** Why the last job stopped short, in one line */
  line: string | null;
}

/**
 * Category guesses from a model (docs/specs/2026-12-23-model-category-guesses): one job at a time for a household, in
 * the background, never inside a request. It starts a moment after the last of its triggers: imported rows (seen in the
 * event log here), and whatever calls `poke` (the end of a sync, switching on, permission, a change of model).
 * The answers are proposals, so they are reviewed, undone and dismissed like an assistant's.
 */
export function createGuessJob(ledger: Ledger, runner: AiRunner, opts: GuessJobOptions = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: { ac: AbortController; done: number; total: number } | null = null;
  let again = false;
  let gone = false;
  let line: string | null = null;
  let seen = ledger.latestSeq();

  const poke = () => {
    if (gone) return;
    if (running) {
      again = true;
      return;
    }
    // What stopped the last job short says nothing about the one now coming.
    line = null;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void work();
    }, opts.delayMs ?? 5000);
    timer.unref?.();
  };

  const off = ledger.onCommit((seq) => {
    // A listener that throws would fail the command that just committed.
    try {
      const found = ledger.wroteSince(seen, IMPORTED);
      seen = seq;
      if (found) poke();
    } catch (e) {
      console.error("[guesses] couldn't look for imported rows:", e);
    }
  });

  async function work() {
    const job = { ac: new AbortController(), done: 0, total: 0 };
    const { signal } = job.ac;
    running = job;
    line = null;
    const limits = new RateLimits({ signal, sleep: opts.sleep, what: "guesses" });
    try {
      while (!signal.aborted) {
        const ready = await runner.ready("categorize");
        if (ready.state !== "ready") break;
        const { providerId, model } = ready;
        const by = { providerId, model };
        const rows = ledger.rowsForModel({ notAsked: { feature: "categorize", ...by } });
        const items = itemsForModel(ledger, { notAsked: by });
        job.total = job.done + rows.length + items.length;
        const batch = fitting(guessQuestions(rows), featureSuggestionRoom(ledger.db, GUESSER));
        // Said afresh on every pass: room may be made while items are being asked about.
        line = null;
        if (rows.length && !batch.length) line = `${PROPOSAL_LIMITS.openPerFeature.toLocaleString("en-US")} guesses are waiting for review`;
        // Rows first. Items make no suggestions of their own, so a full room for those doesn't hold them back.
        const asking = batch.length ? null : items.slice(0, GUESS_BATCH);
        if (asking && !asking.length) break;
        const { request, categoryIds } = asking ? itemRequest(ledger, asking) : guessRequest(ledger, batch);
        await limits.space();
        const answer = await limits.run(() => runner.call("categorize", { ...request, signal }));
        // Stopped, or switched off or disallowed while the model was thinking: nothing is written.
        if (signal.aborted || (await runner.ready("categorize")).state !== "ready" || signal.aborted) break;
        const guesses = readGuesses(answer.text, (asking ?? batch).length, categoryIds) ?? [];
        if (asking) {
          recordItemGuesses(ledger, asking.map((item, i) => ({ itemIds: item.itemIds, categoryId: guesses[i] ?? null })), { ...by, callId: answer.callId });
          job.done += asking.length;
          continue;
        }
        const found: ProposalItem[] = batch.flatMap((q, i) => (guesses[i] ? q.ids.map((transactionId) => ({ kind: "category" as const, transactionId, categoryId: guesses[i]! })) : []));
        for (let i = 0; i < found.length; i += PROPOSE_BATCH) {
          ledger.execute({ type: "proposeSuggestions", origin: { kind: "feature", name: GUESSER, model: answer.model, aiCallId: answer.callId }, items: found.slice(i, i + PROPOSE_BATCH) }, "system");
        }
        const asked = batch.flatMap((q) => q.ids);
        recordAsked(ledger, asked, { feature: "categorize", ...by, callId: answer.callId });
        job.done += asked.length;
      }
    } catch (e) {
      if (!signal.aborted) {
        line = e instanceof AiError ? e.message : "Guessing stopped on an error. It tries again after the next sync.";
        if (!(e instanceof AiError)) console.error("[guesses]", e);
      }
    } finally {
      running = null;
      if (again) {
        again = false;
        poke();
      }
    }
  }

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    again = false;
    running?.ac.abort();
  };

  return {
    poke,
    stop,
    state: (): GuessState => ({ running: running && !running.ac.signal.aborted ? { done: running.done, total: running.total } : null, due: !!timer, line }),
    /** Before the household's API is dropped. */
    dispose() {
      gone = true;
      off();
      stop();
    },
  };
}

/** The first `GUESS_BATCH` questions whose rows fit the room left for open guesses; a question too big for it takes what fits. */
function fitting(questions: GuessQuestion[], room: number): GuessQuestion[] {
  const batch: GuessQuestion[] = [];
  for (const q of questions) {
    if (batch.length === GUESS_BATCH || room <= 0) break;
    batch.push(q.ids.length > room ? { ...q, ids: q.ids.slice(0, room) } : q);
    room -= q.ids.length;
  }
  return batch;
}
