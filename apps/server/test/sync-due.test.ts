import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, Secrets, openDb } from "@gmoney/core";
import { describe, expect, it } from "vitest";
import { createApi } from "../src/app.ts";

describe("the scheduled sync", () => {
  it("tries a failed source again the same day, and leaves one that answered with trouble at a bank", async () => {
    let asked = 0;
    let down = true;
    const fetch = async (url: string) => {
      if (url.includes("/claim/")) return new Response("https://u:p@bridge.example/simplefin");
      asked++;
      return down ? new Response("", { status: 503 }) : Response.json({ errors: ["Sign in again at Test Bank"], accounts: [] });
    };
    const ledger = new Ledger(openDb(":memory:"));
    const secrets = Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-sf-")), "secret.key")) as any;
    const app = createApi(ledger, secrets, { refreshWaiting: false, fetch: fetch as any });
    await app.api.request("/sources/simplefin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ setupToken: Buffer.from("https://bridge.example/claim/x").toString("base64") }) });

    await app.syncDue("2026-12-01");
    const failed = asked;
    await app.syncDue("2026-12-01");
    expect(asked).toBeGreaterThan(failed);

    down = false;
    await app.syncDue("2026-12-01");
    const answered = asked;
    await app.syncDue("2026-12-01");
    expect(asked).toBe(answered);
    expect(ledger.listDataSources()[0]!.last_error).toBe("Sign in again at Test Bank");
  });
});
