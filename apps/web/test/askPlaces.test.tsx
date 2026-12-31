// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskGlen } from "../src/AskGlen.tsx";
import { askQuestion, forgetConversation, setConversationHousehold } from "../src/askConversation.ts";
import { placeFor } from "../src/askPlaces.ts";

let answer = "";
vi.mock("../src/api.ts", async (orig) => ({
  ...(await orig<typeof import("../src/api.ts")>()),
  postEvents: async (_path: string, _body: unknown, on: (type: string, data: unknown) => void) => on("answer", { text: answer, citations: [], tools: [], model: "m", location: "network" }),
  api: { ai: async () => ({ features: [], providers: [] }), transactions: async () => ({ rows: [] }) },
}));

afterEach(() => {
  cleanup();
  forgetConversation();
  history.replaceState(null, "", "/");
});

describe("the screens Ask Glen's answers can link to", () => {
  it("knows screens and Settings sections by the names on screen", () => {
    expect(placeFor("Backups and data")).toEqual({ kind: "settings", section: "backups" });
    expect(placeFor("Settings → AI")).toEqual({ kind: "settings", section: "ai" });
    expect(placeFor("Settings, then Backups and data")).toEqual({ kind: "settings", section: "backups" });
    expect(placeFor("Backups and data:")).toEqual({ kind: "settings", section: "backups" });
    expect(placeFor("Store orders")).toEqual({ kind: "orders", tab: "all" });
  });

  it("makes no link of anything else", () => {
    for (const name of ["$12.50", "Download", "Settings → Nowhere", "https://example.test"]) expect(placeFor(name)).toBeUndefined();
  });

  it("links a bold screen name in an answer, and goes there", async () => {
    setConversationHousehold("home");
    answer = "Open **Backups and data**, then press **Download**.";
    await askQuestion("How do I export?", () => "");
    render(<AskGlen onClose={() => {}} openTransaction={() => {}} reviewSuggestions={() => {}} settings={() => {}} seq={0} accounts={[]} closedAccounts={[]} categories={[]} navigate={() => {}} />);
    expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Backups and data" }));
    expect(location.pathname).toBe("/settings/backups");
  });
});
