import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, type Command, type ImportTx } from "../src/index.ts";

let L: Ledger;
let chk: string;
let inv: string;
const tx = (p: Partial<ImportTx> & { externalId: string; amount: number; description: string; date: string }): ImportTx => ({ pending: false, ...p });
const sync = (accountId: string, rows: ImportTx[], extra: object = {}) =>
  L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions: rows, ...extra }] });
const run = (cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId);
const rows = (accountId: string) => L.listTransactions({ accountId });
const byDesc = (accountId: string, d: string) => rows(accountId).find((t) => t.bank_description === d)!;
const balance = (id: string) => (L.listAccounts() as any[]).find((a) => a.id === id).balance as number;
const mark = (id: string, accountId: string, actionId?: string) =>
  run({ type: "markTransfer", id, version: L.getTransaction(id)!.version, accountId }, actionId).result as any;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = (run({ type: "createAccount", name: "Checking" }).result as any).id;
  inv = (run({ type: "createAccount", name: "Brokerage", accountType: "investment" }).result as any).id;
});

describe("mark as a transfer", () => {
  it("links to the matching row in the other account, closest in date", () => {
    sync(chk, [tx({ externalId: "c1", date: "2026-11-03", amount: -224700, description: "RIVERSTONE INVEST ACH" })]);
    sync(inv, [
      tx({ externalId: "i1", date: "2026-11-09", amount: 224700, description: "DEPOSIT" }),
      tx({ externalId: "i2", date: "2026-11-05", amount: 224700, description: "DEPOSIT" }),
      tx({ externalId: "i3", date: "2026-11-04", amount: 100, description: "INTEREST" }),
    ]);
    const out = byDesc(chk, "RIVERSTONE INVEST ACH");
    const r = mark(out.id, inv);
    expect(r.added).toBe(false);
    const peer = L.getTransaction(r.otherId)!;
    expect(peer.date).toBe("2026-11-05");
    expect(L.getTransaction(out.id)).toMatchObject({ transfer_peer_id: peer.id, transfer_state: "linked", category_id: null, transfer_account: "Brokerage" });
    expect(peer).toMatchObject({ transfer_peer_id: out.id, transfer_state: "linked" });
    expect(rows(inv)).toHaveLength(3);
    expect(L.transactionDetail(out.id)!.history.at(-1)).toMatchObject({ kind: "transfer_linked", otherAccount: "Brokerage", by: "you" });
  });

  it("adds the other side by hand when there's none; the bank's copy matches it later, or asks", () => {
    sync(chk, [tx({ externalId: "c1", date: "2026-11-03", amount: -224700, description: "RIVERSTONE INVEST ACH" })]);
    const out = byDesc(chk, "RIVERSTONE INVEST ACH");
    const r = mark(out.id, inv);
    expect(r.added).toBe(true);
    const side = L.getTransaction(r.otherId)!;
    expect(side).toMatchObject({ account_id: inv, date: "2026-11-03", amount: 224700, cleared: "uncleared", approved: true, hand_entered: true, transfer_peer_id: out.id });
    expect(balance(inv)).toBe(224700);
    expect(L.transactionDetail(side.id)!.history[0]).toMatchObject({ kind: "transfer_side_added", otherAccount: "Checking" });

    // A bank description like the payee's matches on its own and clears it.
    sync(inv, [tx({ externalId: "i1", date: "2026-11-04", amount: 224700, description: "RIVERSTONE INVEST ACH" })]);
    expect(rows(inv)).toHaveLength(1);
    expect(L.getTransaction(side.id)).toMatchObject({ cleared: "cleared", bank_description: "RIVERSTONE INVEST ACH", transfer_peer_id: out.id, date: "2026-11-04" });
    expect(balance(inv)).toBe(224700);
  });

  it("a bank copy that doesn't read alike is asked about as a duplicate, and merging keeps the transfer", () => {
    sync(chk, [tx({ externalId: "c1", date: "2026-11-03", amount: -224700, description: "RIVERSTONE INVEST ACH" })]);
    const out = byDesc(chk, "RIVERSTONE INVEST ACH");
    const r = mark(out.id, inv);
    sync(inv, [tx({ externalId: "i1", date: "2026-11-05", amount: 224700, description: "ACH DEPOSIT" })]);
    const dup = L.reviewQueue().suggestions.find((s: any) => s.kind === "duplicate")!;
    expect(dup).toBeTruthy();
    run({ type: "acceptSuggestion", suggestionId: dup.id });
    const left = rows(inv);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ transfer_peer_id: out.id, amount: 224700 });
    expect(L.getTransaction(out.id)!.transfer_peer_id).toBe(left[0].id);
    expect(balance(inv)).toBe(224700);
    void r;
  });

  it("an added side inside the other account's starting balance doesn't change its balance", () => {
    const hand = (run({ type: "createAccount", name: "Old Brokerage", accountType: "investment", startingBalance: 500000, startingDate: "2026-12-01" }).result as any).id;
    sync(chk, [tx({ externalId: "c1", date: "2026-11-03", amount: -224700, description: "RIVERSTONE INVEST ACH" })]);
    const out = byDesc(chk, "RIVERSTONE INVEST ACH");
    const r = mark(out.id, hand, "act1");
    expect(balance(hand)).toBe(500000);
    const sb = rows(hand).find((t) => t.is_starting_balance)!;
    expect(sb).toMatchObject({ amount: 500000 - 224700, date: "2026-11-02" });

    // Deleting the added side puts the starting balance back.
    const side = L.getTransaction(r.otherId)!;
    run({ type: "deleteManualTransaction", id: side.id, version: side.version });
    expect(rows(hand).find((t) => t.is_starting_balance)!.amount).toBe(500000);
    expect(balance(hand)).toBe(500000);
    expect(L.getTransaction(out.id)!.transfer_peer_id).toBeNull();
  });

  it("one Undo takes back the link, the added side and the starting balance change", () => {
    const hand = (run({ type: "createAccount", name: "Old Brokerage", accountType: "investment", startingBalance: 500000, startingDate: "2026-12-01" }).result as any).id;
    sync(chk, [tx({ externalId: "c1", date: "2026-11-03", amount: -224700, description: "RIVERSTONE INVEST ACH" })]);
    const out = byDesc(chk, "RIVERSTONE INVEST ACH");
    const r = mark(out.id, hand, "act1");
    run({ type: "undoAction", actionId: "act1" }, "act2");
    expect(L.getTransaction(out.id)).toMatchObject({ transfer_peer_id: null });
    expect(L.getTransaction(out.id)!.transfer_state).not.toBe("linked");
    expect(L.getTransaction(r.otherId)?.deleted ?? 1).toBeTruthy();
    expect(rows(hand).filter((t) => !t.is_starting_balance)).toHaveLength(0);
    expect(rows(hand).find((t) => t.is_starting_balance)!.amount).toBe(500000);
    expect(balance(hand)).toBe(500000);
    // Redo
    run({ type: "undoAction", actionId: "act2" });
    expect(L.getTransaction(out.id)!.transfer_peer_id).toBe(r.otherId);
    expect(balance(hand)).toBe(500000);
  });

  it("answers open transfer questions about the row", () => {
    const sav = (run({ type: "createAccount", name: "Savings" }).result as any).id;
    sync(chk, [tx({ externalId: "c1", date: "2026-11-03", amount: -5000, description: "ONLINE TRANSFER" })]);
    sync(sav, [tx({ externalId: "s1", date: "2026-11-03", amount: 5000, description: "SOMETHING" })]);
    const out = byDesc(chk, "ONLINE TRANSFER");
    const q = L.reviewQueue().suggestions.filter((s: any) => s.kind === "transfer");
    // Whether it was asked or not, marking it with the brokerage settles it there.
    const r = mark(out.id, inv);
    expect(r.added).toBe(true);
    expect(L.reviewQueue().suggestions.filter((s: any) => s.kind === "transfer" && (s.transaction.id === out.id || s.other.id === out.id))).toHaveLength(0);
    if (q.length) expect(byDesc(sav, "SOMETHING").transfer_state).not.toBe("suggested");
  });

  it("refuses what can't be a transfer", () => {
    sync(chk, [tx({ externalId: "c1", date: "2026-11-03", amount: -5000, description: "SHOP" })]);
    const t = byDesc(chk, "SHOP");
    expect(() => run({ type: "markTransfer", id: t.id, version: t.version, accountId: chk })).toThrow(/two different accounts/);
    expect(() => run({ type: "markTransfer", id: t.id, version: t.version + 1, accountId: inv })).toThrow();
    const sb = (run({ type: "createAccount", name: "Cash", accountType: "cash", startingBalance: 1000, startingDate: "2026-11-01" }).result as any).id;
    const s = rows(sb)[0];
    expect(() => run({ type: "markTransfer", id: s.id, version: s.version, accountId: chk })).toThrow(/starting balance/);
    mark(t.id, inv);
    expect(() => mark(t.id, sb)).toThrow(/already linked/);
    const closed = (run({ type: "createAccount", name: "Closed" }).result as any);
    run({ type: "updateAccount", id: closed.id, version: closed.version, closed: true } as Command);
    sync(chk, [tx({ externalId: "c2", date: "2026-11-04", amount: -700, description: "OTHER" })]);
    expect(() => mark(byDesc(chk, "OTHER").id, closed.id)).toThrow(/closed/);
  });
});
