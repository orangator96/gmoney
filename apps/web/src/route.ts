/**
 * Every page's address. This is the only file that reads or writes it: screens get a parsed `Route` and `navigate`.
 *
 * A move the user makes adds a history entry; a correction (`replace`) rewrites the current one, so Back never bounces.
 * The server answers any address with the app (apps/server/src/index.ts), so a new page needs nothing there.
 */
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import type { AgainstId, DatePresetId, IntervalId, ReportAccounts, ReportSettings, TxList } from "./api.ts";

export const SETTINGS_SECTION_IDS = ["banks", "categories", "payees", "ai", "access", "households", "people", "backups", "help"] as const;
export type SettingsSection = (typeof SETTINGS_SECTION_IDS)[number];
const TABS: readonly TxList[] = ["review", "all", "uncategorized", "transfers"];

export type Route =
  | { kind: "today" }
  /** What assistants suggested, to apply; `accountId` for one account's. */
  | { kind: "suggestions"; accountId?: string }
  | { kind: "budget"; /** Opens Cover on this once: `c:` a category, `a:` a card. Not part of the address. */ cover?: `c:${string}` | `a:${string}` }
  | { kind: "transactions"; accountId?: string; tab: TxList }
  | { kind: "orders"; tab: "all" | "prices" | "unmatched" }
  /** `id`: the payee or category to show, on those two sections. */
  | { kind: "settings"; section: SettingsSection; id?: string }
  /** A report, In and out unless it names another. Its settings are its query, so it can be linked, reloaded and gone back to. */
  | { kind: "report"; report?: "money-flow"; settings: ReportSettings; /** The ring, opened large. */ view?: "ring" }
  /** `inside`: the category whose payees a phone shows as a page of its own. A wide screen ignores it. */
  | { kind: "report"; report: "what-changed"; settings: ReportSettings; inside?: string; view?: undefined }
  /** Year in review: the reports' settings are carried along for the other tabs; only their accounts count here. */
  | { kind: "report"; report: "year"; settings: ReportSettings; year?: number; view?: undefined };

const PRESETS: readonly DatePresetId[] = ["this-month", "last-month", "last-3-months", "last-6-months", "last-12-months", "year-to-date", "this-year", "last-year", "all-time"];
const BY: readonly IntervalId[] = ["day", "week", "2-weeks", "month", "quarter", "year"];
const REPORT_PATH = "/reports/in-and-out";
const FLOW_PATH = "/reports/money-flow";
const CHANGED_PATH = "/reports/what-changed";
const YEAR_PATH = "/reports/year-in-review";
const AGAINST: readonly AgainstId[] = ["before", "last-year", "average-3", "average-12"];

/** A day the server takes: a real one, from 1900 to 2199. */
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= "1900-01-01" && v <= "2199-12-31" && !Number.isNaN(Date.parse(v)) && new Date(Date.parse(v)).toISOString().startsWith(v);

/** A report's settings as the address and the server's route hold them. The defaults are left out. */
export function reportParams(s: ReportSettings): URLSearchParams {
  const qs = new URLSearchParams();
  if (s.dates && s.dates !== "this-month") qs.set("dates", typeof s.dates === "string" ? s.dates : `${s.dates.from}..${s.dates.to}`);
  if (s.accounts && s.accounts !== "on-budget") qs.set("accounts", Array.isArray(s.accounts) ? s.accounts.join(",") : s.accounts);
  if (s.by && s.by !== "auto") qs.set("by", s.by);
  if (s.categoryId) qs.set("category", s.categoryId);
  if (s.payees) qs.set("payees", "1");
  if (s.levels) qs.set("levels", "1");
  if (s.chart) qs.set("chart", s.chart);
  if (s.against && s.against !== "before") qs.set("against", typeof s.against === "string" ? s.against : `${s.against.from}..${s.against.to}`);
  return qs;
}

