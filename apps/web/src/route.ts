/**
 * Every page's address. This is the only file that reads or writes it: screens get a parsed `Route` and `navigate`.
 *
 * A move the user makes adds a history entry; a correction (`replace`) rewrites the current one, so Back never bounces.
 * The server answers any address with the app (apps/server/src/index.ts), so a new page needs nothing there.
 */
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import type { TxList } from "./api.ts";

export const SETTINGS_SECTION_IDS = ["banks", "categories", "payees", "ai", "access", "households", "people", "backups", "help"] as const;
export type SettingsSection = (typeof SETTINGS_SECTION_IDS)[number];
const TABS: readonly TxList[] = ["review", "all", "uncategorized", "transfers"];

export type Route =
  | { kind: "today" }
  | { kind: "transactions"; accountId?: string; tab: TxList }
  | { kind: "orders"; tab: "all" | "prices" | "unmatched" }
  /** `id`: the payee or category to show, on those two sections. */
  | { kind: "settings"; section: SettingsSection; id?: string };

export type Navigate = (route: Route, opts?: { replace?: boolean }) => void;

const takesId = (s: SettingsSection) => s === "payees" || s === "categories";

/** The tab each Transactions page opens on, which its address leaves out. */
const defaultTab = (accountId?: string): TxList => (accountId ? "all" : "review");

export function formatRoute(r: Route): string {
  if (r.kind === "today") return "/";
  if (r.kind === "settings") {
    if (r.section === "banks") return "/settings";
    return r.id && takesId(r.section) ? `/settings/${r.section}/${encodeURIComponent(r.id)}` : `/settings/${r.section}`;
  }
  if (r.kind === "orders") return r.tab === "all" ? "/orders" : `/orders/${r.tab}`;
  const base = r.accountId ? `/accounts/${encodeURIComponent(r.accountId)}` : "/transactions";
  return r.tab === defaultTab(r.accountId) ? base : `${base}/${r.tab}`;
}

/** The page an address names. Whatever it doesn't recognize falls back to the nearest page that exists. */
export function parseRoute(pathname: string): Route {
  const [first, second, third] = pathname.split("/").filter(Boolean);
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
  history.replaceState(null, "", location.pathname + location.search);
}

/** Write the address. The query and fragment stay only on a correction: an invite code (`#join=`) must survive one. */
function write(route: Route, replace: boolean) {
  const path = formatRoute(route);
  if (replace) history.replaceState(null, "", path + location.search + location.hash);
  else if (path !== location.pathname) history.pushState(null, "", path);
}

/** A move from somewhere too deep to be handed `navigate`: the same history entry, then the app reads the address. */
export function go(route: Route) {
  write(route, false);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** The page the address names, kept in step with Back and Forward. */
export function useRoute(): [Route, Navigate] {
  const [route, setRoute] = useState(() => parseRoute(location.pathname));
  useEffect(() => {
    const read = () => {
      const next = parseRoute(location.pathname);
      if (formatRoute(next) !== location.pathname) write(next, true);
      setRoute(next);
    };
    // An address that isn't the page's own (unknown, or written another way) is corrected on arrival.
    if (formatRoute(parseRoute(location.pathname)) !== location.pathname) write(parseRoute(location.pathname), true);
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
