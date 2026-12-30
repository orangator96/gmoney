import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Against, type AgainstId, type Account, type ClosedAccount, type DatePresetId, type MoneyReport, type ReportAccounts, type ReportBy, type ReportSettings } from "../api.ts";
import { accountLabel } from "../accountLabel.ts";
import { accountSections } from "../AccountsNav.tsx";
import { BAD_DATE, parseDay, showDate } from "../dates.ts";
import { DateField } from "../DateField.tsx";
import { Popover } from "../Filters.tsx";
import { Icon, type IconName } from "../Icons.tsx";
import { PHONE, useMedia } from "../layout.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { AGAINST_LABELS } from "./changes.ts";
import { INTERVAL_LABELS, PRESET_LABELS } from "./labels.ts";

/** A control that opens a choice: a popover under it, or on a phone the whole screen. */
function Picker(p: {
  title: string;
  icon?: IconName;
  label: ReactNode;
  className?: string;
  align?: "left" | "right";
  /** Without it there's no Apply: a choice takes at once. */
  apply?: { run: () => void; can: boolean; note?: string };
  children: (close: () => void) => ReactNode;
  onOpen?: () => void;
}) {
  const phone = useMedia(PHONE);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const wrapper = useRef<HTMLDivElement>(null);
  // Tabbing on to something else closes the popover, so two are never open. On a phone it's a dialog, which keeps focus.
  useEffect(() => {
    if (!open || phone) return;
    const moved = (e: FocusEvent) => {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("focusin", moved);
    return () => document.removeEventListener("focusin", moved);
  }, [open, phone]);
  const run = () => {
    p.apply!.run();
    close();
  };
  return (
    <div ref={wrapper} className={cn("tw:relative", p.className)}>
      <Button
        variant="outline"
        size="control"
        className="tw:w-full"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) p.onOpen?.();
          setOpen(!open);
        }}
      >
        {p.icon && <Icon name={p.icon} size={14} />}
        {p.label}
        <Icon name="chevronDown" size={12} />
      </Button>
      {open &&
        (phone ? (
          <Modal label={p.title} className="phone-full" onClose={close}>
            <div className="tw:flex tw:h-14 tw:flex-none tw:items-center tw:gap-1 tw:border-b tw:border-border tw:bg-sidebar tw:px-1">
              <Button variant="icon" size="icon" className="tw:size-11" aria-label="Close" onClick={close}>
                <Icon name="close" size={20} />
              </Button>
              <h2 className="tw:m-0 tw:text-xl tw:font-bold">{p.title}</h2>
            </div>
            <div className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:gap-3 tw:overflow-y-auto tw:p-4">{p.children(close)}</div>
            {p.apply && (
              <div className="tw:flex tw:flex-none tw:flex-col tw:gap-2 tw:border-t tw:border-border tw:p-4">
                {p.apply.note && <span role="alert" className="tw:text-xs tw:text-destructive">{p.apply.note}</span>}
                <Button variant="primary" size="control" className="tw:h-11 tw:w-full" disabled={!p.apply.can} onClick={run}>
                  Apply
                </Button>
              </div>
            )}
          </Modal>
        ) : (
          <Popover anchor={wrapper} title={p.title} align={p.align} onClose={close} onApply={p.apply && run} canApply={p.apply?.can ?? true} note={p.apply?.note}>
            {p.children(close)}
          </Popover>
        ))}
    </div>
  );
}

export const CHOICE = "tw:h-8 tw:px-3 tw:pointer-coarse:h-11 tw:aria-pressed:border-primary tw:aria-pressed:bg-primary tw:aria-pressed:text-primary-foreground";

