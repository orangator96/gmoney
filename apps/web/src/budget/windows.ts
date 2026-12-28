/**
 * The periods the budget list can show (docs/specs/2026-12-24-envelopes, "What the list shows"). A period is only a
 * window for looking; the server works out what each holds. Days are YYYY-MM-DD.
 */
import { showDate } from "../dates.ts";

export const SHOW_BY = [
  { id: "30-days", label: "Last 30 days" },
  { id: "week", label: "Week" },
  { id: "two-weeks", label: "Two weeks" },
  { id: "half-month", label: "Twice a month" },
  { id: "month", label: "Month" },
  { id: "quarter", label: "Quarter" },
  { id: "year", label: "Year" },
] as const;
export type ShowBy = (typeof SHOW_BY)[number]["id"];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY = 86_400_000;

const iso = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
const parts = (day: string): [number, number, number] => [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))];
const add = (day: string, n: number) => {
  const [y, m, d] = parts(day);
  return iso(y, m, d + n);
};

export interface Period {
  from: string;
  to: string;
  label: string;
}

/** The period `back` steps before the one `today` is in. Weeks start on Sunday, two weeks on every other Monday. */
export function period(showBy: ShowBy, today: string, back = 0): Period {
  const [y, m, d] = parts(today);
  const range = (from: string, to: string, label = `${showDate(from)} to ${showDate(to)}`): Period => ({ from, to, label });
  switch (showBy) {
    case "30-days": {
      const to = add(today, -30 * back);
      return range(add(to, -29), to);
    }
    case "week": {
      const from = add(today, -new Date(Date.parse(today)).getUTCDay() - 7 * back);
      return range(from, add(from, 6));
    }
    case "two-weeks": {
      // Counted from Monday, 01/05/1970.
      const since = Math.round((Date.parse(today) - Date.parse("1970-01-05")) / DAY);
      const from = add(today, -(since % 14) - 14 * back);
      return range(from, add(from, 13));
    }
    case "half-month": {
      const half = m * 2 + (d > 15 ? 1 : 0) - back;
      const month = Math.floor(half / 2);
      return half - month * 2 ? range(iso(y, month, 16), iso(y, month + 1, 0)) : range(iso(y, month, 1), iso(y, month, 15));
    }
    case "month": {
      const from = iso(y, m - back, 1);
      const [fy, fm] = parts(from);
      return range(from, iso(y, m - back + 1, 0), `${MONTHS[fm]} ${fy}`);
    }
    case "quarter": {
      const start = m - (m % 3) - 3 * back;
      const from = iso(y, start, 1);
      const [fy, fm] = parts(from);
      return range(from, iso(y, start + 3, 0), `${MONTHS[fm]!.slice(0, 3)} to ${MONTHS[fm + 2]!.slice(0, 3)} ${fy}`);
    }
    case "year":
      return range(`${y - back}-01-01`, `${y - back}-12-31`, String(y - back));
  }
}
