// Preview and commit of a YNAB register (docs/specs/2026-12-22-ynab-import). The matching and writing are the
// core's (`planHistory`, `importHistory`); this decides which account and category each name in the file stands for.
import { importCategoryMap, MAX_NAME, readyToAssignId, type CategoryNode, type HistoryInput, type HistoryRow, type Ledger, type Row } from "@gmoney/core";
import { guessAccountType } from "./account-type.ts";
import type { DateFormat } from "./values.ts";
import type { YnabAccount, YnabFile, YnabRow } from "./ynab.ts";

export const YNAB_ORIGIN = "ynab";

export interface YnabChoices {
  dateFormat?: DateFormat;
  leftovers?: "leave" | "review";
  /** By YNAB account name */
  accounts?: Record<string, { accountId?: string | "new"; type?: string; skip?: boolean }>;
  /** By the file's category text; null: no category */
  categories?: Record<string, string | null>;
}

export interface YnabPreview {
  range: { start: string; end: string };
  dateOptions: DateFormat[];
  dateFormat: DateFormat;
  accounts: {
    name: string;
    accountId: string | null;
    type: string;
    onBudget: boolean;
    closed: boolean;
    skip: boolean;
    older: number;
    matched: number;
    leftovers: number;
  }[];
  /** `account` is an index into `accounts` */
  leftovers: { account: number; date: string; payee: string; amount: number }[];
  categories: { text: string; count: number; categoryId: string | null; create: { parent: string | null; name: string; hidden: boolean } | null }[];
}

export interface YnabResult {
  batchId: string;
  added: number;
  matched: number;
  known: number;
  changed: number;
  leftOut: number;
  unpairedTransfers: number;
}

const HIDDEN_GROUP = "Hidden Categories";
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const cut = (name: string) => name.trim().slice(0, MAX_NAME).trim();
const DAY = 86_400_000;

export function previewYnab(ledger: Ledger, file: YnabFile, choices: YnabChoices): { ynab: YnabPreview; ready: boolean } {
  const accounts = chooseAccounts(ledger, file, choices);
  // Only the categories that rows being imported use.
  const used = new Set(
    file.accounts.filter((_, i) => !accounts[i].skip).flatMap((a) => a.rows.flatMap((r) => [r.category, ...(r.splits ?? []).map((s) => s.category)])),
  );
  const categories = chooseCategories(ledger, file, choices).filter((c) => used.has(c.text));
  const ids = new Map(categories.map((c) => [c.text, c.categoryId]));
  const { input, at } = historyInput(file, accounts, ids, choices.leftovers ?? "leave");
  const plan = input.accounts.length ? ledger.planHistory(input).accounts : [];

  const leftovers: YnabPreview["leftovers"] = [];
  let changes = 0;
  const shown = accounts.map((a, index) => {
    const p = a.skip ? undefined : plan[at.get(a.name)!];
    for (const l of p?.leftovers ?? []) leftovers.push({ account: index, ...l });
    // A row changed in YNAB since the last import is added beside the old one.
    const older = p ? p.older + p.changed : 0;
    changes += older + (p?.matched ?? 0) + (p?.leftovers.length ?? 0);
    return { ...a, older, matched: p?.matched ?? 0, leftovers: p?.leftovers.length ?? 0 };
  });
  return {
    ynab: { range: file.range, dateOptions: file.dateOptions, dateFormat: file.dateFormat, accounts: shown, leftovers, categories },
    // An account still to be made is something to ask about, even with only an opening balance to bring.
    ready: plan.length > 0 && changes === 0 && shown.every((a) => a.skip || a.accountId),
  };
}

/** Make the new accounts and categories, keep the category pairing, then bring the history in. */
export function commitYnab(ledger: Ledger, file: YnabFile, choices: YnabChoices, opts: { label?: string; actor?: string } = {}): YnabResult {
  const { ynab } = previewYnab(ledger, file, choices);
  if (ynab.accounts.every((a) => a.skip)) throw new Error("Pick at least one account to import.");
  // The preview above has checked the rows, so what follows doesn't fail halfway. No transaction around it all:
  // `importHistory` opens its own, which is what puts its events in one batch.
  const accounts = ynab.accounts.map((a) => {
    if (a.skip || a.accountId) return a;
    const { id } = ledger.execute({ type: "createAccount", name: a.name, accountType: a.type, onBudget: a.onBudget }, opts.actor).result as { id: string };
    if (a.closed) ledger.execute({ type: "updateAccount", id, version: ledger.getAccount(id)!.version as number, closed: true }, opts.actor);
    return { ...a, accountId: id };
  });
  const ids = createCategories(ledger, ynab.categories, opts.actor);
  if (ids.size) {
    const { version } = importCategoryMap(ledger.db, YNAB_ORIGIN);
    const map = [...ids].map(([sourceCategory, categoryId]) => ({ sourceCategory, categoryId }));
    ledger.execute({ type: "setImportCategories", key: YNAB_ORIGIN, map, ...(version === null ? { label: "YNAB", mode: "map" as const } : { version }) }, opts.actor);
  }
  const { input } = historyInput(file, accounts, ids, choices.leftovers ?? "leave");
  const r = ledger.importHistory({ ...input, label: opts.label, startedBy: opts.actor });
  const sum = (f: (a: (typeof r.accounts)[number]) => number) => r.accounts.reduce((n, a) => n + f(a), 0);
  return {
    batchId: r.batchId,
    added: r.added,
    matched: sum((a) => a.matched),
    known: sum((a) => a.known),
    changed: sum((a) => a.changed),
    leftOut: input.leftovers === "leave" ? sum((a) => a.leftovers.length) : 0,
    unpairedTransfers: r.unpairedTransfers,
  };
}

