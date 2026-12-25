import { useCanEdit } from "./access.ts";
import { useState, type MouseEvent, type ReactNode } from "react";
import type { Account, ReportSettings } from "./api.ts";
import { AccountsNav, AccountsRail, openGroup } from "./AccountsNav.tsx";
import { Icon, Logo, type IconName } from "./Icons.tsx";
import { Wordmark } from "./Wordmark.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { linkProps, type Route } from "./route.ts";

export type Place = "today" | "transactions" | "budget" | "reports" | "orders" | "settings" | { account: string };

/** The page a sidebar place opens. */
export const placeRoute = (place: Place, report: ReportSettings = {}): Route =>
  place === "today" ? { kind: "today" }
  : place === "settings" ? { kind: "settings", section: "banks" }
  : place === "budget" ? { kind: "budget" }
  : place === "reports" ? { kind: "report", settings: report }
  : place === "orders" ? { kind: "orders", tab: "all" }
  : place === "transactions" ? { kind: "transactions", tab: "review" }
  : { kind: "transactions", accountId: place.account, tab: "all" };

type Run = (cmd: Record<string, unknown>, done?: string) => Promise<unknown>;

const RAIL_KEY = "gmoney.sidebar.rail";
const loadRail = () => {
  try {
    return localStorage.getItem(RAIL_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * The app's sidebar, as in docs/mockups (Main and TransactionsRail): the main places at the top, accounts grouped
 * into on budget and tracking only, and Import a file, Store orders and Settings at the bottom. It collapses to a rail of icons.
 * The rail leaves out the live-updates dot. The household
 * switcher lives in the top bar (TopBar.tsx), and on a phone at the end of this list, which is then the menu.
 */
export function Sidebar(p: {
  place: Place | null;
  accounts: Account[];
  reviewCount: number;
  /** The settings last looked at, which Reports opens. */
  report?: ReportSettings;
  live: boolean;
  go: (place: Place) => void;
  pickFile: () => void;
  onAddAccount: () => void;
  onAccountDetails: (id: string) => void;
  run: Run;
  /** On a phone it's the menu's content (PhoneBar.tsx): never a rail, closed by `onClose`, with `extra` at its end. */
  menu?: { onClose: () => void; extra: ReactNode };
}) {
  const canEdit = useCanEdit();
  const [rail, setRail] = useState(loadRail);
  const setRailSaved = (on: boolean) => {
    setRail(on);
    try {
      localStorage.setItem(RAIL_KEY, on ? "1" : "0");
    } catch {
      /* private mode: it just won't remember */
    }
  };
  const is = (x: Place) => p.place === x;
  const link = (x: Place) => linkProps(placeRoute(x, p.report), () => p.go(x));
  const accountId = p.place && typeof p.place === "object" ? p.place.account : null;
  const top: { place: Place; icon: IconName; label: string; badge?: number; aria?: string }[] = [
    { place: "today", icon: "today", label: "Today" },
    { place: "transactions", icon: "transactions", label: "Transactions", badge: p.reviewCount, aria: p.reviewCount > 0 ? `Transactions, ${p.reviewCount} to review` : undefined },
    { place: "budget", icon: "budget", label: "Budget" },
    { place: "reports", icon: "reports", label: "Reports" },
  ];
  const bottom = (
    <>
      {canEdit && <NavItem rail={rail} icon="import" label="Import a file" title="Import a file (or drop one anywhere, or paste a table copied from a bank site)" onClick={p.pickFile} />}
      <NavItem rail={rail} icon="orders" label="Store orders" current={is("orders")} {...link("orders")} />
      <NavItem rail={rail} icon="settings" label="Settings" current={is("settings")} {...link("settings")} />
    </>
  );

  const aside = "sidebar tw:sticky tw:top-0 tw:flex tw:h-screen tw:flex-col tw:overflow-auto tw:border-r tw:border-border tw:bg-sidebar";

  if (rail && !p.menu) {
    return (
      <aside className={cn(aside, "rail tw:w-20 tw:items-center tw:gap-2 tw:px-3 tw:py-4")}>
        {/* Expand sits where Collapse was, at the top, so the sidebar opens from the same spot it closed. */}
        <div className="tw:flex tw:flex-col tw:items-center tw:gap-2 tw:pb-3">
          <Logo />
          <Button size="rail" aria-label="Expand sidebar" title="Expand sidebar" onClick={() => setRailSaved(false)}>
            <Icon name="expand" size={26} />
          </Button>
        </div>
        <nav aria-label="Main" className="tw:flex tw:flex-col tw:items-center tw:gap-2">
          {top.map((t) => (
            <NavItem key={t.label} rail icon={t.icon} label={t.label} aria={t.aria} badge={t.badge} current={is(t.place)} {...link(t.place)} />
          ))}
          <div className="tw:my-2 tw:w-8 tw:border-t tw:border-border" />
          <AccountsRail
            accounts={p.accounts}
            onOpenGroup={(id) => {
              openGroup(id);
              setRailSaved(false);
            }}
          />
        </nav>
        <nav aria-label="More" className="tw:mt-auto tw:flex tw:flex-col tw:items-center tw:gap-2 tw:pt-6">
          {bottom}
        </nav>
      </aside>
    );
  }

  // The phone's menu scrolls as one, every account in it: nothing inside may shrink to fit the screen.
  return (
    <aside className={cn(aside, "tw:px-2 tw:pb-2", p.menu ? "tw:h-full tw:w-[min(320px,85vw)] tw:*:flex-none" : "tw:w-[272px]")}>
      {/* 56px, level with the top bar. */}
      <div className="tw:flex tw:h-14 tw:flex-none tw:items-center tw:gap-2 tw:px-2">
        <Logo size={24} />
        <span className="tw:flex tw:text-primary">
          <Wordmark height={20} />
        </span>
        <span className={cn("tw:size-2 tw:flex-none tw:rounded-full", p.live ? "tw:bg-success" : "tw:bg-border")} title={p.live ? "Live updates connected" : "Connecting…"} />
        {p.menu ? (
          <Button variant="icon" size="icon" className="tw:-mr-2 tw:ml-auto" aria-label="Close menu" onClick={p.menu.onClose}>
            <Icon name="close" size={20} />
          </Button>
        ) : (
          <Button variant="icon" size="icon" className="tw:-mr-2 tw:ml-auto" aria-label="Collapse sidebar" title="Collapse sidebar" onClick={() => setRailSaved(true)}>
            <Icon name="collapse" size={20} />
          </Button>
        )}
      </div>
      {/* In a short desktop window only the accounts scroll; the places above and below them stay put. In one too short
          even for that, the whole sidebar scrolls: the minimum height is the three places, the gap and 96px of accounts. */}
      <nav aria-label="Main" className={cn("tw:flex tw:flex-col tw:pt-2", !p.menu && "tw:min-h-[232px] tw:flex-1 tw:pointer-coarse:min-h-[268px]")}>
        <div className="tw:flex tw:flex-col tw:gap-1">
          {top.map((t) => (
            <NavItem key={t.label} icon={t.icon} label={t.label} aria={t.aria} badge={t.badge} current={is(t.place)} {...link(t.place)} />
          ))}
        </div>
        <div className={cn("tw:-mx-2 tw:mt-6 tw:px-2", !p.menu && "tw:min-h-24 tw:flex-1 tw:overflow-y-auto")}>
          <AccountsNav accounts={p.accounts} activeId={accountId} link={(id) => link({ account: id })} run={p.run} onAddAccount={p.onAddAccount} onDetails={p.onAccountDetails} />
        </div>
      </nav>
      <nav aria-label="More" className="tw:flex tw:flex-none tw:flex-col tw:gap-1 tw:pt-6">
        {bottom}
      </nav>
      {p.menu?.extra}
    </aside>
  );
}

function NavItem(p: { rail?: boolean; icon: IconName; label: string; aria?: string; title?: string; badge?: number; current?: boolean; href?: string; onClick: (e: MouseEvent) => void }) {
  const current = p.current ? "page" : undefined;
  const icon = cn("tw:flex tw:flex-none", p.current ? "tw:text-primary" : "tw:text-muted-foreground");
  if (p.rail) {
    const label = p.aria ?? p.title ?? p.label;
    return (
      <Button size="rail" aria-label={label} title={label} aria-current={current} href={p.href} onClick={p.onClick}>
        <span className={icon}>
          <Icon name={p.icon} size={28} />
        </span>
        {/* The rail has room for a short count only: past 99 it shows 99+ (the full count is in the button's label). */}
        {!!p.badge && <Badge className="tw:absolute tw:-top-px tw:-right-2 tw:px-1">{p.badge > 99 ? "99+" : p.badge}</Badge>}
      </Button>
    );
  }
  return (
    <Button size="row" aria-label={p.aria} title={p.title} aria-current={current} href={p.href} onClick={p.onClick}>
      <span className={icon}>
        <Icon name={p.icon} size={16} />
      </span>
      <span className="tw:flex-1">{p.label}</span>
      {!!p.badge && <Badge>{p.badge}</Badge>}
    </Button>
  );
}
