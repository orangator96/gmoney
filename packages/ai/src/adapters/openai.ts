import { type Adapter, type AdapterOptions, type ChatRequest, type ChatResult, type ModelInfo, AiError, parseArgs, perMillion, send } from "./types.ts";

/**
 * OpenAI-compatible chat completions: Ollama, LM Studio, llama.cpp, vLLM, OpenAI, OpenRouter, Groq, Mistral, Google's
 * compatibility endpoint. The base address ends in `/v1` (or wherever the service puts `chat/completions`).
 */
export function openaiAdapter(opts: AdapterOptions): Adapter {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const headers = (): Record<string, string> => ({ "content-type": "application/json", ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) });

  const buildBody = (req: ChatRequest) => ({
    model: req.model,
    max_tokens: req.maxTokens,
    messages: [
      ...(req.system ? [{ role: "system", content: req.system }] : []),
      ...req.messages.map((m) =>
        m.role === "tool"
          ? { role: "tool", tool_call_id: m.toolCallId, content: m.content }
          : m.role === "assistant" && m.toolCalls?.length
            ? { role: "assistant", content: m.content || null, tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: JSON.stringify(t.arguments) } })) }
            : { role: m.role, content: m.content },
      ),
    ],
    ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    ...(req.tools?.length && req.toolChoice ? { tool_choice: req.toolChoice } : {}),
    ...(req.jsonSchema ? { response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: req.jsonSchema } } } : {}),
  });

  return {
    buildBody,
    async chat(req): Promise<ChatResult> {
      const j = await send(opts, `${base}/chat/completions`, { method: "POST", headers: headers(), body: JSON.stringify(buildBody(req)) }, req.signal);
      const choice = j?.choices?.[0];
      const msg = choice?.message;
      if (!msg) throw new AiError("The provider's answer had no reply in it.", "bad_response");
      return {
        text: typeof msg.content === "string" ? msg.content : "",
        toolCalls: (msg.tool_calls ?? []).map((t: any, i: number) => ({ id: String(t.id ?? i), name: String(t.function?.name ?? ""), arguments: parseArgs(t.function?.arguments) })),
        usage: { input: Number(j.usage?.prompt_tokens ?? 0), output: Number(j.usage?.completion_tokens ?? 0) },
        stopReason: choice.finish_reason === "length" ? "length" : "other",
      };
    },
    async listModels(signal) {
      return (await listModelInfo(signal)).map((m) => m.id);
    },
    listModelInfo,
  };

  async function listModelInfo(signal?: AbortSignal): Promise<ModelInfo[]> {
    const j = await send(opts, `${base}/models`, { method: "GET", headers: headers() }, signal);
    const list: any[] = j?.data ?? j?.models ?? [];
    const out: ModelInfo[] = [];
    for (const m of list) {
      const id = String(m?.id ?? m?.name ?? "");
      if (!id) continue;
      // OpenRouter lists `pricing: { prompt, completion }` in dollars per token.
      const inPerM = perMillion(m?.pricing?.prompt);
      const outPerM = perMillion(m?.pricing?.completion);
      out.push({ id, ...(inPerM != null ? { inPerM } : {}), ...(outPerM != null ? { outPerM } : {}) });
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}
