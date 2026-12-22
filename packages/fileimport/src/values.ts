// Reading text, dates and amounts the way banks write them.
import { createHash } from "node:crypto";

/**
 * Bytes to text. A UTF-8 byte order mark or valid UTF-8 wins; an OFX header that names a
 * Windows code page, or bytes that aren't valid UTF-8, are read as Windows-1252 (which is a
 * superset of Latin-1 for printable characters).
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 400));
  const charset = /CHARSET:\s*(\S+)/i.exec(head)?.[1];
  const declaredUtf8 = /encoding="utf-8"/i.test(head) || /ENCODING:\s*UTF-?8/i.test(head);
  if (!declaredUtf8 && charset && /^(1252|ISO-8859-1|8859-1|LATIN1|WINDOWS-1252)$/i.test(charset)) return new TextDecoder("windows-1252").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export function sha(s: string, len = 16) {
  return createHash("sha256").update(s).digest("hex").slice(0, len);
}

export function last4Of(s: string | undefined | null): string | undefined {
  // A model year that starts a name ("2014 Odyssey", a car loan) is not part of an account number.
  const digits = (s ?? "").replace(/^\s*(19|20)\d\d(?=\s+\D)/, "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : undefined;
}

// ---------- amounts ----------

export type Decimal = "." | ",";

/**
 * "$1,234.56", "(12.34)", "12.34-", "-12,34" (with decimal ","), "1.234,56", "12.34 DR", "USD 5.00".
 * Returns signed integer cents, or null when the text isn't an amount. No floating point.
 */
export function parseAmount(text: string, decimal: Decimal = "."): number | null {
  let s = (text ?? "").trim();
  if (!s) return null;
  let negative = false;
  const drcr = /\s*\b(DR|CR)\.?$/i.exec(s);
  if (drcr) {
    negative = drcr[1].toUpperCase() === "DR";
    s = s.slice(0, drcr.index);
  }
  if (/^\(.*\)$/.test(s)) {
    negative = !negative;
    s = s.slice(1, -1);
  }
  s = s.replace(/[\s  ']/g, "").replace(/^(USD|EUR|GBP|CAD|AUD)/i, "").replace(/(USD|EUR|GBP|CAD|AUD)$/i, "");
  s = s.replace(/^[$€£¥]|[$€£¥]$/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  else if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  s = s.replace(/^[$€£¥]/, "");
  const thousands = decimal === "." ? "," : ".";
  if (decimal === "," && /^\d+\.\d{1,2}$/.test(s) && !s.includes(",")) {
    // a column that uses "," mostly can still hold a plain "12.50"
  } else {
    s = s.split(thousands).join("");
    if (decimal === ",") s = s.replace(",", ".");
  }
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const whole = m[1] || "0";
  let frac = (m[2] ?? "").padEnd(2, "0");
  // Round half away from zero past two places (some exports print 4 decimals).
  let cents = Number(whole) * 100 + Number(frac.slice(0, 2));
  if (frac.length > 2 && Number(frac[2]) >= 5) cents += 1;
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

/** Which decimal separator a column of amounts uses. */
export function detectDecimal(values: string[]): Decimal {
  let comma = 0;
  let dot = 0;
  for (const v of values) {
    const s = v.replace(/\s*(DR|CR)\.?$/i, "").replace(/[)\-+]$/, "").trim();
    if (/,\d{1,2}$/.test(s)) comma++;
    else if (/\.\d{1,2}$/.test(s)) dot++;
    else if (/\.\d{3},/.test(s)) comma++;
    else if (/,\d{3}\./.test(s)) dot++;
  }
  return comma > dot ? "," : ".";
}

export function looksLikeAmount(text: string) {
  const s = (text ?? "").trim();
  return s !== "" && /\d/.test(s) && !/[A-BE-QS-TV-Z]{2,}/i.test(s.replace(/\b(USD|EUR|GBP|CAD|AUD|DR|CR)\b/gi, "")) && parseAmount(s, detectDecimal([s])) != null;
}

// ---------- dates ----------

export type DateFormat = "YMD" | "MDY" | "DMY" | "MON_D_Y" | "D_MON_Y";
export const DATE_FORMATS: DateFormat[] = ["YMD", "MDY", "DMY", "MON_D_Y", "D_MON_Y"];
export const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  YMD: "Year-month-day (2026-03-04)",
  MDY: "Month/day/year (03/04/2026)",
  DMY: "Day/month/year (04/03/2026)",
  MON_D_Y: "Mar 4, 2026",
  D_MON_Y: "4 Mar 2026",
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function ymd(y: number, m: number, d: number): string | null {
  if (y < 100) y += y < 70 ? 2000 : 1900;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Parse a date in one format. Times after the date ("03/04/2026 10:22 AM", "2026-03-04T10:22") are ignored. */
export function parseDateAs(text: string, fmt: DateFormat): string | null {
  const s = (text ?? "").trim().replace(/[T ]\d{1,2}:\d{2}.*$/, "").trim();
  if (!s) return null;
  let m: RegExpExecArray | null;
  switch (fmt) {
    case "YMD":
      if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) return ymd(+m[1], +m[2], +m[3]);
      if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) return ymd(+m[1], +m[2], +m[3]);
      return null;
    case "MDY":
      if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) return ymd(+m[3], +m[1], +m[2]);
      return null;
    case "DMY":
      if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) return ymd(+m[3], +m[2], +m[1]);
      return null;
    case "MON_D_Y":
      if ((m = /^([A-Za-z]{3})[a-z]*\.?[\s-]+(\d{1,2}),?[\s-]+(\d{2}|\d{4})$/.exec(s))) {
        const mi = MONTHS.indexOf(m[1].toLowerCase());
        return mi < 0 ? null : ymd(+m[3], mi + 1, +m[2]);
      }
      return null;
    case "D_MON_Y":
      if ((m = /^(\d{1,2})[\s-]+([A-Za-z]{3})[a-z]*\.?,?[\s-]+(\d{2}|\d{4})$/.exec(s))) {
        const mi = MONTHS.indexOf(m[2].toLowerCase());
        return mi < 0 ? null : ymd(+m[3], mi + 1, +m[1]);
      }
      return null;
  }
}

/**
 * The formats that read every non-empty value. More than one means the column is ambiguous
 * (every day is 12 or less, so 03/04 could be March 4 or April 3).
 */
export function dateFormatsFor(values: string[]): DateFormat[] {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  if (!filled.length) return [];
  return DATE_FORMATS.filter((f) => filled.every((v) => parseDateAs(v, f) != null));
}

/** OFX dates: YYYYMMDD[HHMMSS[.XXX]][[+-]H[:TZ]]. The calendar date as written. */
export function parseOfxDate(text: string | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec((text ?? "").trim());
  return m ? ymd(+m[1], +m[2], +m[3]) : null;
}

export function shiftDate(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
