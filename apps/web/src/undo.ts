import { api } from "./api.ts";

/**
 * Undo and redo, per browser tab. The server keeps no stack, only the events (every event a user action wrote
 * carries its action id); this keeps `{ actionId, label }` lists in sessionStorage, which survives a reload and is
 * never shared with another tab, so Ctrl+Z in one tab never undoes another tab's work. Last in, first out:
 * undoing pops an action and pushes its undo onto the redo list; redoing pops that and pushes its undo back.
 */
export interface UndoEntry {
  actionId: string;
  /** What it did, in the toast's words: "Approved 3", "Categorized as Groceries" */
  label: string;
  /** A move is never redone, so undoing it empties the redo list. */
  noRedo?: boolean;
}

const KEY = "gmoney.undo";
const CAP = 100;

interface Stored {
  household: string;
  undo: UndoEntry[];
  redo: UndoEntry[];
}

// In private mode sessionStorage can refuse writes; the stacks then live here until the page closes.
let memory: Stored | null = null;
let storageFailed = false;
const listeners = new Set<() => void>();
let version = 0;

function read(): Stored {
  // Once a write has failed, what's in sessionStorage is older than what's here.
  if (storageFailed && memory) return memory;
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Stored | null;
    if (s && Array.isArray(s.undo) && Array.isArray(s.redo)) return s;
  } catch {
    /* unreadable or private mode */
  }
  return { household: "", undo: [], redo: [] };
}

function write(s: Stored) {
  memory = s;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s));
    storageFailed = false;
  } catch {
    storageFailed = true; /* private mode: kept in memory instead */
  }
  version++;
  for (const l of listeners) l();
}

/** For the top bar's buttons: call `onChange` whenever either list changes. Returns the unsubscribe. */
export function subscribeStacks(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}
/** Changes whenever the lists do (for useSyncExternalStore). */
export const stacksVersion = () => version;

/** What Undo and Redo would do next, without taking anything off. */
export function peekStacks(): { undo?: UndoEntry; redo?: UndoEntry } {
  const s = read();
  return { undo: s.undo.at(-1), redo: s.redo.at(-1) };
}

/**
 * A new id for one user motion: a version 4 UUID. Built from crypto.getRandomValues, since browsers only offer
 * crypto.randomUUID in a secure context, and gmoney is often opened over plain HTTP on a home network.
 */
export function newActionId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The household this tab shows. A different one than the stacks were made in empties them. */
export function setHousehold(id: string) {
  const s = read();
  if (s.household && s.household !== id) write({ household: id, undo: [], redo: [] });
  else if (s.household !== id) write({ ...s, household: id });
}

/** A new action the user did: it is next to undo, and anything that could be redone no longer can. */
export function recordAction(entry: UndoEntry) {
  const s = read();
  write({ ...s, undo: [...s.undo, entry].slice(-CAP), redo: [] });
}

/** Take one off the undo list: the newest, or the one with this id. */
export function takeUndo(actionId?: string): UndoEntry | undefined {
  const s = read();
  const i = actionId ? s.undo.findIndex((e) => e.actionId === actionId) : s.undo.length - 1;
  if (i < 0) return undefined;
  const [entry] = s.undo.splice(i, 1);
  write(s);
  return entry;
}

export function takeRedo(): UndoEntry | undefined {
  const s = read();
  const entry = s.redo.pop();
  write(s);
  return entry;
}

/** After an undo, what undoes it (the redo). Never clears the rest of the redo list. */
export function putRedo(entry: UndoEntry) {
  const s = read();
  write({ ...s, redo: [...s.redo, entry].slice(-CAP) });
}

export function clearRedo() {
  write({ ...read(), redo: [] });
}

/** After a redo, what undoes it, without clearing the redo list. */
export function putUndo(entry: UndoEntry) {
  const s = read();
  write({ ...s, undo: [...s.undo, entry].slice(-CAP) });
}

export function clearStacks() {
  const s = read();
  write({ household: s.household, undo: [], redo: [] });
}

/** What a command says it did, for the label when the caller has no message of its own. */
const LABELS: Record<string, string> = {
  approve: "Approved",
  unapprove: "Unapproved",
  keepDate: "Kept the old date",
  categorize: "Categorized",
  setPayee: "Renamed the payee",
  setAllocated: "Changed an allocation",
  setEnvelopeLevel: "Changed how a category is budgeted",
  moveMoney: "Moved money",
  settleRows: "Put spending in an envelope",
  stopBudget: "Stopped budgeting",
  setMemo: "Changed the memo",
  split: "Split",
  acceptSuggestion: "Accepted a suggestion",
  mergeTransactions: "Merged two transactions",
  rejectSuggestion: "Dismissed a suggestion",
  linkTransfer: "Linked a transfer",
  markTransfer: "Marked as a transfer",
  linkTransfers: "Linked transfers",
  unlinkTransfer: "Unlinked a transfer",
  setTransferWait: "Kept a transfer waiting",
  notTransfer: "Marked as not a transfer",
  unmatch: "Split off a bank record",
  resolveConflict: "Resolved a bank change",
  reconcile: "Reconciled",
  reconcileStatement: "Reconciled",
  adjustToStatement: "Added an adjustment",
  useBankAmount: "Took the bank's amount",
  createRule: "Created a rule",
  acceptProposal: "Accepted a suggestion from Glen",
  dismissProposals: "Dismissed a suggestion from Glen",
  addTransaction: "Added a transaction",
  createAccount: "Added an account",
  setCleared: "Changed cleared",
  unlockTransaction: "Unlocked a transaction",
  editManualTransaction: "Edited a transaction",
  deleteManualTransaction: "Deleted a transaction",
  deleteTransactions: "Deleted transactions",
  restoreTransaction: "Put a transaction back",
  updateAccount: "Changed an account",
  deleteAccount: "Deleted an account",
  reorderAccounts: "Reordered accounts",
  createCategory: "Added a category",
  renameCategory: "Renamed a category",
  moveCategory: "Moved a category",
  setCategoryHidden: "Changed a category's visibility",
  deleteCategory: "Deleted a category",
  applyCategoryScheme: "Applied a category template",
  applyChanges: "Applied changes from Glen",
  dismissOrderMatch: "Took off an order",
  attachOrder: "Attached an order",
  matchOrder: "Attached an order",
  setOrderGiftCard: "Changed a gift card amount",
  renamePayee: "Renamed a payee",
  mergePayees: "Merged payees",
  setPayeesHidden: "Changed payees' visibility",
  keepPayeesApart: "Kept payees separate",
  applyCategoryChanges: "Changed categories",
  applySuggestions: "Applied suggestions",
};
export const labelFor = (cmd: Record<string, unknown>) => LABELS[String(cmd.type)] ?? "Changed";

/**
 * Send one command as its own action and put it on the stack when it changed something. For callers that don't
 * go through the app's `run` (the add row, the add account dialog).
 */
export async function sendUndoable(cmd: Record<string, unknown>, label = labelFor(cmd)) {
  const r = await api.command(cmd, newActionId());
  if (r.undoable) recordAction({ actionId: r.actionId, label });
  return r;
}
