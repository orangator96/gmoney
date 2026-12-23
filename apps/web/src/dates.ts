/** The user's local calendar day as YYYY-MM-DD, from local getters (never toISOString, which is UTC). */
export function localToday(now: Date = new Date()): string {
  return ymd(now.getFullYear(), now.getMonth(), now.getDate());
}

export type DatePreset = "this-month" | "last-month" | "last-90" | "year-to-date" | "this-year";

function ymd(y: number, m0: number, d: number): string {
  const dt = new Date(Date.UTC(y, m0, d));
  return dt.toISOString().slice(0, 10);
}

/** The inclusive range a preset means on a given day (today is YYYY-MM-DD). Last 90 days has no end. */
export function presetRange(preset: DatePreset, today: string): { dateFrom?: string; dateTo?: string } {
  const [y, m] = today.split("-").map(Number);
  const m0 = m - 1;
  switch (preset) {
    case "this-month":
      return { dateFrom: ymd(y, m0, 1), dateTo: ymd(y, m0 + 1, 0) };
    case "last-month":
      return { dateFrom: ymd(y, m0 - 1, 1), dateTo: ymd(y, m0, 0) };
    case "last-90": {
      const d = Number(today.slice(8, 10));
      return { dateFrom: ymd(y, m0, d - 89) };
    }
    case "year-to-date":
      return { dateFrom: `${y}-01-01`, dateTo: today };
    case "this-year":
      return { dateFrom: `${y}-01-01`, dateTo: `${y}-12-31` };
  }
}

/**
 * A stored moment as a local calendar day. Syncs record a bare date ("2026-12-15"); `new Date()` would read that as
 * UTC midnight, which is the evening before in the Americas, so a bare date is taken as that local day, with no time.
 */
function localMoment(value: string): { day: Date; time: Date | null } {
  const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (bare) return { day: new Date(Number(bare[1]), Number(bare[2]) - 1, Number(bare[3])), time: null };
  const t = new Date(value);
  return { day: new Date(t.getFullYear(), t.getMonth(), t.getDate()), time: t };
}

/** Whole local days from `value` to `now` (0 = today). */
export function daysAgo(value: string, now: Date = new Date()): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today.getTime() - localMoment(value).day.getTime()) / 86400000);
}

/**
 * A day the way the app shows every date: 12/21/2026. Takes a stored day (2026-12-21), which is read as written and can't
 * shift, or a full timestamp, which shows as the local day it fell on.
 */
export function showDate(value: string): string {
  const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (bare) return `${bare[2]}/${bare[3]}/${bare[1]}`;
  const [y, m, d] = localToday(new Date(value)).split("-");
  return `${m}/${d}/${y}`;
}

const clock = (t: Date) => t.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** A timestamp with its time: 12/21/2026 6:02 AM. A bare day has no time to show. */
export const showMoment = (value: string) => {
  const { time } = localMoment(value);
  return time ? `${showDate(value)} ${clock(time)}` : showDate(value);
};

/** "6:02 AM" for a moment today (or "today" for a bare date), "yesterday", or the date. */
export function relativeDay(value: string, now: Date = new Date()): string {
  const { time } = localMoment(value);
  const days = daysAgo(value, now);
  if (days <= 0) return time ? clock(time) : "today";
  if (days === 1) return "yesterday";
  return showDate(value);
}

/** What to say about typed text that isn't a day. */
export const BAD_DATE = "That isn't a real date. Use mm/dd/yyyy.";

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** YYYY-MM-DD, or null when there is no such day. */
function realDay(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** The month and day in the year that puts them closest to today (the past one on a tie). */
function nearest(m: number, d: number, today: string): string | null {
  const year = Number(today.slice(0, 4));
  const away = (iso: string) => Math.abs(Date.parse(iso) - Date.parse(today));
  const days = [year - 1, year, year + 1].map((y) => realDay(y, m, d)).filter((x): x is string => !!x);
  return days.sort((a, b) => away(a) - away(b))[0] ?? null;
}

/**
 * Read a typed day: 12/21, 12/21/26, 12/21/2026, 12212026, and also 2026-12-21, "Dec 21", "21 Dec 2025". Without a year,
 * the one closest to today. Returns YYYY-MM-DD, or null when it isn't a real calendar day.
 */
export function parseDay(text: string, today: string = localToday()): string | null {
  const s = text.trim().replace(/,/g, " ").replace(/\s+/g, " ");
  const month = (name: string) => MONTH_NAMES.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const on = (m: number, d: number, year?: string) => (year ? realDay(year.length === 2 ? 2000 + Number(year) : Number(year), m, d) : nearest(m, d, today));
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) return realDay(Number(r[1]), Number(r[2]), Number(r[3]));
  if ((r = /^(\d{2})(\d{2})(\d{4})$/.exec(s))) return on(Number(r[1]), Number(r[2]), r[3]);
  if ((r = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(s))) return on(Number(r[1]), Number(r[2]), r[3]);
  if ((r = /^([A-Za-z]{3,9}) (\d{1,2})(?: (\d{4}))?$/.exec(s))) return on(month(r[1]), Number(r[2]), r[3]);
  if ((r = /^(\d{1,2}) ([A-Za-z]{3,9})(?: (\d{4}))?$/.exec(s))) return on(month(r[2]), Number(r[1]), r[3]);
  return null;
}

/** A moment in the past: "today at 6:02 PM", "yesterday at 6:02 PM", "on 12/21/2026 at 6:02 PM". */
export function momentText(value: string, now: Date = new Date()): string {
  const { time } = localMoment(value);
  const at = time!.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const ago = daysAgo(value, now);
  if (ago === 0) return `today at ${at}`;
  if (ago === 1) return `yesterday at ${at}`;
  return `on ${showDate(value)} at ${at}`;
}

/** When something runs out, for a moment in the next day or so: "today at 4:10 PM", "tonight at 10:10 PM", "tomorrow at 9:10 PM". */
export function expiryText(value: string, now: Date = new Date()): string {
  const at = clock(new Date(value));
  const ahead = -daysAgo(value, now);
  if (ahead === 0) return `${new Date(value).getHours() >= 18 ? "tonight" : "today"} at ${at}`;
  if (ahead === 1) return `tomorrow at ${at}`;
  return `${showDate(value)} at ${at}`;
}
