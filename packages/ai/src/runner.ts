import { randomUUID } from "node:crypto";
import { aiSetting, listAiFeatures, logAiCall, ProviderStore, type Ledger, type Row, type Secrets } from "@gmoney/core";
import { AiError, makeAdapter, type ChatMessage, type ChatResult, type FetchLike, type ModelInfo, type ToolSpec } from "./adapters/index.ts";
import { DATA_CLASSES, type DataClassId } from "./data-classes.ts";
import { cloudSuggestions } from "./ollama.ts";
import { feature as featureDef } from "./features.ts";
import { pinnedFetch } from "./pinned-fetch.ts";
import { classify, type Location, type Lookup } from "./location.ts";
import { scrubDeep } from "./scrub.ts";
import { featureModel, type FeatureModel } from "./following.ts";

/** What a feature hands the runner. Everything in it is scrubbed before it leaves. */
export interface FeatureRequest {
  system?: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  jsonSchema?: Record<string, unknown>;
  toolChoice?: "auto" | "none";
  maxTokens?: number;
  /** The data classes this request carries; must be within the feature's manifest. */
  dataClasses: DataClassId[];
  signal?: AbortSignal;
}

export interface RunnerOptions {
  /** Where providers live (users.db), and the household this runner serves: a provider is usable here when it is shared or its owner is a member. */
  providers: ProviderStore;
  householdId: string;
  fetch?: FetchLike;
  now?: () => Date;
  lookup?: Lookup;
  /** Per feature: builds the request it would send now, from the user's own data, for the preview. Features register here. */
  previews?: Record<string, (ledger: Ledger) => FeatureRequest>;
}

export interface RunResult extends ChatResult {
  callId: string;
  model: string;
  location: Location;
}

export interface TestResult {
  ok: boolean;
  message: string;
  models: string[];
  location: Location;
  callId: string;
  /** The model that answered the "reply with OK", when one did. */
  model?: string;
}

/** A test of a model: on made-up data, or on the person's own rows (category guesses only). */
export interface EvalCall {
  providerId: string;
  model: string;
  data: Ledger;
  /** The person's yes for this one run to send their rows to this provider, as it was when they were asked. Not stored. */
  allowed?: { providerId: string; epoch: number };
}

export type Readiness =
  | { state: "ready"; providerId: string; model: string }
  | { state: "off" | "no_model" | "provider_unavailable" }
  | { state: "not_allowed"; providerName: string };

/** The permission kept on a feature's row covers this provider, as it is now, and what the feature sends today. */
export const consented = (f: Record<string, any>, p: Record<string, any>, manifestVersion: number) =>
  f.consent_provider_id === p.id && f.consent_manifest_version === manifestVersion && f.consent_provider_epoch === p.consent_epoch;

/** A feature's row with the provider and model it uses now, which may be Ask Glen's. Consent stays the row's own. */
const withModel = (row: Record<string, any>, uses: FeatureModel): Record<string, any> => ({ ...row, provider_id: uses.providerId, model: uses.model });

const DAY = 86_400_000;

const synthetic = new WeakSet<object>();
/** Marks a ledger as made up: an `{eval}` call on it needs no permission. See `EvalCall` for real data. */
export function markSynthetic(ledger: Ledger): Ledger {
  synthetic.add(ledger);
  return ledger;
}

/**
 * Every model call goes through here. It refuses unless the feature is available, switched on, has a provider, the
 * provider's location (checked now, not when it was saved) and consent agree, and the provider's limits allow it;
 * scrubs the text; and logs the call, whether it worked or not. "Test connection" is the one call with no feature:
 * it sends a fixed prompt and no user data.
 */
export class AiRunner {
  private fetch?: FetchLike;
  private now: () => Date;
  private lookup?: Lookup;
  private previews: NonNullable<RunnerOptions["previews"]>;
  private providers: ProviderStore;
  private householdId: string;

  constructor(private ledger: Ledger, private secrets: Secrets, opts: RunnerOptions) {
    this.providers = opts.providers;
    this.householdId = opts.householdId;
    this.fetch = opts.fetch;
    this.now = opts.now ?? (() => new Date());
    this.lookup = opts.lookup;
    this.previews = opts.previews ?? {};
  }

