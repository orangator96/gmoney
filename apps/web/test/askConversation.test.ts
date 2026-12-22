import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
(globalThis as any).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

// The server's answer stream, replaced per test.
let reply: (body: any, onEvent: (type: string, data: any) => void, signal?: AbortSignal) => Promise<void>;
vi.mock("../src/api.ts", async (orig) => ({
  ...(await orig<typeof import("../src/api.ts")>()),
  postEvents: (_path: string, body: unknown, onEvent: (type: string, data: any) => void, signal?: AbortSignal) => reply(body, onEvent, signal),
  api: { transactions: async () => ({ rows: [] }) },
}));

const c = await import("../src/askConversation.ts");
const label = () => "Thinking…";
const answer = (text: string) => ({ text, citations: [], tools: [], model: "m", location: "network" });

beforeEach(() => {
  c.forgetConversation();
  c.setConversationHousehold("home");
  reply = async (_b, on) => on("answer", answer("Forty dollars."));
});

describe("the Ask Glen conversation", () => {
  it("is kept for the tab, so a reopened panel (or a reload) shows it again", async () => {
    await c.askQuestion("How much on coffee?", label);
    expect(c.getConversation().turns.map((t) => t.role)).toEqual(["user", "glen"]);
    const saved = JSON.parse(store.get("gmoney.ask")!);
    expect(saved.turns[1].content).toBe("Forty dollars.");
  });

  it("sends the earlier turns as context for a follow-up", async () => {
    await c.askQuestion("How much on coffee?", label);
    let sent: any;
    reply = async (b, on) => {
      sent = b;
      on("answer", answer("Twelve visits."));
    };
    await c.askQuestion("How many times?", label);
    expect(sent.prior).toEqual([
      { role: "user", content: "How much on coffee?" },
      { role: "assistant", content: "Forty dollars." },
    ]);
  });

  it("keeps a preview's outcome, so it isn't offered again", async () => {
    await c.askQuestion("Tidy my coffee payees", label);
    c.setPreviewOutcome(c.getConversation().turns[1], { kind: "discarded" });
    expect(c.getConversation().turns[1]).toMatchObject({ role: "glen", outcome: { kind: "discarded" } });
  });

  it("starts over on New conversation, another household and sign out", async () => {
    await c.askQuestion("Q", label);
    c.clearConversation();
    expect(c.getConversation().turns).toEqual([]);
    await c.askQuestion("Q", label);
    c.setConversationHousehold("cabin");
    expect(c.getConversation().turns).toEqual([]);
    await c.askQuestion("Q", label);
    c.forgetConversation();
    expect(c.getConversation().turns).toEqual([]);
    expect(store.has("gmoney.ask")).toBe(false);
  });

  it("says Stopped after Cancel, and drops an answer that arrives after starting over", async () => {
    reply = (_b, _on, signal) => new Promise((_res, rej) => signal!.addEventListener("abort", () => rej(new Error("aborted"))));
    const p = c.askQuestion("Slow one", label);
    expect(c.getConversation().busy).toBe("Thinking…");
    c.cancelQuestion();
    await p;
    expect(c.getConversation().turns.at(-1)).toEqual({ role: "problem", content: "Stopped." });
    expect(c.getConversation().busy).toBeNull();

    let finish!: () => void;
    reply = (_b, on) => new Promise<void>((res) => (finish = () => (on("answer", answer("Late.")), res())));
    const q = c.askQuestion("Another", label);
    c.clearConversation();
    finish();
    await q;
    expect(c.getConversation().turns).toEqual([]);
  });
});
