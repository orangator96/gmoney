// A description that is only a bank's name, and one payee billed twice: the amount and the account count (design/payees.md).
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";

const BANK = "Harbor";
const LANDLORD = "Harbor Property";

let l: Ledger;
let checking: string;
let savings: string;
let rent: string;
let storage: string;
let n = 0;

const run = (cmd: Command) => l.execute(cmd, "user", `act-${++n}`);
const made = (cmd: Command) => (run(cmd).result as { id: string }).id;
const sync = (date: string, amount: number, description = BANK, accountId = checking) => {
  const externalId = `x${++n}`;
  l.importBatch({ source: "test", accounts: [{ accountId, transactions: [{ externalId, date, amount, description, pending: false } satisfies ImportTx] }] });
  return q.get(l.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = ?", externalId)!.id as string;
};
const tx = (id: string) => l.getTransaction(id)!;
const name = (id: string, payee: string) => run({ type: "setPayee", id, version: tx(id).version, payee });
const file = (id: string, categoryId: string) => {
  run({ type: "categorize", id, version: tx(id).version, categoryId });
  run({ type: "approve", id, version: tx(id).version });
};

beforeEach(() => {
  n = 0;
  l = new Ledger(openDb(":memory:"));
  checking = made({ type: "createAccount", name: "Harbor Checking" } as Command);
  savings = made({ type: "createAccount", name: "Harbor Savings" } as Command);
  rent = made({ type: "createCategory", name: "Rent", parentId: null } as Command);
  storage = made({ type: "createCategory", name: "Extra storage", parentId: null } as Command);
});

/** Two monthly bills from one payee, filed apart, with a small step in the price of the second. */
function twoBills() {
  for (const [month, b] of [["06", -6000], ["07", -6000], ["08", -6300]] as const) {
    const first = sync(`2026-${month}-27`, -9000);
    name(first, LANDLORD);
    file(first, rent);
    const second = sync(`2026-${month}-28`, b);
    name(second, LANDLORD);
    file(second, storage);
  }
}

describe("a description that is only a bank's name", () => {
  it("gets the learned payee only near a row a person named, in the same account and direction", () => {
    twoBills();
    const near = sync("2026-09-27", -9000);
    const card = sync("2026-09-20", -52000);
    const moneyIn = sync("2026-09-21", 9000);
    const elsewhere = sync("2026-09-22", -9000, BANK, savings);
    expect(tx(near).payee).toBe(LANDLORD);
    for (const id of [card, moneyIn, elsewhere]) expect(tx(id).payee).toBe(BANK);
    for (const id of [card, elsewhere]) expect(tx(id).category_id).toBeNull();
  });

  it("keeps each of two payments in its own category, across a price step", () => {
    twoBills();
    expect(tx(sync("2026-09-27", -9000)).category_id).toBe(rent);
    expect(tx(sync("2026-09-28", -6300)).category_id).toBe(storage);
    expect(tx(sync("2026-09-29", -6500)).category_id).toBe(storage);
  });

  it("counts an account's institution as the bank's name", () => {
    q.run(l.db, "UPDATE accounts SET name = 'Everyday', institution = 'Harbor'");
    const first = sync("2026-08-27", -9000);
    name(first, LANDLORD);
    expect(tx(sync("2026-09-20", -52000)).payee).toBe(BANK);
  });

  it("leaves other one-word descriptions following their rename at any amount", () => {
    const first = sync("2026-08-01", -4000, "Bigmart");
    name(first, "Bigmart Wholesale");
    expect(tx(sync("2026-09-01", -23000, "Bigmart")).payee).toBe("Bigmart Wholesale");
  });

  it("a rename follows to near rows only, and undo puts everything back", () => {
    const first = sync("2026-07-27", -9000);
    const near = sync("2026-08-27", -9000);
    const far = sync("2026-08-20", -52000);
    const renamed = name(first, LANDLORD);
    expect([tx(near).payee, tx(far).payee]).toEqual([LANDLORD, BANK]);
    run({ type: "undoAction", actionId: renamed.actionId } as Command);
    expect([tx(first).payee, tx(near).payee, tx(far).payee]).toEqual([BANK, BANK, BANK]);
  });
});

describe("two payees behind a bank's name", () => {
  it("never names a row with no reviewed amount near it, however much a payee's amounts vary", () => {
    const amounts = [-2600, -14100, -5200, -9800, -3900, -21000, -7300, -11800, -6100, -13000, -4500, -8600, -24000, -3200, -10500, -5700];
    for (const [i, cents] of amounts.entries()) name(sync(`2026-0${1 + (i >> 1)}-${i % 2 ? 26 : 10 + (i >> 1)}`, cents), "Harbor Goods");
    expect(tx(sync("2026-09-14", -17000)).payee).toBe(BANK);
    expect(tx(sync("2026-09-15", -13500)).payee).toBe("Harbor Goods");
  });

  it("keeps the plain name where most of the near rows kept it", () => {
    for (const m of ["05", "06", "07"]) run({ type: "approve", id: sync(`2026-${m}-10`, -9100) } as unknown as Command);
    name(sync("2026-08-01", -9000), LANDLORD);
    expect(tx(sync("2026-09-10", -9100)).payee).toBe(BANK);
  });

  it("tells apart amounts 8% apart, and leaves an unlike row plain", () => {
    for (const m of ["04", "05", "06", "07", "08"]) {
      name(sync(`2026-${m}-03`, -31000), "Harbor Loans");
      name(sync(`2026-${m}-16`, -28500), "Harbor Life");
    }
    expect(tx(sync("2026-09-03", -31000)).payee).toBe("Harbor Loans");
    expect(tx(sync("2026-09-16", -28500)).payee).toBe("Harbor Life");
    expect(tx(sync("2026-09-10", -120000)).payee).toBe(BANK);
  });

  it("follows one named row a little up or down, not far", () => {
    name(sync("2026-07-27", -9000), LANDLORD);
    expect(tx(sync("2026-08-27", -9540)).payee).toBe(LANDLORD);
    expect(tx(sync("2026-08-28", -10350)).payee).toBe(BANK);
  });
});

describe("a bank's name the bank states itself", () => {
  const stated = (date: string, amount: number) => {
    const externalId = `s${++n}`;
    l.importBatch({ source: "test", accounts: [{ accountId: checking, transactions: [{ externalId, date, amount, description: BANK, pending: false, raw: { payee: "Harbor Bank" } }] }] });
    return q.get(l.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = ?", externalId)!.id as string;
  };

  beforeEach(() => q.run(l.db, "UPDATE accounts SET institution = 'Harbor Bank'"));

  it("doesn't carry a rename to other amounts, also one an older version learned", () => {
    const first = stated("2026-07-27", -9000);
    const far = stated("2026-07-20", -41000);
    name(first, LANDLORD);
    expect(tx(far).payee).toBe("Harbor Bank");
    q.run(l.db, "INSERT INTO payee_aliases (key, payee_id) SELECT 'bank:HARBOR BANK', id FROM payees WHERE name = ?", LANDLORD);
    expect(tx(stated("2026-09-20", -52000)).payee).toBe("Harbor Bank");
  });
});

describe("a plain name renamed or merged on the payees page", () => {
  const payee = (p: string) => q.get(l.db, "SELECT id, version FROM payees WHERE name = ?", p) as { id: string; version: number };

  beforeEach(() => {
    const first = sync("2026-07-27", -9000);
    name(first, LANDLORD);
  });

  it("doesn't come back under the old name after a rename", () => {
    sync("2026-07-20", -41000);
    run({ type: "renamePayee", ...payee(BANK), name: "Harbor Card" });
    expect(tx(sync("2026-09-20", -52000)).payee).toBe("Harbor Card");
    expect(payee(BANK)).toBeUndefined();
    expect(l.refreshWaiting()).toBe(0);
  });

  it("doesn't come back after a merge", () => {
    sync("2026-07-20", -41000);
    const into = payee(LANDLORD);
    run({ type: "mergePayees", ...payee(BANK), intoId: into.id });
    expect(tx(sync("2026-09-20", -52000)).payee).toBe(LANDLORD);
    expect(payee(BANK)).toBeUndefined();
  });
});

describe("waiting rows after an upgrade", () => {
  /** What an older version left: the learned name on any row, and one category for both payments. */
  const old = (id: string, categoryId: string) => {
    const payee = q.get(l.db, "SELECT id FROM payees WHERE name = ?", LANDLORD)!.id as string;
    l.transaction(() => l.updateRow("transactions", id, { payee_id: payee, category_id: categoryId, category_source: "history" }, "transaction.reguessed", { extra: { payee_by: "alias" } }), { actor: "system" });
  };

  it("takes a learned name back off and corrects the guess, once", () => {
    twoBills();
    const card = sync("2026-09-20", -52000);
    const second = sync("2026-09-28", -6300);
    const approved = sync("2026-09-21", -41000);
    old(card, rent);
    old(second, rent);
    old(approved, rent);
    run({ type: "approve", id: approved, version: tx(approved).version });
    l.refreshWaiting();
    expect(tx(card)).toMatchObject({ payee: BANK, category_id: null });
    expect(tx(second)).toMatchObject({ payee: LANDLORD, category_id: storage });
    expect(tx(approved)).toMatchObject({ payee: LANDLORD, category_id: rent });
    expect(l.refreshWaiting()).toBe(0);
  });

  it("still lets the old rename be undone", () => {
    const first = sync("2026-07-27", -9000);
    const far = sync("2026-07-20", -41000);
    const renamed = name(first, LANDLORD);
    // As an older version did: the rename took the unlike row with it, in the same action.
    const landlord = tx(first).payee_id;
    l.transaction(() => l.updateRow("transactions", far, { payee_id: landlord }, "transaction.reguessed", { extra: { payee_by: "alias" } }), { actor: "user", actionId: renamed.actionId });
    l.refreshWaiting();
    expect(tx(far).payee).toBe(BANK);
    run({ type: "undoAction", actionId: renamed.actionId } as Command);
    expect([tx(first).payee, tx(far).payee]).toEqual([BANK, BANK]);
  });

  it("puts an assistant's suggestion back with that undo, ready to accept, and redoes", () => {
    const first = sync("2026-07-27", -9000);
    const far = sync("2026-07-20", -41000);
    run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Test" }, items: [{ kind: "category", transactionId: far, categoryId: storage }] } as Command);
    const renamed = name(first, LANDLORD);
    // As an older version did: in the rename's action the unlike row got the name and a guess over the suggestion.
    const proposal = l.listProposals().find((p) => p.transactionId === far)!.id;
    l.transaction(
      () => {
        l.updateRow("transactions", far, { payee_id: tx(first).payee_id, category_id: rent, category_source: "history", category_confidence: 1 }, "transaction.reguessed", { extra: { payee_by: "alias" } });
        l.updateRow("proposals", proposal, { status: "superseded", resolved_at: l.now() }, "proposal.superseded", { extra: { by: "guess" } });
      },
      { actor: "user", actionId: renamed.actionId },
    );
    l.refreshWaiting();
    const undone = run({ type: "undoAction", actionId: renamed.actionId } as Command);
    expect(tx(far)).toMatchObject({ payee: BANK, category_id: storage, category_source: "model" });
    // Redo goes back to what was there before the undo: the plain name, and no guess.
    const redone = run({ type: "undoAction", actionId: undone.actionId } as Command);
    expect([tx(first).payee, tx(far).payee, tx(far).category_id]).toEqual([LANDLORD, BANK, null]);
    run({ type: "undoAction", actionId: redone.actionId } as Command);
    expect(tx(far)).toMatchObject({ payee: BANK, category_id: storage, category_source: "model" });
    run({ type: "approve", id: far, version: tx(far).version });
    expect(tx(far)).toMatchObject({ category_id: storage, approved: true });
  });

  it("keeps a typed payee and a picked category", () => {
    twoBills();
    const typed = sync("2026-09-20", -52000);
    name(typed, LANDLORD);
    run({ type: "categorize", id: typed, version: tx(typed).version, categoryId: storage });
    l.refreshWaiting();
    expect(tx(typed)).toMatchObject({ payee: LANDLORD, category_id: storage });
  });
});

describe("the category by amount", () => {
  const paid = (amount: number, categoryId: string, date: string) => file(sync(date, amount, "MERIDIAN WATER"), categoryId);
  const next = (amount: number) => tx(sync("2026-09-01", amount, "MERIDIAN WATER")).category_id;

  it("keeps the usual one when the near rows disagree with each other", () => {
    paid(-5000, rent, "2026-03-01");
    paid(-5100, storage, "2026-04-01");
    paid(-20000, rent, "2026-05-01");
    paid(-30000, rent, "2026-06-01");
    expect(next(-5050)).toBe(rent);
  });

  it("goes by one row of exactly the amount, not by one that is only near", () => {
    paid(-5000, storage, "2026-03-01");
    paid(-20000, rent, "2026-04-01");
    paid(-30000, rent, "2026-05-01");
    expect(next(-5000)).toBe(storage);
    expect(next(-5200)).toBe(rent);
  });

  const month = (m: number, day = "03") => `2025-${String(m).padStart(2, "0")}-${day}`;

  it("keeps a bill that went up a quarter in its category", () => {
    for (let m = 1; m <= 12; m++) {
      paid(-9000, rent, month(m));
      paid(m <= 6 ? -6000 : -7500, storage, month(m, "04"));
    }
    expect([next(-9000), next(-7500)]).toEqual([rent, storage]);
  });

  it("picks a repeating amount out from purchases that vary, also newer ones", () => {
    for (let m = 1; m <= 8; m++) paid(-1499, storage, month(m));
    [-820, -4300, -12900, -2650, -7100].forEach((cents, i) => paid(cents, rent, month(9, `1${i}`)));
    expect(next(-1499)).toBe(storage);
    expect(next(-9400)).toBe(rent);
  });

  it("tells two bills 4% apart from each other", () => {
    for (let m = 1; m <= 6; m++) (paid(-10000, rent, month(m)), paid(-9600, storage, month(m, "05")));
    expect([next(-10000), next(-9600)]).toEqual([rent, storage]);
  });

  it("goes by direction on a card", () => {
    const card = made({ type: "createAccount", name: "Card", accountType: "credit" } as Command);
    [-1800, -5200, -9700, -3100, -12500, -4400].forEach((cents, i) => file(sync(month(i + 1), cents, "MERIDIAN WATER", card), rent));
    for (const [i, cents] of [9000, 2500, 14000, 5100, 7700].entries()) file(sync(month(i + 7), cents, "MERIDIAN WATER", card), storage);
    expect(tx(sync("2025-11-01", 6000, "MERIDIAN WATER", card)).category_id).toBe(storage);
    expect(tx(sync("2025-11-02", -6000, "MERIDIAN WATER", card)).category_id).toBe(rent);
  });

  it("follows a steady bill moved to another category after a few", () => {
    for (let m = 1; m <= 6; m++) paid(-8000, rent, month(m));
    for (let m = 7; m <= 9; m++) paid(-8000, storage, month(m));
    expect(next(-8000)).toBe(storage);
  });

  it("gives a store that sells all sorts nothing", () => {
    for (let i = 1; i <= 3; i++) file(sync(`2026-0${i}-01`, -5000, "COSTCO"), rent);
    expect(tx(sync("2026-09-01", -5000, "COSTCO")).category_id).toBeNull();
  });
});