  /** A provider this household may use, with its key; undefined when it doesn't exist or isn't offered here. */
  private usable(id: string | null | undefined): Row | undefined {
    const p = id ? this.providers.get(id) : undefined;
    return p && this.providers.usableIn(p, this.householdId) ? p : undefined;
  }

  /** What the household's callers (evals, the CLI) may see of a provider: usable here, never the key. */
  provider(id: string): Row | undefined {
    const p = this.usable(id);
    return p && ProviderStore.publicView(p);
  }

  /** A provider this household may use, found by id or name (for the CLI and the benchmarks). */
  findProvider(idOrName: string): Row | undefined {
    return this.providers.all().find((p) => (p.id === idOrName || p.name === idOrName) && this.usable(p.id));
  }
  /** Every provider this household may use. */
  listProviders(): Row[] {
    return this.providers.all().filter((p) => this.usable(p.id));
  }

  private adapterFor(p: any, location: Location) {
    let key: string | null = null;
    if (p.api_key_enc) {
      try {
        key = this.secrets.decrypt(p.api_key_enc);
      } catch {
        throw new AiError("The saved key can't be read (the secret key changed). Enter it again.", "bad_key");
      }
    }
    return makeAdapter(p.adapter, { baseUrl: p.base_url, apiKey: key, fetch: this.fetch ?? (location === "network" ? pinnedFetch(this.lookup) : undefined) });
  }

  private expiry(started: Date): string | null {
    const days = Number(aiSetting(this.ledger, "log_retention_days", "30"));
    if (!Number.isFinite(days) || days <= 0) return null;
    return new Date(started.getTime() + Math.min(days, 365) * DAY).toISOString();
  }

  private cost(p: any, tin: number, tout: number): number | null {
    const pr = p.prices as { input?: number; output?: number } | null;
    if (!pr || (pr.input == null && pr.output == null)) return null;
    return ((pr.input ?? 0) * tin + (pr.output ?? 0) * tout) / 1_000_000;
  }

