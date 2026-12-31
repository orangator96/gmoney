import { useState } from "react";
import { ApiError, api, num, type BatchResult, type Review, type SelectionRow, type Suggestion, type TransferPlan, type Tx, type TxQuery } from "../api.ts";
import { makeNewCategory, type NewCategory } from "../categoryPaths.ts";
import { newActionId, recordAction } from "../undo.ts";
import type { OtherSide } from "./otherSides.ts";
import { approval, blocked, canUnapprove, needsApprove, pickable } from "./rowState.ts";

/**
 * What is selected: rows checked by hand (loaded rows only), or the whole current list (every row the search and
 * tab match, loaded or not) minus the ones unchecked since.
 */
export type Selection = { kind: "ids"; ids: Set<string> } | { kind: "matching"; except: Set<string> };
export const NO_SELECTION: Selection = { kind: "ids", ids: new Set() };

const CHUNK = 500;

/** Approve, categorize or merge many rows at once: the checked ones, or a whole list. Each is one action for undo. */
export function useBulkActions(p: {
  rows: Tx[];
  sel: Selection;
  setSel: (s: Selection) => void;
  /** The query the shown list came from, and how many rows it holds. */
  query: TxQuery;
  total: number;
  review: Review | null;
  suggestionFor: Map<string, Suggestion>;
  pointedAt: Map<string, Suggestion>;
  ruleOf: (t: Tx) => SelectionRow;
  /** Keep these rows where they are once they stop matching the list. */
  keep: (ids: string[]) => void;
  /** A bulk action is starting. */
  onStart: () => void;
  notify: (text: string, kind?: "info" | "error" | "done" | "trouble", undo?: string) => void;
  reload: () => Promise<void>;
  hold: (on: boolean) => void;
}) {
  const { rows, sel, setSel, suggestionFor, pointedAt, ruleOf, keep } = p;
  const [progress, setProgress] = useState<{ verb: string; done: number; of: number } | null>(null);

  /** Rows that need their own decision first are left out of bulk actions and counted in the message. */
  const skippedNote = (n: number) => (n ? `; ${num(n)} left for you to look at (a split, a bank change or a question on the row)` : "");

  /** The rows a selection stands for, with current versions. A whole list asks the server, which checks the count. */
  const resolve = async (s: Selection): Promise<SelectionRow[] | null> => {
    if (s.kind === "ids") return rows.filter((t) => s.ids.has(t.id)).map(ruleOf);
    try {
      // The query the shown list and its total came from: right after a new search or tab the screen can still be
      // showing the old list, and the count check must never pass against a different query's rows.
      return (await api.resolveSelection(p.query, [...s.except], p.total)).rows;
    } catch (e) {
      if (e instanceof ApiError && e.body?.code === "selection_changed") {
        p.notify(`The matching transactions changed (now ${num(e.body.count)}). Check and try again.`, "error");
        await p.reload();
        return null;
      }
      throw e;
    }
  };

  /** Send commands in chunks of 500, showing progress. Every chunk of one bulk action carries the same action id. */
  const runChunks = async (verb: string, commands: Record<string, unknown>[], action: { id: string; undoable: boolean }) => {
    const out: BatchResult[] = [];
    for (let i = 0; i < commands.length; i += CHUNK) {
      setProgress({ verb, done: i, of: commands.length });
      const r = await api.commandBatch(commands.slice(i, i + CHUNK), action.id);
      action.undoable ||= r.undoable;
      out.push(...r.results);
    }
    return out;
  };
  const tally = (res: BatchResult[]) => ({
    done: res.filter((r) => r.ok).length,
    conflicts: res.filter((r) => !r.ok && r.status === 409).length,
    refused: res.filter((r) => !r.ok && r.status !== 409).length,
  });
  const outcome = (verb: string, done: number, conflicts: number, refused: number, skipped: number) =>
    `${verb} ${num(done)}${conflicts ? `; ${num(conflicts)} changed since and were skipped` : ""}${refused ? `; ${num(refused)} couldn't be changed` : ""}${skippedNote(skipped)}`;

  const bulk = async (s: Selection, action: { approve: true } | { unapprove: true } | { keepDate: true } | { categoryId: string | null; create?: NewCategory }) => {
    if (progress) return;
    p.onStart();
    p.hold(true); // live refreshes wait; one runs at the end
    // The whole bulk action, every chunk and both steps, is one action for undo.
    const act = { id: newActionId(), undoable: false };
    let label = "keepDate" in action ? "Kept the old date" : "approve" in action ? "Approved" : "unapprove" in action ? "Unapproved" : "Categorized";
    try {
      const resolved = await resolve(s);
      if (!resolved) return;
      if ("approve" in action) {
        const todo = resolved.filter((r) => needsApprove(r) && !blocked(r));
        if (s.kind === "ids") keep(todo.map((r) => r.id)); // hand-picked rows stay put; a whole list goes
        const res = tally(await runChunks("Approving", todo.map(approval), act));
        setSel(NO_SELECTION);
        label = outcome("Approved", res.done, res.conflicts, res.refused, resolved.filter(blocked).length);
        p.notify(label, "done", act.undoable ? act.id : undefined);
      } else if ("keepDate" in action) {
        const todo = resolved.filter((r) => r.date_before_bank);
        keep(todo.map((r) => r.id));
        const res = tally(await runChunks("Keeping the old date on", todo.map((r) => ({ type: "keepDate", id: r.id, version: r.version })), act));
        setSel(NO_SELECTION);
        label = outcome("Kept the old date on", res.done, res.conflicts, res.refused, 0);
        p.notify(label, "done", act.undoable ? act.id : undefined);
      } else if ("unapprove" in action) {
        const todo = resolved.filter(canUnapprove);
        keep(todo.map((r) => r.id));
        const res = tally(await runChunks("Unapproving", todo.map((r) => ({ type: "unapprove", id: r.id, version: r.version })), act));
        setSel(NO_SELECTION);
        label = outcome("Unapproved", res.done, res.conflicts, res.refused, 0);
        p.notify(label, "done", act.undoable ? act.id : undefined);
      } else {
        const todo = resolved.filter(pickable);
        if (s.kind === "ids") keep(todo.map((r) => r.id));
        let categoryId = action.categoryId;
        if (action.create) {
          categoryId = await makeNewCategory(action.create, async (cmd) => {
            const made = await api.command(cmd, act.id);
            act.undoable ||= made.undoable;
            return made.result.id;
          });
        }
        const res = tally(await runChunks("Categorizing", todo.map((r) => ({ type: "categorize", id: r.id, version: r.version, categoryId })), act));
        setSel(NO_SELECTION);
        label = outcome(categoryId === null ? "Uncategorized" : "Categorized", res.done, res.conflicts, res.refused, resolved.filter((r) => !r.tracking).length - todo.length); // tracking rows take no category: not left to look at
        p.notify(label, "done", act.undoable ? act.id : undefined);
      }
    } catch (e) {
      p.notify((e as Error).message, "error");
    } finally {
      if (act.undoable) recordAction({ actionId: act.id, label });
      setProgress(null);
      p.hold(false);
    }
  };
  /** The open duplicate question a row is part of, from either side. */
  const duplicateOf = (id: string) => {
    const s = suggestionFor.get(id) ?? pointedAt.get(id);
    return s?.kind === "duplicate" ? s : undefined;
  };
  const duplicatesIn = (ids: Iterable<string>) => {
    const out = new Map<string, Suggestion>();
    for (const id of ids) {
      const s = duplicateOf(id);
      if (s) out.set(s.id, s);
    }
    return [...out.values()];
  };
  /** How many checked rows carry a duplicate question; -1 for a whole-list selection while any are open (counted once resolved). */
  const checkedDuplicates = sel.kind === "ids" ? duplicatesIn(sel.ids).length : (p.review?.suggestions ?? []).some((s) => s.kind === "duplicate") ? -1 : 0;
  /** Merge every duplicate question among the selected rows, as one action for undo. */
  const mergeChecked = async () => {
    if (progress) return;
    p.hold(true);
    const act = { id: newActionId(), undoable: false };
    let label = "Merged duplicates";
    try {
      const resolved = await resolve(sel);
      if (!resolved) return;
      const todo = duplicatesIn(resolved.map((r) => r.id));
      const res = tally(await runChunks("Merging", todo.map((s) => ({ type: "acceptSuggestion", suggestionId: s.id })), act));
      setSel(NO_SELECTION);
      label = `Merged ${num(res.done)} ${res.done === 1 ? "duplicate" : "duplicates"}${res.conflicts ? `; ${num(res.conflicts)} changed since and were skipped` : ""}${res.refused ? `; ${num(res.refused)} couldn't be merged (already handled, or a problem)` : ""}`;
      p.notify(label, "done", act.undoable ? act.id : undefined);
    } catch (e) {
      p.notify((e as Error).message, "error");
    } finally {
      if (act.undoable) recordAction({ actionId: act.id, label });
      setProgress(null);
      p.hold(false);
    }
  };

  /**
   * Delete rows, and with them the other sides of their transfers when asked. Those go after, and only where their own
   * row went: a row that is refused keeps its other side. Says which of `rows` stayed; null when nothing was tried.
   */
  const remove = async (rows: Pick<SelectionRow, "id" | "version">[], others: OtherSide[] = []) => {
    if (progress) return null;
    p.onStart();
    p.hold(true);
    const act = { id: newActionId(), undoable: false };
    let label = "Deleted transactions";
    let deleted = 0;
    let why = "";
    const send = async (list: Pick<SelectionRow, "id" | "version">[], done: number) => {
      const stayed: string[] = [];
      for (let i = 0; i < list.length; i += CHUNK) {
        setProgress({ verb: "Deleting", done: done + i, of: rows.length + others.length });
        const part = list.slice(i, i + CHUNK);
        try {
          const r = await api.command({ type: "deleteTransactions", rows: part.map((t) => ({ id: t.id, version: t.version })) }, act.id);
          act.undoable ||= r.undoable;
          deleted += r.result.deleted;
          stayed.push(...(r.result.refused as { id: string }[]).map((x) => x.id));
        } catch (e) {
          // A part where nothing can be deleted is refused whole: the rest still goes.
          if (!(e instanceof ApiError) || (e.status !== 400 && e.status !== 409)) throw e;
          why = e.message;
          stayed.push(...part.map((t) => t.id));
        }
      }
      return stayed;
    };
    try {
      const left = new Set(await send(rows, 0));
      const going = others.filter((o) => !left.has(o.of));
      const otherLeft = others.length - going.length + (await send(going, rows.length)).length;
      if (!deleted && why) p.notify(why, "error");
      else {
        setSel(NO_SELECTION);
        label = `Deleted ${num(deleted)}${left.size ? `; ${num(left.size)} couldn't be deleted` : ""}`;
        if (otherLeft) label += `; ${otherLeft === 1 ? "1 other side" : `${num(otherLeft)} other sides`} stayed`;
        p.notify(label, "done", act.undoable ? act.id : undefined);
      }
      return { left };
    } catch (e) {
      p.notify((e as Error).message, "error");
      return null;
    } finally {
      if (act.undoable) recordAction({ actionId: act.id, label });
      setProgress(null);
      p.hold(false);
      await p.reload();
    }
  };

  /** The plan shown, and the selection it was worked out for: any other selection drops it. */
  const [planned, setPlanned] = useState<{ plan: TransferPlan; for: Selection } | null>(null);
  const plan = planned?.for === sel ? planned.plan : null;
  const planTransfers = async () => {
    if (progress) return;
    p.onStart();
    try {
      const resolved = await resolve(sel);
      if (resolved?.length) setPlanned({ plan: await api.transferPreview(resolved.map((r) => r.id)), for: sel });
    } catch (e) {
      p.notify((e as Error).message, "error");
    }
  };
  const linkPlanned = async () => {
    if (progress || !plan) return;
    p.hold(true);
    const act = { id: newActionId(), undoable: false };
    const n = plan.pairs.length;
    const label = `Linked ${num(n)} ${n === 1 ? "transfer" : "transfers"}${plan.left.length ? `; ${num(plan.left.length)} left` : ""}`;
    setProgress({ verb: "Linking", done: 0, of: n });
    try {
      const r = await api.command({ type: "linkTransfers", pairs: plan.pairs }, act.id);
      act.undoable = r.undoable;
      keep(plan.pairs.flatMap((x) => [x.id, x.otherId]));
      // The rows that were left stay checked, so they can be gone through.
      const left = plan.left.map((l) => l.id).filter((id) => rows.some((t) => t.id === id));
      setSel(left.length ? { kind: "ids", ids: new Set(left) } : NO_SELECTION);
      p.notify(label, "done", act.undoable ? act.id : undefined);
    } catch (e) {
      p.notify(e instanceof ApiError && e.status === 409 ? "Something changed since. Try again." : (e as Error).message, "error");
      await p.reload();
    } finally {
      if (act.undoable) recordAction({ actionId: act.id, label });
      setPlanned(null);
      setProgress(null);
      p.hold(false);
    }
  };

  return { progress, remove, bulk, resolve, mergeChecked, checkedDuplicates, plan, planTransfers, linkPlanned, cancelPlan: () => setPlanned(null) };
}
