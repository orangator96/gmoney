import { AiError } from "./adapters/index.ts";

/** A rate limit is waited out, not fatal: this many tries per request, waiting at most this long in all. */
const TRIES = 6;
const WAIT_MAX_MS = 5 * 60_000;

const sleepFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/** The rate limits met over one run of many requests (a test, or a job). */
export class RateLimits {
  private gap = 0; // ms between requests, grown after a rate limit
  private waited = 0; // ms spent waiting, over the whole run

  constructor(private opts: { sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; signal?: AbortSignal; onWait?: (ms: number) => void; what: string }) {}

  private sleep(ms: number) {
    return (this.opts.sleep ?? sleepFor)(ms, this.opts.signal);
  }

  /** Before a request: after a rate limit, space them out so the next ones don't hit it too. */
  async space(): Promise<void> {
    if (this.gap) await this.sleep(this.gap);
  }

  /** Makes a request, trying again after each rate limit. `waitedOnce` runs after each wait. */
  async run<T>(request: () => Promise<T>, waitedOnce?: () => void): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await request();
      } catch (e) {
        if (!(e instanceof AiError && e.code === "rate_limited") || this.opts.signal?.aborted) throw e;
        this.gap = Math.min(Math.max(this.gap * 2, 2000), 15_000);
        // The provider's Retry-After when it gives one, else 5 s, 10 s, 20 s... up to a minute.
        const wait = Math.min(e.retryAfterMs ?? 5000 * 2 ** (attempt - 1), 60_000);
        if (attempt >= TRIES || this.waited + wait > WAIT_MAX_MS) {
          throw new AiError(`The provider kept rate limiting the ${this.opts.what}${this.waited ? ` after waiting ${Math.round(this.waited / 1000)} seconds` : ""}, so it stopped. Free and new accounts often have low limits; try again later or with another model.`, "rate_limited");
        }
        this.opts.onWait?.(wait);
        await this.sleep(wait);
        this.waited += wait;
        if (this.opts.signal?.aborted) throw e;
        waitedOnce?.();
      }
    }
  }
}