  /**
   * `opts.eval` runs a test of a feature: it needs no switch and works on any saved provider and model (the point is to
   * find out before switching on). Made-up data needs no cloud consent; the person's own rows (category guesses only) need
   * the stored permission or `allowed` for this run. Limits still apply and the call is logged as feature "eval:<id>".
   */
  async call(featureId: string, req: FeatureRequest, opts: { eval?: EvalCall } = {}): Promise<RunResult> {
    const def = featureDef(featureId);
    if (!def) throw new AiError("Unknown feature.", "refused");
    const started = this.now();
    const id = randomUUID();
    // Only category guesses has a test on the person's own rows.
    const real = !!opts.eval && !synthetic.has(opts.eval.data);
    if (real && featureId !== "categorize") throw new AiError("Built-in tests only run on the made-up household.", "refused");
    const logFeature = opts.eval ? `eval:${featureId}` : featureId;
    const refuse = (message: string, row: { provider_id?: string | null; model?: string | null; location?: string | null } = {}, code: "refused" | "provider_unavailable" = "refused"): never => {
      logAiCall(this.ledger, {
        id, feature: logFeature, provider_id: row.provider_id ?? null, model: row.model ?? null, location: row.location ?? null,
        started_at: started.toISOString(), duration_ms: 0, tokens_in: null, tokens_out: null, cost_estimate: null,
        status: "refused", error: message, data_classes: [],
      });
      throw new AiError(message, code);
    };

    // A test may run before a feature can be switched on: it finds out how a model does.
    if (!def.available && !opts.eval) refuse(`${def.name} isn't available yet.`);
    const extra = req.dataClasses.filter((c) => !def.dataClasses.includes(c) || !(c in DATA_CLASSES));
    if (extra.length) refuse(`This request carries data the feature hasn't declared (${extra.join(", ")}).`);
    const row = opts.eval ? undefined : listAiFeatures(this.ledger).find((r) => r.feature === featureId);
    const f = opts.eval
      ? ({ enabled: 1, provider_id: opts.eval.providerId, model: opts.eval.model } as Record<string, any>)
      : row && withModel(row, featureModel(this.ledger, featureId));
    if (!f?.enabled) refuse(`${def.name} is switched off.`);
    if (!f!.provider_id) refuse("No provider is chosen for this feature.");
    const p = this.usable(f!.provider_id);
    if (!p) refuse("The model this feature used isn't shared with this household any more. Choose another in Settings, then AI.", { provider_id: f!.provider_id }, "provider_unavailable");
    if (!f!.model) refuse("No model is chosen for this feature.", { provider_id: p!.id });

    const location = await classify(p!.base_url, this.lookup);
    // Where it really points is decided now. A change counts as a new address: earlier cloud consent stops counting.
    if (location !== p!.location) {
      this.providers.refreshLocation(p!.id, location);
      p!.consent_epoch = (this.providers.get(p!.id)?.consent_epoch as number) ?? p!.consent_epoch;
    }
    const where = { provider_id: p!.id as string, model: f!.model as string, location };
    // Real data needs the feature's permission, or a yes for this run; made-up data needs neither.
    if (location === "cloud" && (!opts.eval || real)) {
      const kept = real ? listAiFeatures(this.ledger).find((r) => r.feature === featureId) : f;
      const once = opts.eval?.allowed;
      if (!(kept && consented(kept, p!, def.manifestVersion)) && !(once && once.providerId === p!.id && once.epoch === p!.consent_epoch)) {
        refuse("This sends data to a cloud service and you haven't allowed that for this feature.", where);
      }
    }
    const limits = (p!.limits ?? {}) as { callsPerDay?: number; tokensPerMonth?: number };
    const use = this.providers.usage(p!.id, started);
    if (limits.callsPerDay && use.callsToday >= limits.callsPerDay) refuse("Today's call limit for this provider is used up.", where);
    if (limits.tokensPerMonth && use.tokensMonth >= limits.tokensPerMonth) refuse("This month's token limit for this provider is used up.", where);

    const clean = {
      system: req.system == null ? undefined : scrubDeep(req.system),
      messages: scrubDeep(req.messages),
      tools: req.tools,
      jsonSchema: req.jsonSchema,
      toolChoice: req.toolChoice,
      maxTokens: req.maxTokens ?? 1024,
      signal: req.signal,
      model: f!.model as string,
    };
    const adapter = this.adapterFor(p, location);
    const body = JSON.stringify(adapter.buildBody(clean));
    const t0 = Date.now();
    const keep = this.expiry(started);
    try {
      const r = await adapter.chat(clean);
      logAiCall(this.ledger, {
        id, feature: logFeature, ...where, started_at: started.toISOString(), duration_ms: Date.now() - t0,
        tokens_in: r.usage.input, tokens_out: r.usage.output, cost_estimate: this.cost(p, r.usage.input, r.usage.output),
        status: "ok", data_classes: req.dataClasses, request_body: keep ? body : null,
        response_body: keep ? JSON.stringify({ text: r.text, toolCalls: r.toolCalls, ...(r.stopReason === "length" ? { cutOff: true } : {}) }) : null, body_expires_at: keep,
      });
      this.providers.recordUsage(p!.id, this.householdId, started, 1, r.usage.input, r.usage.output);
      return { ...r, callId: id, model: where.model, location };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError(e instanceof Error ? e.message : "The call failed.");
      logAiCall(this.ledger, {
        id, feature: logFeature, ...where, started_at: started.toISOString(), duration_ms: Date.now() - t0, tokens_in: null,
        tokens_out: null, cost_estimate: null, status: err.code === "timeout" ? "timeout" : "error", error: err.message,
        data_classes: req.dataClasses, request_body: keep ? body : null, body_expires_at: keep,
      });
      this.providers.recordUsage(p!.id, this.householdId, started, 1, 0, 0);
      throw err;
    }
  }

  /**
   * Whether a call for this feature would go out now, without making one (limits aside): for the screen, and so a job
   * that runs by itself doesn't log a refusal at every sync.
   */
  async ready(featureId: string): Promise<Readiness> {
    const def = featureDef(featureId);
    const f = listAiFeatures(this.ledger).find((r) => r.feature === featureId);
    if (!def?.available || !f?.enabled) return { state: "off" };
    const { providerId, model } = featureModel(this.ledger, featureId);
    if (!providerId || !model) return { state: "no_model" };
    const p = this.usable(providerId);
    if (!p) return { state: "provider_unavailable" };
    const location = await classify(p.base_url, this.lookup);
    if (location !== p.location) {
      this.providers.refreshLocation(p.id, location);
      p.consent_epoch = (this.providers.get(p.id)?.consent_epoch as number) ?? p.consent_epoch;
    }
    if (location === "cloud" && !consented(f, p, def.manifestVersion)) return { state: "not_allowed", providerName: p.name as string };
    return { state: "ready", providerId, model };
  }

