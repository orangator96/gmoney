/** Thresholds and windows. Kept together so they can be tuned against the corpus. */
export const MATCH = {
  autoScore: 0.85,
  suggestScore: 0.55,
  uniqueMargin: 0.1,
  windowManual: 4,
  windowPending: 10,
  windowCrossSource: 3,
  tipMax: 0.35,
  transferWindow: 7,
  transferSuggest: 0.65,
};

export function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dayDiff(a: string, b: string) {
  return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86_400_000);
}

export function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