export function DatesPicker(p: { value: ReportSettings["dates"]; label: ReactNode; onChange: (v: DatePresetId | { from: string; to: string }) => void; className?: string }) {
  const [preset, setPreset] = useState<DatePresetId>();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [bad, setBad] = useState(false);
  const day = { from: parseDay(from), to: parseDay(to) };
  const unread = !!(from.trim() && !day.from) || !!(to.trim() && !day.to);
  const reversed = !!day.from && !!day.to && day.from > day.to;
  const custom = day.from && day.to && !reversed ? { from: day.from, to: day.to } : null;
  const start = () => {
    const value = p.value ?? "this-month";
    setPreset(typeof value === "string" ? value : undefined);
    setFrom(typeof value === "string" ? "" : showDate(value.from));
    setTo(typeof value === "string" ? "" : showDate(value.to));
    setBad(false);
  };
  const typed = (set: (text: string) => void) => (text: string) => {
    setPreset(undefined);
    setBad(false);
    set(text);
  };
  const note = reversed ? "The start date is after the end date." : bad && unread ? BAD_DATE : undefined;
  return (
    <Picker title="Dates" icon="calendar" label={p.label} className={p.className} onOpen={start} apply={{ run: () => p.onChange(preset ?? custom!), can: !!(preset || custom), note }}>
      {() => (
        <>
          <div className="tw:grid tw:grid-cols-2 tw:gap-2" role="group" aria-label="Quick ranges">
            {(Object.keys(PRESET_LABELS) as DatePresetId[]).map((id) => (
              <Button
                key={id}
                variant="outline"
                className={cn(CHOICE, "opt")}
                aria-pressed={preset === id}
                onClick={() => {
                  setPreset(id);
                  setFrom("");
                  setTo("");
                }}
              >
                {PRESET_LABELS[id]}
              </Button>
            ))}
          </div>
          <div className="tw:grid tw:grid-cols-2 tw:gap-2">
            <label className="field">
              From
              <DateField value={from} onText={typed(setFrom)} onBad={() => setBad(true)} />
            </label>
            <label className="field">
              To
              <DateField value={to} onText={typed(setTo)} onBad={() => setBad(true)} />
            </label>
          </div>
        </>
      )}
    </Picker>
  );
}

/** What "What changed" compares with: a named choice, or two days picked by hand. */
export function AgainstPicker(p: { value?: Against; label: ReactNode; onChange: (v: Against) => void; className?: string }) {
  const [named, setNamed] = useState<AgainstId>();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [bad, setBad] = useState(false);
  const day = { from: parseDay(from), to: parseDay(to) };
  const unread = !!(from.trim() && !day.from) || !!(to.trim() && !day.to);
  const reversed = !!day.from && !!day.to && day.from > day.to;
  const custom = day.from && day.to && !reversed ? { from: day.from, to: day.to } : null;
  const start = () => {
    const value = p.value ?? "before";
    setNamed(typeof value === "string" ? value : undefined);
    setFrom(typeof value === "string" ? "" : showDate(value.from));
    setTo(typeof value === "string" ? "" : showDate(value.to));
    setBad(false);
  };
  const typed = (set: (text: string) => void) => (text: string) => {
    setNamed(undefined);
    setBad(false);
    set(text);
  };
  const note = reversed ? "The start date is after the end date." : bad && unread ? BAD_DATE : undefined;
  return (
    <Picker title="Against" icon="calendar" label={p.label} className={p.className} onOpen={start} apply={{ run: () => p.onChange(named ?? custom!), can: !!(named || custom), note }}>
      {() => (
        <>
          <div className="tw:flex tw:flex-col tw:gap-2" role="group" aria-label="Compare with">
            {(Object.keys(AGAINST_LABELS) as AgainstId[]).map((id) => (
              <Button
                key={id}
                variant="outline"
                className={cn(CHOICE, "opt")}
                aria-pressed={named === id}
                onClick={() => {
                  setNamed(id);
                  setFrom("");
                  setTo("");
                }}
              >
                {AGAINST_LABELS[id]}
              </Button>
            ))}
          </div>
          <div className="tw:grid tw:grid-cols-2 tw:gap-2">
            <label className="field">
              From
              <DateField value={from} onText={typed(setFrom)} onBad={() => setBad(true)} />
            </label>
            <label className="field">
              To
              <DateField value={to} onText={typed(setTo)} onBad={() => setBad(true)} />
            </label>
          </div>
        </>
      )}
    </Picker>
  );
}

interface Pickable {
  id: string;
  name: string;
  onBudget: boolean;
}

/** A checkbox that shows when only some of what it stands for is ticked. */
function Check(p: { label: string; checked: boolean; some?: boolean; heading?: boolean; onChange: (on: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!p.some && !p.checked;
  }, [p.some, p.checked]);
  return (
    <label className={cn("tw:flex tw:min-h-7 tw:items-center tw:gap-2 tw:text-sm tw:pointer-coarse:min-h-11", p.heading ? "tw:font-semibold" : "tw:pl-6")}>
      <input ref={ref} type="checkbox" className="tw:m-0 tw:size-4 tw:flex-none tw:accent-primary" checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
      <span className="tw:min-w-0 tw:truncate">{p.label}</span>
    </label>
  );
}