  /** The models a provider lists (carries no user data). */
  async listModels(providerId: string): Promise<string[]> {
    const p = this.usable(providerId);
    if (!p) throw new AiError("Provider not found.", "refused");
    return this.adapterFor(p, await classify(p.base_url, this.lookup)).listModels();
  }

  /** The models a provider lists, with prices where it reports them (carries no user data). */
  async listModelInfo(providerId: string, signal?: AbortSignal): Promise<ModelInfo[]> {
    const p = this.usable(providerId);
    if (!p) throw new AiError("Provider not found.", "refused");
    return this.adapterFor(p, await classify(p.base_url, this.lookup)).listModelInfo(signal);
  }

  /** A fixed "reply with OK" request with no user data; logged as feature `test`. Needs no consent, since nothing of yours is in it. */
  async testConnection(providerId: string, model?: string): Promise<TestResult> {
    const p = this.usable(providerId);
    if (!p) throw new AiError("Provider not found.", "refused");
    const started = this.now();
    const id = randomUUID();
    const location = await classify(p.base_url, this.lookup);
    const adapter = this.adapterFor(p, location);
    const t0 = Date.now();
    const keep = this.expiry(started);
    let models: string[] = [];
    let listError: AiError | null = null;
    try {
      models = await adapter.listModels();
    } catch (e) {
      listError = e instanceof AiError ? e : new AiError("Couldn't list models.");
    }
    // Asking for the model list at the address is the address check: a 404 there means the address is wrong, not the key.
    if (listError?.code === "unknown_model") listError = new AiError(`Nothing answered at ${p.base_url.replace(/\/+$/, "")}/models, so the address looks wrong. Check it (OpenAI-compatible addresses usually end in /v1).`, "unreachable");
    if (listError && (listError.code === "unreachable" || listError.code === "bad_key" || listError.code === "timeout")) {
      logAiCall(this.ledger, { id, feature: "test", provider_id: p.id, model: null, location, started_at: started.toISOString(), duration_ms: Date.now() - t0, tokens_in: null, tokens_out: null, cost_estimate: null, status: "error", error: listError.message, data_classes: [] });
      return { ok: false, message: listError.message, models: [], location, callId: id };
    }
    // Which model answers the "reply with OK": one the person chose (here or for a feature), else a suggested one the
    // provider has, else on your network the first it lists. Never an arbitrary first model of a cloud list, which may
    // be an expensive one nobody picked.
    const listed = models.length ? models : ((p.models as string[] | null) ?? []);
    const has = (m: string) => !listed.length || listed.includes(m);
    const featureModel = listAiFeatures(this.ledger).find((f) => f.provider_id === p.id && f.model)?.model as string | undefined;
    const suggested = cloudSuggestions(p.base_url).find((x) => has(x.model))?.model;
    const use = model || featureModel || suggested || (location === "network" || listed.length === 1 ? listed[0] : undefined);
    if (!use) {
      logAiCall(this.ledger, { id, feature: "test", provider_id: p.id, model: null, location, started_at: started.toISOString(), duration_ms: Date.now() - t0, tokens_in: null, tokens_out: null, cost_estimate: null, status: "ok", data_classes: [] });
      const message = listed.length
        ? `Reached the address and found ${listed.length} models. Choose one for a feature below, then test again to check the key with it.`
        : "Reached the address, but it didn't list any models. Type a model name for a feature below, then test again.";
      return { ok: true, message, models, location, callId: id };
    }
    const req = { model: use, system: "You are checking a connection.", messages: [{ role: "user" as const, content: "Reply with OK." }], maxTokens: 16 };
    const body = JSON.stringify(adapter.buildBody(req));
    try {
      const r = await adapter.chat(req);
      logAiCall(this.ledger, {
        id, feature: "test", provider_id: p.id, model: use, location, started_at: started.toISOString(), duration_ms: Date.now() - t0,
        tokens_in: r.usage.input, tokens_out: r.usage.output, cost_estimate: this.cost(p, r.usage.input, r.usage.output), status: "ok",
        data_classes: [], request_body: keep ? body : null, response_body: keep ? JSON.stringify({ text: r.text }) : null, body_expires_at: keep,
      });
      this.providers.recordUsage(p.id, this.householdId, started, 1, r.usage.input, r.usage.output);
      return { ok: true, message: `Connected: the address and the key both work. ${use} answered.`, models, location, callId: id, model: use };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError("The test failed.");
      logAiCall(this.ledger, { id, feature: "test", provider_id: p.id, model: use, location, started_at: started.toISOString(), duration_ms: Date.now() - t0, tokens_in: null, tokens_out: null, cost_estimate: null, status: err.code === "timeout" ? "timeout" : "error", error: err.message, data_classes: [], request_body: keep ? body : null, body_expires_at: keep });
      this.providers.recordUsage(p.id, this.householdId, started, 1, 0, 0);
      return { ok: false, message: err.message, models, location, callId: id, model: use };
    }
  }

