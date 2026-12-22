export function addDays(date: string, n: number): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86_400_000);
}

/** Noon UTC on the date, as unix seconds: how the mock reports dates to SimpleFIN clients. */
export function toEpoch(date: string): number {
  return Math.floor(Date.parse(date + "T12:00:00Z") / 1000);
}

export function fromEpoch(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

export function dayOfWeek(date: string): number {
  return new Date(date + "T12:00:00Z").getUTCDay();
}

/** Next business day on or after date (skips Sat/Sun; no holiday calendar). */
export function businessDay(date: string): string {
  let d = date;
  while (dayOfWeek(d) === 0 || dayOfWeek(d) === 6) d = addDays(d, 1);
  return d;
}

export function addBusinessDays(date: string, n: number): string {
  let d = date;
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    if (dayOfWeek(d) !== 0 && dayOfWeek(d) !== 6) left--;
  }
  return d;
}

export function dateRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}