/** The settings a query names. A value it can't read is left at its default. */
function parseReport(search: string): ReportSettings {
  const qs = new URLSearchParams(search);
  const out: ReportSettings = {};
  const dates = qs.get("dates");
  if (dates) {
    const [from, to, more] = dates.split("..");
    const preset = PRESETS.find((p) => p === dates);
    if (preset && preset !== "this-month") out.dates = preset;
    else if (to !== undefined && more === undefined && isDay(from!) && isDay(to) && from! <= to) out.dates = { from: from!, to };
  }
  const accounts = qs.get("accounts");
  if (accounts && accounts !== "on-budget") {
    let value: ReportAccounts = accounts.split(",").filter(Boolean).slice(0, 500);
    if (accounts === "all" || accounts === "tracking") value = accounts;
    if (value.length) out.accounts = value;
  }
  const by = BY.find((b) => b === qs.get("by"));
  if (by) out.by = by;
  const category = qs.get("category");
  if (category && category.length <= 100) out.categoryId = category;
  if (qs.get("payees") === "1") out.payees = true;
  if (qs.get("levels") === "1") out.levels = true;
  if (qs.get("chart") === "spending") out.chart = "spending";
  const against = qs.get("against");
  if (against && against !== "before") {
    const [from, to, more] = against.split("..");
    const named = AGAINST.find((a) => a === against);
    if (named) out.against = named;
    else if (to !== undefined && more === undefined && isDay(from!) && isDay(to) && from! <= to) out.against = { from: from!, to };
  }
  return out;
}

export type Navigate = (route: Route, opts?: { replace?: boolean }) => void;

const takesId = (s: SettingsSection) => s === "payees" || s === "categories";

/** The tab each Transactions page opens on, which its address leaves out. */
const defaultTab = (accountId?: string): TxList => (accountId ? "all" : "review");

export function formatRoute(r: Route): string {
  if (r.kind === "today") return "/";
  if (r.kind === "budget") return "/budget";
  if (r.kind === "suggestions") return r.accountId ? `/suggestions/${encodeURIComponent(r.accountId)}` : "/suggestions";
  if (r.kind === "report") {
    // Commas and dots stay readable.
    const params = reportParams(r.settings);
    if (r.view) params.set("view", r.view);
    if (r.report === "what-changed" && r.inside) params.set("inside", r.inside);
    if (r.report === "year" && r.year) params.set("year", String(r.year));
    const query = params.toString().replace(/%2C/g, ",");
    const path = r.report === "money-flow" ? FLOW_PATH : r.report === "what-changed" ? CHANGED_PATH : r.report === "year" ? YEAR_PATH : REPORT_PATH;
    return query ? `${path}?${query}` : path;
  }
  if (r.kind === "settings") {
    if (r.section === "banks") return "/settings";
    return r.id && takesId(r.section) ? `/settings/${r.section}/${encodeURIComponent(r.id)}` : `/settings/${r.section}`;
  }
  if (r.kind === "orders") return r.tab === "all" ? "/orders" : `/orders/${r.tab}`;
  const base = r.accountId ? `/accounts/${encodeURIComponent(r.accountId)}` : "/transactions";
  return r.tab === defaultTab(r.accountId) ? base : `${base}/${r.tab}`;
}

/** The page an address names. Whatever it doesn't recognize falls back to the nearest page that exists. */
export function parseRoute(address: string): Route {
  const [pathname = "", search = ""] = address.split("?");
  const [first, second, third] = pathname.split("/").filter(Boolean);
  if (first === "budget") return { kind: "budget" };
  if (first === "suggestions") {
    const accountId = second ? decoded(second) : null;
    return accountId ? { kind: "suggestions", accountId } : { kind: "suggestions" };
  }
  if (first === "reports") {
    const settings = parseReport(search);
    if (second === "money-flow") return { kind: "report", report: "money-flow", settings };
    if (second === "year-in-review") {
      const year = Number(new URLSearchParams(search).get("year"));
      return Number.isInteger(year) && year >= 1900 && year <= 2199 ? { kind: "report", report: "year", settings, year } : { kind: "report", report: "year", settings };
    }
    if (second === "what-changed") {
      const inside = new URLSearchParams(search).get("inside");
      return inside && inside.length <= 100 ? { kind: "report", report: "what-changed", settings, inside } : { kind: "report", report: "what-changed", settings };
    }
    return new URLSearchParams(search).get("view") === "ring" ? { kind: "report", settings, view: "ring" } : { kind: "report", settings };
  }
  const tabOr = (t: string | undefined, accountId?: string) => TABS.find((x) => x === t) ?? defaultTab(accountId);
  if (first === "transactions") return { kind: "transactions", tab: tabOr(second) };
  if (first === "accounts" && second) {
    const accountId = decoded(second);
    if (accountId) return { kind: "transactions", accountId, tab: tabOr(third, accountId) };
  }
  if (first === "orders") return { kind: "orders", tab: second === "unmatched" || second === "prices" ? second : "all" };
  if (first === "settings") {
    const section = SETTINGS_SECTION_IDS.find((s) => s === second) ?? "banks";
    const id = third && takesId(section) ? decoded(third) : null;
    return id ? { kind: "settings", section, id } : { kind: "settings", section };
  }
  return { kind: "today" };
}

