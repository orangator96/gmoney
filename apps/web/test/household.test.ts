// @vitest-environment happy-dom
/** Every tab shares the household cookie, so each page names the household it shows and starts over when that's stale. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let api: typeof import("../src/api.ts");
let current = "home";
let refuse = false;
let sent: { url: string; household: string | undefined }[] = [];
let reload: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  vi.resetModules();
  api = await import("../src/api.ts");
  current = "home";
  refuse = false;
  sent = [];
  reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    sent.push({ url, household: (init?.headers as Record<string, string> | undefined)?.["x-gmoney-household"] });
    if (url === "/api/households") return new Response(JSON.stringify({ current, households: [] }));
    if (refuse) return new Response(JSON.stringify({ error: "Reload to continue.", code: "household_switched" }), { status: 409 });
    return new Response("{}");
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const everyRequest = () => [
  api.api.state(),
  api.api.uploadFile(new File(["x"], "a.csv")),
  api.fetchBackup("b1"),
  api.saveDownload("/export/csv"),
  api.postEvents("/ai/ask", {}, () => {}),
  api.getEvents("/ai/evals/running", () => {}),
];

describe("the household a page was loaded for", () => {
  it("goes with every request once it is known, and keeps the first one", async () => {
    await api.api.state();
    expect(sent[0]!.household).toBeUndefined();
    await api.api.households();
    current = "cabin";
    await api.api.households();
    sent = [];
    await Promise.allSettled(everyRequest());
    expect(sent.map((s) => s.household)).toEqual(["home", "home", "home", "home", "home", "home"]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("starts the page over once when requests are refused because it was switched", async () => {
    await api.api.households();
    refuse = true;
    const results = await Promise.allSettled(everyRequest());
    expect(results.map((r) => r.status)).toEqual(Array(6).fill("rejected"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("starts the page over when the person was removed from their last household", async () => {
    await api.api.households();
    api.seenHousehold("home");
    expect(reload).not.toHaveBeenCalled();
    api.seenHousehold(null);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
