import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, aiUsage, listAiCalls, listAiFeatures, logAiCall, openDb, pruneAiCalls, q } from "../src/index.ts";

let L: Ledger;
// Providers live in users.db now; the ledger only learns where one runs and which consent epoch it is on.
const net = { providerLocation: "network" as const, providerEpoch: 1 };
const cloud = { providerLocation: "cloud" as const, providerEpoch: 1 };

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
});

describe("AI feature switches and consent", () => {
  it("needs a provider and a model to be switched on", () => {
    expect(() => L.execute({ type: "setAiFeature", feature: "ask", enabled: true })).toThrow(/provider/);
  });

  it("switches on for a provider on the network without consent", () => {
    const id = "p1";
    L.execute({ type: "setAiFeature", feature: "ask", providerId: id, model: "m", enabled: true, manifestVersion: 1, ...net });
    expect(listAiFeatures(L)[0]).toMatchObject({ enabled: 1, provider_id: id, model: "m" });
  });

  it("refuses a cloud provider without consent for it at this manifest version and epoch", () => {
    const id = "cloud1";
    const go = (extra: object) => L.execute({ type: "setAiFeature", feature: "ask", providerId: id, model: "m", enabled: true, ...cloud, ...extra } as any);
    expect(() => go({ manifestVersion: 1 })).toThrowError(expect.objectContaining({ code: "consent_required" }));
    go({ manifestVersion: 1, consent: true });
    expect(listAiFeatures(L)[0]).toMatchObject({ enabled: 1, consent_provider_id: id, consent_manifest_version: 1, consent_provider_epoch: 1 });
    // The feature starts sending more: asks again.
    L.execute({ type: "setAiFeature", feature: "ask", enabled: false });
    expect(() => go({ manifestVersion: 2 })).toThrowError(expect.objectContaining({ code: "consent_required" }));
    // The provider's address changed (a new epoch): asks again, with no write to this household needed.
    expect(() => go({ manifestVersion: 1, providerEpoch: 2 })).toThrowError(expect.objectContaining({ code: "consent_required" }));
    go({ manifestVersion: 1 });
    // Consent for another provider doesn't carry over.
    expect(() => L.execute({ type: "setAiFeature", feature: "ask", providerId: "other", enabled: true, manifestVersion: 1, ...cloud } as any)).toThrowError(expect.objectContaining({ code: "consent_required" }));
  });

  it("won't switch on without knowing where the provider runs", () => {
    expect(() => L.execute({ type: "setAiFeature", feature: "ask", providerId: "p1", model: "m", enabled: true } as any)).toThrowError(expect.objectContaining({ code: "not_found" }));
  });

  it("stores settings through commands", () => {
    L.execute({ type: "setAiSetting", key: "log_retention_days", value: "7" });
    L.execute({ type: "setAiSetting", key: "log_retention_days", value: "9" });
    expect(q.get(L.db, "SELECT value FROM ai_settings WHERE key = 'log_retention_days'")!.value).toBe("9");
  });
});

describe("the call log", () => {
  const row = (id: string, at: string, expires: string | null) => ({
    id, feature: "ask", provider_id: "p", model: "m", location: "network", started_at: at, duration_ms: 5, tokens_in: 10, tokens_out: 5,
    cost_estimate: null, status: "ok", data_classes: ["dates"], request_body: "{}", response_body: "{}", body_expires_at: expires,
  });

  it("clears bodies past their time and keeps the summary", () => {
    logAiCall(L, row("a", "2026-01-01T00:00:00.000Z", "2026-01-31T00:00:00.000Z"));
    logAiCall(L, row("b", "2026-02-01T00:00:00.000Z", "2026-03-03T00:00:00.000Z"));
    expect(pruneAiCalls(L, new Date("2026-02-15T00:00:00Z"))).toBe(1);
    const calls = listAiCalls(L);
    expect(calls.map((c) => [c.id, c.has_body])).toEqual([["b", true], ["a", false]]);
  });

  it("counts a day's calls and a month's tokens, not refusals", () => {
    logAiCall(L, row("a", "2026-12-17T01:00:00.000Z", null));
    logAiCall(L, { ...row("b", "2026-12-17T02:00:00.000Z", null), status: "refused" });
    logAiCall(L, row("c", "2026-12-02T02:00:00.000Z", null));
    expect(aiUsage(L, "p", new Date("2026-12-17T12:00:00Z"))).toEqual({ callsToday: 1, tokensMonth: 30 });
  });
});
