// In-memory fixed-window counters, reset by a restart. The limits are the ones in the login spec.
type Entry = { count: number; resetAt: number };

export class Window {
  private map = new Map<string, Entry>();
  constructor(readonly max: number, readonly windowMs: number) {}

  private live(key: string, now: number) {
    const e = this.map.get(key);
    if (e && e.resetAt <= now) {
      this.map.delete(key);
      return undefined;
    }
    return e;
  }
  /** Seconds to wait when the key is over its limit, else 0. */
  retryAfter(key: string, now = Date.now()): number {
    const e = this.live(key, now);
    return e && e.count >= this.max ? Math.max(1, Math.ceil((e.resetAt - now) / 1000)) : 0;
  }
  /** Counts one failure (or one request, for limits that count requests). */
  hit(key: string, now = Date.now()) {
    const e = this.live(key, now);
    if (e) e.count++;
    else this.map.set(key, { count: 1, resetAt: now + this.windowMs });
    if (this.map.size > 10_000) for (const [k, v] of this.map) if (v.resetAt <= now) this.map.delete(k);
  }
  clear(key: string) {
    this.map.delete(key);
  }
}

const MIN = 60_000;
export function createLimits() {
  return {
    setupIp: new Window(5, 15 * MIN),
    setupTotal: new Window(20, 60 * MIN),
    passwordName: new Window(10, 15 * MIN),
    passwordIp: new Window(20, 15 * MIN),
    // Wrong names when an owner adds someone, per signed-in person. Its own count, so guessing names can't block codes.
    nameMiss: new Window(10, 15 * MIN),
    passkeyOptions: new Window(30, MIN),
    passkeyVerify: new Window(20, 15 * MIN),
    // Failed Bearer tokens (bad format, bad checksum, unknown), shared by /api and /mcp.
    bearerIp: new Window(20, 15 * MIN),
  };
}
export type Limits = ReturnType<typeof createLimits>;
