import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import { BUILD, CommandError, ProviderStore, getAiCall, listEvalResults, listEvalRuns, isActionUndone, listAiCalls, listAiFeatures, listAiSettings, FOLLOWS_ASK, pruneAiCalls, categoryPaths, guessTestRows, itemsForModel, reportDay, proposer, roleAtLeast, type Command, type Ledger, type Role, type Secrets } from "@gmoney/core";
import { localDay } from "@gmoney/simplefin";
import { AiError, AiRunner, ask, askPreview, consented, featureModel, guessQuestions, guessRequest, itemRequest, readGuesses, GUESS_BATCH, cloudSuggestions, FEATURES, NEVER_SENT, classify, dataClassLabels, detectOllama, hardwareInfo, hasModel, ollamaGpu, ollamaModels, pullModel, recommend, speedVerdict, suggestedModel, type FetchLike, type Lookup } from "@gmoney/ai";
import { MIN_HISTORY_PAYEES, SHIPPED_BENCHMARKS, guessCases, rateModel, runSuite, withoutModel, type GuessSource } from "@gmoney/eval/ai";
import { createGuessJob, type GuessJobOptions } from "./guess-job.ts";

const ACTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Commands that only the /ai routes may run: the server encrypts the key and decides the location, never the browser. */
// The two provider commands are gone (providers live in users.db) but stay refused here, so an old client gets a clear no.
export const AI_ONLY_COMMANDS = new Set(["saveAiProvider", "deleteAiProvider", "setAiFeature", "setAiSetting"]);

const num = (v: unknown) => (v == null || v === "" ? undefined : Number(v));

function cleanPrices(v: any) {
  if (!v || typeof v !== "object") return null;
  const input = num(v.input);
  const output = num(v.output);
  if ((input != null && !(input >= 0)) || (output != null && !(output >= 0))) throw new CommandError("Prices must be numbers (dollars per million tokens)");
  return input == null && output == null ? null : { input, output };
}

function cleanLimits(v: any) {
  if (!v || typeof v !== "object") return null;
  const callsPerDay = num(v.callsPerDay);
  const tokensPerMonth = num(v.tokensPerMonth);
  if ((callsPerDay != null && !(callsPerDay >= 0)) || (tokensPerMonth != null && !(tokensPerMonth >= 0))) throw new CommandError("Limits must be numbers");
  return callsPerDay == null && tokensPerMonth == null ? null : { callsPerDay, tokensPerMonth };
}

/** How long loading Settings → AI waits to hear where the providers are. */
const LOCATION_WAIT_MS = 300;

export interface AiRouteOptions {
  fetch?: FetchLike;
  lookup?: Lookup;
  /** Providers live in users.db, once per server; the household this API serves decides which of them are usable. */
  providers: ProviderStore;
  householdId: string;
  /** Household names for the owner's usage view (names only, never ids on their own). */
  householdName?: (id: string, viewerId: string) => string;
  /** The server's owner, who may remove a shared provider. */
  serverOwnerId?: () => string | undefined;
  /** The category guess job's timing (tests). */
  guesses?: GuessJobOptions;
}

