import { useCanEdit } from "./access.ts";
import { useEffect, useRef, useState } from "react";
import { dollars, money, type Account } from "./api.ts";
import { daysAgo, relativeDay } from "./dates.ts";
import { accountLabel } from "./accountLabel.ts";
import { Icon } from "./Icons.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import type { linkProps } from "./route.ts";

/** Sidebar groups, in the order they appear. Any type not listed here lands in Other. */
export const ACCOUNT_GROUPS = [
  { key: "cash", label: "Cash", types: ["checking", "savings", "cash"] },
  { key: "credit", label: "Credit cards", types: ["credit"] },
  { key: "investment", label: "Investments", types: ["investment"] },
  { key: "loan", label: "Home and loans", types: ["loan"] },
  { key: "other", label: "Other", types: ["other"] },
] as const;

/** Accounts on the budget come first; tracking-only accounts (investments, loans) count toward net worth only. */
const SECTIONS = [
  { key: "budget", label: "On budget", onBudget: true },
  { key: "tracking", label: "Tracking only", onBudget: false },
] as const;

const onBudget = (a: Account) => a.on_budget !== 0;

/** Open one group (from the collapsed rail), so expanding the sidebar shows its accounts. */
export function openGroup(id: string) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(loadCollapsed().filter((k) => k !== id)));
  } catch {
    /* private mode */
  }
}

/** The account groups as the sidebar shows them, for the expanded list and the collapsed rail alike. */
export function accountSections(accounts: Account[]) {
  return SECTIONS.map((s) => ({
    ...s,
    groups: ACCOUNT_GROUPS.map((g) => {
      const list = accounts.filter((a) => onBudget(a) === s.onBudget && groupOf(a.type) === g.key);
      return { ...g, id: `${s.key}:${g.key}`, accounts: list, total: list.reduce((sum, a) => sum + a.balance, 0) };
    }).filter((g) => g.accounts.length > 0),
  })).filter((s) => s.groups.length > 0);
}

export const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  checking: "Checking",
  savings: "Savings",
  credit: "Credit card",
  cash: "Cash",
  investment: "Investment",
  loan: "Loan",
  other: "Other",
};

const groupOf = (type: string) => (ACCOUNT_GROUPS.find((g) => (g.types as readonly string[]).includes(type)) ?? ACCOUNT_GROUPS[4]).key;

const COLLAPSED_KEY = "gmoney.sidebar.groups-closed";
/** Groups the user has closed. Until they've chosen, tracking-only groups start closed, as in the mockups. */
function loadCollapsed(): string[] {
  try {
    const saved = localStorage.getItem(COLLAPSED_KEY);
    return saved == null ? ACCOUNT_GROUPS.map((g) => `tracking:${g.key}`) : JSON.parse(saved);
  } catch {
    return [];
  }
}

type Run = (cmd: Record<string, unknown>, done?: string) => Promise<unknown>;

/**
 * Accounts grouped by type, in the user's order. "Edit" turns each row into a name field and a type
 * picker, with drag handles and up/down buttons for the order, and a Details button for everything else (terms,
 * notes, close or delete); changing the type moves an account to its group.
 */
