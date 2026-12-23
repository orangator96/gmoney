import { describe, expect, it } from "vitest";
import { memoryAvailable, ollamaGpu, ollamaModels, hasModel, recommend, recommendClass, speedVerdict, scrubText, detectOllama, pullModel } from "../src/index.ts";

const GB = 1024 ** 3;

describe("hardware", () => {
  it("uses the container's memory limit when there is one", () => {
    expect(memoryAvailable(() => String(4 * GB), 64 * GB)).toBe(4 * GB);
    expect(memoryAvailable(() => "max\n", 64 * GB)).toBe(64 * GB);
    expect(memoryAvailable(() => { throw new Error("none"); }, 8 * GB)).toBe(8 * GB);
    expect(memoryAvailable(() => String(128 * GB), 64 * GB)).toBe(64 * GB);
  });

  it("recommends a class from memory and speed", () => {
    const c = (gb: number, gpu: boolean | null = null, cores = 8) => recommendClass({ memoryBytes: gb * GB, cores, gpu });
    expect(c(4)).toBe("cloud");
    expect(c(8)).toBe("small");
    // On the processor alone a bigger model fits but crawls: small at most.
    expect(c(16)).toBe("small");
    expect(c(32, false)).toBe("small");
    expect(c(8, true)).toBe("medium");
    expect(c(64, true)).toBe("large");
  });

  it("says plainly when a computer is too slow for a local model", () => {
    // 4 cores, 8 GB, no graphics card found: fits a 3B model, far too slow to use.
    const r = recommend({ memoryBytes: 8 * GB, cores: 4, gpu: null });
    expect(r.class).toBe("cloud");
    expect(r.tooSlow).toBe(true);
    expect(r.advice).toMatch(/too slow/);
    expect(r.advice).toMatch(/graphics card Ollama can use/);
    expect(recommend({ memoryBytes: 8 * GB, cores: 4, gpu: false }).advice).not.toMatch(/graphics card Ollama can use/);
    // A graphics card changes the answer.
    expect(recommend({ memoryBytes: 8 * GB, cores: 4, gpu: true })).toMatchObject({ class: "medium", tooSlow: false });
    // Not enough memory is a different reason.
    expect(recommend({ memoryBytes: 4 * GB, cores: 4, gpu: null })).toMatchObject({ class: "cloud", tooSlow: false });
  });

  it("turns a measured speed into plain words", () => {
    expect(speedVerdict(40).level).toBe("fast");
    expect(speedVerdict(10).level).toBe("slow");
    expect(speedVerdict(3)).toMatchObject({ level: "too_slow" });
    expect(speedVerdict(3).message).toMatch(/^About 2\.3 words a second: too slow/);
  });

  it("reads the GPU from Ollama's loaded models", async () => {
    const f = (models: unknown[]) => async () => Response.json({ models });
    expect(await ollamaGpu("http://o:11434/v1", f([{ size_vram: 100 }]))).toBe(true);
    expect(await ollamaGpu("http://o:11434", f([{ size_vram: 0 }]))).toBe(false);
    expect(await ollamaGpu("http://o:11434", f([]))).toBeNull();
    expect(await ollamaGpu("http://o:11434", async () => { throw new Error("down"); })).toBeNull();
  });
});

describe("ollama", () => {
  it("lists the models Ollama has and matches the implied latest tag", async () => {
    const f = async (u: string) => (u === "http://o:11434/api/tags" ? Response.json({ models: [{ name: "granite4.2:3b" }, { name: "llama3:latest" }] }) : new Response("", { status: 404 }));
    const got = await ollamaModels("http://o:11434/v1", f as any);
    expect(got).toEqual(["granite4.2:3b", "llama3:latest"]);
    expect(hasModel(got!, "granite4.2:3b")).toBe(true);
    expect(hasModel(got!, "llama3")).toBe(true);
    expect(hasModel(got!, "qwen3.5:9b")).toBe(false);
    expect(await ollamaModels("http://o:11434", (async () => { throw new Error("down"); }) as any)).toBeNull();
  });

  it("detects the first Ollama that answers", async () => {
    const f = async (u: string) => (u.startsWith("http://localhost") ? Response.json({ version: "0.9.0" }) : Promise.reject(new Error("no")));
    expect(await detectOllama(f as any, ["http://ollama:11434", "http://localhost:11434"])).toEqual({ baseUrl: "http://localhost:11434", version: "0.9.0" });
    expect(await detectOllama((async () => { throw new Error("x"); }) as any, ["http://a"])).toBeNull();
  });

  it("asks every address at once, and the order still says which wins", async () => {
    const asked: string[] = [];
    let first!: (r: Response) => void;
    const f = (url: string) => {
      asked.push(url);
      return url.startsWith("http://a") ? new Promise<Response>((r) => (first = r)) : Promise.resolve(Response.json({ version: "2" }));
    };
    const found = detectOllama(f as any, ["http://a", "http://b"]);
    expect(asked).toHaveLength(2);
    first(Response.json({ version: "1" }));
    expect(await found).toEqual({ baseUrl: "http://a", version: "1" });
  });

  it("streams pull progress", async () => {
    const lines = [{ status: "pulling", total: 10, completed: 5 }, { status: "success" }].map((l) => JSON.stringify(l) + "\n").join("");
    const seen: any[] = [];
    await pullModel("http://o:11434/v1", "m", (p) => seen.push(p), (async () => new Response(lines)) as any);
    expect(seen).toEqual([{ status: "pulling", total: 10, completed: 5 }, { status: "success", total: undefined, completed: undefined }]);
  });
});

describe("scrubText uuids", () => {
  const id = "3f2b8c1e-9a4d-4e7b-8c1d-0123456789ab";
  it("keeps a UUID, still masks cards and digit runs beside one", () => {
    expect(scrubText(`id ${id}`)).toBe(`id ${id}`);
    expect(scrubText("card 4111 1111 1111 1111")).toBe("card #");
    expect(scrubText(`${id} 1234567`)).toBe(`${id} #`);
    expect(scrubText(`1234567 ${id}`)).toBe(`# ${id}`);
  });
  it("masks an all-digit 8-4-4-4-12 string", () => {
    expect(scrubText("12345678-1234-1234-1234-123456789012")).toBe("#");
  });
});

describe("scrubText", () => {
  it("masks long digit runs, with spaces and dashes inside, and leaves short numbers", () => {
    expect(scrubText("SQ *BLUE BOTTLE 0412 CARD 4111 1111 1111 1111")).toBe("SQ *BLUE BOTTLE 0412 CARD #");
    expect(scrubText("on 2026-12-03 paid 12-03-2026")).toBe("on 2026-12-03 paid 12-03-2026");
    expect(scrubText("acct 123-456-7890 and 12345")).toBe("acct # and 12345");
  });
});
