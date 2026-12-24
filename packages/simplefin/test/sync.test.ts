import { describe, expect, it } from "vitest";
import { Ledger, Secrets, openDb } from "@gmoney/core";
import { connectSimplefin, fetchAccounts, syncSimplefin, type FetchLike, type SfTransaction } from "../src/index.ts";

const at = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000;
const dayOf = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const plus = (day: string, n: number) => dayOf(at(day) + n * 86400);
const between = (a: string, b: string) => (at(b) - at(a)) / 86400;
const row = (id: string, day: string, cents = 1000): SfTransaction => ({ id, posted: at(day), amount: `-${(cents / 100).toFixed(2)}`, description: `SHOP ${id}` });

interface FakeAccount {
  id: string;
  rows: SfTransaction[];
  /** A bank that is cut off: nothing after this day, and the balance stays dated on it. */
  frozen?: string;
}

/** A SimpleFIN that filters by the asked range, the end excluded. */
async function setup() {
  const bank = {
    today: "2026-09-01",
    accounts: [{ id: "chk", rows: [] }] as FakeAccount[],
    errors: {} as { errors?: unknown; errlist?: unknown },
    ignoreEnd: false,
    /** A request whose range starts before this day fails. */
    failBefore: "",
    asked: [] as { from: string; to: string }[],
  };
  const f: FetchLike = async (url) => {
    if (url.includes("/claim/")) return new Response("https://u:p@bank.example/sf");
    const q = new URL(url).searchParams;
    const [from, to] = [Number(q.get("start-date")), Number(q.get("end-date"))];
    bank.asked.push({ from: dayOf(from), to: dayOf(to) });
    if (dayOf(from) < bank.failBefore) return new Response("", { status: 503 });
    return Response.json({
      errors: [],
      ...bank.errors,
      accounts: bank.accounts.map((a) => ({
        id: a.id,
        name: `Account ${a.id}`,
        currency: "USD",
        balance: "500.00",
        "balance-date": at(a.frozen ?? bank.today),
        org: { name: "Northwind Bank" },
        transactions: a.rows.filter((t) => t.posted >= from && (bank.ignoreEnd || t.posted < to) && dayOf(t.posted) <= (a.frozen ?? bank.today)),
      })),
    });
  };
  const ledger = new Ledger(openDb(":memory:"));
  const secrets = Secrets.ephemeral();
  const id = await connectSimplefin(ledger, secrets, Buffer.from("https://bank.example/claim/x").toString("base64"), { fetch: f });
  const sync = (today: string, opts: { startDate?: string; onRaw?: (raw: unknown) => void } = {}) => {
    bank.today = today;
    bank.asked = [];
    return syncSimplefin(ledger, secrets, id, { ...opts, today, fetch: f });
  };
  const amounts = () => ledger.listTransactions({}).filter((t) => !t.is_starting_balance).map((t) => -t.amount).sort((a, b) => a - b);
  const source = () => ledger.getDataSource(id)!;
  return { bank, ledger, sync, amounts, source, fetch: f };
}

/** One account with a row every third day, synced daily while its bank is cut off for `days`, then back. */
async function cutOff(days: number) {
  const t = await setup();
  const gone = "2026-09-01";
  const back = plus(gone, days);
  const rows = [row("before", "2026-08-30", 100)];
  for (let d = 2, n = 1; d < days; d += 3, n++) rows.push(row(`gap${n}`, plus(gone, d), 100 + n));
  t.bank.accounts = [{ id: "chk", rows }];
  await t.sync(gone);
  t.bank.accounts[0]!.frozen = gone;
  t.bank.errors = { errors: ["Connection to Northwind Bank may need attention"] };
  for (let d = 1; d < days; d++) await t.sync(plus(gone, d));
  t.bank.accounts[0]!.frozen = undefined;
  t.bank.errors = {};
  await t.sync(back);
  return { ...t, rows };
}

describe("a bank that was cut off and comes back", () => {
  it("brings every row from a 30 day gap", async () => {
    const t = await cutOff(30);
    expect(t.amounts()).toHaveLength(t.rows.length);
    // Once is enough.
    await t.sync(plus(t.bank.today, 1));
    expect(t.bank.asked).toHaveLength(1);
  });

  it("brings every row from a 9 day gap", async () => {
    const t = await cutOff(9);
    expect(t.amounts()).toHaveLength(t.rows.length);
  });
});

