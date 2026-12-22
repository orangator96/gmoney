import http from "node:http";
import { describe, expect, it } from "vitest";
import { pinnedFetch, makeAdapter, detectOllama, pullModel, ollamaGpu } from "../src/index.ts";

describe("redirects", () => {
  it("every fetch asks for redirect: error", async () => {
    const seen: any[] = [];
    const f = async (_u: string, i?: RequestInit) => {
      seen.push(i?.redirect);
      return Response.json({ data: [], version: "1", models: [] });
    };
    await makeAdapter("openai", { baseUrl: "http://x/v1", apiKey: "k", fetch: f }).listModels();
    await detectOllama(f, ["http://o:1"]);
    await pullModel("http://o:1", "m", () => {}, async (u, i) => (seen.push(i?.redirect), new Response(null, { status: 500 }))).catch(() => {});
    await ollamaGpu("http://o:1", f);
    expect(seen.length).toBe(4);
    expect(seen.every((r) => r === "error")).toBe(true);
  });

  it("pinned fetch returns a 307 without following it", async () => {
    let hits = 0;
    const srv = http.createServer((req, res) => {
      hits++;
      res.writeHead(307, { location: "http://127.0.0.1:1/elsewhere" }).end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as any).port;
    const res = await pinnedFetch(async () => ["127.0.0.1"])(`http://local.test:${port}/x`, { method: "POST", body: "{}", headers: { "x-api-key": "k" } });
    srv.close();
    expect(res.status).toBe(307);
    expect(hits).toBe(1);
  });
});

describe("pinned fetch", () => {
  it("refuses a lookup that answers with a public address", async () => {
    await expect(pinnedFetch(async () => ["8.8.8.8"])("http://rebind.test:80/x")).rejects.toThrow(/refusing to connect/);
    await expect(pinnedFetch(async () => ["10.0.0.1", "8.8.8.8"])("http://rebind.test:80/x")).rejects.toThrow(/refusing/);
  });
});
