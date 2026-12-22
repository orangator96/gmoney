import { type Adapter, type AdapterOptions, type ChatRequest, type ChatResult, type ModelInfo, AiError, send } from "./types.ts";

/** Anthropic Messages. The base address is the host (https://api.anthropic.com); paths start with /v1. */
export function anthropicAdapter(opts: AdapterOptions): Adapter {
  const base = opts.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  const headers = (): Record<string, string> => ({
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    ...(opts.apiKey ? { "x-api-key": opts.apiKey } : {}),
  });

  const buildBody = (req: ChatRequest) => ({
    model: req.model,
    max_tokens: req.maxTokens,
    ...(req.system ? { system: req.system } : {}),
    messages: req.messages.map((m) =>
      m.role === "tool"
        ? { role: "user", content: [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content }] }
        : m.role === "assistant" && m.toolCalls?.length
          ? { role: "assistant", content: [...(m.content ? [{ type: "text", text: m.content }] : []), ...m.toolCalls.map((t) => ({ type: "tool_use", id: t.id, name: t.name, input: t.arguments }))] }
          : { role: m.role, content: m.content },
    ),
    ...(req.tools?.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
    ...(req.tools?.length && req.toolChoice ? { tool_choice: { type: req.toolChoice } } : {}),
    ...(req.jsonSchema ? { output_config: { format: { type: "json_schema", schema: req.jsonSchema } } } : {}),
  });

  return {
    buildBody,
    async chat(req): Promise<ChatResult> {
      const j = await send(opts, `${base}/v1/messages`, { method: "POST", headers: headers(), body: JSON.stringify(buildBody(req)) }, req.signal);
      if (!Array.isArray(j?.content)) throw new AiError("The provider's answer had no reply in it.", "bad_response");
      return {
        text: j.content.filter((b: any) => b.type === "text").map((b: any) => String(b.text ?? "")).join(""),
        toolCalls: j.content.filter((b: any) => b.type === "tool_use").map((b: any) => ({ id: String(b.id), name: String(b.name), arguments: (b.input ?? {}) as Record<string, unknown> })),
        usage: { input: Number(j.usage?.input_tokens ?? 0), output: Number(j.usage?.output_tokens ?? 0) },
        stopReason: j.stop_reason === "max_tokens" ? "length" : "other",
      };
    },
    async listModels(signal) {
      return (await listModelInfo(signal)).map((m) => m.id);
    },
    listModelInfo,
  };

  async function listModelInfo(signal?: AbortSignal): Promise<ModelInfo[]> {
    const j = await send(opts, `${base}/v1/models?limit=100`, { method: "GET", headers: headers() }, signal);
    return ((j?.data ?? []) as any[]).map((m) => ({ id: String(m.id ?? "") })).filter((m) => m.id);
  }
}
