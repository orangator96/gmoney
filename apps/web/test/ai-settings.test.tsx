// @vitest-environment happy-dom
/** Settings → AI for category guesses: the row's states, the permission dialogs, the test ranking and Use. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiSettings } from "../src/AISettings.tsx";
import { PHONE } from "../src/layout.ts";
import { RoleContext } from "../src/access.ts";
import { evalWatch } from "../src/settings/evalRun.ts";

const provider = (id: string, name: string, location: "network" | "cloud") => ({ id, name, adapter: "openai", base_url: "http://x/v1", location, has_key: false, models: ["small", "big"], prices: null, limits: null, version: 1, consent_epoch: 3, mine: true, shared: false, shared_by: null, usable: true, suggested: [] });
const base = { purpose: "p", trigger: "auto", available: true, note: null, manifestVersion: 1, dataClasses: [{ id: "payees", label: "Payee names", example: "x" }], version: 1, providerName: null, providerSharedBy: null, providerUnavailable: false };
const unrated = { rating: "unrated", source: null, accuracy: null, why: "Not tested.", date: null };
const askGlen = { ...base, id: "ask", name: "Ask Glen", enabled: true, providerId: "cloud", model: "small", consented: true, rating: unrated, follows: false, uses: { providerId: "cloud", model: "small", consentEpoch: 3, location: "cloud" } };
const guesses = (o: object = {}, g: object = {}) => ({
  ...base, id: "categorize", name: "Category guesses", enabled: false, providerId: null, model: null, consented: false, follows: true, rating: { rating: "good", source: "your_run", accuracy: 0.86, why: "Guesses most.", date: null },
  uses: { providerId: "cloud", model: "small", consentEpoch: 3, location: "cloud" }, guesses: { running: null, due: false, line: null, paused: false, waiting: 412, waitingItems: 7, ...g }, ...o,
});
const metrics = (accuracy: number, wrong: number) => ({ cases: 60, passed: 1, accuracy, confidentWrong: wrong, noGuess: 0.04, invalid: 0, p50Ms: 1, p95Ms: 1, msPer100: 24_000, tokensIn: 1, tokensOut: 1, costPer100: 0.06 });
const run = (id: string, model: string, source: string, m: object) => ({ id, feature: "categorize", providerId: "cloud", model, location: "cloud", suite: "s", source, startedAt: "2026-12-01T12:00:00Z", finishedAt: "x", metrics: m, gmoneyVersion: "1" });

let features: any[];
let calls: { call: string; body: any }[];
let rows: number;
/** The next refusals the server gives to a feature change, or to a test run. */
let refuse: { code: string; error: string }[];
let running: object | null;

beforeEach(() => {
  features = [askGlen, guesses()];
  calls = [];
  rows = 40;
  refuse = [];
  running = null;
  evalWatch.set(null);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ call, body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    const state = { providers: [provider("cloud", "OpenRouter", "cloud"), provider("home", "Home", "network")], features, neverSent: ["keys"], settings: {}, serverOwner: true };
    if (refuse.length && (call === "POST /api/ai/features/categorize" || call === "POST /api/ai/evals")) return json(refuse.shift(), 409);
    if (url === "/api/ai" || url.startsWith("/api/ai/features/")) return json(state);
    if (call === "DELETE /api/ai/evals/running") return json({});
    if (url.startsWith("/api/ai/evals/running")) return running ? new Response(`event: running\ndata: ${JSON.stringify(running)}\n\n`) : new Response(null, { status: 204 });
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
  vi.restoreAllMocks();
});

