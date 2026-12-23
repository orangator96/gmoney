// @vitest-environment happy-dom
/** Who is told that the built-in AI test is an owner's (the app may ask before it knows your role). */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AiSettings } from "../src/AISettings.tsx";

const refused = { code: "owner_only", error: "Only an owner of this household can do that." };
const feature = {
  id: "ask", name: "Ask Glen", purpose: "Questions about your money", trigger: "ask", available: true, note: null, manifestVersion: 1, dataClasses: [], enabled: true,
  providerId: "p", model: "m", version: 1, consented: true, rating: { rating: "unrated", source: null, accuracy: null, why: "Not tested.", date: null },
  providerName: "Home", providerSharedBy: null, providerUnavailable: false,
  follows: false, uses: { providerId: "p", model: "m", consentEpoch: 1, location: "network" },
};
const provider = { id: "p", name: "Home", adapter: "openai", base_url: "http://x/v1", location: "network", has_key: false, models: ["m"], prices: null, limits: null, version: 1, mine: true, shared: false, shared_by: null, usable: true, suggested: [] };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("says nothing about looking for a running test, and says why a test you started was refused", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    asked.push(call);
    if (url.startsWith("/api/ai/evals/running") || call === "POST /api/ai/evals") return new Response(JSON.stringify(refused), { status: 403 });
    if (url === "/api/ai") return new Response(JSON.stringify({ providers: [provider], features: [feature], neverSent: [], settings: {}, serverOwner: true }));
    if (url.startsWith("/api/ai/evals")) return new Response(JSON.stringify({ runs: [], benchmarks: { version: 1, results: [] } }));
    if (url.startsWith("/api/ai/calls")) return new Response("[]");
    return new Response("{}", { status: 404 });
  });
  const notify = vi.fn();
  render(<AiSettings notify={notify} showGlen={false} manageTokens={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Test results" }));
  const run = await screen.findByRole("button", { name: "Run test" });
  await waitFor(() => expect(asked).toContain("GET /api/ai/evals/running"));
  await new Promise((r) => setTimeout(r, 50));
  expect(notify).not.toHaveBeenCalled();
  fireEvent.click(run);
  await waitFor(() => expect(notify).toHaveBeenCalledWith(refused.error, "trouble"));
});