function historyInput(file: YnabFile, accounts: { name: string; accountId: string | null; skip: boolean }[], categories: Map<string, string | null>, leftovers: HistoryInput["leftovers"]) {
  const chosen = file.accounts.filter((_, i) => !accounts[i].skip);
  const at = new Map(chosen.map((a, i) => [a.name, i]));
  const idOf = new Map(accounts.map((a) => [a.name, a.accountId]));
  const category = (text: string | null) => (text ? { text, id: categories.get(text) ?? null } : undefined);
  const transfer = (other: string | null, own: string) => (other === null ? undefined : other === own ? null : (at.get(other) ?? null));
  const row = (r: YnabRow, own: string): HistoryRow => ({
    date: r.date,
    amount: r.amount,
    payee: r.payee,
    memo: r.memo,
    cleared: r.cleared,
    category: category(r.category),
    splits: r.splits?.map((s) => ({ amount: s.amount, memo: s.memo, category: category(s.category), transferTo: transfer(s.transferAccount, own) })),
    transferTo: transfer(r.transferAccount, own),
    raw: r.raw,
  });
  const input: HistoryInput = {
    origin: YNAB_ORIGIN,
    leftovers,
    accounts: chosen.map((a) => ({ accountId: idOf.get(a.name) ?? null, startingBalance: a.startingBalance, rows: a.rows.map((r) => row(r, a.name)) })),
  };
  return { input, at };
}

// ---------- accounts ----------

/** An earlier import's account, else the same name, else the one holding the same amounts on the same days, else new. */
function chooseAccounts(ledger: Ledger, file: YnabFile, choices: YnabChoices) {
  const existing = ledger.listAccounts({ closed: true });
  const byId = new Map(existing.map((a) => [a.id as string, a]));
  const picked = new Map<string, string | null>();
  const taken = new Set<string>();
  const take = (name: string, id: string) => {
    picked.set(name, id);
    taken.add(id);
  };
  for (const a of file.accounts) {
    const answer = choices.accounts?.[a.name];
    if (answer?.skip) picked.set(a.name, null);
    else if (answer?.accountId === "new") picked.set(a.name, null);
    else if (answer?.accountId) {
      if (!byId.has(answer.accountId)) throw new Error("That account no longer exists.");
      if (taken.has(answer.accountId)) throw new Error(`Two YNAB accounts can't both go into ${byId.get(answer.accountId)!.name}.`);
      take(a.name, answer.accountId);
    }
  }
  const open = () => file.accounts.filter((a) => !picked.has(a.name));
  const earlier = ledger.historyAccounts(YNAB_ORIGIN);
  for (const a of open()) {
    const hit = earlier.find((e) => e.name === a.name && byId.has(e.accountId) && !taken.has(e.accountId));
    if (hit) take(a.name, hit.accountId);
  }
  for (const a of open()) {
    const hit = existing.find((e) => same(e.name as string, a.name) && !taken.has(e.id as string));
    if (hit) take(a.name, hit.id as string);
  }
  const overlaps: { name: string; id: string; count: number }[] = [];
  const left = open();
  if (left.length) {
    for (const e of existing) {
      if (taken.has(e.id as string)) continue;
      const theirs = ledger.listTransactions({ accountId: e.id as string, limit: 1_000_000 }).filter((t) => !t.is_starting_balance);
      if (!theirs.length) continue;
      for (const a of left) {
        const count = overlap(a, theirs);
        if (count !== null) overlaps.push({ name: a.name, id: e.id as string, count });
      }
    }
  }
  for (const o of overlaps.sort((x, y) => y.count - x.count)) if (!picked.has(o.name) && !taken.has(o.id)) take(o.name, o.id);

  const fileEnd = Date.parse(file.range.end);
  return file.accounts.map((a) => {
    const answer = choices.accounts?.[a.name];
    const skip = !!answer?.skip;
    const acct = byId.get(picked.get(a.name) ?? "");
    if (acct) return { name: a.name, accountId: acct.id as string, type: acct.type as string, onBudget: !!acct.on_budget, closed: !!acct.closed, skip };
    const type = answer?.type ?? guessAccountType(a.name, a.rows.map((r) => ({ externalId: null, date: r.date, amount: r.amount, description: r.payee, pending: false })))?.type ?? "checking";
    const onBudget = !((type === "investment" || type === "loan") && !a.hasCategory);
    const closed = a.balance === 0 && fileEnd - Date.parse(a.lastDate) > 365 * DAY;
    return { name: a.name, accountId: null, type, onBudget, closed, skip };
  });
}

