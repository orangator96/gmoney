/** Thresholds and windows. Kept together so they can be tuned against the corpus. */
export const MATCH = {
  autoScore: 0.85,
  suggestScore: 0.55,
  uniqueMargin: 0.1,
  windowManual: 4,
  windowPending: 10,
  windowCrossSource: 3,
  /** a day of purchase against another date: one day covers time zones */
  windowPurchase: 1,
  /** same amount and a like description with no purchase day: ask. Six, so a weekly charge is never questioned */
  windowAsk: 6,
  tipMax: 0.35,
  transferWindow: 7,
  transferSuggest: 0.65,
};

export function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Store order matching asks about the same few thousand days millions of times, and reading the text each time was
// most of its cost.
const noons = new Map<string, number>();
function noon(day: string): number {
  let at = noons.get(day);
  if (at === undefined) {
    at = Date.parse(day + "T12:00:00Z");
    if (noons.size < 20_000) noons.set(day, at);
  }
  return at;
}

export function dayDiff(a: string, b: string) {
  return Math.round((noon(b) - noon(a)) / 86_400_000);
}

/**
 * The day of purchase a source states beside the date it posted: SimpleFIN's `transacted_at`, OFX's DTUSER (`user`).
 * Only a day on or shortly before the row's own date counts. `raw` is what the source sent, or its stored JSON.
 */
export function statedPurchaseDay(raw: unknown, date: string): string | null {
  let r: any = raw;
  if (typeof raw === "string") {
    try {
      r = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  let day: string | null = null;
  if (typeof r?.transacted_at === "number" && r.transacted_at > 0 && r.transacted_at < 1e11) {
    day = new Date(r.transacted_at * 1000).toISOString().slice(0, 10);
  } else if (typeof r?.user === "string") {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(r.user);
    const iso = m ? `${m[1]}-${m[2]}-${m[3]}` : "";
    // A month or day out of range doesn't survive the round trip.
    if (m && !Number.isNaN(Date.parse(iso)) && shift(iso, 0) === iso) day = iso;
  }
  if (!day) return null;
  const before = dayDiff(day, date);
  return before >= 0 && before <= MATCH.windowPending ? day : null;
}

export function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
