/** An envelope's goal in its details: an amount every so often or by a month, and whether it fills by itself. */
import { useState, type FormEvent } from "react";
import { money, parseMoney, type BudgetGoal, type BudgetLine } from "../api.ts";
import { localToday, showDate } from "../dates.ts";
import { Toggle } from "../settings/Toggle.tsx";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";
import { goalSummary, monthName } from "./goals.ts";
import type { Run } from "./parts.tsx";

type Unit = "day" | "week" | "month" | "payday";
interface Draft {
  kind: "every" | "by_date";
  amount: string;
  n: string;
  unit: Unit;
  month: string;
  after: "hide" | "again";
}

const monthsOn = (today: string, n: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);

function draftOf(saved: BudgetGoal | null, today: string): Draft {
  const g = saved?.goal;
  return {
    kind: g?.kind ?? "every",
    amount: g ? (g.amount / 100).toFixed(2) : "",
    n: g?.kind === "every" && g.n ? String(g.n) : "1",
    unit: g?.kind === "every" ? g.unit : "month",
    month: g?.kind === "by_date" ? g.month : monthsOn(today, 6),
    after: g?.kind === "by_date" ? g.after : "hide",
  };
}

/** The draft as the command takes it, or null while something is missing. */
function goalOf(d: Draft) {
  const amount = parseMoney(d.amount);
  if (amount === null || amount <= 0) return null;
  if (d.kind === "by_date") return { kind: d.kind, amount, month: d.month, after: d.after };
  const n = d.unit === "payday" ? null : Number(d.n);
  return n === null || (Number.isInteger(n) && n >= 1 && n <= 365) ? { kind: d.kind, amount, n, unit: d.unit } : null;
}

function Pair<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (v: T) => void }) {
  return (
    <div className="tw:flex tw:gap-1" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <Button key={key} type="button" variant={value === key ? "primary" : "outline"} size="control" aria-pressed={value === key} onClick={() => onPick(key)}>
          {text}
        </Button>
      ))}
    </div>
  );
}

export function GoalForm({ line, run, editable }: { line: BudgetLine; run: Run; editable: boolean }) {
  const today = localToday();
  const saved = line.goal;
  const [draft, setDraft] = useState(() => draftOf(saved, today));
  const [adding, setAdding] = useState(false);
  const [auto, setAuto] = useState(saved?.auto ?? false);
  /** The switch was pressed while other changes waited, so it waits for Save with them. */
  const [held, setHeld] = useState(false);

  if (!editable) return saved ? <Field label="Goal">{goalSummary(saved)}</Field> : null;
  if (!saved && !adding) {
    return (
      <div>
        <Button variant="outline" size="control" className="tw:border-dashed" onClick={() => setAdding(true)}>Set a goal</Button>
      </div>
    );
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  // A month that is over can't be saved again.
  const past = draft.kind === "by_date" && draft.month < monthsOn(today, 0);
  const goal = past ? null : goalOf(draft);
  const edited = !saved || JSON.stringify(draft) !== JSON.stringify(draftOf(saved, today));
  const changed = edited || (held && auto !== saved.auto);
  const send = (next: unknown, fill: boolean) => run({ type: "setGoal", categoryId: line.categoryId, goal: next, auto: fill, date: today, version: line.version });
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (goal && changed) void send(goal, auto);
  };
  /** A goal that is saved and unchanged takes the switch at once; otherwise it goes with Save. */
  const fill = async (on: boolean) => {
    setAuto(on);
    if (changed || !goal) setHeld(true);
    else if ((await send(goal, on)) === undefined) setAuto(!on);
  };
  const months = Array.from({ length: 61 }, (_, i) => monthsOn(today, i));
  if (!months.includes(draft.month)) months.unshift(draft.month);

  return (
    <form className="tw:flex tw:flex-col tw:gap-2" onSubmit={save}>
      <div className="tw:text-xs tw:font-semibold tw:text-muted-foreground">Goal</div>
      <Pair label="Kind of goal" value={draft.kind} options={[["every", "Every"], ["by_date", "By a date"]]} onPick={(kind) => set({ kind })} />
      {draft.kind === "every" ? (
        <div className="tw:flex tw:flex-wrap tw:gap-2">
          <input aria-label="Goal amount" inputMode="decimal" autoFocus={!saved} className="tw:w-28 tw:text-right tw:tabular-nums" value={draft.amount} onChange={(e) => set({ amount: e.target.value })} />
          {draft.unit !== "payday" && <input aria-label="How many" inputMode="numeric" className="tw:w-14 tw:text-right" value={draft.n} onChange={(e) => set({ n: e.target.value })} />}
          <select aria-label="How often" value={draft.unit} onChange={(e) => set({ unit: e.target.value as Unit })}>
            <option value="day">Days</option>
            <option value="week">Weeks</option>
            <option value="month">Months</option>
            <option value="payday">Paycheck</option>
          </select>
        </div>
      ) : (
        <>
          <Field label="I need">
            <input aria-label="Goal amount" inputMode="decimal" autoFocus={!saved} className="tw:w-28 tw:text-right tw:tabular-nums" value={draft.amount} onChange={(e) => set({ amount: e.target.value })} />
          </Field>
          <Field label="By">
            <select aria-label="By" value={draft.month} onChange={(e) => set({ month: e.target.value })}>
              {months.map((m) => (
                <option key={m} value={m}>{monthName(m)}</option>
              ))}
            </select>
          </Field>
          <Field label="When spent">
            <Pair label="When spent" value={draft.after} options={[["hide", "Hide it"], ["again", "Save again"]]} onPick={(after) => set({ after })} />
          </Field>
          {!changed && saved.overdue && <div className="tw:text-muted-foreground">Was due {monthName(draft.month)}</div>}
          {!changed && !saved.overdue && !!saved.each && (
            <div className="tw:flex tw:justify-between tw:gap-3">
              <span>Each {saved.per}</span>
              <span className="tw:tabular-nums">{money(saved.each)}</span>
            </div>
          )}
        </>
      )}
      {!changed && saved.short > 0 && <div className="tw:text-xs tw:text-muted-foreground">Short by {money(saved.short)} last time</div>}
      <div className="tw:flex tw:items-center tw:justify-between tw:gap-3 tw:border-t tw:border-border tw:pt-2">
        <span>
          Fill automatically
          {!changed && saved.next && <span className="tw:block tw:text-xs tw:text-muted-foreground">Next on {showDate(saved.next)}</span>}
        </span>
        <Toggle label="Fill automatically" on={auto} disabled={past} onChange={(on) => void fill(on)} />
      </div>
      <div className="tw:flex tw:items-center tw:gap-2">
        {saved && <Button type="button" variant="ghost" size="control" onClick={() => void send(null, false)}>Remove goal</Button>}
        {changed && (
          <span className="tw:ml-auto tw:flex tw:gap-2">
            <Button
              type="button"
              variant="ghost"
              size="control"
              onClick={() => {
                setDraft(draftOf(saved, today));
                setAuto(saved?.auto ?? false);
                setHeld(false);
                setAdding(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="control" disabled={!goal}>Save</Button>
          </span>
        )}
      </div>
    </form>
  );
}