export function AccountsPicker(p: {
  value: ReportAccounts;
  label: ReactNode;
  accounts: Account[];
  closedAccounts: ClosedAccount[];
  /** `ids`: the accounts that were ticked, whichever way the choice is named. */
  onChange: (v: ReportAccounts, ids: string[]) => void;
  /** What applying with nothing ticked means; the reports' default otherwise. */
  empty?: ReportAccounts;
  align?: "left" | "right";
  className?: string;
}) {
  const [draft, setDraft] = useState<ReportAccounts>(p.value);
  // Whether a closed account is on budget isn't in the app's state, so it's asked for when the list opens.
  const [closed, setClosed] = useState<Pickable[]>([]);
  const start = () => {
    setDraft(p.value);
    Promise.all(p.closedAccounts.map((a) => api.accountDetail(a.id).then((d) => ({ id: a.id, name: a.name, onBudget: d.account.on_budget !== 0 })))).then(setClosed, () =>
      setClosed(p.closedAccounts.map((a) => ({ id: a.id, name: a.name, onBudget: true }))),
    );
  };
  const open = p.accounts.filter((a) => !a.closed);
  const every: Pickable[] = [...open.map((a) => ({ id: a.id, name: a.name, onBudget: a.on_budget !== 0 })), ...closed];
  const ticked = new Set(Array.isArray(draft) ? draft : every.filter((a) => draft === "all" || a.onBudget === (draft === "on-budget")).map((a) => a.id));
  const set = (ids: string[], on: boolean) => {
    const next = new Set(ticked);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    setDraft(every.filter((a) => next.has(a.id)).map((a) => a.id));
  };
  const groups = [
    ...accountSections(open).flatMap((s) => s.groups.map((g) => ({ id: g.id, label: g.label as string, list: g.accounts.map((a) => ({ id: a.id, name: accountLabel(a).name })) }))),
    ...(closed.length ? [{ id: "closed", label: "Closed", list: closed }] : []),
  ];
  return (
    <Picker title="Accounts" icon="credit" label={p.label} align={p.align} className={p.className} onOpen={start} apply={{ run: () => p.onChange(Array.isArray(draft) && !draft.length ? (p.empty ?? "on-budget") : draft, [...ticked]), can: true }}>
      {() => (
        <>
          <div className="tw:flex tw:gap-2" role="group" aria-label="Sets of accounts">
            {(
              [
                ["all", "All"],
                ["on-budget", "On budget"],
                ["tracking", "Tracking only"],
              ] as const
            ).map(([id, label]) => (
              <Button key={id} variant="outline" className={cn(CHOICE, "opt")} aria-pressed={draft === id} onClick={() => setDraft(id)}>
                {label}
              </Button>
            ))}
          </div>
          <div className="options tw:max-h-[320px] tw:max-lg:max-h-none">
            {groups.map((g) => (
              <div key={g.id}>
                <Check heading label={g.label} checked={g.list.every((a) => ticked.has(a.id))} some={g.list.some((a) => ticked.has(a.id))} onChange={(on) => set(g.list.map((a) => a.id), on)} />
                {g.list.map((a) => (
                  <Check key={a.id} label={a.name} checked={ticked.has(a.id)} onChange={(on) => set([a.id], on)} />
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </Picker>
  );
}

/** The time axis of the chart and the table, chosen beside the dates and accounts. It names the interval drawn, which can be longer than the one asked for. */
export function ByMenu(p: { by: ReportBy; report: Pick<MoneyReport, "interval" | "intervals">; onChange: (by: ReportBy) => void; className?: string }) {
  const choices: { id: ReportBy; label: string; reason?: string }[] = [
    { id: "auto", label: "Automatic" },
    ...p.report.intervals.map((i) => ({ id: i.id, label: INTERVAL_LABELS[i.id], reason: i.allowed ? undefined : (i.reason ?? "Too many") })),
  ];
  return (
    <Picker title="By" align="right" label={`By ${INTERVAL_LABELS[p.report.interval].toLowerCase()}`} className={p.className}>
      {(close) => (
        <div className="tw:flex tw:flex-col tw:gap-1" role="group" aria-label="Interval">
          {choices.map((c) => (
            // The reason sits on a wrapper: a disabled button shows no tooltip of its own.
            <span key={c.id} title={c.reason}>
              <Button
                variant="ghost"
                className={cn(CHOICE, "opt tw:w-full")}
                aria-pressed={p.by === c.id}
                disabled={!!c.reason}
                onClick={() => {
                  p.onChange(c.id);
                  close();
                }}
              >
                {c.label}
              </Button>
            </span>
          ))}
        </div>
      )}
    </Picker>
  );
}
