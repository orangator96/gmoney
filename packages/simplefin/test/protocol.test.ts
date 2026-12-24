import { describe, expect, it, vi } from "vitest";
import { Ledger, Secrets, openDb } from "@gmoney/core";
import { getScenario } from "@gmoney/corpus";
import { createMockSimplefin } from "@gmoney/mock-simplefin";
import { buildReport, formatReport, claim, compareSnapshots, connectSimplefin, fetchAccounts, localDay, normalizeTransaction, splitAccessUrl, syncSimplefin, toCents, type FetchLike } from "../src/index.ts";

const mock = (name: string) => {
  const m = createMockSimplefin({ scenarios: [getScenario(name)!] });
  const f: FetchLike = (url, init) => Promise.resolve(m.app.fetch(new Request(url, init)));
  const token = Buffer.from(`http://mock.local/claim/${name}`).toString("base64");
  return { m, f, token };
};

describe("protocol helpers", () => {
  it("parses SimpleFIN amounts into cents", () => {
    expect(toCents("-12.3")).toBe(-1230);
    expect(toCents("1250.07")).toBe(125007);
    expect(toCents("0.005")).toBe(1);
    expect(() => toCents("abc")).toThrow();
  });

  it("moves credentials from the access URL into an auth header", () => {
    const { base, authorization } = splitAccessUrl("https://user:p%40ss@bridge.example/simplefin");
    expect(base).toBe("https://bridge.example/simplefin");
    expect(Buffer.from(authorization.slice(6), "base64").toString()).toBe("user:p@ss");
  });

  it("dates pending rows by transacted_at and posted rows by posted", () => {
    expect(normalizeTransaction({ id: "1", posted: 0, transacted_at: 1791288000, amount: "-5.00", description: "X", pending: true }, "2026-10-10")).toMatchObject({ date: "2026-10-06", pending: true, amount: -500 });
    expect(normalizeTransaction({ id: "2", posted: 1791288000, amount: "5.00", description: "Y" }, "2026-10-10")).toMatchObject({ date: "2026-10-06", pending: false });
  });
});

describe("against the mock server", () => {
  it("claims a token and fetches accounts", async () => {
    const { f, token } = mock("tip-changes-amount-and-id");
    const access = await claim(token, f);
    expect(access).toContain("@mock.local/simplefin");
    const set = await fetchAccounts(access, { fetch: f, startDate: "2026-10-01" });
    expect(set.accounts[0].name).toContain("Summit");
  });

  it("refuses a bad access URL", async () => {
    const { f } = mock("tip-changes-amount-and-id");
    await expect(fetchAccounts("http://nobody:wrong@mock.local/simplefin", { fetch: f })).rejects.toThrow(/refused/);
  });

  it("stores the access URL encrypted and syncs into the ledger", async () => {
    const { m, f, token } = mock("transfer-three-days-apart");
    const ledger = new Ledger(openDb(":memory:"));
    const secrets = Secrets.ephemeral();
    const id = await connectSimplefin(ledger, secrets, token, { fetch: f });
    expect(ledger.getDataSource(id)!.credentials).not.toContain("mock.local");
    m.setDay("transfer-three-days-apart", "2026-10-12");
    const r = await syncSimplefin(ledger, secrets, id, { fetch: f, today: "2026-10-12" });
    expect(r.accounts).toBe(2);
    expect(r.summary!.transferSuggestions).toBe(1);
    expect(ledger.listAccounts().map((a) => a.name).sort()).toEqual(["Everyday Checking ...1234 (Northwind Bank)", "High Yield Savings ...4321 (Northwind Bank)"]);
  });

  it("probe reports counts, and snapshot comparison shows pending turning into posted", async () => {
    const { m, f, token } = mock("tip-changes-amount-and-id");
    const access = await claim(token, f);
    m.setDay("tip-changes-amount-and-id", "2026-10-06");
    const before = await fetchAccounts(access, { fetch: f, startDate: "2026-09-01" });
    m.setDay("tip-changes-amount-and-id", "2026-10-09");
    const after = await fetchAccounts(access, { fetch: f, startDate: "2026-09-01" });
    expect(buildReport(before, 90, "2026-10-06").accounts[0]).toMatchObject({ transactions: 1, pending: 1 });
    expect(compareSnapshots(before, after)[0]).toMatchObject({ pendingBefore: 1, vanishedLikelyPostedWithNewId: 1, amountChangedOnPost: 1 });
  });

  it("probe lists the names, never the values, of extra fields", () => {
    const raw = {
      errors: [],
      accounts: [{
        id: "A1", name: "Brokerage", currency: "USD", balance: "100.00", "balance-date": 1_760_000_000,
        org: { name: "Northwind Invest" }, extra: { holdings: [{ symbol: "VTI" }], accountType: "brokerage" },
        transactions: [{ id: "t1", posted: 1_760_000_000, amount: "-1.00", description: "x", extra: { category: "fee" } }],
      }],
    };
    const [a] = buildReport(raw as never, 90, "2025-10-10").accounts;
    expect(a.extraKeys).toEqual(["accountType", "holdings"]);
    expect(a.transactionExtraKeys).toEqual(["category"]);
    expect(formatReport(buildReport(raw as never, 90, "2025-10-10"))).not.toContain("VTI");
  });

  it("turns network failures and server errors into messages a person can act on", async () => {
    const offline: FetchLike = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); };
    await expect(fetchAccounts("https://u:p@bridge.example/simplefin", { fetch: offline })).rejects.toThrow(/Couldn't reach SimpleFIN: its address couldn't be looked up/);
    const busy: FetchLike = async () => new Response("", { status: 503 });
    await expect(fetchAccounts("https://u:p@bridge.example/simplefin", { fetch: busy })).rejects.toThrow(/having trouble right now \(HTTP 503\)/);
    await expect(claim(Buffer.from("https://bridge.example/claim/x").toString("base64"), offline)).rejects.toThrow(/Couldn't reach SimpleFIN/);
  });
});

describe("the day a sync is recorded on", () => {
  it("is the local calendar day, so an evening sync isn't stored as tomorrow", () => {
    expect(localDay(new Date(2026, 11, 15, 23, 30))).toBe("2026-12-15");
    expect(localDay(new Date(2026, 0, 1, 0, 5))).toBe("2026-01-01");
  });
});

describe("an evening sync west of UTC", () => {
  it("asks for rows up to a moment still ahead, and records the local day", async () => {
    const { m, f, token } = mock("transfer-three-days-apart");
    const ledger = new Ledger(openDb(":memory:"));
    const secrets = Secrets.ephemeral();
    const id = await connectSimplefin(ledger, secrets, token, { fetch: f });
    m.setDay("transfer-three-days-apart", "2026-10-12");
    const urls: string[] = [];
    const spy: FetchLike = (url, init) => {
      urls.push(String(url));
      return f(url, init);
    };
    const tz = process.env.TZ;
    process.env.TZ = "America/New_York";
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 9 PM on Oct 12 in New York is already Oct 13 in UTC.
      vi.setSystemTime(new Date("2026-10-13T01:00:00Z"));
      await syncSimplefin(ledger, secrets, id, { fetch: spy });
      // The newest piece, which reaches to now, is asked for last.
      const end = Number(new URL(urls.at(-1)!).searchParams.get("end-date"));
      expect(end * 1000).toBeGreaterThan(Date.now());
      expect(String(ledger.getDataSource(id)!.last_sync_at)).toBe("2026-10-12");
    } finally {
      vi.useRealTimers();
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});
