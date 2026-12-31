/** What every report's page has: its header with the reports as tabs, the figures, and the ways around a category. */
import { useContext, useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { dollars, money, num, type Category, type ReportSettings, type ReportName, type Waiting } from "../api.ts";
import { Icon } from "../Icons.tsx";
import { PhoneBarContext } from "../phoneBar.ts";
import { cameFrom, linkProps, type Navigate, type Route } from "../route.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { figure, figureText, glide } from "./glide.ts";
import { REPORTS } from "./registry.ts";
import type { ReportList } from "./ReportTable.tsx";
import { useYears } from "./useYears.ts";

/** A link-like button. */
export const LINK = "tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-primary tw:hover:underline tw:pointer-coarse:min-h-11";

/** Scrolls a row of tabs so that the current one is in sight. */
function showCurrent(nav: HTMLElement | null) {
  const current = nav?.querySelector<HTMLElement>("[aria-current]");
  if (nav && current) nav.scrollLeft = current.offsetLeft + current.offsetWidth - nav.offsetLeft - nav.clientWidth;
}

/** The title, Pin to Today (in the phone's bar) and a tab for each report. Dates and accounts stay when switching. */
export function ReportHeader(p: { report: ReportName | "year"; settings: ReportSettings; phone: boolean; onPin?: () => void; navigate: Navigate }) {
  const bar = useContext(PhoneBarContext);
  const { years } = useYears(p.settings.accounts);
  // Year in review is no report to pin, and has no tab until there is a year to tell.
  const tabs: { id: ReportName | "year"; name: string; route: Route }[] = (Object.keys(REPORTS) as ReportName[]).map((id) => ({ id, name: REPORTS[id].name, route: REPORTS[id].route(p.settings) }));
  if (years?.length || p.report === "year") tabs.push({ id: "year", name: "Year in review", route: { kind: "report", report: "year", settings: p.settings } });
  return (
    <>
      {/* On a phone the bar names it. */}
      {!p.phone && (
        <header className="tw:flex tw:items-center tw:justify-between tw:gap-3">
          <h1 className="tw:m-0 tw:text-xl tw:font-bold">Reports</h1>
          {p.onPin && (
            <Button variant="outline" size="control" onClick={p.onPin}>
              <Icon name="pin" size={14} />
              Pin to Today
            </Button>
          )}
        </header>
      )}
      {p.phone &&
        p.onPin &&
        bar.actions &&
        createPortal(
          <Button variant="icon" size="icon" className="tw:size-11" aria-label="Pin to Today" title="Pin to Today" onClick={p.onPin}>
            <Icon name="pin" size={20} />
          </Button>,
          bar.actions,
        )}
      {/* Four names are more than a small phone holds: the row scrolls, to the page shown. */}
      <nav ref={showCurrent} aria-label="Report" className="tw:flex tw:max-w-full tw:self-start tw:overflow-x-auto tw:rounded-lg tw:border tw:border-border tw:p-px">
        {tabs.map(({ id, name, route }) => (
          <a
            key={id}
            {...linkProps(route, () => p.navigate(route))}
            aria-current={id === p.report ? "page" : undefined}
            className={cn("tw:flex tw:h-7 tw:flex-none tw:items-center tw:rounded-md tw:px-3 tw:text-sm tw:whitespace-nowrap tw:no-underline tw:pointer-coarse:h-10 tw:max-lg:px-2", id === p.report ? "tw:bg-primary tw:font-semibold tw:text-primary-foreground" : "tw:text-secondary-foreground")}
          >
            {name}
          </a>
        ))}
      </nav>
    </>
  );
}

/**
 * The way out of a category, the same on every report: a button naming the level above, and the category's name. It
 * stays at the top while the page scrolls, since on a phone the category is chosen far below.
 */
export function WayBack({ to, name, onUp }: { to: string; name: string; onUp: () => void }) {
  return (
    <div className="tw:sticky tw:top-14 tw:z-[8] tw:-my-2 tw:flex tw:items-center tw:gap-4 tw:bg-background tw:py-2 tw:max-lg:-mx-4 tw:max-lg:px-4">
      <Button variant="outline" size="control" className="tw:flex-none tw:pointer-coarse:h-11" onClick={onUp}>
        <Icon name="back" size={16} />
        {to}
      </Button>
      <h2 className="tw:m-0 tw:min-w-0 tw:truncate tw:text-xl tw:font-bold">{name}</h2>
    </div>
  );
}

export function Figure(p: { label: string; cents: number; dot?: string; signed?: boolean; open: () => void }) {
  return (
    <button type="button" className="tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-foreground" aria-label={`${p.label}: ${money(p.cents)}`} data-label={`${p.label}: ${money(p.cents)}`} onClick={p.open}>
      <div className="tw:flex tw:items-center tw:gap-2 tw:text-sm tw:text-muted-foreground">
        {p.dot && <span className={cn("tw:size-3 tw:rounded-[4px]", p.dot)} />}
        {p.label}
      </div>
      <div className={cn("tw:text-xl tw:font-bold tw:tabular-nums", p.signed && p.cents > 0 && "tw:text-success")} title={money(p.cents)} {...glide(`fig:${p.label}`, { text: figure(p.cents, p.signed) })}>
        {figureText(p.cents, p.signed)}
      </div>
    </button>
  );
}

/** A figure with nothing behind it to open. */
export function Stat({ label, value, title, cents, signed }: { label: string; value?: ReactNode; title?: string; cents?: number; signed?: boolean }) {
  return (
    <div>
      <div className="tw:text-sm tw:text-muted-foreground">{label}</div>
      <div className="tw:text-xl tw:font-bold tw:tabular-nums" title={title}>
        {/* Money glides; a screen reader gets the new amount at once. */}
        {cents === undefined ? (
          value
        ) : (
          <span role="img" aria-label={figureText(cents, signed)} {...glide(`stat:${label}`, { text: figure(cents, signed) })}>
            {figureText(cents, signed)}
          </span>
        )}
      </div>
    </div>
  );
}

/** A small on-off switch with its word. */
export function Switch(p: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Button variant="outline" size="control" role="switch" aria-checked={p.on} onClick={() => p.onChange(!p.on)}>
      <span aria-hidden="true" className={cn("tw:flex tw:h-4 tw:w-7 tw:items-center tw:rounded-full tw:p-0.5", p.on ? "tw:justify-end tw:bg-primary" : "tw:justify-start tw:bg-input")}>
        <span className="tw:size-3 tw:rounded-full tw:bg-card" />
      </span>
      {p.label}
    </Button>
  );
}