export function AccountsNav(p: { accounts: Account[]; activeId: string | null; link: (id: string) => ReturnType<typeof linkProps>; run: Run; onAddAccount: () => void; onDetails: (id: string) => void }) {
  const canEdit = useCanEdit();
  const [wantsEdit, setEditing] = useState(false);
  const editing = canEdit && wantsEdit;
  const [collapsed, setCollapsed] = useState<string[]>(loadCollapsed);
  const [order, setOrder] = useState<string[]>(() => p.accounts.map((a) => a.id));
  const [dragId, setDragId] = useState<string | null>(null);

  // Follow the server's order, except while a drag is in progress.
  useEffect(() => {
    if (!dragId) setOrder(p.accounts.map((a) => a.id));
  }, [p.accounts, dragId]);

  const byId = new Map(p.accounts.map((a) => [a.id, a]));
  const ordered = order.map((id) => byId.get(id)).filter((a): a is Account => !!a);
  const sections = accountSections(ordered);

  const toggle = (key: string) => {
    const next = collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key];
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
    } catch {
      /* private mode: the sidebar just won't remember */
    }
  };

  /** Save the whole order as the groups show it, so moving within one group keeps every other group's order. */
  const saveOrder = (ids: string[]) => {
    const flat = SECTIONS.flatMap((sec) => ACCOUNT_GROUPS.flatMap((g) => ids.filter((id) => onBudget(byId.get(id)!) === sec.onBudget && groupOf(byId.get(id)!.type) === g.key)));
    setOrder(flat);
    return p.run({ type: "reorderAccounts", ids: flat });
  };

  const move = (id: string, delta: number) => {
    const a = byId.get(id)!;
    const peers = ordered.filter((x) => groupOf(x.type) === groupOf(a.type) && onBudget(x) === onBudget(a)).map((x) => x.id);
    const i = peers.indexOf(id);
    const j = i + delta;
    if (j < 0 || j >= peers.length) return;
    [peers[i], peers[j]] = [peers[j], peers[i]];
    const others = ordered.map((x) => x.id).filter((x) => !peers.includes(x));
    saveOrder([...others, ...peers]);
  };

  const dropOn = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const ids = order.filter((x) => x !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    setDragId(null);
    saveOrder(ids);
  };

  return (
    <div className="tw:flex tw:flex-col">
      <div className="tw:flex tw:min-h-6 tw:items-center tw:justify-between tw:px-2">
        <span className="tw:text-xs tw:font-semibold tw:tracking-[0.04em] tw:text-muted-foreground tw:uppercase">Accounts</span>
        {canEdit && (
          <span className="tw:flex tw:gap-3">
            <Button variant="link" onClick={p.onAddAccount}>
              Add
            </Button>
            {p.accounts.length > 0 && (
              <Button variant="link" onClick={() => setEditing(!editing)}>
                {editing ? "Done" : "Edit"}
              </Button>
            )}
          </span>
        )}
      </div>
      {sections.map((sec, n) => (
        <div key={sec.key} className={n === 0 ? "tw:mt-1" : "tw:mt-4"}>
          <div className="tw:flex tw:h-6 tw:items-center tw:px-2 tw:text-xs tw:text-muted-foreground">{sec.label}</div>
          <div className="tw:flex tw:flex-col tw:gap-3">
            {sec.groups.map((g) => {
              const shut = collapsed.includes(g.id) && !editing;
              return (
                <section key={g.id} className="tw:flex tw:flex-col">
                  <Button size="row" className="tw:font-semibold tw:disabled:opacity-100" aria-expanded={!shut} onClick={() => toggle(g.id)} disabled={editing}>
                    <span className="tw:flex tw:flex-none tw:text-muted-foreground">
                      <Icon name={g.key} size={16} />
                    </span>
                    {/* The arrow follows the name. A closed group's count follows the arrow, and wraps out of sight when
                        there isn't room, rather than cutting the name. */}
                    <span className="tw:flex tw:h-5 tw:min-w-0 tw:flex-1 tw:flex-wrap tw:gap-x-1 tw:overflow-hidden">
                      <span className="tw:flex tw:max-w-full tw:min-w-0 tw:items-center tw:gap-1">
                        <span className="tw:truncate">{g.label}</span>
                        <span className="tw:flex tw:flex-none tw:text-muted-foreground">
                          <Icon name={shut ? "chevronRight" : "chevronDown"} size={12} />
                        </span>
                      </span>
                      {shut && <span className="tw:font-normal tw:text-muted-foreground">{g.accounts.length}</span>}
                    </span>
                    <Amount cents={g.total} />
                  </Button>
                  {!shut &&
                    g.accounts.map((a, i) =>
                      editing ? (
                        <EditRow
                          key={a.id}
                          account={a}
                          first={i === 0}
                          last={i === g.accounts.length - 1}
                          dragging={dragId === a.id}
                          onDragStart={() => setDragId(a.id)}
                          onDragEnd={() => setDragId(null)}
                          onDrop={() => dropOn(a.id)}
                          canDrop={!!dragId && groupOf(byId.get(dragId)?.type ?? "") === g.key && onBudget(byId.get(dragId)!) === sec.onBudget}
                          onMove={(d) => move(a.id, d)}
                          onDetails={() => p.onDetails(a.id)}
                          run={p.run}
                        />
                      ) : (
                        <AccountRow key={a.id} account={a} active={p.activeId === a.id} link={p.link(a.id)} />
                      ),
                    )}
                </section>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function Amount({ cents }: { cents: number }) {
  return (
    <span className={cn("tw:flex-none tw:whitespace-nowrap tw:tabular-nums", cents < 0 ? "tw:text-destructive" : "tw:text-secondary-foreground")} title={money(cents)}>
      {dollars(cents)}
    </span>
  );
}

/** The bank can vouch for this account's total: it reported a balance, and it isn't an investment (whose value moves with the market, not only its transactions). */
export const checkedAgainstBank = (a: Account) => a.bank_check != null;
/** The account's total differs from the bank's, as the server works it out. Equal totals with rows not yet marked cleared
 *  aren't flagged here: that only matters when reconciling, and the Reconcile panel says it. */
export const offFromBank = (a: Account) => a.bank_check?.agrees === false && a.bank_check.difference !== 0;

/** "Last synced today at 6:02 AM", "Last synced yesterday", "Last synced Dec 9". The day is the last sync that
 *  brought data; a failed one since, or trouble at a bank, adds "needs attention". */
const lastSynced = (at: string | null | undefined, failed: boolean) => {
  if (!at) return "Not synced yet";
  const when = relativeDay(at);
  const said = daysAgo(at) <= 0 && when !== "today" ? `today at ${when}` : when;
  return `Last synced ${said}${failed ? ", needs attention" : ""}`;
};

/** How the account gets its transactions: linked to a bank connection, or from files you import. Nothing for one kept
 *  by hand. A marker, not a button: a chain link reads as "connected", where circling arrows looked like Refresh. */
function Feed({ account: a }: { account: Account }) {
  const how = a.synced
    ? `Linked through SimpleFIN. ${lastSynced(a.last_sync_at, !!a.sync_failed)}.${a.has_files ? " Older history came from imported files." : ""}`
    : a.has_files
      ? "Updated from files you import"
      : null;
  if (!how) return null;
  return (
    <span className="tw:flex" title={how} aria-label={how} role="img">
      <Icon name={a.synced ? "link" : "file"} size={14} />
    </span>
  );
}

/** Name and balance, the bank and last four digits under them when gmoney knows either. */
function AccountRow({ account: a, active, link }: { account: Account; active: boolean; link: ReturnType<typeof linkProps> }) {
  const off = offFromBank(a);
  const label = accountLabel(a);
  return (
    <Button size="row" className="tw:items-start tw:py-1" aria-current={active ? "page" : undefined} {...link}>
      {/* The same 16px column as the group's icon, so names line up under the group's name. */}
      <span className={cn("tw:flex tw:h-5 tw:w-4 tw:flex-none tw:items-center tw:justify-center tw:pt-px", active ? "tw:text-primary" : "tw:text-muted-foreground")}>
        <Feed account={a} />
      </span>
      <span className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col">
        <span className="tw:flex tw:gap-2">
          <span className="tw:min-w-0 tw:flex-1 tw:truncate" title={a.name}>
            {label.name}
          </span>
          <Amount cents={a.balance} />
        </span>
        {(label.bank || label.digits) && (
          <span className="tw:flex tw:gap-1 tw:text-xs tw:font-normal tw:text-muted-foreground">
            {/* A long bank name is cut, never the digits. */}
            {label.bank && <span className="tw:truncate">{label.bank}</span>}
            {label.digits && <span className="tw:flex-none">{label.digits}</span>}
          </span>
        )}
        {off && (
          <span className="tw:text-xs tw:font-normal tw:text-warning" title={`Bank says ${money(a.bank_balance!)}; posted transactions add up to ${money(a.posted_balance)}`}>
            ≠ bank
          </span>
        )}
      </span>
    </Button>
  );
}

function EditRow(p: {
  account: Account;
  first: boolean;
  last: boolean;
  dragging: boolean;
  canDrop: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
  onMove: (delta: number) => void;
  onDetails: () => void;
  run: Run;
}) {
  const a = p.account;
  const [name, setName] = useState(a.name);
  const [over, setOver] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => setName(a.name), [a.name]);

  const saveName = () => {
    const n = name.trim();
    if (!n) return setName(a.name);
    if (n !== a.name) p.run({ type: "updateAccount", id: a.id, version: a.version, name: n });
  };

  return (
    <div
      ref={rowRef}
      className={cn(
        "tw:grid tw:grid-cols-[16px_minmax(0,1fr)_auto] tw:items-center tw:gap-x-2 tw:gap-y-1 tw:rounded-lg tw:border tw:border-transparent tw:px-[7px] tw:py-1",
        p.dragging && "tw:opacity-40",
        over && p.canDrop && "tw:border-primary tw:bg-sidebar-accent",
      )}
      onDragOver={(e) => {
        if (!p.canDrop) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        p.onDrop();
      }}
    >
      {/* Only the handle drags, so the name field still takes clicks and text selection. */}
      <span
        className="tw:row-span-2 tw:pointer-coarse:row-span-3 tw:cursor-grab tw:text-center tw:text-muted-foreground tw:select-none"
        aria-hidden
        title="Drag to reorder"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/x-gmoney-account", a.id);
          if (rowRef.current) e.dataTransfer.setDragImage(rowRef.current, 12, 12);
          p.onDragStart();
        }}
        onDragEnd={p.onDragEnd}
      >
        ⠿
      </span>
      <input
        className="tw:col-span-2 tw:w-full tw:min-w-0 tw:px-2 tw:py-1 tw:text-sm tw:pointer-coarse:min-h-11"
        aria-label="Account name"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        onBlur={saveName}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            e.preventDefault(); // the phone's menu around it stays open
            setName(a.name);
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      <select className="tw:col-start-2 tw:justify-self-start tw:px-1 tw:py-px tw:text-xs tw:pointer-coarse:col-span-2 tw:pointer-coarse:min-h-11" aria-label="Account type" value={a.type in ACCOUNT_TYPE_LABELS ? a.type : "other"} onChange={(e) => p.run({ type: "updateAccount", id: a.id, version: a.version, accountType: e.target.value })}>
        {Object.entries(ACCOUNT_TYPE_LABELS).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <span className="tw:col-start-3 tw:flex tw:gap-1 tw:pointer-coarse:col-span-2 tw:pointer-coarse:col-start-2 tw:pointer-coarse:justify-end">
        <Button variant="outline" size="xs" aria-label={`Move ${a.name} up`} disabled={p.first} onClick={() => p.onMove(-1)}>
          ↑
        </Button>
        <Button variant="outline" size="xs" aria-label={`Move ${a.name} down`} disabled={p.last} onClick={() => p.onMove(1)}>
          ↓
        </Button>
        <Button variant="outline" size="xs" aria-label={`${a.name} details`} title="Details: bank, terms, notes; close or delete" onClick={p.onDetails}>
          ⋯
        </Button>
      </span>
    </div>
  );
}

/** The collapsed sidebar's account groups: one icon each, with the group's total in its label. */
export function AccountsRail(p: { accounts: Account[]; onOpenGroup: (id: string) => void }) {
  return (
    <>
      {accountSections(p.accounts).flatMap((sec) =>
        sec.groups.map((g) => {
          const label = `${g.label}${sec.onBudget ? "" : " (tracking only)"}, ${dollars(g.total)}`;
          return (
            <Button key={g.id} size="rail" aria-label={label} title={label} onClick={() => p.onOpenGroup(g.id)}>
              <Icon name={g.key} size={28} />
            </Button>
          );
        }),
      )}
    </>
  );
}