/**
 * How many of a YNAB account's rows gmoney's account already holds (same amount, within 3 days). Null unless that is
 * at least 10, and half of the YNAB rows since the account's history starts.
 */
function overlap(a: YnabAccount, theirs: Row[]): number | null {
  const since = theirs.reduce((min, t) => ((t.date as string) < min ? (t.date as string) : min), theirs[0].date as string);
  const days = new Map<number, number[]>();
  for (const t of theirs) (days.get(t.amount as number) ?? days.set(t.amount as number, []).get(t.amount as number)!).push(Date.parse(t.date as string));
  let count = 0;
  let rows = 0;
  for (const r of a.rows) {
    if (r.date >= since) rows++;
    const at = days.get(r.amount)?.findIndex((d) => Math.abs(d - Date.parse(r.date)) <= 3 * DAY) ?? -1;
    if (at < 0) continue;
    days.get(r.amount)!.splice(at, 1);
    count++;
  }
  return count >= 10 && count >= rows / 2 ? count : null;
}

// ---------- categories ----------

/**
 * An earlier answer, else the same group and name, else the one category of that name, else a new one, or none where
 * an income category holds the name the new one would need.
 */
function chooseCategories(ledger: Ledger, file: YnabFile, choices: YnabChoices): YnabPreview["categories"] {
  const nodes = ledger.listCategories();
  const earlier = importCategoryMap(ledger.db, YNAB_ORIGIN).map;
  const known = new Set(nodes.map((n) => n.id));
  return file.categories.map(({ text, group, name, count }) => {
    const found = (categoryId: string | null) => ({ text, count, categoryId, create: null });
    const answer = choices.categories?.[text];
    if (answer !== undefined) {
      if (answer !== null && !known.has(answer)) throw new Error("That category no longer exists.");
      return found(answer);
    }
    if (group === "Inflow" && /^(ready to assign|to be budgeted)$/i.test(name)) return found(readyToAssignId(ledger.db) ?? null);
    const saved = earlier.get(text);
    if (saved !== undefined && (saved === null || known.has(saved))) return found(saved);
    const hidden = group === HIDDEN_GROUP;
    const top = !hidden && group ? nodes.find((n) => !n.parent_id && same(n.name, cut(group))) : undefined;
    const child = top && nodes.find((n) => n.parent_id === top.id && same(n.name, cut(name)));
    if (child) return found(child.id);
    // By name alone never an income category: a spending category of the same name isn't income.
    const named = nodes.filter((n) => !n.income && same(n.name, cut(name)));
    if (named.length === 1) return found(named[0].id);
    // Where the new one would go (createCategories), undefined under a group still to be made.
    const parentId = hidden || !group || top?.income ? null : top?.id;
    // An income category has that name there: it can't be reused and a twin can't be made, so it's the user's pick.
    if (nodes.some((n) => n.income && (n.parent_id ?? null) === parentId && same(n.name, cut(name)))) return found(null);
    return { text, count, categoryId: null, create: { parent: hidden || !group ? null : cut(group), name: cut(name), hidden } };
  });
}

/** Every category text with what it stands for, the new ones made first. */
function createCategories(ledger: Ledger, items: YnabPreview["categories"], actor?: string): Map<string, string | null> {
  const make = (parentId: string | null, name: string): { node: CategoryNode; made: boolean } => {
    const old = ledger.listCategories().find((n) => (n.parent_id ?? null) === parentId && same(n.name, name));
    return old ? { node: old, made: false } : { node: ledger.execute({ type: "createCategory", parentId, name }, actor).result as CategoryNode, made: true };
  };
  // Hidden ones last, so a group a visible category needs is never one that was just hidden.
  const ordered = [...items].sort((a, b) => Number(!!a.create?.hidden) - Number(!!b.create?.hidden));
  return new Map(
    ordered.map((c) => {
      if (!c.create) return [c.text, c.categoryId];
      // Ready to Assign renamed to a group's name: what is in that group isn't income, so it goes at the top instead.
      const group = c.create.parent === null ? null : make(null, c.create.parent).node;
      const parent = group && !group.income ? group.id : null;
      const { node, made } = make(parent, c.create.name);
      // Only one made here: hiding one the user already had would be theirs to decide.
      if (c.create.hidden && made) ledger.execute({ type: "setCategoryHidden", id: node.id, version: node.version, hidden: true }, actor);
      return [c.text, node.id];
    }),
  );
}