describe("how far back a sync reads", () => {
  it("asks for 14 days in one request on a normal day", async () => {
    const t = await setup();
    await t.sync("2026-09-01");
    await t.sync("2026-09-02");
    expect(t.bank.asked).toEqual([{ from: plus("2026-09-01", -14), to: plus("2026-09-02", 2) }]);
  });

  it("reads 90 days of an account added after the first sync", async () => {
    const t = await setup();
    await t.sync("2026-09-01");
    t.bank.accounts.push({ id: "card", rows: [row("old", "2026-07-01", 700)] });
    const r = await t.sync("2026-09-02");
    expect(t.amounts()).toEqual([700]);
    expect(r.window.start).toBe(plus("2026-09-02", -90));
  });

  it("doesn't read 90 days every day for an account that never has transactions", async () => {
    const t = await setup();
    t.bank.accounts = [{ id: "brokerage", rows: [] }];
    await t.sync("2026-09-01");
    for (const day of ["2026-09-02", "2026-09-03"]) {
      await t.sync(day);
      expect(t.bank.asked).toHaveLength(1);
    }
  });

  it("asks for at most 45 days at a time, in pieces that meet", async () => {
    const t = await setup();
    await t.sync("2026-09-01");
    const pieces = [...t.bank.asked].reverse();
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces[0]!.from).toBe(plus("2026-09-01", -90));
    expect(pieces.at(-1)!.to).toBe(plus("2026-09-01", 2));
    for (const [i, p] of pieces.entries()) {
      expect(between(p.from, p.to)).toBeLessThanOrEqual(45);
      if (i) expect(p.from).toBe(pieces[i - 1]!.to);
    }
  });

  it("starts no earlier than 90 days back after a long stop", async () => {
    const t = await setup();
    await t.sync("2026-01-01");
    const r = await t.sync("2026-09-01");
    expect(r.window.start).toBe(plus("2026-09-01", -90));
  });

  it("brings the 90 days back after the import was undone", async () => {
    const t = await setup();
    t.bank.accounts = [{ id: "chk", rows: [row("old", "2026-07-01", 700), row("new", "2026-08-30", 800)] }];
    const first = await t.sync("2026-09-01");
    t.ledger.execute({ type: "undoBatch", batchId: first.summary!.batchId });
    expect(t.amounts()).toEqual([]);
    await t.sync("2026-09-02");
    expect(t.amounts()).toEqual([700, 800]);
  });
});

describe("a range read in pieces", () => {
  it("imports a row two pieces returned once, and keeps two alike rows without ids", async () => {
    const t = await setup();
    const coffee = { ...row("x", "2026-08-30", 450), id: undefined as unknown as string };
    t.bank.accounts = [{ id: "chk", rows: [row("a", "2026-08-31", 700), coffee, { ...coffee }] }];
    t.bank.ignoreEnd = true;
    let raw: any[] = [];
    await t.sync("2026-09-01", { onRaw: (r) => raw.push(r) });
    expect(t.bank.asked.length).toBeGreaterThan(1);
    expect(t.amounts()).toEqual([450, 450, 700]);
    expect(raw).toHaveLength(1);
    expect(raw[0].accounts[0].transactions).toHaveLength(3);
  });

  it("imports nothing when an older piece fails, and leaves the last sync's day", async () => {
    const t = await setup();
    await t.sync("2026-09-01");
    t.bank.accounts.push({ id: "card", rows: [row("old", "2026-07-01", 700)] });
    t.bank.accounts[0]!.rows.push(row("new", "2026-09-02", 800));
    t.bank.failBefore = "2026-08-01";
    await expect(t.sync("2026-09-02")).rejects.toThrow(/HTTP 503/);
    expect(t.amounts()).toEqual([]);
    expect(t.source().last_sync_at).toBe("2026-09-01");
    expect(t.source().last_error).toMatch(/HTTP 503/);
    t.bank.failBefore = "";
    await t.sync("2026-09-03");
    expect(t.amounts()).toEqual([700, 800]);
    expect(t.source().last_error).toBeNull();
  });
});

describe("trouble SimpleFIN reports with its answer", () => {
  it("reads errlist too, each message once and with no login in it", async () => {
    const t = await setup();
    t.bank.errors = {
      errors: ["Sign in again at Northwind Bank", ""],
      errlist: [{ code: "con.auth", msg: "Sign in again at Northwind Bank" }, { code: "act.failed", msg: "See https://u:secret@bank.example/help" }, null, { code: "gen." }, "junk"],
    };
    const r = await t.sync("2026-09-01");
    expect(r.errors).toEqual(["Sign in again at Northwind Bank", "See https://bank.example/help"]);
    expect(t.source().last_error).toBe("Sign in again at Northwind Bank · See https://bank.example/help");
    expect(t.source().last_sync_at).toBe("2026-09-01");
  });

  it("isn't upset by an errlist that isn't a list", async () => {
    const t = await setup();
    t.bank.errors = { errlist: { msg: "odd" } };
    expect((await fetchAccounts("https://u:p@bank.example/sf", { fetch: t.fetch })).errors).toEqual([]);
  });
});
