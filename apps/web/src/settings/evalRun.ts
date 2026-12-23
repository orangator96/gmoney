import { useEffect, useState } from "react";
import { ApiError, getEvents, postEvents, type AiEvalMetrics, type AiRating } from "../api.ts";
import { RATING_LABEL, pct } from "./aiText.tsx";

export type Notify = (t: string, k?: "info" | "error" | "done" | "trouble", undo?: string) => void;
export type EvalProgress = { feature: string; model: string; providerId: string; source: string; done: number; total: number; startedAt: number; sofar?: AiEvalMetrics; waitUntil?: number };

/**
 * The built-in test runs on the server, so it carries on when you leave Settings. This follows it from outside any
 * component: leaving and coming back picks up its progress, and the "done" notice still shows wherever you are.
 */
export const evalWatch = {
  run: null as EvalProgress | null,
  following: false,
  /** While a page is only checking whether a test is running: resolves once it knows. */
  checking: null as Promise<void> | null,
  tick: 0,
  subs: new Set<() => void>(),
  /** The latest notifier from the page, so a notice still reaches whichever screen is showing. */
  notify: null as Notify | null,
  set(run: EvalProgress | null) {
    this.run = run;
    for (const f of this.subs) f();
  },
};

/** A test to start; on your own rows a cloud model may need this run's yes. */
export type EvalStart = { feature: string; providerId: string; model: string; source?: "builtin" | "history"; consentProviderId?: string; consentEpoch?: number };

/** Follows the running test, starting one when told to. Gives the code when the server wants a yes for this run first. */
export async function followEval(start?: EvalStart): Promise<string | undefined> {
  // "Run the test" while the page is still checking for a running one: wait for the answer rather than drop the click.
  if (start && evalWatch.checking) await evalWatch.checking;
  if (evalWatch.following) return;
  evalWatch.following = true;
  if (start) evalWatch.set({ feature: start.feature, providerId: start.providerId, model: start.model, source: start.source ?? "builtin", done: 0, total: 0, startedAt: Date.now() });
  const notify: Notify = (...a) => evalWatch.notify?.(...a);
  let known!: () => void;
  if (!start) evalWatch.checking = new Promise((r) => (known = r));
  else known = () => {};
  let ended = false;
  const onEvent = (type: string, data: any) => {
    const r = evalWatch.run;
    if (type === "running") {
      known();
      evalWatch.set(r && r.model === data.model ? r : { feature: data.feature, providerId: data.providerId, model: data.model, source: data.source ?? "builtin", done: 0, total: 0, startedAt: Date.parse(data.startedAt) || Date.now() });
    } else if (type === "progress" && r) evalWatch.set({ ...r, done: data.done, total: data.total, sofar: data.sofar, waitUntil: undefined });
    else if (type === "wait" && r) evalWatch.set({ ...r, waitUntil: Date.now() + Number(data.ms) });
    else if (type === "stopped" || type === "error" || type === "done") {
      ended = true;
      if (type === "stopped") notify("Stopped the test. Nothing was saved from it.", "info");
      else if (type === "error") notify(data.error, "trouble");
      else notify(`${data.run.model}: ${pct(data.run.metrics.accuracy)} right in the test. ${RATING_LABEL[data.rating.rating as AiRating["rating"]]}.`, "done");
    }
  };
  let refused = false;
  let needsYes: string | undefined;
  try {
    if (start) await postEvents("/ai/evals", start, onEvent);
    else await getEvents("/ai/evals/running", onEvent);
  } catch (e) {
    // A refusal (already running, no such provider) ends it; a dropped connection doesn't stop the test on the server.
    refused = e instanceof ApiError;
    // Only looking for a running test, before the app knew your role: nothing to say. A test someone started says why.
    const code = refused ? ((e as ApiError).body?.code as string | undefined) : undefined;
    if (code === "consent_required" || code === "consent_stale") needsYes = code;
    else if (refused && (start || code !== "owner_only")) notify((e as Error).message, "trouble");
  } finally {
    known();
    evalWatch.checking = null;
    evalWatch.following = false;
  }
  if (evalWatch.run && !ended && !refused) {
    // The stream dropped mid-run (network, a proxy's idle timeout): follow the test again.
    await new Promise((r) => setTimeout(r, 2000));
    return followEval();
  }
  if (evalWatch.run) {
    evalWatch.tick++;
    evalWatch.set(null);
  }
  return needsYes;
}

export function useEvalRun(notify: Notify, owner: boolean) {
  const [, rerender] = useState(0);
  evalWatch.notify = notify;
  useEffect(() => {
    const f = () => rerender((n) => n + 1);
    evalWatch.subs.add(f);
    // A test started earlier (in this tab or another, or before a reload) shows its progress again.
    // The test is the household's: asking about it is refused to anyone but an owner.
    if (owner) followEval();
    return () => void evalWatch.subs.delete(f);
  }, [owner]);
  return evalWatch.run;
}