/** Routes under /api/ai for one household. Provider routes act for the signed-in user. */
export function createAiRoutes(ledger: Ledger, secrets: Secrets, opts: AiRouteOptions) {
  const ai = new Hono();
  const store = opts.providers;
  // The requests the next guesses would send, rows then order items; with neither waiting, one about a made-up purchase.
  const categorizePreview = (l: Ledger) => {
    const waiting = guessQuestions(l.rowsForModel()).slice(0, GUESS_BATCH);
    const items = itemsForModel(l, { limit: GUESS_BATCH });
    const forRows = waiting.length || !items.length ? guessRequest(l, waiting.length ? waiting : [{ description: "SQ *BLUE BOTTLE 0412", payee: "Blue Bottle Coffee", amount: -475, ids: [] }]).request : null;
    if (!items.length) return forRows!;
    const forItems = itemRequest(l, items).request;
    if (!forRows) return forItems;
    return { ...forRows, messages: [...forRows.messages, ...forItems.messages], dataClasses: [...new Set([...forRows.dataClasses, ...forItems.dataClasses])] };
  };
  const runner = new AiRunner(ledger, secrets, { fetch: opts.fetch, lookup: opts.lookup, providers: store, householdId: opts.householdId, previews: { ask: () => askPreview(), categorize: categorizePreview } });
  const guesses = createGuessJob(ledger, runner, opts.guesses);
  const me = (c: Context) => {
    const id = (c.env as { userId?: string } | undefined)?.userId;
    if (!id) throw new CommandError("Sign in first", "not_found");
    return id;
  };
  const ratingFor = (feature: string, providerId: string | null, model: string | null) => rateModel(ledger, feature, providerId, model, SHIPPED_BENCHMARKS);
  const body = async (c: Context) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, any>;

  const actorOf = (c: Context) => ((c.env as { userId?: string } | undefined)?.userId ? `user:${(c.env as { userId: string }).userId}` : "user");
  const run = (c: Context, cmd: Command) => {
    const h = c.req.header("x-gmoney-action");
    if (h !== undefined && !ACTION_ID.test(h)) throw new CommandError("x-gmoney-action must be a UUID");
    if (h && isActionUndone(ledger.db, h)) throw new CommandError("This was already undone", "already_undone");
    return ledger.execute(cmd, actorOf(c), h);
  };

  const guessView = (r: Record<string, any> | undefined, uses: { providerId: string | null; model: string | null }, provider: Record<string, any> | undefined) => {
    const { running, due, line } = guesses.state();
    const version = FEATURES.find((f) => f.id === FOLLOWS_ASK)!.manifestVersion;
    // Following isn't consent: when Ask Glen moves to a cloud service this wasn't allowed to use, guessing pauses.
    const paused = !!r?.enabled && !!provider && provider.location === "cloud" && !consented(r, provider, version);
    const notAsked = uses.providerId && uses.model ? { feature: FOLLOWS_ASK, providerId: uses.providerId, model: uses.model } : undefined;
    const waitingItems = itemsForModel(ledger, { notAsked }).length;
    return { running, due, line: paused ? `Paused: ${provider!.name} isn't allowed yet` : line, paused, waiting: ledger.rowsForModel({ notAsked }).length, waitingItems };
  };

  const view = (userId: string) => {
    const rows = new Map(listAiFeatures(ledger).map((f) => [f.feature as string, f]));
    // Models worth trying with each provider, so a person who just pasted a key isn't left guessing names.
    const providers = store.listFor(userId, opts.householdId).map((p: any) => ({ ...p, suggested: cloudSuggestions(p.base_url) }));
    return {
      providers,
      features: FEATURES.map((d) => {
        const r = rows.get(d.id);
        // What it uses, which for category guesses may be Ask Glen's.
        const uses = featureModel(ledger, d.id);
        const label = uses.providerId ? store.label(uses.providerId, opts.householdId) : undefined;
        const p = uses.providerId ? store.get(uses.providerId) : undefined;
        const provider = p && store.usableIn(p, opts.householdId) ? p : undefined;
        return {
          id: d.id, name: d.name, purpose: d.purpose, trigger: d.trigger, available: d.available, note: d.note ?? null,
          manifestVersion: d.manifestVersion, dataClasses: dataClassLabels(d.dataClasses),
          enabled: !!r?.enabled, providerId: r?.provider_id ?? null, model: r?.model ?? null, version: r?.version ?? null,
          providerName: label?.name ?? null, providerSharedBy: label?.sharedBy ?? null,
          // A provider that stopped being usable here (unshared, or removed) is not switched off; the row says so.
          providerUnavailable: !!uses.providerId && !provider,
          rating: ratingFor(d.id, uses.providerId, uses.model),
          consented: !!provider && !!r && consented(r, provider, d.manifestVersion),
          // With `follows`, `providerId` and `model` above are empty and these are Ask Glen's. Allow sends `providerId` and `consentEpoch` back.
          follows: uses.follows,
          uses: { providerId: uses.providerId, model: uses.model, consentEpoch: (provider?.consent_epoch as number | undefined) ?? null, location: (provider?.location as string | undefined) ?? null },
          ...(d.id === FOLLOWS_ASK ? { guesses: guessView(r, uses, provider) } : {}),
        };
      }),
      neverSent: NEVER_SENT,
      settings: { log_retention_days: "30", ...listAiSettings(ledger) },
      // The server's owner may remove a shared model someone left behind.
      serverOwner: opts.serverOwnerId?.() === userId,
    };
  };

  // Where a provider is can change after it was saved (an Ollama container that wasn't up yet doesn't resolve, so it was
  // saved as cloud). Look again whenever the page loads, from the address, as on every save and call. A name can take
  // seconds to resolve, so the page doesn't wait long: a late answer is stored for the next load.
  ai.get("/", async (c) => {
    const userId = me(c);
    const looked = Promise.all(
      store.listFor(userId, opts.householdId).map(async (p: any) => {
        const fresh = await classify(p.base_url, opts.lookup);
        // It may have been edited or removed while the name was resolving: the answer is for the old address.
        const now = store.get(p.id);
        if (now && now.base_url === p.base_url && fresh !== now.location) store.refreshLocation(p.id, fresh);
      }),
    ).catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([looked, new Promise<void>((done) => (timer = setTimeout(done, LOCATION_WAIT_MS)))]);
    clearTimeout(timer);
    return c.json(view(userId));
  });

  // Locations are decided here, from the address, every time a provider is saved; the browser never says.
  const saveProvider = async (c: Context, existing?: any) => {
    const userId = me(c);
    const b = await body(c);
    const baseUrl = String(b.baseUrl ?? existing?.base_url ?? "").trim();
    // Keys are plain printable characters. Copying one often brings spaces, line breaks or invisible characters along:
    // drop those, and refuse anything else that can't go in a request header, rather than fail later as "couldn't reach".
    const apiKey = typeof b.apiKey === "string" ? b.apiKey.replace(/[\s\u200b-\u200d\u2060\ufeff]/g, "") || null : null;
    if (apiKey && /[^\x21-\x7e]/.test(apiKey)) throw new CommandError("That key has a character a key can't contain (often a curly dash or quote from copying it). Copy it again from the provider's site.");
    const input = {
      name: String(b.name ?? existing?.name ?? ""),
      adapter: String(b.adapter ?? existing?.adapter ?? ""),
      baseUrl,
      location: await classify(baseUrl, opts.lookup),
      key: apiKey ? { enc: secrets.encrypt(apiKey) } : b.clearKey ? ("clear" as const) : ("keep" as const),
      models: Array.isArray(b.models) ? b.models.map(String).filter(Boolean) : existing ? existing.models : null,
      prices: "prices" in b ? cleanPrices(b.prices) : existing?.prices,
      limits: "limits" in b ? cleanLimits(b.limits) : existing?.limits,
    };
    const saved = existing ? store.update(userId, existing.id, input, b.version == null ? undefined : Number(b.version)) : store.create(userId, input);
    return c.json({ id: saved.id, ...view(userId) });
  };

  ai.post("/providers", (c) => saveProvider(c));
  ai.patch("/providers/:id", (c) => saveProvider(c, store.owned(me(c), c.req.param("id"))));
  // Sharing makes a model usable by everyone on this server. Its key is never shown to anyone, and a cloud key's cost stays with its owner.
  ai.patch("/providers/:id/share", async (c) => {
    const userId = me(c);
    const b = await body(c);
    store.setShared(userId, c.req.param("id"), b.shared === true);
    return c.json(view(userId));
  });
  // Not undoable: providers live outside the household's event log.
  ai.delete("/providers/:id", (c) => {
    const userId = me(c);
    store.delete(userId, c.req.param("id"), opts.serverOwnerId?.());
    return c.json(view(userId));
  });
  // The owner sees calls and tokens per household and day, and household names, never the requests themselves.
  ai.get("/providers/:id/usage", (c) => {
    const userId = me(c);
    const p = store.owned(userId, c.req.param("id"));
    const names = new Map<string, string>();
    const rows = store.usageByHousehold(p.id, num(c.req.query("days")) ?? 30).map((r) => {
      if (!names.has(r.householdId)) names.set(r.householdId, opts.householdName?.(r.householdId, userId) ?? "A household");
      return { household: names.get(r.householdId)!, day: r.day, calls: r.calls, tokensIn: r.tokensIn, tokensOut: r.tokensOut };
    });
    return c.json({ usage: rows, today: store.usage(p.id, new Date()) });
  });
  ai.post("/providers/:id/test", async (c) => {
    const p = store.owned(me(c), c.req.param("id"));
    const b = await body(c);
    const r = await runner.testConnection(p.id, b.model);
    if (r.location !== p.location) store.refreshLocation(p.id, r.location as "network" | "cloud");
    // The connect screen sums up how well the model suits each feature.
    // Rated (and speed-checked by the page) is the model that actually answered, never a guess from the list.
    const model = String(r.model ?? "");
    const ratings = r.ok && model ? Object.fromEntries(FEATURES.filter((f) => f.available).map((f) => [f.id, ratingFor(f.id, p.id, model)])) : {};
    return c.json({ ...r, model, ratings });
  });
  // How fast a model answers, on a fixed prompt with none of your data. The page runs it after a good connection test.
  ai.post("/providers/:id/speed", async (c) => {
    const p = store.owned(me(c), c.req.param("id"));
    const b = await body(c);
    const model = String(b.model || (p.models as string[] | null)?.[0] || "");
    if (!model) throw new CommandError("Choose a model to check its speed.");
    const r = await runner.speedCheck(p.id, model);
    const verdict = r.tokensPerSecond != null ? speedVerdict(r.tokensPerSecond) : r.message.startsWith("It didn't finish") ? { level: "too_slow" as const, message: r.message } : null;
    return c.json({ ...r, model, verdict });
  });
  // The live model list with prices where the provider reports them (OpenRouter). Any provider this household can use,
  // since the list carries no user data; the feature and test pickers read it.
  ai.get("/providers/:id/models", async (c) => {
    const p = runner.provider(c.req.param("id"));
    if (!p) throw new CommandError("Provider not found", "not_found");
    const info = await runner.listModelInfo(p.id);
    return c.json({ models: info.map((m) => m.id), info });
  });

  ai.post("/features/:id", async (c) => {
    const userId = me(c);
    const def = FEATURES.find((f) => f.id === c.req.param("id"));
    if (!def) throw new CommandError("Unknown feature", "not_found");
    const b = await body(c);
    if (b.enabled && !def.available) throw new CommandError(`${def.name} isn't available yet.`);
    const current = listAiFeatures(ledger).find((f) => f.feature === def.id);
    // `follow` hands the choice back to Ask Glen; consent without it for a follower keeps following.
    const follow = b.follow === true;
    if (follow && def.id !== FOLLOWS_ASK) throw new CommandError("Only category guesses can use Ask Glen's model");
    const providerId = follow ? null : b.providerId === undefined ? undefined : b.providerId;
    const model = follow ? null : b.model;
    const ownProvider = providerId === undefined ? current?.provider_id : providerId;
    const ownModel = model === undefined ? current?.model : model;
    const follows = def.id === FOLLOWS_ASK && !ownProvider && !ownModel;
    const asks = follows ? featureModel(ledger, "ask") : null;
    const pid: string | null = (follows ? asks!.providerId : ownProvider) ?? null;
    const usedModel: string | null = (follows ? asks!.model : ownModel) ?? null;
    {
      // Advice, never a block: switching on a pair rated Not recommended asks once.
      const rating = b.enabled ? ratingFor(def.id, pid, usedModel) : null;
      if (rating?.rating === "not_recommended" && b.acceptRating !== true) {
        return c.json({ error: `This model is rated Not recommended for ${def.name}. ${rating.why} Turn it on anyway?`, code: "not_recommended", rating }, 409);
      }
    }
    // Re-check where the chosen provider is before deciding whether consent is needed.
    let p = pid ? store.get(pid) : undefined;
    // A household can only pick a provider offered to this person: theirs, or shared with everyone (or the one it already uses).
    if (p && providerId && providerId !== current?.provider_id && !(p.owner_user_id === userId || p.shared)) p = undefined;
    if (p && !store.usableIn(p, opts.householdId)) p = undefined;
    if (providerId && !p) throw new CommandError("Provider not found", "not_found");
    if (p) {
      const fresh = await classify(p.base_url, opts.lookup);
      if (fresh !== p.location) {
        store.refreshLocation(p.id, fresh);
        p = store.get(p.id)!;
      }
    }
    if ((b.enabled || b.consent === true) && pid && !p) throw new CommandError("The model this feature used isn't shared with this household any more. Choose another.", "provider_unavailable");
    // A follower's permission is for the provider the dialog showed. Ask Glen may have moved since, so it says which.
    if (follows && b.consent === true && (!p || b.consentProviderId !== p.id || b.consentEpoch !== p.consent_epoch)) {
      return c.json({ error: "Ask Glen's model changed since you were asked. Check it and allow again.", code: "consent_stale" }, 409);
    }
    const before = await runner.ready(def.id);
    const r = run(c, {
      type: "setAiFeature", feature: def.id, version: current ? Number(b.version ?? current.version) : undefined,
      enabled: b.enabled, providerId, model, options: b.options, consent: b.consent === true, follow: follows && (follow || b.consent === true || !!current), followed: follows ? p?.id : undefined, manifestVersion: def.manifestVersion,
      providerLocation: p?.location, providerEpoch: p?.consent_epoch,
    });
    // Switching on, permission and a change of model each start a job; so does Ask Glen's change, when followed.
    const after = await runner.ready(FOLLOWS_ASK);
    const changed = def.id === FOLLOWS_ASK ? JSON.stringify(before) !== JSON.stringify(after) : def.id === "ask" && featureModel(ledger, FOLLOWS_ASK).follows && (b.providerId !== undefined || b.model !== undefined);
    if (changed && after.state === "ready") guesses.poke();
    return c.json({ ...r, ...view(userId) });
  });
  ai.delete("/features/:id/job", (c) => {
    if (c.req.param("id") !== FOLLOWS_ASK) throw new CommandError("Unknown job", "not_found");
    guesses.stop();
    return c.json(view(me(c)));
  });
  ai.get("/features/:id/preview", (c) => c.json(runner.preview(c.req.param("id"))));

  ai.get("/calls", (c) => c.json(listAiCalls(ledger, { before: c.req.query("before"), limit: num(c.req.query("limit")) })));
  ai.get("/calls/:id", (c) => {
    const call = getAiCall(ledger, c.req.param("id"));
    return call ? c.json(call) : c.json({ error: "not found", code: "not_found" }, 404);
  });

  ai.patch("/settings", async (c) => {
    const b = await body(c);
    if ("log_retention_days" in b) {
      const n = Number(b.log_retention_days);
      if (!Number.isInteger(n) || n < 0 || n > 365) throw new CommandError("Keep request and response text for 0 to 365 days (0 means never).");
      run(c, { type: "setAiSetting", key: "log_retention_days", value: String(n) });
      pruneAiCalls(ledger);
    }
    return c.json(view(me(c)));
  });

  // ----- Ask Glen -----
  ai.post("/ask", async (c) => {
    const b = await body(c);
    const question = String(b.question ?? "").trim();
    if (!question) throw new CommandError("Type a question first.");
    if (question.length > 2000) throw new CommandError("Keep the question under 2000 characters.");
    const prior = (Array.isArray(b.prior) ? b.prior : [])
      .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .map((m: any) => ({ role: m.role as "user" | "assistant", content: String(m.content).slice(0, 4000) }))
      .slice(-12);
    // The person's own day, so "this month" means theirs and the report under the answer agrees with it.
    const today = b.today === undefined ? localDay() : reportDay(b.today, "today");
    // Say why up front, in plain words, before any stream starts.
    const f = listAiFeatures(ledger).find((x) => x.feature === "ask");
    const def = FEATURES.find((x) => x.id === "ask")!;
    const pr = f?.provider_id ? store.get(f.provider_id) : undefined;
    const p = pr && store.usableIn(pr, opts.householdId) ? pr : undefined;
    const no = (message: string, code: string) => c.json({ error: message, code }, 409);
    if (!f?.enabled) return no("Ask Glen is switched off. Turn it on in Settings, then AI.", "ask_off");
    if (f.provider_id && !p) return no("The model Ask Glen used isn't shared with this household any more. Choose another in Settings, then AI.", "provider_unavailable");
    if (!p || !f.model) return no("Connect a model in Settings, then AI, and choose it for Ask Glen.", "no_model");
    if ((await classify(p.base_url, opts.lookup)) === "cloud" && (f.consent_provider_id !== p.id || f.consent_manifest_version !== def.manifestVersion || f.consent_provider_epoch !== p.consent_epoch)) {
      return no("Ask Glen sends data to a cloud service and you haven't allowed that yet. Review it in Settings, then AI.", "consent_required");
    }
    // Glen may leave fixes only for someone who could apply them. A bare ledger API has no roles.
    const role = (c.env as { role?: Role } | undefined)?.role;
    const propose = !role || roleAtLeast(role, "member") ? proposer(ledger) : undefined;
    return streamSSE(c, async (stream) => {
      const ac = new AbortController();
      stream.onAbort(() => ac.abort());
      try {
        const r = await ask({
          question, prior, runner, today, signal: ac.signal, propose, actor: actorOf(c),
          ctx: { ledger, households: { list: () => [], current: () => "" } },
          onStep: (step) => void stream.writeSSE({ event: "step", data: JSON.stringify(step) }),
        });
        await stream.writeSSE({ event: "answer", data: JSON.stringify(r) });
      } catch (e) {
        const message = e instanceof AiError ? e.message : "Glen couldn't answer that. Try again.";
        if (!(e instanceof AiError)) console.error("[ask]", e);
        await stream.writeSSE({ event: "error", data: JSON.stringify({ error: message, code: e instanceof AiError ? e.code : "failed" }) });
      }
    });
  });

  // ----- evals: how well does this model do? -----
  ai.get("/evals", (c) => {
    const feature = c.req.query("feature") || undefined;
    return c.json({
      runs: listEvalRuns(ledger, { feature, limit: 50 }).map(({ id, feature, provider_id, model, location, suite, source, started_at, finished_at, metrics, gmoney_version }) => ({ id, feature, providerId: provider_id, model, location, suite, source, startedAt: started_at, finishedAt: finished_at, metrics, gmoneyVersion: gmoney_version })),
      benchmarks: SHIPPED_BENCHMARKS,
      // Category guesses can also be tested on the person's own rows, and each test has the similar-rows guess to beat.
      ...(feature === FOLLOWS_ASK
        ? {
            history: { rows: guessTestRows(ledger).length, need: MIN_HISTORY_PAYEES },
            withoutModel: { builtin: withoutModel("builtin", ledger), history: withoutModel("history", ledger) },
          }
        : {}),
    });
  });
  // The built-in test uses made-up data and so is safe on any provider; a test on the person's own rows needs their
  // permission or a yes for that run. It runs on the server, not in the request: leaving Settings (or closing the tab) doesn't stop it, and coming back picks up its progress. One at a time
  // per household; only "Stop the test" stops it.
  type EvalEvent = { event: string; data: unknown };
  type EvalJob = { feature: string; source: GuessSource; providerId: string; model: string; startedAt: string; ac: AbortController; last: EvalEvent | null; final: EvalEvent | null; listeners: Set<(e: EvalEvent) => void> };
  const END = new Set(["done", "error", "stopped"]);
  let job: EvalJob | null = null;
  const jobInfo = (j: EvalJob) => ({ feature: j.feature, source: j.source, providerId: j.providerId, model: j.model, startedAt: j.startedAt });
  const startJob = (feature: string, providerId: string, model: string, source: GuessSource, allowed?: { providerId: string; epoch: number }) => {
    const j: EvalJob = { feature, source, providerId, model, startedAt: new Date().toISOString(), ac: new AbortController(), last: null, final: null, listeners: new Set() };
    const emit = (event: string, data: unknown) => {
      const e = { event, data };
      if (event === "progress") j.last = e;
      if (END.has(event)) j.final = e;
      for (const l of j.listeners) l(e);
    };
    job = j;
    void (async () => {
      try {
        // A provider that reports prices in its model list (OpenRouter) gives the run a cost even with none saved.
        const listed = await runner.listModelInfo(providerId, AbortSignal.any([j.ac.signal, AbortSignal.timeout(10_000)])).then((l) => l.find((m) => m.id === model)).catch(() => undefined);
        const prices = listed && (listed.inPerM != null || listed.outPerM != null) ? { input: listed.inPerM, output: listed.outPerM } : null;
        const run = await runSuite({
          ledger, runner, feature, providerId, model, source, allowed, version: BUILD.commit, lookup: opts.lookup, signal: j.ac.signal, prices,
          onProgress: (done, total, sofar) => emit("progress", { done, total, sofar }),
          onWait: (ms) => emit("wait", { ms }),
        });
        job = null;
        emit("done", { run, rating: ratingFor(feature, providerId, model) });
      } catch (e) {
        job = null;
        emit(j.ac.signal.aborted ? "stopped" : "error", { error: e instanceof Error ? e.message : "The test failed." });
      }
    })();
    return j;
  };
  /** Streams a job's events until it ends. Closing the stream only stops listening. */
  const follow = (c: Context, j: EvalJob) =>
    streamSSE(c, async (stream) => {
      let chain = Promise.resolve();
      const write = (event: string, data: unknown) => (chain = chain.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })));
      await new Promise<void>((resolve) => {
        write("running", jobInfo(j));
        if (j.final) {
          write(j.final.event, j.final.data);
          return resolve();
        }
        if (j.last) write(j.last.event, j.last.data);
        // A comment now and then, so a proxy doesn't close a quiet stream (a rate-limit wait, a slow local model).
        const ping = setInterval(() => (chain = chain.then(() => stream.write(": ping\n\n")).then(() => {})), 15_000);
        const finish = () => {
          clearInterval(ping);
          j.listeners.delete(l);
          resolve();
        };
        const l = (e: EvalEvent) => {
          write(e.event, e.data);
          if (END.has(e.event)) finish();
        };
        j.listeners.add(l);
        stream.onAbort(finish);
      });
      await chain;
    });
  ai.post("/evals", async (c) => {
    const b = await body(c);
    const feature = String(b.feature ?? "");
    const providerId = String(b.providerId ?? "");
    const model = String(b.model ?? "").trim();
    // Category guesses can be tested before it can be switched on: that is how a model is chosen.
    const def = FEATURES.find((f) => f.id === feature && (f.available || f.id === FOLLOWS_ASK));
    if (!def) throw new CommandError("There's no built-in test for that yet.");
    const provider = runner.provider(providerId);
    if (!provider) throw new CommandError("Provider not found", "not_found");
    if (!model) throw new CommandError("Choose a model first.");
    const source: GuessSource = b.source === "history" ? "history" : "builtin";
    if (b.source && b.source !== source) throw new CommandError("Test on your transactions or on made-up ones.");
    let allowed: { providerId: string; epoch: number } | undefined;
    if (source === "history") {
      if (feature !== FOLLOWS_ASK) throw new CommandError("Only category guesses can be tested on your own transactions.");
      const have = guessTestRows(ledger).length;
      if (have < MIN_HISTORY_PAYEES) throw new CommandError(`A test on your transactions needs ${MIN_HISTORY_PAYEES} payees with an approved, categorized row; there are ${have}.`);
      const row = listAiFeatures(ledger).find((f) => f.feature === feature);
      if ((await classify(provider.base_url, opts.lookup)) === "cloud" && !(row && consented(row, provider, def.manifestVersion))) {
        // The yes is for the provider the dialog showed, as it was then, and for this run only.
        if (b.consentProviderId == null) return c.json({ error: `This sends your transactions to ${provider.name}. Allow it for this test first.`, code: "consent_required" }, 409);
        if (b.consentProviderId !== provider.id || b.consentEpoch !== provider.consent_epoch) return c.json({ error: "That provider changed since you were asked. Check it and allow again.", code: "consent_stale" }, 409);
        allowed = { providerId: provider.id as string, epoch: provider.consent_epoch as number };
      }
    }
    if (job) return c.json({ error: `A test of ${job.model} is already running. Wait for it, or stop it first.`, code: "test_running" }, 409);
    return follow(c, startJob(feature, providerId, model, source, allowed));
  });
  // The test that is running now, if any: its progress as a stream (from where it is), or an empty answer.
  ai.get("/evals/running", (c) => (job ? follow(c, job) : c.body(null, 204)));
  ai.delete("/evals/running", (c) => {
    job?.ac.abort();
    return c.json({ ok: true });
  });

  // After /evals/running, which it would otherwise swallow.
  ai.get("/evals/:id", (c) => {
    const results = listEvalResults(ledger, c.req.param("id"));
    const run = listEvalRuns(ledger, { feature: FOLLOWS_ASK, limit: 200 }).find((r) => r.id === c.req.param("id"));
    if (!run) return c.json({ results });
    // Category guesses keep ids, so the wrong ones are put into words here. A row deleted since is left out.
    const source = run.source as GuessSource;
    const cases = new Map(guessCases(source, ledger).cases.map((x) => [x.id, x]));
    const own = source === "history" ? new Map(ledger.modelRows(results.map((r) => String(r.case_id))).map((x) => [x.id, x])) : null;
    const paths = own ? categoryPaths(ledger.db) : null;
    const name = (v: unknown) => (typeof v !== "string" ? null : paths ? (paths.get(v) ?? null) : v);
    const shown = own ? results.filter((r) => own.has(String(r.case_id))) : results;
    const misses = shown.filter((r) => r.confident).map((r) => ({
      description: (own ? own.get(String(r.case_id)) : cases.get(String(r.case_id)))?.description ?? "",
      guess: name((r.output as any)?.guess),
      right: name((r.output as any)?.right),
    }));
    return c.json({ results: shown, misses });
  });

  // What a model would guess for one row, shown beside the other ways in Compare guesses. It changes nothing and isn't
  // kept; the question is in Activity. It spends money, so it takes a member.
  const askGuess = async (c: Context) => {
    const id = c.req.param("id")!;
    const compared = ledger.compareGuesses(id);
    if (!compared) throw new CommandError("Transaction not found", "not_found");
    if (!compared.length) throw new CommandError("This row has nothing to guess.");
    const ready = await runner.ready(FOLLOWS_ASK);
    if (ready.state === "not_allowed") throw new CommandError(`Allow category guesses to send data to ${ready.providerName} in Settings, then AI, first.`);
    if (ready.state !== "ready") throw new CommandError("Turn on category guesses in Settings, then AI, first.");
    const row = ledger.modelRows([id])[0]!;
    const { request, categoryIds } = guessRequest(ledger, [row], { leaveOut: [row.payee] });
    const answer = await runner.call(FOLLOWS_ASK, request);
    const guesses = readGuesses(answer.text, 1, categoryIds);
    if (!guesses) throw new AiError("The model's answer couldn't be read. Try again.", "failed");
    return c.json({ categoryId: guesses[0], model: answer.model });
  };

  const localOllama = async () => {
    const found = await detectOllama(opts.fetch);
    const configured = runner.listProviders().find((p) => p.adapter === "openai" && /:11434\b/.test(p.base_url) && p.location === "network");
    return { found, configuredUrl: found ? `${found.baseUrl}/v1` : configured?.base_url ?? null };
  };

  ai.get("/hardware", async (c) => {
    const { found, configuredUrl } = await localOllama();
    const gpu = configuredUrl || found ? await ollamaGpu(found?.baseUrl ?? configuredUrl!, opts.fetch) : null;
    const info = hardwareInfo(gpu);
    const r = recommend(info);
    // A slow computer is told so plainly; a small model is still offered to try when a graphics card might be there.
    const suggested = suggestedModel(r.class) ?? (r.tooSlow && gpu === null ? suggestedModel("small") : null);
    const base = found?.baseUrl ?? configuredUrl;
    const installed = base ? await ollamaModels(base, opts.fetch) : null;
    return c.json({
      memoryBytes: info.memoryBytes, cores: info.cores, cpuModel: info.cpuModel ?? null, gpu, class: r.class, tooSlow: r.tooSlow, advice: r.advice,
      suggested, suggestedInstalled: !!(suggested && installed && hasModel(installed, suggested.name)), installed,
      // Ollama outside this container (the Mac app, another computer) runs on hardware these numbers don't describe.
      ollamaElsewhere: !!base && !/\/\/(ollama|localhost|127\.0\.0\.1)[:/]/.test(base),
      ollama: found,
    });
  });
  ai.get("/ollama", async (c) => c.json({ ollama: (await localOllama()).found }));

  // Download a model through Ollama, with progress. Only on a click; the address must be on this network.
  ai.post("/ollama/pull", async (c) => {
    const b = await body(c);
    const model = String(b.model ?? "").trim();
    if (!/^[\w.\-:/]+$/.test(model)) throw new CommandError("Give a model name such as granite4.2:3b");
    const base = String(b.baseUrl ?? (await localOllama()).found?.baseUrl ?? "");
    if (!base || (await classify(base, opts.lookup)) !== "network") throw new CommandError("No Ollama on your network was found to download with.");
    return streamSSE(c, async (stream) => {
      try {
        await pullModel(base, model, (p) => void stream.writeSSE({ event: "progress", data: JSON.stringify(p) }), opts.fetch);
        await stream.writeSSE({ event: "done", data: JSON.stringify({ model }) });
      } catch (e) {
        await stream.writeSSE({ event: "error", data: JSON.stringify({ error: e instanceof Error ? e.message : "The download failed." }) });
      }
    });
  });

  return { ai, runner, guesses, askGuess };
}