function decoded(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** The code of an invite link, which sits in the fragment so it never reaches a server's logs. */
export const inviteInAddress = () => fragmentCode("join");
/** The same for a link that resets a sign-in. */
export const resetInAddress = () => fragmentCode("reset");
function fragmentCode(name: "join" | "reset"): string | null {
  const [, found, code] = /^#(join|reset)=(.*)$/.exec(location.hash) ?? [];
  return found !== name ? null : decoded(code!) ?? code!;
}

/** Drop a one-time link's fragment once it has been used or turned down. */
export function dropFragment() {
  history.replaceState(history.state, "", location.pathname + location.search);
}

/** The address as far as it names a page: only a report's query is part of that. */
const here = () => location.pathname + (location.pathname.startsWith("/reports") ? location.search : "");

/** Write the address. Another page's query and the fragment stay only on a correction: an invite code (`#join=`) must survive one. */
function write(route: Route, replace: boolean) {
  const path = formatRoute(route);
  const query = route.kind === "report" || location.pathname.startsWith("/reports") ? "" : location.search;
  // A new entry remembers the address it was reached from and how many moves in the app led to it; a correction keeps both.
  if (replace) history.replaceState(history.state, "", path + query + location.hash);
  else if (path !== here()) history.pushState({ from: here(), depth: depth() + 1 }, "", path);
}

const depth = (): number => (history.state as { depth?: number } | null)?.depth ?? 0;

/** Whether an earlier page of the app is behind this one, so that the bar offers Back. Read while drawing: every move redraws. */
export const canGoBack = (): boolean => depth() > 0;

/**
 * Whether the entry before this one is that page, so that leaving for it should go Back rather than add to the history.
 */
export const cameFrom = (route: Route): boolean => (history.state as { from?: string } | null)?.from === formatRoute(route);

/** A move from somewhere too deep to be handed `navigate`: the same history entry, then the app reads the address. */
export function go(route: Route) {
  write(route, false);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** The page the address names, kept in step with Back and Forward. */
export function useRoute(): [Route, Navigate] {
  const [route, setRoute] = useState(() => parseRoute(here()));
  useEffect(() => {
    const read = () => {
      const next = parseRoute(here());
      if (formatRoute(next) !== here()) write(next, true);
      setRoute(next);
    };
    // An address that isn't the page's own (unknown, or written another way) is corrected on arrival.
    if (formatRoute(parseRoute(here())) !== here()) write(parseRoute(here()), true);
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  const navigate = useCallback<Navigate>((next, opts) => {
    write(next, !!opts?.replace);
    setRoute(next);
  }, []);
  return [route, navigate];
}

/**
 * Props that make an `<a>` a real link which a plain click follows inside the app. Modified clicks and other buttons
 * are the browser's, so "open in a new tab" works.
 */
export function linkProps(route: Route, follow: () => void) {
  return {
    href: formatRoute(route),
    onClick: (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      follow();
    },
  };
}

/**
 * Load the app again from Today, for a change of household or user: an account's address belongs to the household it
 * was opened in. The fragment stays, for an invite code.
 */
export function restartAtHome() {
  history.replaceState(null, "", "/" + location.hash);
  location.reload();
}