const sent = (call: string) => calls.filter((c) => c.call === call).map((c) => c.body);
const show = async () => {
  render(<AiSettings notify={() => {}} showGlen={false} manageTokens={() => {}} />);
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
    expect(dialog.textContent).toContain("412 waiting transactions and 7 order items now");
    expect(dialog.textContent).toContain("Up to 40 payees and items you’ve categorized, as examples");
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

describe("the Ask Glen row", () => {
  it("shows that a switched-on feature needs allowing again, and allows it", async () => {
    features = [{ ...askGlen, consented: false }, guesses()];
    await show();
    const row = within(document.querySelector<HTMLElement>('[data-feature="ask"]')!);
    expect(row.getByText("Paused: OpenRouter isn't allowed yet")).toBeTruthy();
    fireEvent.click(row.getByRole("button", { name: "Allow" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent("POST /api/ai/features/ask")).toEqual([{ providerId: "cloud", model: "small", consent: true, version: 1 }]));
  });

  it("says nothing about permission once it's allowed", async () => {
    await show();
    expect(within(document.querySelector<HTMLElement>('[data-feature="ask"]')!).queryByRole("button", { name: "Allow" })).toBeNull();
  });
});

describe("changing what the row uses", () => {
  const picker = (row: ReturnType<typeof within>) => row.getByRole("combobox", { name: "Model provider for Category guesses" });
  const own = { enabled: true, consented: true, follows: false, providerId: "home", model: "big", uses: { providerId: "home", model: "big", consentEpoch: 3, location: "network" } };

  it("asks permission when going back to Ask Glen's cloud model", async () => {
    features = [askGlen, guesses(own)];
    const row = await show();
    expect((picker(row) as HTMLSelectElement).value).toBe("home");
    refuse = [{ code: "consent_required", error: "Needs your permission." }];
    fireEvent.change(picker(row), { target: { value: "follow" } });
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")[1]).toEqual({ follow: true, consentProviderId: "cloud", consentEpoch: 3, enabled: true, consent: true, version: 1 }));
  });

  it("asks again when Ask Glen moved since the dialog opened", async () => {
    const row = await show();
    fireEvent.click(row.getByRole("switch"));
    refuse = [{ code: "consent_stale", error: "Changed since you were asked." }];
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")).toHaveLength(1));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")).toHaveLength(2));
  });

  it("asks before using a Not recommended model on a feature that's on", async () => {
    features = [askGlen, guesses(own)];
    const row = await show();
    refuse = [{ code: "not_recommended", error: "This model is rated Not recommended. Turn it on anyway?" }];
    fireEvent.change(picker(row), { target: { value: "cloud" } });
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }));
    // Two models to choose from, so nothing is sent as the model yet.
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Use it anyway?" })).getByRole("button", { name: "Use it anyway" }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")[1]).toMatchObject({ acceptRating: true }));
  });

  it("sends the model with the feature still on when it changes, so its rating is checked", async () => {
    features = [askGlen, guesses(own)];
    const row = await show();
    fireEvent.focus(row.getByRole("combobox", { name: "Model" }));
    fireEvent.click(await screen.findByRole("option", { name: /small/ }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")).toEqual([{ providerId: "home", model: "small", enabled: true, version: 1 }]));
  });

  it("asks before switching on an own cloud model whose permission is out of date", async () => {
    features = [askGlen, guesses({ ...own, enabled: false, consented: false, providerId: "cloud", uses: { providerId: "cloud", model: "big", consentEpoch: 3, location: "cloud" } })];
    const row = await show();
    fireEvent.click(row.getByRole("switch"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent("POST /api/ai/features/categorize")).toEqual([{ providerId: "cloud", model: "big", enabled: true, consent: true, version: 1 }]));
  });

  it("lets someone who isn't an owner read what it shares", async () => {
    render(
      <RoleContext.Provider value="member">
        <AiSettings notify={() => {}} showGlen={false} manageTokens={() => {}} />
      </RoleContext.Provider>,
    );
    await screen.findByRole("switch", { name: "Category guesses on or off" });
    const row = within(document.querySelector<HTMLElement>('[data-feature="categorize"]')!);
    const shares = row.getByRole("button", { name: /What it shares/ });
    expect(shares.matches(":disabled")).toBe(false);
    expect(shares.tagName).not.toBe("BUTTON");
    fireEvent.click(shares);
    expect(row.getByText("Payee names")).toBeTruthy();
  });

  it("checks for progress only while a job runs or is due", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      for (const [g, polls] of [[{ waiting: 3 }, false], [{ waiting: 3, due: true }, true]] as const) {
        features = [askGlen, guesses({ enabled: true, consented: true }, g)];
        calls = [];
        await show();
        await vi.advanceTimersByTimeAsync(7000);
        expect(sent("GET /api/ai").length > 1).toBe(polls);
        cleanup();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a model of its own", async () => {
    features = [askGlen, guesses(own)];
    const row = await show();
    expect((picker(row) as HTMLSelectElement).value).toBe("home");
    expect(row.queryByText("small")).toBeNull();
  });

  it("shows why the last job stopped", async () => {
    features = [askGlen, guesses({ enabled: true, consented: true }, { line: "The provider returned an error (500)." })];
    expect((await show()).getByText("The provider returned an error (500).")).toBeTruthy();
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

  it("asks again when the provider moved since the test's dialog opened", async () => {
    await openResults();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));
    const dialog = await screen.findByRole("dialog");
    refuse = [{ code: "consent_stale", error: "Changed since you were asked." }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Run test" }));
    await waitFor(() => expect(sent("POST /api/ai/evals")).toHaveLength(2));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("shows a running test with Stop", async () => {
    running = { feature: "categorize", providerId: "cloud", model: "small", source: "history", startedAt: "2026-12-01T12:00:00Z" };
    const row = await show();
    fireEvent.click(row.getByRole("button", { name: "Test models" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.call === "DELETE /api/ai/evals/running")).toBe(true));
  });

  it("lists the models as rows on a phone, not a table", async () => {
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((q) => (q === PHONE ? ({ ...media(q), matches: true, addEventListener() {}, removeEventListener() {} } as MediaQueryList) : media(q)));
    await openResults();
    expect(screen.getByRole("list", { name: "Results" }).textContent).toContain("91% right");
    expect(document.querySelector("table")).toBeNull();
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
