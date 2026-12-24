import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb } from "../src/index.ts";

let L: Ledger;
const make = (name: string, accountType = "checking") => (L.execute({ type: "createAccount", name, accountType }).result as any).id as string;
const names = () => L.listAccounts().map((a) => a.name);

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
});

describe("how an account updates", () => {
  it("says whether a connection syncs it and whether files were imported into it", () => {
    const [hand, synced] = [make("By hand"), make("Synced")];
    const src = L.createDataSource("simplefin", "Bridge", null);
    L.ensureSourceAccount(src, { id: "ext-1", name: "Elsewhere", institution: null } as any);
    L.db.prepare("UPDATE source_accounts SET account_id = ? WHERE external_account_id = 'ext-1'").run(synced);
    const by = (id: string) => L.listAccounts().find((a) => a.id === id);
    expect(by(hand)).toMatchObject({ synced: 0, has_files: 0 });
    expect(by(synced)).toMatchObject({ synced: 1, has_files: 0 });
  });
});

describe("naming and ordering accounts", () => {
  it("lists new accounts by name until the user orders them", () => {
    make("savings");
    make("Checking");
    make("Amex", "credit");
    expect(names()).toEqual(["Amex", "Checking", "savings"]);
  });

  it("keeps the user's order, with accounts added later after it", () => {
    const a = make("A");
    const b = make("B");
    const c = make("C");
    L.execute({ type: "reorderAccounts", ids: [c, a, b] });
    expect(names()).toEqual(["C", "A", "B"]);
    make("0 first by name");
    expect(names()).toEqual(["C", "A", "B", "0 first by name"]);
  });

  it("renames and retypes with a version check, trimming the name", () => {
    const a = make("Chk");
    const v = L.getAccount(a)!.version;
    L.execute({ type: "updateAccount", id: a, version: v, name: "  Everyday Checking ", accountType: "savings" });
    expect(L.getAccount(a)).toMatchObject({ name: "Everyday Checking", type: "savings" });
    expect(() => L.execute({ type: "updateAccount", id: a, version: v, name: "Stale" })).toThrow();
  });

  it("refuses empty names, unknown types and lists with repeats", () => {
    const a = make("A");
    const v = L.getAccount(a)!.version;
    expect(() => L.execute({ type: "updateAccount", id: a, version: v, name: "   " })).toThrow(/name/);
    expect(() => L.execute({ type: "updateAccount", id: a, version: v, accountType: "piggybank" })).toThrow(/type/);
    expect(() => L.execute({ type: "reorderAccounts", ids: [a, a] })).toThrow(/once/);
    expect(() => L.execute({ type: "reorderAccounts", ids: ["nope"] })).toThrow();
  });
});

describe("when a synced account last synced", () => {
  it("reports its connection's last sync and whether it failed", () => {
    make("Kept by hand");
    const src = L.createDataSource("simplefin", "SimpleFIN Bridge", null);
    const id = L.ensureSourceAccount(src, { id: "ext-1", name: "Everyday Checking" });
    const get = (aid: string) => L.listAccounts().find((a) => a.id === aid)!;
    const manual = L.listAccounts().find((a) => a.name === "Kept by hand")!;
    expect(manual).toMatchObject({ synced: 0, last_sync_at: null, sync_failed: 0 });
    expect(get(id)).toMatchObject({ synced: 1, last_sync_at: null, sync_failed: 0 });
    L.recordSyncResult(src, null, "2026-12-16T11:02:00.000Z");
    expect(get(id)).toMatchObject({ last_sync_at: "2026-12-16T11:02:00.000Z", sync_failed: 0 });
    L.recordSyncFailure(src, "bank timed out");
    expect(get(id)).toMatchObject({ last_sync_at: "2026-12-16T11:02:00.000Z", sync_failed: 1 });
    L.recordSyncResult(src, null, "2026-12-18T11:02:00.000Z");
    expect(get(id)).toMatchObject({ last_sync_at: "2026-12-18T11:02:00.000Z", sync_failed: 0 });
  });
});

