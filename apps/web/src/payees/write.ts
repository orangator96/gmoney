// The Payees page's writes: each is one action, so one Undo puts it back.
import { ApiError, api } from "../api.ts";
import { newActionId, recordAction, sendUndoable } from "../undo.ts";

export type Notify = (text: string, kind?: "info" | "error" | "done" | "trouble", undo?: string) => void;
export interface Version {
  id: string;
  name: string;
  version: number;
}

const STALE = "That changed since you loaded it (maybe a sync or another device). Showing the latest; try again.";

export const problem = (e: unknown) => (e instanceof ApiError && e.status === 409 ? STALE : (e as Error).message);

/** One command, then its toast. */
export async function send(notify: Notify, cmd: Record<string, unknown>, done: string) {
  const r = await sendUndoable(cmd, done);
  notify(done, "done", r.undoable ? r.actionId : undefined);
}

/** Merge each of `from` into `into`, as one action. One that changed meanwhile is left as it is, and named. */
export async function merge(notify: Notify, from: Version[], into: Version) {
  const actionId = newActionId();
  const r = await api.commandBatch(
    from.map((x) => ({ type: "mergePayees", id: x.id, version: x.version, intoId: into.id })),
    actionId,
  );
  const done = `Merged into ${into.name}`;
  const failed = from.filter((_, i) => !r.results[i]?.ok);
  if (r.undoable) recordAction({ actionId: r.actionId, label: done });
  if (failed.length) notify(`Couldn't merge ${failed.map((x) => x.name).join(", ")}: changed since you loaded it. Try again.`, "error", r.undoable ? r.actionId : undefined);
  else notify(done, "done", r.undoable ? r.actionId : undefined);
}