/** What waits for approval, in the one set of words used everywhere. */
export const waitingText = (w: Waiting) => `${num(w.count)} not approved, ${dollars(w.amount)}`;

/** Rows not approved, and possible transfers left out: each opens its list. */
export function Notes({ report, open }: { report: { unapproved: Waiting; leftOut: { count: number; amount: number } }; open: (counted: ReportList["counted"]) => void }) {
  return (
    <div className="tw:flex tw:flex-wrap tw:gap-x-6 tw:gap-y-1 tw:max-lg:flex-col tw:max-lg:items-start">
      {report.unapproved.count > 0 && (
        <button type="button" className={LINK} title={money(report.unapproved.amount)} onClick={() => open("unapproved")}>
          {waitingText(report.unapproved)}
        </button>
      )}
      {report.leftOut.count > 0 && (
        <button type="button" className={LINK} title={money(report.leftOut.amount)} onClick={() => open("leftOut")}>
          {num(report.leftOut.count)} possible {report.leftOut.count === 1 ? "transfer" : "transfers"} left out, {dollars(report.leftOut.amount)}
        </button>
      )}
    </div>
  );
}

/**
 * The category a report is of: its name, the ways into one and back out (the button, Escape, the browser's Back), and
 * the fall back to the whole report when it was deleted.
 */
export function useCategory(p: {
  settings: ReportSettings;
  categories: Category[];
  navigate: Navigate;
  covered?: boolean;
  onSettings: (settings: ReportSettings) => void;
  /** This report's page for a category, or none. */
  to: (categoryId: string | undefined) => Route;
  /** Before leaving for another level. */
  moving: () => void;
}) {
  const category = p.settings.categoryId;
  const chosen = category ? p.categories.find((c) => c.id === category) : undefined;
  const name = category && (chosen?.name ?? "Unknown category");
  const gone = !!category && !!p.categories.length && !chosen;
  useEffect(() => {
    if (gone) p.onSettings({ ...p.settings, categoryId: undefined });
  }, [gone]);
  /** Back where the page before is that one, so the history doesn't grow on the way out. */
  const leave = (route: Route) => (cameFrom(route) ? history.back() : p.navigate(route, { replace: true }));
  const inside = (categoryId: string) => {
    p.moving();
    p.navigate(p.to(categoryId));
  };
  // Money in stops at Ready to Assign, so the way out of it is to all categories, wherever it sits.
  const parent = chosen?.parent_id && chosen.role !== "ready_to_assign" ? p.categories.find((c) => c.id === chosen.parent_id) : undefined;
  const upLabel = parent?.name ?? "All categories";
  const up = () => {
    p.moving();
    leave(p.to(parent?.id));
  };
  const escape = useRef(up);
  escape.current = up;
  useEffect(() => {
    if (!category || p.covered) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A field, a popover or a dialog that is open has its own use for the key.
      if ((e.target as HTMLElement).closest?.("input, textarea, select") || document.querySelector('[role="dialog"], [role="menu"], dialog[open]')) return;
      escape.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [category, p.covered]);
  return { category, chosen, name, inside, up, upLabel, leave };
}
