export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { role: "user" | "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export interface ChatRequest {
  model: string;
  system?: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  jsonSchema?: Record<string, unknown>;
  /** "none": the tools stay declared (a conversation that used them needs them) but the model must answer in text. */
  toolChoice?: "auto" | "none";
  maxTokens: number;
  signal?: AbortSignal;
}

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  usage: { input: number; output: number };
  /** "length": the reply ran into maxTokens and was cut off (thinking models spend part of it before any text). */
  stopReason?: "length" | "other";
}

/** One model a provider lists, with its price when the provider says it (OpenRouter does; OpenAI, Anthropic and Ollama don't). */
export interface ModelInfo {
  id: string;
  /** US dollars per million input tokens; absent when the provider doesn't say */
  inPerM?: number;
  /** US dollars per million output tokens */
  outPerM?: number;
}

/** A per-token price as a provider writes it ("0.000003") turned into dollars per million tokens; anything else (missing, negative: OpenRouter's "-1" for a router whose price varies) is unknown. */
export function perMillion(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e4) / 1e4 : undefined;
}

export interface Adapter {
  chat(req: ChatRequest): Promise<ChatResult>;
  listModels(signal?: AbortSignal): Promise<string[]>;
  /** listModels with prices where the provider reports them. */
  listModelInfo(signal?: AbortSignal): Promise<ModelInfo[]>;
  /** The request body chat() would send, for the call log and the preview. Never contains the key. */
  buildBody(req: ChatRequest): unknown;
}

export type AiErrorCode = "unreachable" | "bad_key" | "unknown_model" | "timeout" | "rate_limited" | "bad_response" | "refused" | "provider_unavailable" | "failed";

/** A failure with a message a person can act on. */
export class AiError extends Error {
  /** rate_limited: how long the provider asked us to wait (its Retry-After), when it said */
  retryAfterMs?: number;
  constructor(message: string, public code: AiErrorCode = "failed") {
    super(message);
  }
}

/** A Retry-After header (seconds, or an HTTP date) in milliseconds; undefined when absent or unreadable. */
export function retryAfterMs(v: string | null | undefined, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const s = Number(v.trim());
  if (Number.isFinite(s)) return s >= 0 ? Math.round(s * 1000) : undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, t - now);
}

export interface AdapterOptions {
  baseUrl: string;
  apiKey?: string | null;
  fetch?: FetchLike;
  /** milliseconds before giving up (default 120 s; local models are slow) */
  timeoutMs?: number;
}

/**
 * Why a connection failed, in plain words, from the network error's code (fetch wraps it in `cause`). Says which of
 * the usual suspects it is: the name didn't resolve (DNS), nothing answered (blocked outbound access or a stopped
 * service), or the secure connection wasn't trusted (a proxy that inspects traffic, or missing CA certificates).
 */
export function unreachableMessage(host: string, e: unknown): string {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string; cause?: { code?: string } } };
  const code = String(err?.cause?.code ?? err?.cause?.cause?.code ?? err?.code ?? "");
  const said = code ? ` (${code})` : "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME")
    return `Couldn't look up ${host}${said}: the name didn't resolve from gmoney's container. Check the address, and that the container's DNS works (for example, that it can reach other sites).`;
  if (code === "ECONNREFUSED") return `${host} refused the connection${said}. Check the address and port, and that the service is running.`;
  if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" || code === "ENETUNREACH" || code === "EHOSTUNREACH")
    return `Couldn't connect to ${host}${said}: nothing answered. gmoney's container may not be allowed out to the internet (a firewall, or a container network without outbound access), or ${host} is down.`;
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return `The connection to ${host} was cut off${said}. A proxy or firewall may be blocking it; try again, and check the network.`;
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS/.test(code))
    return `Couldn't make a secure connection to ${host}${said}: its certificate wasn't trusted. A proxy that inspects traffic does this; give Node its certificate with NODE_EXTRA_CA_CERTS.`;
  if (/resolves outside your network/.test(err?.message ?? "")) return String(err.message);
  const why = String(err?.cause?.message ?? "");
  // gmoney never follows a redirect (a model's address must be the real one), so a moved address shows up here.
  if (/redirect/i.test(why)) return `${host} answered with a redirect to another address, which gmoney doesn't follow. Check the address (for OpenRouter it's https://openrouter.ai/api/v1).`;
  return `Couldn't reach ${host}${said || (why ? ` (${why.slice(0, 120)})` : "")}. Check the address and that it is running.`;
}

/** Shared request plumbing: timeouts and plain error messages. */
export async function send(opts: AdapterOptions, url: string, init: RequestInit, signal?: AbortSignal): Promise<any> {
  const doFetch: FetchLike = opts.fetch ?? ((u, i) => fetch(u, i));
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 120_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await doFetch(url, { ...init, redirect: "error", signal: sig });
  } catch (e) {
    if (timeout.aborted) throw new AiError("The model took too long to answer.", "timeout");
    if (signal?.aborted) throw new AiError("Cancelled.", "failed");
    // A header can only carry plain characters: a key pasted with a hidden one (a zero-width space, a curly dash) fails
    // before anything is sent, which used to read as "couldn't reach".
    if (/ByteString|invalid header value/i.test((e as Error)?.message ?? "")) throw new AiError("The saved key has a character a key can't contain, often picked up when copying it. Paste the key again.", "bad_key");
    throw new AiError(unreachableMessage(new URL(url).host, e), "unreachable");
  }
  if (!res.ok) {
    let detail = "";
    try {
      const j: any = await res.json();
      detail = String(j?.error?.message ?? j?.error ?? j?.message ?? "").slice(0, 200);
    } catch {
      /* no body */
    }
    if (res.status === 401 || res.status === 403) throw new AiError("The provider didn't accept the key. Check it and try again.", "bad_key");
    if (res.status === 404) throw new AiError(`The provider doesn't know that model or address${detail ? ` (${detail})` : ""}.`, "unknown_model");
    if (res.status === 429) {
      const err = new AiError("The provider is rate limiting requests. Try again in a moment.", "rate_limited");
      err.retryAfterMs = retryAfterMs(res.headers?.get?.("retry-after"));
      throw err;
    }
    throw new AiError(`The provider returned an error (${res.status})${detail ? `: ${detail}` : ""}.`, "failed");
  }
  try {
    return await res.json();
  } catch {
    throw new AiError("The provider's answer wasn't readable.", "bad_response");
  }
}

export function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  try {
    const v = JSON.parse(String(raw ?? "{}"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
