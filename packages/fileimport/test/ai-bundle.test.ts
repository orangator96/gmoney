import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { Households, Ledger, Secrets, logAiCall, openDb, q } from "@gmoney/core";
import { makeDebugBundle } from "../src/index.ts";

const sealed = Secrets.ephemeral().encrypt("sk-live-abcdef");

/** A provider row as an older version saved it in the household (providers now live in users.db, but old databases and bundles still have the table). */
function seedProvider(L: Ledger, id: string, o: { name: string; adapter: string; baseUrl: string; location: string; models?: string[] }) {
  q.run(L.db, "INSERT INTO ai_providers (id, name, adapter, base_url, api_key_enc, location, models, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 't', 't')", id, o.name, o.adapter, o.baseUrl, sealed, o.location, o.models ? JSON.stringify(o.models) : null);
  return id;
}

function ledgerWithProvider() {
  const L = new Ledger(openDb(":memory:"));
  const id = seedProvider(L, "p1", { name: "My Cloud", adapter: "anthropic", baseUrl: "https://api.example.com", location: "cloud", models: ["some-model"] });
  L.execute({ type: "setAiFeature", feature: "ask", providerId: id, model: "some-model", enabled: true, consent: true, manifestVersion: 1, providerLocation: "cloud", providerEpoch: 1 });
  logAiCall(L, { id: "c1", feature: "ask", provider_id: id, model: "some-model", location: "cloud", started_at: "2026-12-01T00:00:00.000Z", duration_ms: 1, tokens_in: 1, tokens_out: 1, cost_estimate: null, status: "ok", data_classes: ["amounts"], request_body: "Blue Bottle -4.75", response_body: "You spent 4.75", body_expires_at: "2027-01-01T00:00:00.000Z" });
  return { L, id };
}

describe("debug bundle with AI settings", () => {
  it("contains neither the provider's key nor its ciphertext, nor call bodies, nor the address", () => {
    const { L } = ledgerWithProvider();
    const b = makeDebugBundle(L, { seed: "s" });
    const path = join(mkdtempSync(join(tmpdir(), "aib-")), "b.db");
    writeFileSync(path, gunzipSync(b.bytes));
    const B = new Ledger(openDb(path));
    const all = ["ai_providers", "ai_features", "ai_settings", "ai_calls", "events"].flatMap((t) => q.all(B.db, `SELECT * FROM ${t}`).map((r) => JSON.stringify(r))).join("\n");
    expect(all).not.toContain("sk-live");
    expect(all).not.toContain(sealed);
    expect(all).not.toContain(sealed.split(".")[3]);
    expect(all).not.toContain("api.example.com");
    expect(all).not.toContain("Blue Bottle");
    expect(q.get(B.db, "SELECT request_body, response_body, api_key_enc FROM ai_providers, ai_calls")).toEqual({ request_body: null, response_body: null, api_key_enc: null });
    expect(q.get(B.db, "SELECT COUNT(*) AS n FROM ai_calls")!.n).toBe(1);
  });
});

describe("households and AI settings", () => {
  const fresh = () => new Households(mkdtempSync(join(tmpdir(), "households-ai-")));
  const keyOf = (H: Households, id: string) => q.get(H.ledger(id).db, "SELECT api_key_enc AS k FROM ai_providers")?.k;
  const enabled = (H: Households, id: string) => q.get(H.ledger(id).db, "SELECT enabled AS e FROM ai_features")?.e;

  it("clones start with every feature off; keys only with connections", () => {
    const H = fresh();
    const L = H.ledger("home");
    const id = seedProvider(L, "p1", { name: "P", adapter: "openai", baseUrl: "http://localhost:11434/v1", location: "network" });
    L.execute({ type: "setAiFeature", feature: "ask", providerId: id, model: "m", enabled: true, providerLocation: "network", providerEpoch: 1 });
    const plain = H.clone("home", "Plain");
    const linked = H.clone("home", "Linked", { includeConnections: true });
    expect(enabled(H, "home")).toBe(1);
    expect(enabled(H, plain.id)).toBe(0);
    expect(enabled(H, linked.id)).toBe(0);
    expect(keyOf(H, plain.id)).toBeNull();
    expect(keyOf(H, linked.id)).toBe(sealed);
  });

  it("an opened debug bundle starts with every feature off", () => {
    const H = fresh();
    const { L } = ledgerWithProvider();
    const b = makeDebugBundle(L, { seed: "s" });
    // The bundle drops keys and keeps the switch as it was; opening it as a household turns every feature off.
    const opened = H.openBundle(b.bytes, "From bundle");
    expect(enabled(H, opened.id)).toBe(0);
    expect(keyOf(H, opened.id)).toBeUndefined(); // the saved model itself is gone
  });
});
