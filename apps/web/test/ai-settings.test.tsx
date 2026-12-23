// @vitest-environment happy-dom
/** Settings → AI for category guesses: the row's states, the permission dialogs, the test ranking and Use. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiSettings } from "../src/AISettings.tsx";
import { evalWatch } from "../src/settings/evalRun.ts";

const provider = (id: string, name: string, location: "network" | "cloud") => ({ id, name, adapter: "openai", base_url: "http://x/v1", location, has_key: false, models: ["small", "big"], prices: null, limits: null, version: 1, consent_epoch: 3, mine: true, shared: false, shared_by: null, usable: true, suggested: [] });
const base = { purpose: "p", trigger: "auto", available: true, note: null, manifestVersion: 1, dataClasses: [{ id: "payees", label: "Payee names", example: "x" }], version: 1, providerName: null, providerSharedBy: null, providerUnavailable: false };
const unrated = { rating: "unrated", source: null, accuracy: null, why: "Not tested.", date: null };
const askGlen = { ...base, id: "ask", name: "Ask Glen", enabled: true, providerId: "cloud", model: "small", consented: true, rating: unrated, follows: false, uses: { providerId: "cloud", model: "small", consentEpoch: 3, location: "cloud" } };
const guesses = (o: object = {}, g: object = {}) => ({
  ...base, id: "categorize", name: "Category guesses", enabled: false, providerId: null, model: null, consented: false, follows: true, rating: { rating: "good", source: "your_run", accuracy: 0.86, why: "Guesses most.", date: null },
  uses: { providerId: "cloud", model: "small", consentEpoch: 3, location: "cloud" }, guesses: { running: null, line: null, paused: false, waiting: 412, ...g }, ...o,
});
const metrics = (accuracy: number, wrong: number) => ({ cases: 60, passed: 1, accuracy, confidentWrong: wrong, noGuess: 0.04, invalid: 0, p50Ms: 1, p95Ms: 1, msPer100: 24_000, tokensIn: 1, tokensOut: 1, costPer100: 0.06 });
const run = (id: string, model: string, source: string, m: object) => ({ id, feature: "categorize", providerId: "cloud", model, location: "cloud", suite: "s", source, startedAt: "2026-12-01T12:00:00Z", finishedAt: "x", metrics: m, gmoneyVersion: "1" });

let features: any[];
let calls: { call: string; body: any }[];
let rows: number;

beforeEach(() => {
  features = [askGlen, guesses()];
  calls = [];
  rows = 40;
  evalWatch.set(null);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ call, body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    const state = { providers: [provider("cloud", "OpenRouter", "cloud"), provider("home", "Home", "network")], features, neverSent: ["keys"], settings: {}, serverOwner: true };
    if (url === "/api/ai" || url.startsWith("/api/ai/features/")) return json(state);
    if (url.startsWith("/api/ai/evals/running")) return new Response(null, { status: 204 });
    if (call === "POST /api/ai/evals") return body.consentProviderId ? new Response('event: done\ndata: {"run":{"model":"small","metrics":{"accuracy":1}},"rating":{"rating":"good"}}\n\n') : json({ code: "consent_required", error: "Allow it first." }, 409);
    if (url === "/api/ai/evals?feature=categorize")
      return json({
        runs: [run("r2", "small", "history", metrics(0.71, 0.17)), run("r1", "big", "history", metrics(0.91, 0.05)), run("r0", "big", "history", metrics(0.2, 0.5))],
        benchmarks: { version: 1, results: [] },
        history: { rows, need: 20 },
        withoutModel: { builtin: null, history: { cases: 40, accuracy: 0.22, wrong: 0.04, noGuess: 0.74 } },
      });
    if (url.startsWith("/api/ai/evals?")) return json({ runs: [], benchmarks: { version: 1, results: [] } });
    if (url === "/api/ai/evals/r1") return json({ misses: [1, 2, 3, 4].map((n) => ({ description: `SHOP ${n}`, guess: "Food", right: "Gifts" })) });
    if (url.startsWith("/api/ai/calls")) return json([]);
    return json({}, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sent = (call: string) => calls.filter((c) => c.call === call).map((c) => c.body);
const show = async () => {
  render(<AiSettings notify={() => {}} showGlen={false} />);
  await screen.findByRole("switch", { name: "Category guesses on or off" });
  return within(document.querySelector<HTMLElement>('[data-feature="categorize"]')!);
};

describe("the Category guesses row", () => {
  it("follows Ask Glen, and asks with the count before a cloud model is switched on", async () => {
    const row = await show();
    expect((row.getByRole("combobox", { name: "Model provider for Category guesses" }) as HTMLSelectElement).value).toBe("follow");
    expect(row.getByText("86% right")).toBeTruthy();
    fireEvent.click(row.getByRole("switch"));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("412 waiting transactions now");
    expect(dialog.textContent).toContain("Up to 40 payees you’ve categorized, as examples");
    expect(sent("POST /api/ai/features/categorize")).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")).toEqual([{ follow: true, consentProviderId: "cloud", consentEpoch: 3, enabled: true, consent: true, version: 1 }]));
  });

  it("is disabled until Ask Glen has a model", async () => {
    features = [askGlen, guesses({ uses: { providerId: null, model: null, consentEpoch: null, location: null } })];
    const row = await show();
    expect((row.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    expect(row.getByRole("switch").parentElement!.title).toBe("Choose a model for Ask Glen first");
  });

  it("shows the job with Stop, and a paused row with Allow", async () => {
    features = [askGlen, guesses({ enabled: true, consented: true }, { running: { done: 140, total: 412 } })];
    let row = await show();
    expect(row.getByText(/Guessing 140 of 412/)).toBeTruthy();
    fireEvent.click(row.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.call === "DELETE /api/ai/features/categorize/job")).toBe(true));
    cleanup();
    features = [askGlen, guesses({ enabled: true }, { paused: true, line: "Paused: OpenRouter isn't allowed yet" })];
    row = await show();
    fireEvent.click(row.getByRole("button", { name: "Allow" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")).toEqual([{ follow: true, consentProviderId: "cloud", consentEpoch: 3, consent: true, version: 1 }]));
  });
});

describe("testing category guesses", () => {
  const openResults = async () => {
    const row = await show();
    fireEvent.click(row.getByRole("button", { name: "Test models" }));
    await screen.findByText("Without a model");
  };

  it("ranks each model's newest run, with similar rows last, shows the misses, and Use goes through the picker's path", async () => {
    await openResults();
    const names = [...document.querySelectorAll("tbody tr td:first-child span:first-child")].map((e) => e.textContent);
    expect(names).toEqual(["big", "small", "Without a model"]);
    expect(screen.getByText("In use")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "5%" }));
    await screen.findByText("SHOP 1");
    expect(screen.queryByText("SHOP 4")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    expect(screen.getByText("SHOP 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use big" }));
    // Another model on a cloud provider it may not use yet asks first.
    expect((await screen.findByRole("dialog")).textContent).toContain("Let Category guesses use OpenRouter?");
  });

  it("asks before your transactions go to a cloud model, for that run only", async () => {
    await openResults();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("40 transactions you approved");
    fireEvent.click(within(dialog).getByRole("button", { name: "Run test" }));
    await waitFor(() => expect(sent("POST /api/ai/evals")).toHaveLength(2));
    expect(sent("POST /api/ai/evals")[1]).toEqual({ feature: "categorize", providerId: "cloud", model: "small", source: "history", consentProviderId: "cloud", consentEpoch: 3 });
  });

  it("offers only made-up transactions until there are enough of your own", async () => {
    rows = 12;
    const row = await show();
    fireEvent.click(row.getByRole("button", { name: "Test models" }));
    const on = (await screen.findByRole("combobox", { name: "Test on" })) as HTMLSelectElement;
    expect(on.value).toBe("builtin");
    expect(within(on).getByText("Your transactions (12 of 20)").hasAttribute("disabled")).toBe(true);
  });
});
