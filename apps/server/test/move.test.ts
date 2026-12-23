import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger, Secrets, openDb } from "@gmoney/core";
import { createApi } from "../src/app.ts";

describe("moving transactions over HTTP", () => {
  it("previews without writing, then takes the previewed rows as a command", async () => {
    const L = new Ledger(openDb(":memory:"));
    const api = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-move-")), "secret.key")), { refreshWaiting: false }).api;
    const post = async (path: string, body: unknown) => {
      const res = await api.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as any };
    };
    const account = async (name: string) => (await post("/commands", { type: "createAccount", name })).body.result.id as string;
    const from = await account("Everyday Checking");
    const to = await account("Cash");
    const id = (await post("/commands", { type: "addTransaction", accountId: from, date: "2026-12-03", amount: -450, payee: "Kiosk" })).body.result.id as string;

    const preview = await post("/transactions/move-preview", { ids: [id], accountId: to });
    expect(preview).toMatchObject({ status: 200, body: { rows: [{ id }], refused: [], possibleDuplicates: 0 } });
    expect(L.getTransaction(id)!.account_id).toBe(from);
    expect((await post("/transactions/move-preview", { ids: [id] })).body.accounts).toEqual([]);
    expect((await post("/transactions/move-preview", {})).status).toBe(400);
    expect((await post("/transactions/move-preview", { ids: [id], accountId: from })).status).toBe(400);

    expect((await post("/commands", { type: "moveTransactions", rows: preview.body.rows, accountId: to })).body).toMatchObject({ result: { moved: 1 }, undoable: true });
    expect((await post("/commands", { type: "moveTransactions", rows: preview.body.rows, accountId: from })).status).toBe(409);
  });
});