describe("account details", () => {
  const edit = (id: string, patch: Record<string, unknown>) => L.execute({ type: "updateAccount", id, version: L.getAccount(id)!.version, ...patch } as any);

  it("stores the bank, kind, notes, dates and card terms, and clears them with null", () => {
    const a = make("Rewards card", "credit");
    edit(a, { institution: "  Summit   Bank ", subtype: "credit_card", notes: " Autopay from checking\r\nAnnual fee in May ", openedOn: "2019-04-02", creditLimit: 1_200_000, interestRate: 24990, paymentDueDay: 17, last4: "4111 1111 1111 1234" });
    expect(L.getAccount(a)).toMatchObject({ institution: "Summit Bank", subtype: "credit_card", notes: "Autopay from checking\nAnnual fee in May", opened_on: "2019-04-02", credit_limit: 1_200_000, interest_rate: 24990, payment_due_day: 17, last4: "1234" });
    edit(a, { institution: "", notes: null, creditLimit: null, subtype: "" });
    expect(L.getAccount(a)).toMatchObject({ institution: null, notes: null, credit_limit: null, subtype: null });
  });

  it("refuses values that don't fit", () => {
    const a = make("Checking");
    expect(() => edit(a, { subtype: "roth_ira" })).toThrow(/kind/);
    expect(() => edit(a, { paymentDueDay: 32 })).toThrow(/1 to 31/);
    expect(() => edit(a, { interestRate: -1 })).toThrow(/rate/);
    expect(() => edit(a, { creditLimit: -5 })).toThrow(/minus/);
    expect(() => edit(a, { openedOn: "2026-02-30" })).toThrow(/date/);
    expect(() => edit(a, { last4: "12" })).toThrow(/four/);
    edit(a, { openedOn: "2026-01-10" });
    expect(() => edit(a, { closed: true, closedOn: "2025-12-31" })).toThrow(/before it opened/);
  });

  it("drops a kind that doesn't fit a new type", () => {
    const a = make("Retirement", "investment");
    edit(a, { subtype: "roth_ira" });
    edit(a, { accountType: "savings" });
    expect(L.getAccount(a)!.subtype).toBeNull();
  });

  it("closes an account out of the sidebar and reopens it", () => {
    const a = make("Old savings", "savings");
    edit(a, { closed: true, closedOn: "2026-11-30" });
    expect(names()).not.toContain("Old savings");
    expect(L.listClosedAccounts()).toMatchObject([{ id: a, closed_on: "2026-11-30" }]);
    edit(a, { closed: false });
    expect(names()).toContain("Old savings");
    expect(L.getAccount(a)).toMatchObject({ closed: 0, closed_on: null });
  });

  it("moves a starting balance out of Ready to Assign when the account becomes tracking only, and back", () => {
    const id = (L.execute({ type: "createAccount", name: "Wallet", accountType: "cash", startingBalance: 5000, startingDate: "2026-12-01" }).result as any).id as string;
    const sb = () => L.db.prepare("SELECT category_id FROM transactions WHERE account_id = ? AND is_starting_balance = 1").get(id) as any;
    const rta = sb().category_id;
    expect(rta).toBeTruthy();
    edit(id, { onBudget: false });
    expect(sb().category_id).toBeNull();
    edit(id, { onBudget: true });
    expect(sb().category_id).toBe(rta);
  });

  it("undoes an on-budget change and the starting balance's move as one action", () => {
    const id = (L.execute({ type: "createAccount", name: "Wallet", accountType: "cash", startingBalance: 5000, startingDate: "2026-12-01" }).result as any).id as string;
    const sb = () => (L.db.prepare("SELECT category_id FROM transactions WHERE account_id = ? AND is_starting_balance = 1").get(id) as any).category_id;
    const rta = sb();
    const r = edit(id, { onBudget: false, notes: "Kept in a drawer" });
    L.execute({ type: "undoAction", actionId: r.actionId });
    expect(L.getAccount(id)).toMatchObject({ on_budget: 1, notes: null });
    expect(sb()).toBe(rta);
  });

  it("changes the closing date of a closed account and ignores one sent with a reopen", () => {
    const a = make("Old card", "credit");
    edit(a, { closed: true, closedOn: "2026-10-01" });
    edit(a, { closedOn: "2026-09-15" });
    expect(L.getAccount(a)!.closed_on).toBe("2026-09-15");
    edit(a, { closed: false, closedOn: "2026-09-20" });
    expect(L.getAccount(a)).toMatchObject({ closed: 0, closed_on: null });
    expect(() => edit(a, { name: "x", version: 1 } as any)).toThrow();
  });

  it("copies a synced account's bank name and lists how it's kept up to date", () => {
    const src = L.createDataSource("simplefin", "SimpleFIN Bridge", null);
    const id = L.ensureSourceAccount(src, { id: "ext-1", name: "Everyday Checking", institution: "Northwind Bank" });
    const d = L.accountDetail(id)!;
    expect(d.account).toMatchObject({ institution: "Northwind Bank" });
    expect(d.connections).toMatchObject([{ name: "SimpleFIN Bridge", external_name: "Everyday Checking" }]);
    expect(d.files).toEqual([]);
    expect(L.accountDetail("nope")).toBeUndefined();
  });
});
