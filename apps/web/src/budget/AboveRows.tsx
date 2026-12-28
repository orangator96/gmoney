/**
 * The rows filed on a group itself that no envelope pays for, with the three ways to settle them
 * (docs/specs/2026-12-24-envelopes, "Above the envelopes").
 */
import { useState, type FormEvent } from "react";
import { money, parseMoney, type BudgetLine, type BudgetView, type Category, type EnvelopeDetail } from "../api.ts";
import { localToday, showDate } from "../dates.ts";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";
import type { Run } from "./parts.tsx";

export function AboveRows(p: {
  view: BudgetView;
  run: Run;
  categories: Category[];
  line: BudgetLine;
  rows: EnvelopeDetail["above"];
  editable: boolean;
  /** Nothing is left above the envelopes. */
  onDone: () => void;
}) {
  const group = p.line.categoryId;
  // Everything is checked to begin with, a row that arrives later too.
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [form, setForm] = useState<"reassign" | "new" | null>(null);
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [under, setUnder] = useState(group);
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const checked = p.rows.filter((r) => !unchecked.has(r.transactionId));
  const total = Math.max(-checked.reduce((n, r) => n + r.amount, 0), 0);
  const amount = typed ?? (total / 100).toFixed(2);
  const cents = amount.trim() === "" ? 0 : parseMoney(amount);
  const short = Math.max(-(p.line.available ?? 0), 0);
  const categories = p.categories.filter((c) => c.visible && c.role !== "ready_to_assign");
  // A new category is an envelope of its own only at the top or under a group.
  const groups = new Set(p.view.lines.filter((l) => l.kind === "group").map((l) => l.categoryId));

  const run = async (cmd: Record<string, unknown>, all: boolean) => {
    setBusy(true);
    const done = await p.run({ ...cmd, date: localToday(), lastMoveId: p.view.lastMoveId });
    setBusy(false);
    if (done === undefined) return;
    setForm(null);
    setTyped(null);
    setName("");
    if (all) p.onDone();
  };
  const settle = (e: FormEvent, extra: Record<string, unknown>) => {
    e.preventDefault();
    void run({ type: "settleRows", fromCategoryId: group, rows: checked.map((r) => ({ id: r.transactionId, version: r.version })), ...extra }, checked.length === p.rows.length);
  };
  const buttons = (verb: string, ok: boolean) => (
    <div className="tw:flex tw:justify-end tw:gap-2">
      <Button type="button" variant="ghost" size="control" onClick={() => setForm(null)}>Cancel</Button>
      <Button type="submit" variant="primary" size="control" disabled={!ok || !checked.length || busy}>{verb}</Button>
    </div>
  );

  return (
    <>
      <ul className="tw:m-0 tw:list-none tw:p-0">
        {p.rows.map((r) => (
          <li key={r.transactionId} className="tw:border-t tw:border-border">
            <label className="tw:flex tw:items-center tw:gap-2 tw:py-1.5">
              {p.editable && (
                <input
                  type="checkbox"
                  checked={!unchecked.has(r.transactionId)}
                  onChange={(e) => {
                    const next = new Set(unchecked);
                    if (e.target.checked) next.delete(r.transactionId);
                    else next.add(r.transactionId);
                    setUnchecked(next);
                    setTyped(null);
                  }}
                />
              )}
              <span className="tw:flex-none tw:text-muted-foreground tw:tabular-nums">{showDate(r.date)}</span>
              <span className="tw:min-w-0 tw:flex-1 tw:truncate" title={r.payee ?? r.account}>{r.payee ?? r.account}</span>
              <span className="tw:flex-none tw:tabular-nums">{money(r.amount)}</span>
            </label>
          </li>
        ))}
      </ul>
      {p.editable && !form && (
        <div className="tw:flex tw:flex-col tw:gap-2">
          <Button variant="outline" size="control" disabled={!checked.length} onClick={() => setForm("reassign")}>Reassign</Button>
          <Button variant="outline" size="control" disabled={!checked.length} onClick={() => setForm("new")}>New category</Button>
          {short > 0 && (
            <Button variant="outline" size="control" disabled={busy} onClick={() => void run({ type: "moveMoney", from: null, to: { categoryId: group }, amount: short }, true)}>
              Allocate {money(short)}
            </Button>
          )}
        </div>
      )}
      {p.editable && form === "reassign" && (
        <form className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:p-3" onSubmit={(e) => settle(e, { categoryId: target })}>
          <Field label="Category">
            <select aria-label="Category" autoFocus className="tw:w-full tw:min-w-0" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose…</option>
              {categories.filter((c) => c.id !== group).map((c) => (
                <option key={c.id} value={c.id}>{c.path.join(" › ")}</option>
              ))}
            </select>
          </Field>
          {buttons("Reassign", !!target)}
        </form>
      )}
      {p.editable && form === "new" && (
        <form
          className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:p-3"
          onSubmit={(e) => settle(e, { newCategory: { parentId: under || null, name: name.trim() }, amount: cents })}
        >
          <Field label="Name">
            <input aria-label="Name" autoFocus className="tw:w-full" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Under">
            <select aria-label="Under" className="tw:w-full tw:min-w-0" value={under} onChange={(e) => setUnder(e.target.value)}>
              <option value="">Top level</option>
              {categories.filter((c) => groups.has(c.id)).map((c) => (
                <option key={c.id} value={c.id}>{c.path.join(" › ")}</option>
              ))}
            </select>
          </Field>
          <Field label="Allocate">
            <input aria-label="Allocate" inputMode="decimal" className="tw:w-28 tw:text-right tw:tabular-nums" value={amount} onChange={(e) => setTyped(e.target.value)} />
          </Field>
          {buttons("Create", !!name.trim() && cents !== null && cents >= 0)}
        </form>
      )}
    </>
  );
}