  /**
   * How fast a model answers, measured on a fixed prompt with none of your data, logged like a connection test. Run
   * right after a connection test, so the model is already loaded and its loading time isn't counted.
   */
  async speedCheck(providerId: string, model: string): Promise<{ ok: boolean; tokensPerSecond: number | null; seconds: number; message: string }> {
    const p = this.usable(providerId);
    if (!p) throw new AiError("Provider not found.", "refused");
    const started = this.now();
    const id = randomUUID();
    const location = await classify(p.base_url, this.lookup);
    const adapter = this.adapterFor(p, location);
    const keep = this.expiry(started);
    const req = { model, system: "You are checking speed.", messages: [{ role: "user" as const, content: "Write the numbers from one to forty in words, separated by commas." }], maxTokens: 120 };
    const body = JSON.stringify(adapter.buildBody(req));
    const t0 = performance.now();
    try {
      const r = await adapter.chat(req);
      const ms = Math.max(1, Math.round(performance.now() - t0));
      logAiCall(this.ledger, {
        id, feature: "test", provider_id: p.id, model, location, started_at: started.toISOString(), duration_ms: ms,
        tokens_in: r.usage.input, tokens_out: r.usage.output, cost_estimate: this.cost(p, r.usage.input, r.usage.output), status: "ok",
        data_classes: [], request_body: keep ? body : null, response_body: keep ? JSON.stringify({ text: r.text }) : null, body_expires_at: keep,
      });
      this.providers.recordUsage(p.id, this.householdId, started, 1, r.usage.input, r.usage.output);
      // Providers that don't count tokens: estimate from the text (about four characters a token).
      const out = r.usage.output || Math.round(r.text.length / 4);
      const tps = out > 0 ? out / (ms / 1000) : null;
      return { ok: tps != null, tokensPerSecond: tps, seconds: ms / 1000, message: tps == null ? "The model answered without any text, so its speed couldn't be measured." : "" };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError("The speed check failed.");
      logAiCall(this.ledger, { id, feature: "test", provider_id: p.id, model, location, started_at: started.toISOString(), duration_ms: Math.round(performance.now() - t0), tokens_in: null, tokens_out: null, cost_estimate: null, status: err.code === "timeout" ? "timeout" : "error", error: err.message, data_classes: [], request_body: keep ? body : null, body_expires_at: keep });
      this.providers.recordUsage(p.id, this.householdId, started, 1, 0, 0);
      const message = err.code === "timeout" ? "It didn't finish a short answer in two minutes: too slow to be useful here. A cloud model, or Ollama on a faster computer, works better." : err.message;
      return { ok: false, tokensPerSecond: null, seconds: (performance.now() - t0) / 1000, message };
    }
  }

  /** The request a feature would send now, built from the user's own data and not sent. Null while the feature doesn't build one. */
  preview(featureId: string): { feature: string; manifestVersion: number; dataClasses: DataClassId[]; request: unknown | null; note: string | null } {
    const def = featureDef(featureId);
    if (!def) throw new AiError("Unknown feature.", "refused");
    const build = this.previews[featureId];
    if (!def.available || !build) {
      return { feature: featureId, manifestVersion: def.manifestVersion, dataClasses: def.dataClasses, request: null, note: "Nothing is sent yet: this feature isn't built." };
    }
    const r = build(this.ledger);
    return {
      feature: featureId, manifestVersion: def.manifestVersion, dataClasses: r.dataClasses, note: null,
      request: { system: r.system == null ? undefined : scrubDeep(r.system), messages: scrubDeep(r.messages), tools: r.tools?.map((t) => t.name) },
    };
  }
}
