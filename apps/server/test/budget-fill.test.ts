import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, Secrets, openDb, type Command } from "@gmoney/core";
import { describe, expect, it } from "vitest";
import { createApi } from "../src/app.ts";
import { signedInApp } from "./helpers/auth.ts";

const today = new Date().toLocaleDateString("sv");

/** A category that fills itself every day, with money to fill it from. */
function autoGoal(ledger: Ledger, open = () => ledger) {
  const run = (cmd: Command) => ledger.execute(cmd, "user").result as { id: string };
  run({ type: "createAccount", name: "Test Checking", startingBalance: 10000, startingDate: today } as Command);
  const food = run({ type: "createCategory", parentId: null, name: "Test Food" }).id;
  run({ type: "setGoal", categoryId: food, goal: { kind: "every", amount: 100, n: 1, unit: "day" }, auto: true, date: today, version: 0 });
  return () => open().budgetView({ today }).lines.find((l) => l.categoryId === food)!.available;
}

const json = { method: "POST", headers: { "content-type": "application/json" } };

describe("the budget's automatic filling on the server", () => {
  function app() {
    const ledger = new Ledger(openDb(":memory:"));
    const secrets = Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-fill-")), "secret.key")) as any;
    const fetch = async (url: string) => (url.includes("/claim/") ? new Response("https://u:p@bridge.example/simplefin") : Response.json({ errors: [], accounts: [] }));
    return { ledger, ...createApi(ledger, secrets, { refreshWaiting: false, fetch: fetch as any }) };
  }
  const connect = async (a: ReturnType<typeof app>) =>
    (await (await a.api.request("/sources/simplefin", { ...json, body: JSON.stringify({ setupToken: Buffer.from("https://bridge.example/claim/x").toString("base64") }) })).json()) as { id: string };

  it("runs after a first connection", async () => {
    const a = app();
    const available = autoGoal(a.ledger);
    await connect(a);
    expect(available()).toBe(100);
  });

  it("runs after a sync, but not after a dry run", async () => {
    const a = app();
    const { id } = await connect(a);
    const available = autoGoal(a.ledger);
    await a.api.request(`/sources/${id}/sync`, { ...json, body: JSON.stringify({ dryRun: true }) });
    expect(available()).toBe(0);
    await a.api.request(`/sources/${id}/sync`, { ...json, body: "{}" });
    expect(available()).toBe(100);
  });

  it("runs after an import", async () => {
    const a = app();
    const available = autoGoal(a.ledger);
    const day = today.replaceAll("-", "");
    const ofx = `OFXHEADER:100\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>1<ACCTID>1234<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${day}<TRNAMT>-1.00<FITID>f1<NAME>Corner Shop</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const preview = (await (await a.api.request("/import?name=test.ofx", { method: "POST", body: ofx })).json()) as { token: string };
    const done = await a.api.request(`/import/${preview.token}/commit`, { ...json, body: JSON.stringify({ statements: { 0: { accountId: "new", newName: "From File" } } }) });
    expect(await done.json()).not.toHaveProperty("error");
    expect(available()).toBe(100);
  });

  it("runs for every household in the hourly run, a held one left alone", async () => {
    const h = signedInApp();
    const available = autoGoal(h.households.ledger("home"), () => h.households.ledger("home"));
    const release = h.households.hold("home");
    await h.fillDue();
    release();
    expect(available()).toBe(0);
    await h.fillDue();
    expect(available()).toBe(100);
  });
});
