import { api, ApiError, postEvents, type AskAnswer, type BulkResult, type Tx } from "./api.ts";
import { localToday } from "./dates.ts";

/**
 * The Ask Glen conversation, kept outside the panel so closing and reopening it (or reloading the page) picks up
 * where it left off. Like the undo stack (undo.ts) it lives in this tab's sessionStorage: never on the server, never
 * shared with another tab, emptied when the tab shows another household and on sign out. A question still being
 * answered keeps going while the panel is closed; only Cancel stops it.
 */

/** What became of a preview of Glen's proposed changes, so a reopened panel doesn't offer it again. */
export type PreviewOutcome = { kind: "done"; result: BulkResult } | { kind: "discarded" };

export type Turn =
  | { role: "user"; content: string }
  | { role: "glen"; content: string; answer: AskAnswer; cited: Tx[]; outcome?: PreviewOutcome }
  | { role: "problem"; content: string; code?: string };

const KEY = "gmoney.ask";
/** The most turns kept; older ones drop off the top (the model only ever sees the last 12 anyway). */
const CAP = 60;

interface Stored {
  household: string;
  turns: Turn[];
}

export interface Conversation {
  turns: Turn[];
  /** What Glen is doing right now ("Looking up transactions…"), or null when he isn't answering. */
  busy: string | null;
}

// In private mode sessionStorage can refuse writes; the conversation then lives here until the page closes.
let stored: Stored = load();
let busy: string | null = null;
let cancelCtl: AbortController | null = null;
let snapshot: Conversation = { turns: stored.turns, busy };
const listeners = new Set<() => void>();

function load(): Stored {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Stored | null;
    if (s && typeof s.household === "string" && Array.isArray(s.turns)) {
      // A reload while Glen was answering ended that request: say so, rather than leave the question unanswered.
      if (s.turns.at(-1)?.role === "user") s.turns.push({ role: "problem", content: "Stopped." });
      return s;
    }
  } catch {
    /* unreadable or private mode */
  }
  return { household: "", turns: [] };
}

function emit() {
  snapshot = { turns: stored.turns, busy };
  for (const l of listeners) l();
}

function save(s: Stored) {
  stored = { ...s, turns: s.turns.slice(-CAP) };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(stored));
  } catch {
    /* private mode or full: kept in memory instead */
  }
  emit();
}

const append = (t: Turn) => save({ ...stored, turns: [...stored.turns, t] });
const setBusy = (b: string | null) => {
  busy = b;
  emit();
};

/** For useSyncExternalStore. */
export function subscribeConversation(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}
export const getConversation = () => snapshot;

/** The household this tab shows. A conversation about another household is dropped. */
export function setConversationHousehold(id: string) {
  if (stored.household && stored.household !== id) {
    cancelCtl?.abort();
    save({ household: id, turns: [] });
  } else if (stored.household !== id) save({ ...stored, household: id });
}

/** Start over: stops any answer in progress and empties the conversation. */
export function clearConversation() {
  cancelCtl?.abort();
  save({ ...stored, turns: [] });
}

/** On sign out: nothing of the conversation stays in the tab. */
export function forgetConversation() {
  cancelCtl?.abort();
  stored = { household: "", turns: [] };
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
  emit();
}

export const cancelQuestion = () => cancelCtl?.abort();

/** Records what the user did with the preview on this turn (one from getConversation). */
export function setPreviewOutcome(turn: Turn, outcome: PreviewOutcome) {
  if (turn.role !== "glen" || !stored.turns.includes(turn)) return;
  save({ ...stored, turns: stored.turns.map((x) => (x === turn ? { ...turn, outcome } : x)) });
}

/** Asks Glen, with the conversation so far as context. `stepLabel` words a step the server reports. */
export async function askQuestion(question: string, stepLabel: (step: { type: string; name?: string }) => string): Promise<void> {
  const q = question.trim();
  if (!q || busy) return;
  const prior: { role: "user" | "assistant"; content: string }[] = [];
  for (const t of stored.turns) {
    if (t.role === "user") prior.push({ role: "user", content: t.content });
    else if (t.role === "glen") prior.push({ role: "assistant", content: t.content });
  }
  const household = stored.household;
  append({ role: "user", content: q });
  setBusy("Thinking…");
  const ctl = new AbortController();
  cancelCtl = ctl;
  // A clear, sign out or household switch while this was running leaves nothing to add the answer to.
  const stale = () => stored.household !== household || stored.turns.length === 0;
  try {
    let answer: AskAnswer | null = null;
    let failure: { error: string; code?: string } | null = null;
    await postEvents(
      "/ai/ask",
      { question: q, prior, today: localToday() },
      (type, data) => {
        if (type === "step") setBusy(stepLabel(data));
        else if (type === "answer") answer = data;
        else if (type === "error") failure = data;
      },
      ctl.signal,
    );
    if (failure) throw new ApiError((failure as { error: string }).error, 502, failure);
    if (!answer) throw new Error("Glen didn't answer. Try again.");
    const a = answer as AskAnswer;
    // The cited transactions, as they are now (payee, date, amount), so each chip says what it is.
    const cited = a.citations.length ? await api.transactions({ ids: a.citations }, { limit: 50 }).then((r) => r.rows).catch(() => []) : [];
    if (!stale()) append({ role: "glen", content: a.text, answer: a, cited });
  } catch (e) {
    if (stale()) return;
    if (!ctl.signal.aborted) append({ role: "problem", content: (e as Error).message, code: e instanceof ApiError ? e.body?.code : undefined });
    else append({ role: "problem", content: "Stopped." });
  } finally {
    if (cancelCtl === ctl) {
      cancelCtl = null;
      setBusy(null);
    }
  }
}
