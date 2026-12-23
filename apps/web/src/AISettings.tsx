import { useIsOwner } from "./access.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Block, Box, FIELD, ROW_LINE, Row, RowName, Tag } from "./settings/Block.tsx";
import { showDate, showMoment } from "./dates.ts";
import { priceLabel } from "./modelPrice.ts";
import { RowMenu } from "./settings/RowMenu.tsx";
import { Icon } from "./Icons.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Modal } from "./ui/modal.tsx";
import { ApiError, api, getEvents, postEvents, type AiBenchmark, type AiCall, type AiEvalMetrics, type AiEvalRun, type AiFeature, type AiHardware, type AiModelInfo, type AiProvider, type AiProviderUsage, type AiRating, type AiSpeed, type AiState } from "./api.ts";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble", undo?: string) => void;
type EvalProgress = { feature: string; model: string; providerId: string; done: number; total: number; startedAt: number; sofar?: AiEvalMetrics; waitUntil?: number };
type RunEval = (feature: string, providerId: string, model: string) => Promise<void>;

type Preset = { id: string; label: string; kind: "openai" | "anthropic"; name: string; url: string; local: boolean; keyUrl?: string; hint?: string };
const PRESETS: Preset[] = [
  { id: "openai", label: "OpenAI", kind: "openai", name: "OpenAI", url: "https://api.openai.com/v1", local: false, keyUrl: "https://platform.openai.com/api-keys", hint: "Pay as you go" },
  { id: "anthropic", label: "Anthropic", kind: "anthropic", name: "Anthropic", url: "https://api.anthropic.com", local: false, keyUrl: "https://console.anthropic.com/settings/keys", hint: "Pay as you go" },
  { id: "openrouter", label: "OpenRouter", kind: "openai", name: "OpenRouter", url: "https://openrouter.ai/api/v1", local: false, keyUrl: "https://openrouter.ai/settings/keys", hint: "Many providers, one key" },
  { id: "ollama-stack", label: "Ollama (this stack)", kind: "openai", name: "Ollama (this stack)", url: "http://ollama:11434/v1", local: true, hint: "The optional Compose service" },
  { id: "ollama-mac", label: "Ollama on this computer", kind: "openai", name: "Ollama on this computer", url: "http://host.docker.internal:11434/v1", local: true, hint: "The Ollama app on the host" },
  { id: "lmstudio", label: "LM Studio", kind: "openai", name: "LM Studio", url: "http://host.docker.internal:1234/v1", local: true, hint: "On the host" },
];

const where = (loc: string | null) => (loc === "network" ? "On your network" : loc === "cloud" ? "Cloud" : "");
const WhereBadge = ({ loc }: { loc: string | null }) => (loc ? <span className={`ai-badge ${loc}`}>{where(loc)}</span> : null);
const RATING_LABEL: Record<AiRating["rating"], string> = { good: "Good", okay: "Okay", not_recommended: "Not recommended", unrated: "Not rated yet" };
const RatingBadge = ({ r }: { r: AiRating }) => <span className={`ai-badge rating-${r.rating}`}>{RATING_LABEL[r.rating]}</span>;
const pct = (n: number) => `${Math.round(n * 100)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const CLASS_NAME: Record<AiBenchmark["class"], string> = { small: "Small local class", medium: "Medium local class", large: "Large local class", "fast-cloud": "Fast cloud class", "frontier-cloud": "Frontier cloud class" };
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`;
/** A logged request or response, indented when it is JSON (it nearly always is), as-is otherwise. */
const pretty = (body: string | null | undefined) => {
  if (!body) return "";
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
};
const isOllama = (p: AiProvider) => p.adapter === "openai" && /:11434\b/.test(p.base_url);
/** Ollama's implied `:latest` tag counts as the same model. */
/** Cost of a hundred test questions: unknown for a cloud model without prices, free for one on your own computer or network. */
const costLabel = (cost: number | null | undefined, location: string | null | undefined) => (cost != null ? `$${cost.toFixed(2)}` : location === "cloud" ? "–" : "free");
/** Guessers built into gmoney (packages/core/src/local-ai.ts): no model, on unless switched off. */
const LOCAL_FEATURES: { key: "similar_guess" | "lookalike_payees"; name: string; purpose: string; off: string }[] = [
  {
    key: "similar_guess",
    name: "Category guesses from rows you approved",
    purpose: "Glen's ✦ guesses in To review, from transactions like this one you already approved. It starts once about 30 rows are approved.",
    off: "Switched off: rows waiting for review lost these guesses, and new ones won't get them.",
  },
  {
    key: "lookalike_payees",
    name: "Same payee? suggestions",
    purpose: "Asks \"Same as X?\" in To review when an import brings a payee that looks like one you already have.",
    off: "Switched off: new imports won't ask. Any already showing stay until you answer them.",
  },
];
const sameModel = (a: string, b: string) => (a.includes(":") ? a : `${a}:latest`) === (b.includes(":") ? b : `${b}:latest`);
const duration = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim();
};

/** An on/off switch: reads as the state it is in, not as an action. */
export function Toggle({ on, onChange, disabled, label, title }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean; label: string; title?: string }) {
  return (
    <span className="switch-wrap" title={title}>
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={on ? "switch on" : "switch"} disabled={disabled} onClick={() => onChange(!on)}>
        <i />
      </button>
    </span>
  );
}

/**
 * Settings → AI (docs/mockups/AISettings.dc.html): models (with this computer folded into a local Ollama's row),
 * features, then test results and activity folded away. Nothing here sends your data anywhere; "Test connection" and the
 * speed check send fixed prompts with none. Glen shows only in the empty Models card, and only when no other Glen is
 * on the Settings screen.
 */
/**
 * The built-in test runs on the server, so it carries on when you leave Settings. This follows it from outside any
 * component: leaving and coming back picks up its progress, and the "done" notice still shows wherever you are.
 */
const evalWatch = {
  run: null as EvalProgress | null,
  following: false,
  /** While a page is only checking whether a test is running: resolves once it knows. */
  checking: null as Promise<void> | null,
  tick: 0,
  subs: new Set<() => void>(),
  /** The latest notifier from the page, so a notice still reaches whichever screen is showing. */
  notify: null as Notify | null,
  set(run: EvalProgress | null) {
    this.run = run;
    for (const f of this.subs) f();
  },
};

async function followEval(start?: { feature: string; providerId: string; model: string }) {
  // "Run the test" while the page is still checking for a running one: wait for the answer rather than drop the click.
  if (start && evalWatch.checking) await evalWatch.checking;
  if (evalWatch.following) return;
  evalWatch.following = true;
  if (start) evalWatch.set({ ...start, done: 0, total: 0, startedAt: Date.now() });
  const notify: Notify = (...a) => evalWatch.notify?.(...a);
  let known!: () => void;
  if (!start) evalWatch.checking = new Promise((r) => (known = r));
  else known = () => {};
  let ended = false;
  const onEvent = (type: string, data: any) => {
    const r = evalWatch.run;
    if (type === "running") {
      known();
      evalWatch.set(r && r.model === data.model ? r : { feature: data.feature, providerId: data.providerId, model: data.model, done: 0, total: 0, startedAt: Date.parse(data.startedAt) || Date.now() });
    } else if (type === "progress" && r) evalWatch.set({ ...r, done: data.done, total: data.total, sofar: data.sofar, waitUntil: undefined });
    else if (type === "wait" && r) evalWatch.set({ ...r, waitUntil: Date.now() + Number(data.ms) });
    else if (type === "stopped" || type === "error" || type === "done") {
      ended = true;
      if (type === "stopped") notify("Stopped the built-in test. Nothing was saved from it.", "info");
      else if (type === "error") notify(data.error, "trouble");
      else notify(`${data.run.model}: ${pct(data.run.metrics.accuracy)} right in the built-in test. ${RATING_LABEL[data.rating.rating as AiRating["rating"]]}.`, "done");
    }
  };
  let refused = false;
  try {
    if (start) await postEvents("/ai/evals", start, onEvent);
    else await getEvents("/ai/evals/running", onEvent);
  } catch (e) {
    // A refusal (already running, no such provider) ends it; a dropped connection doesn't stop the test on the server.
    refused = e instanceof ApiError;
    // Only looking for a running test, before the app knew your role: nothing to say. A test someone started says why.
    if (refused && (start || (e as ApiError).body?.code !== "owner_only")) notify((e as Error).message, "trouble");
  } finally {
    known();
    evalWatch.checking = null;
    evalWatch.following = false;
  }
  if (evalWatch.run && !ended && !refused) {
    // The stream dropped mid-run (network, a proxy's idle timeout): follow the test again.
    await new Promise((r) => setTimeout(r, 2000));
    return followEval();
  }
  if (evalWatch.run) {
    evalWatch.tick++;
    evalWatch.set(null);
  }
}

function useEvalRun(notify: Notify, owner: boolean) {
  const [, rerender] = useState(0);
  evalWatch.notify = notify;
  useEffect(() => {
    const f = () => rerender((n) => n + 1);
    evalWatch.subs.add(f);
    // A test started earlier (in this tab or another, or before a reload) shows its progress again.
    // The test is the household's: asking about it is refused to anyone but an owner.
    if (owner) followEval();
    return () => void evalWatch.subs.delete(f);
  }, [owner]);
  return evalWatch.run;
}

export function AiSettings({ notify, showGlen }: { notify: Notify; showGlen: boolean }) {
  const owner = useIsOwner();
  const [ai, setAi] = useState<AiState | null>(null);
  const [hw, setHw] = useState<AiHardware | null>(null);
  const evalRun = useEvalRun(notify, owner);
  const evalTick = evalWatch.tick;
  // "Use it for Ask Glen" from a model's row goes through the feature's own choose(), so a cloud model still asks first.
  const [pick, setPick] = useState<FeaturePick | null>(null);
  const load = useCallback(() => api.ai().then(setAi).catch(() => {}), []);
  const loadHw = useCallback(() => api.aiHardware().then(setHw).catch(() => {}), []);
  useEffect(() => {
    load();
    loadHw();
  }, [load, loadHw]);
  // A finished test can change a model's rating.
  useEffect(() => {
    if (evalTick) load();
  }, [evalTick, load]);
  if (!ai) return null;
  const apply = (s: AiState) => setAi({ providers: s.providers, features: s.features, neverSent: s.neverSent, settings: s.settings, serverOwner: s.serverOwner });
  const runEval: RunEval = async (feature, providerId, model) => {
    if (evalRun) return;
    await followEval({ feature, providerId, model });
  };
  const stopEval = () => {
    api.stopAiEval().catch((e) => notify((e as Error).message, "trouble"));
  };
  const hasOllama = ai.providers.some((p) => p.mine && isOllama(p));
  return (
    <>
      <Models ai={ai} hw={hw} apply={apply} notify={notify} showGlen={showGlen} reloadHw={loadHw} onPick={(feature, providerId, model) => setPick((p) => ({ feature, providerId, model, n: (p?.n ?? 0) + 1 }))} />
      {hw && !hasOllama && <ThisComputer hw={hw} notify={notify} onAdded={(s) => { apply(s); loadHw(); }} />}
      {/* Features and tests are the household's, so its owners'; the models above are each person's own. */}
      <fieldset className="plain" disabled={!owner}>
        {!owner && <p className="tw:m-0 tw:text-muted-foreground">Only an owner of this household can change its AI features.</p>}
        <Features ai={ai} apply={apply} notify={notify} runEval={runEval} running={evalRun} stopEval={stopEval} pick={pick} />
      </fieldset>
      <Box>
        <fieldset className="plain" disabled={!owner}>
          <TestResults ai={ai} tick={evalTick} running={evalRun} runEval={runEval} stopEval={stopEval} />
        </fieldset>
        <Activity ai={ai} apply={apply} notify={notify} running={!!evalRun} />
      </Box>
    </>
  );
}

/** preset: what the person picked when adding (null: still choosing); custom: every field shown. */
type Form = { id?: string; name: string; kind: "openai" | "anthropic"; url: string; key: string; replaceKey: boolean; hasKey: boolean; preset?: Preset | null; custom?: boolean };
export type FeaturePick = { feature: string; providerId: string; model: string; n: number };
type TestState = { ok: boolean; message: string; location?: string; model?: string; ratings?: Record<string, AiRating> };
type SpeedState = { model: string; checking: true } | { model: string; checking: false; level: "fast" | "slow" | "too_slow" | null; message: string };

function Models({ ai, hw, apply, notify, showGlen, reloadHw, onPick }: { ai: AiState; hw: AiHardware | null; apply: (s: AiState) => void; notify: Notify; showGlen: boolean; reloadHw: () => void; onPick: (feature: string, providerId: string, model: string) => void }) {
  const [form, setForm] = useState<Form | null>(null);
  const [results, setResults] = useState<Record<string, TestState>>({});
  const [speeds, setSpeeds] = useState<Record<string, SpeedState>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mine = ai.providers.filter((p) => p.mine);
  const others = ai.providers.filter((p) => !p.mine);

  /** Connection test, then (for a model on your network) how fast it answers, since that's what decides if it's any use. */
  const test = async (id: string, model?: string) => {
    setTesting(id);
    try {
      const r = await api.testAiProvider(id, model);
      setResults((m) => ({ ...m, [id]: { ok: r.ok, message: r.message, location: r.location, model: r.model, ratings: r.ratings } }));
      if (r.ok && r.models.length) apply(await api.saveAiProvider({ models: r.models }, id));
      if (r.ok && r.model && r.location === "network") {
        const m = r.model;
        setSpeeds((s) => ({ ...s, [id]: { model: m, checking: true } }));
        const sp: AiSpeed = await api.aiProviderSpeed(id, m).catch((e) => ({ ok: false, tokensPerSecond: null, seconds: 0, message: (e as Error).message, model: m, verdict: null }));
        setSpeeds((s) => ({ ...s, [id]: { model: m, checking: false, level: sp.verdict?.level ?? null, message: sp.verdict?.message ?? sp.message } }));
        reloadHw(); // Ollama now has a model loaded, so it can say whether a graphics card is in use.
      }
    } catch (e) {
      setResults((m) => ({ ...m, [id]: { ok: false, message: (e as Error).message } }));
    } finally {
      setTesting(null);
    }
  };

  const save = async () => {
    if (!form) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = { name: form.name, adapter: form.kind, baseUrl: form.url };
      if (form.key.trim()) body.apiKey = form.key.trim();
      else if (form.hasKey && !form.replaceKey) body.clearKey = false;
      const s = await api.saveAiProvider(body, form.id);
      apply(s);
      const id = form.id ?? s.id;
      setForm(null);
      if (id) await test(id);
    } catch (e) {
      notify((e as Error).message, "trouble");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: AiProvider) => {
    try {
      apply(await api.deleteAiProvider(p.id));
      notify(`Removed ${p.name}. Features that used it say it is gone until you choose another. This can't be undone.`, "info");
    } catch (e) {
      notify((e as Error).message, "trouble");
    }
  };

  const configuring = form?.id ? ai.providers.find((x) => x.id === form.id) : undefined;
  return (
    <Block
      title="Models"
      hint="gmoney works fully without AI. Connect a model, switch on only what you want, and see what each feature shares first. AI suggests; you decide, and it never moves money."
      actions={
        <Button variant="primary" size="control" onClick={() => setForm({ name: "", kind: "openai", url: "", key: "", replaceKey: true, hasKey: false, preset: null })}>
          <Icon name="add" size={16} />
          Add a model
        </Button>
      }
    >
      {ai.providers.length === 0 && !form && (
        <Row className="tw:py-3">
          {showGlen && <img src="/glen-wave.svg" alt="Glen the gator holding up a gold coin" width={72} />}
          <RowName name={<b>No model connected yet.</b>} sub="gmoney works fine without one. When you want help, run a model at home or bring a cloud key." />
        </Row>
      )}
      {mine.map((p) => (
        <div key={p.id} className={ROW_LINE}>
          <div className="tw:flex tw:min-h-[52px] tw:flex-wrap tw:items-center tw:gap-2 tw:py-1 tw:pr-2 tw:pl-4">
            <RowName
              name={
                <span title={p.base_url}>
                  {p.name} {p.shared && <Tag>Shared with everyone</Tag>}
                </span>
              }
              sub={`${p.models?.length ? (p.models.length === 1 ? p.models[0] : `${p.models.length} models`) : "no models yet"}${p.location ? ` · ${where(p.location).toLowerCase()}` : ""}${p.has_key ? " · key saved" : ""}`}
            />
            {results[p.id]?.ok && <Tag plain tone="good">Connected</Tag>}
            <Button variant="outline" size="control" aria-label="Test connection" title="Test connection" disabled={!!testing} onClick={() => test(p.id)}>
              {testing === p.id ? "Testing…" : "Test"}
            </Button>
            <RowMenu label={`More for ${p.name}`} items={[{ label: "Configure", onSelect: () => setForm({ id: p.id, name: p.name, kind: p.adapter, url: p.base_url, key: "", replaceKey: !p.has_key, hasKey: p.has_key }) }]} />
          </div>
          <div className="tw:px-4 tw:pb-2 tw:empty:hidden">
            {results[p.id] && (
              <div className={results[p.id].ok ? "sub" : "sub error-text"} role="status">
                {results[p.id].message}
                {results[p.id].ok && results[p.id].ratings && <ConnectSummary ai={ai} model={results[p.id].model ?? ""} ratings={results[p.id].ratings!} />}
              </div>
            )}
            {speeds[p.id] && <SpeedLine s={speeds[p.id]} />}
            <Suggest ai={ai} provider={p} onPick={onPick} />
            {isOllama(p) && hw && <LocalModel provider={p} hw={hw} measured={speeds[p.id]?.checking === false} notify={notify} onDownloaded={(model) => { reloadHw(); return test(p.id, model); }} />}
          </div>
        </div>
      ))}
      {others.length > 0 && <div className={cn(ROW_LINE, "tw:px-4 tw:py-2 tw:text-xs tw:font-semibold tw:text-muted-foreground")}>Shared with you</div>}
      {others.map((p) => (
        <div key={p.id} className={ROW_LINE}>
          <div className="tw:flex tw:min-h-[52px] tw:flex-wrap tw:items-center tw:gap-2 tw:py-1 tw:pr-2 tw:pl-4">
            <RowName
              name={p.name}
              sub={`Shared by ${p.shared_by ?? "someone who has since left"}${p.location ? ` · ${where(p.location).toLowerCase()}` : ""}${p.models?.length ? ` · ${p.models.join(", ")}` : ""}. You can use it but never see its key; its owner pays for any cloud use.`}
            />
            {ai.serverOwner && (
              <Button
                variant="ghost"
                size="control"
                onClick={() => {
                  if (confirm(`Remove ${p.name}, shared by ${p.shared_by ?? "someone who has left"}, for everyone on this server? This can't be undone.`)) remove(p);
                }}
              >
                Remove
              </Button>
            )}
          </div>
          <div className="tw:px-4 tw:pb-2 tw:empty:hidden">
            <Suggest ai={ai} provider={p} onPick={onPick} />
          </div>
        </div>
      ))}
      {form && !form.id && form.preset === null && !form.custom && (
        <div className="tw:px-4 tw:py-3">
          <b>Add a model</b> <span className="sub">Where does it run?</span>
          <div className="ai-presets">
            {[...(hw?.ollama ? [{ id: "ollama-found", label: "Ollama on your network", kind: "openai" as const, name: "Ollama", url: `${hw.ollama.baseUrl}/v1`, local: true, hint: `Found at ${hw.ollama.baseUrl}` }] : []), ...PRESETS.filter((p) => !(hw?.ollama && p.local && p.url === `${hw.ollama.baseUrl}/v1`))].map((p) => (
              <button key={p.id} onClick={() => setForm({ ...form, preset: p, kind: p.kind, name: p.name, url: p.url })}>
                <b>{p.label}</b>
                <span className="sub">{p.hint}</span>
                <span className={`ai-badge ${p.local ? "network" : "cloud"}`}>{p.local ? "On your network" : "Cloud"}</span>
              </button>
            ))}
            <button onClick={() => setForm({ ...form, custom: true })}>
              <b>Something else</b>
              <span className="sub">Any OpenAI-compatible address</span>
            </button>
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
      {form && (form.id || form.preset || form.custom) && (
        <div className="tw:px-4 tw:py-3">
          <b>{form.id ? `Configure ${configuring?.name ?? "model"}` : form.preset ? `Add ${form.preset.label}` : "Add a model"}</b>
          <div className="ai-form">
            {(form.id || form.custom) && (
              <>
                <label htmlFor="ai-kind">Kind</label>
                <select id="ai-kind" value={form.kind} disabled={!!form.id} onChange={(e) => setForm({ ...form, kind: e.target.value as "openai" | "anthropic" })}>
                  <option value="openai">OpenAI-compatible (Ollama, LM Studio, OpenAI, OpenRouter…)</option>
                  <option value="anthropic">Anthropic</option>
                </select>
              </>
            )}
            <label htmlFor="ai-name">Name</label>
            <input id="ai-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ollama on my Mac" />
            {(form.id || form.custom || form.preset?.local) && (
              <>
                <label htmlFor="ai-url">Address</label>
                <input id="ai-url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="http://ollama:11434/v1" />
              </>
            )}
            {!(form.preset?.local) && <label htmlFor="ai-key">Key</label>}
            {form.preset?.local ? null : form.hasKey && !form.replaceKey ? (
              <div>
                Key saved ·{" "}
                <button className="link" onClick={() => setForm({ ...form, replaceKey: true })}>
                  Replace
                </button>{" "}
                ·{" "}
                <button
                  className="link"
                  onClick={async () => {
                    try {
                      apply(await api.saveAiProvider({ clearKey: true }, form.id));
                      setForm({ ...form, hasKey: false, replaceKey: true });
                    } catch (e) {
                      notify((e as Error).message, "trouble");
                    }
                  }}
                >
                  Remove
                </button>
              </div>
            ) : (
              <div>
                <input id="ai-key" type="password" autoComplete="off" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} placeholder={form.preset ? `Paste your ${form.preset.label} key` : "optional for models on your network"} />
                {form.preset?.keyUrl && (
                  <div className="sub">
                    No key yet?{" "}
                    <a href={form.preset.keyUrl} target="_blank" rel="noreferrer">
                      Make one on {form.preset.label}'s site
                    </a>
                    , then paste it here. It's stored encrypted and never shown again.
                  </div>
                )}
              </div>
            )}
            {configuring && (
              <>
                <span>Share</span>
                <div>
                  <span className="row" style={{ justifyContent: "flex-start" }}>
                    <Toggle
                      on={configuring.shared}
                      label="Share with everyone on this server"
                      onChange={async (on) => {
                        try {
                          apply(await api.setAiProviderShared(configuring.id, on));
                        } catch (e) {
                          notify((e as Error).message, "trouble");
                        }
                      }}
                    />
                    <span>with everyone on this server</span>
                  </span>
                  <div className="sub">
                    Anyone signed in here can use it for their features but never sees its key.{" "}
                    {configuring.location === "cloud" ? "What a cloud key costs stays with you." : ""} Stop sharing any time.
                  </div>
                  {configuring.shared && <Usage id={configuring.id} />}
                </div>
              </>
            )}
          </div>
          <p className="sub" hidden={!!form.preset}>gmoney decides "on your network" from the address (this computer, your home network, Tailscale). Test connection sends a fixed "reply with OK" and none of your data. A saved key is never shown again. Models are set up once for the whole server, so changes here can't be undone with Undo.</p>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            {configuring && (
              <button
                onClick={() => {
                  if (confirm(`Remove ${configuring.name}? Features using it will say it is gone until another model is chosen. This can't be undone.`)) {
                    setForm(null);
                    remove(configuring);
                  }
                }}
              >
                Remove
              </button>
            )}
            {form.preset && (
              <button className="link" style={{ marginRight: "auto" }} onClick={() => setForm({ ...form, custom: true, preset: undefined })}>
                Change the address
              </button>
            )}
            <button onClick={() => setForm(null)}>{form.id ? "Close" : "Cancel"}</button>
            <button className="primary" disabled={busy || !form.name.trim() || !form.url.trim() || (!!form.preset && !form.preset.local && !form.key.trim())} onClick={save}>
              Save and test
            </button>
          </div>
        </div>
      )}
    </Block>
  );
}

/** Calls and tokens per household for a model you share: household names only, never what was asked. */
function Usage({ id }: { id: string }) {
  const [u, setU] = useState<AiProviderUsage | null>(null);
  useEffect(() => {
    api.aiProviderUsage(id).then(setU).catch(() => {});
  }, [id]);
  if (!u) return null;
  const by = new Map<string, { calls: number; tokens: number }>();
  for (const r of u.usage) {
    const cur = by.get(r.household) ?? { calls: 0, tokens: 0 };
    by.set(r.household, { calls: cur.calls + r.calls, tokens: cur.tokens + r.tokensIn + r.tokensOut });
  }
  return (
    <div className="sub">
      Last 30 days, by household:{" "}
      {by.size === 0 ? "no use yet" : [...by].map(([h, v]) => `${h}: ${v.calls} calls, ${v.tokens.toLocaleString()} tokens`).join(" · ")}. Today across all households: {u.today.callsToday} calls.
    </div>
  );
}

/**
 * Models worth trying with a provider, one click to use for Ask Glen: the suggested cloud models, or for a provider on
 * your network the models it has. Hidden once Ask Glen uses this provider.
 */
function Suggest({ ai, provider, onPick }: { ai: AiState; provider: AiProvider; onPick: (feature: string, providerId: string, model: string) => void }) {
  const owner = useIsOwner();
  const ask = ai.features.find((f) => f.id === "ask" && f.available);
  if (!owner || !ask || !provider.usable || ask.providerId === provider.id) return null;
  const listed = provider.models ?? [];
  // A suggestion the provider says it doesn't have is left out; with no list yet, suggestions show as they are.
  const options = provider.suggested.length
    ? provider.suggested.filter((s) => !listed.length || listed.some((m) => sameModel(m, s.model)))
    : provider.location === "network"
      ? listed.slice(0, 3).map((m) => ({ model: m, why: "" }))
      : [];
  if (!options.length) return null;
  return (
    <div className="sub ai-suggest">
      Use for {ask.name}:{" "}
      {options.map((o, i) => (
        <span key={o.model}>
          {i > 0 && " · "}
          <button className="link" onClick={() => onPick(ask.id, provider.id, o.model)}>
            {o.model}
          </button>
          {o.why && ` (${o.why})`}
        </span>
      ))}
    </div>
  );
}

function SpeedLine({ s }: { s: SpeedState }) {
  if (s.checking) return <div className="sub" role="status">Checking how fast {s.model} answers… on a slow computer this takes up to a minute.</div>;
  return (
    <div className={s.level === "too_slow" ? "ai-warn" : "sub"} role="status">
      <b>Speed:</b> {s.message}
    </div>
  );
}

const hwLine = (hw: AiHardware) =>
  `${gb(hw.memoryBytes)} of memory · ${hw.cores} cores${hw.cpuModel ? ` (${hw.cpuModel})` : ""} · ${hw.gpu === null ? "no graphics card found yet (Ollama says once a model runs)" : hw.gpu ? "graphics card in use" : "no graphics card in use"}`;

/** The same on one line; the processor and what's still unknown are behind "Why". */
const hwShort = (hw: AiHardware) => `${gb(hw.memoryBytes)} · ${hw.cores} cores · ${hw.gpu ? "graphics card in use" : hw.gpu === null ? "no graphics card found" : "no graphics card in use"}`;

/** The hardware advice behind a button: one line says enough until it's wanted. */
function Why({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="control" aria-expanded={open} onClick={() => setOpen(!open)}>
        Why
      </Button>
      {open && <div className="tw:basis-full tw:pb-2 tw:text-xs tw:text-muted-foreground">{children}</div>}
    </>
  );
}

const TOO_SLOW = "Too slow for a useful local model";

/** This computer, inside a local Ollama's row: what it can run, and the one download that suits it until it's there. */
function LocalModel({ provider, hw, measured, notify, onDownloaded }: { provider: AiProvider; hw: AiHardware; measured: boolean; notify: Notify; onDownloaded: (model: string) => Promise<void> }) {
  const [pull, setPull] = useState<{ model: string; done: number; total: number; status: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const owner = useIsOwner();
  const s = hw.suggested;
  const have = !!s && (hw.suggestedInstalled || (provider.models ?? []).some((m) => sameModel(m, s.name)));

  const download = async (model: string) => {
    const ctl = new AbortController();
    abort.current = ctl;
    setPull({ model, done: 0, total: 0, status: "Starting…" });
    let finished = false;
    try {
      await postEvents(
        "/ai/ollama/pull",
        { model, baseUrl: provider.base_url },
        (type, data) => {
          if (type === "progress") setPull({ model, done: data.completed ?? 0, total: data.total ?? 0, status: data.status });
          else if (type === "error") throw new Error(data.error);
          else if (type === "done") finished = true;
        },
        ctl.signal,
      );
    } catch (e) {
      if (!ctl.signal.aborted) notify((e as Error).message, "trouble");
    } finally {
      setPull(null);
    }
    if (finished) {
      notify(`Downloaded ${model}. It's ready to choose under Features.`, "done");
      await onDownloaded(model);
    }
  };

  return (
    <div className="ai-local">
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        <div className="sub tw:min-w-0 tw:flex-1">
          <b>This computer:</b> {hwShort(hw)}
          {!measured && hw.tooSlow && <div className="tw:text-warning">{TOO_SLOW}</div>}
        </div>
        {/* Once the speed is measured, that line above says it better than a guess from the hardware. */}
        <Why>
          {hwLine(hw)}
          {/* Once the speed is measured, that says it better than a guess from the hardware. */}
          {!measured && `. ${hw.advice}`}
        </Why>
      </div>
      {hw.ollamaElsewhere && !measured && <div className="sub">Ollama runs outside gmoney's container here, so these numbers may not describe its computer. Test connection measures its real speed.</div>}
      {owner && s && !have && (
        <div className="row" style={{ marginTop: 6 }}>
          <div className="grow">
            {pull ? (
              <>
                <div className="ai-progress" role="progressbar" aria-label={`Downloading ${pull.model}`} aria-valuenow={pull.total ? Math.round((pull.done / pull.total) * 100) : undefined}>
                  <i style={{ width: `${pull.total ? Math.round((pull.done / pull.total) * 100) : 5}%` }} />
                </div>
                <span className="sub">{pull.total ? `Downloading ${pull.model}: ${gb(pull.done)} of ${gb(pull.total)}` : pull.status}</span>
              </>
            ) : (
              <span className="sub">
                {hw.tooSlow ? "If you want to find out anyway: " : "Suggested for this computer: "}
                <b>{s.name}</b>, about {gb(s.approxBytes)}. Nothing downloads without your click.
              </span>
            )}
          </div>
          {pull ? (
            <button onClick={() => abort.current?.abort()}>Stop</button>
          ) : (
            <button className={hw.tooSlow ? "" : "primary"} onClick={() => download(s.name)}>
              {hw.tooSlow ? "Try it anyway" : `Download ${s.name}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Before any local Ollama is connected: what this computer can run, and the one-click connect when Ollama is found. */
function ThisComputer({ hw, notify, onAdded }: { hw: AiHardware; notify: Notify; onAdded: (s: AiState) => void }) {
  const connectOllama = async () => {
    if (!hw.ollama) return;
    try {
      onAdded(await api.saveAiProvider({ name: "Ollama", adapter: "openai", baseUrl: `${hw.ollama.baseUrl}/v1` }));
    } catch (e) {
      notify((e as Error).message, "trouble");
    }
  };
  return (
    <Block title="This computer">
      <Row>
        <RowName name={hwShort(hw)} sub={hw.tooSlow ? TOO_SLOW : undefined} tone="warn" />
        <Why>
          {hwLine(hw)}. {hw.advice}
          {!hw.ollama && !hw.tooSlow && hw.class !== "cloud" && " No Ollama found. The README's \"Run a model at home\" shows the optional Compose service, or the native Ollama app on a Mac."}
        </Why>
      </Row>
      {hw.ollama && (
        <Row>
          <RowName name={`Ollama ${hw.ollama.version} found at ${hw.ollama.baseUrl}.`} />
          <Button variant="outline" size="control" onClick={connectOllama}>
            Connect it
          </Button>
        </Row>
      )}
    </Block>
  );
}

function Features({ ai, apply, notify, runEval, running, stopEval, pick }: { ai: AiState; apply: (s: AiState) => void; notify: Notify; runEval: RunEval; running: EvalProgress | null; stopEval: () => void; pick: FeaturePick | null }) {
  const [anyway, setAnyway] = useState<{ feature: AiFeature; body: Record<string, unknown>; message: string } | null>(null);
  const [asking, setAsking] = useState<{ feature: AiFeature; provider: AiProvider; model: string | null } | null>(null);
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  useEffect(() => {
    const f = pick && ai.features.find((x) => x.id === pick.feature);
    if (pick && f) choose(f, pick.providerId, pick.model);
    // Only a new pick runs this; the feature list changing must not choose again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick?.n]);

  const choose = async (f: AiFeature, providerId: string | null, chosen: string | null) => {
    // The built-in test runs on the model it started with; changing the feature's model mid-run would mislabel it.
    if (running?.feature === f.id) {
      notify(`Wait for the built-in test on ${running.model} to finish, or stop it, before changing ${f.name}'s model.`, "info");
      return;
    }
    const provider = ai.providers.find((p) => p.id === providerId);
    // A model is never picked for the person: suggestions show first in the list and on the model's row, and they choose.
    // (Only a provider with a single model has nothing to choose between.)
    const model = chosen ?? (provider && providerId !== f.providerId && provider.models?.length === 1 ? provider.models[0] : null);
    // A cloud provider (or a feature that now shares more) needs permission first.
    if (provider?.location === "cloud" && !(f.providerId === provider.id && f.consented)) {
      setAsking({ feature: f, provider, model });
      return;
    }
    await send(f, { providerId, model });
  };
  const send = async (f: AiFeature, body: Record<string, unknown>) => {
    try {
      apply(await api.setAiFeature(f.id, { ...body, version: f.version ?? undefined }));
    } catch (e) {
      // Advice, never a block: a model rated Not recommended asks once before it is switched on.
      if (e instanceof ApiError && e.body?.code === "not_recommended") setAnyway({ feature: f, body, message: e.message });
      else notify((e as Error).message, "trouble");
    }
  };

  return (
    <Block title="Features" hint="Each one that uses a model is off until you switch it on.">
      {ai.features.map((f) => {
        const provider = ai.providers.find((p) => p.id === f.providerId);
        const mine = running?.feature === f.id ? running : null;
        const left = mine && mine.done > 0 && mine.total ? ((now - mine.startedAt) / mine.done) * (mine.total - mine.done) : null;
        return (
          <div key={f.id} className={cn(ROW_LINE, "tw:py-2 tw:pr-2 tw:pl-4")}>
            <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
              <RowName
                name={
                  <span title={f.purpose}>
                    {f.name} {f.note && <Tag>{f.note}</Tag>}
                  </span>
                }
              />
              {/* On a phone the two get the whole width, one above the other. */}
              <div className="tw:flex tw:w-[400px] tw:max-w-full tw:items-start tw:gap-2 tw:max-lg:w-full tw:max-lg:flex-col tw:max-lg:items-stretch tw:max-lg:[&>.model-picker]:flex-none">
              <select className={cn(FIELD, "tw:max-w-44 tw:max-lg:max-w-full")} aria-label={`Model provider for ${f.name}`} id={`ai-p-${f.id}`} disabled={!!mine} title={mine ? "The built-in test is running on this model" : undefined} value={f.providerId ?? ""} onChange={(e) => choose(f, e.target.value || null, null)}>
                <option value="">Choose a provider</option>
                {f.providerId && !provider && <option value={f.providerId}>{f.providerName ?? "A model"} (no longer shared)</option>}
                {ai.providers.filter((p) => p.usable).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({where(p.location)})
                  </option>
                ))}
              </select>
              <ModelPicker id={`ai-m-${f.id}`} provider={provider} value={f.model} disabled={!!mine || !f.providerId} title={mine ? "The built-in test is running on this model" : undefined} onChange={(m) => choose(f, f.providerId, m)} />
              </div>
              {f.available ? (
                <Toggle on={f.enabled} disabled={!f.providerId || !f.model} label={`${f.name} on or off`} title={!f.providerId || !f.model ? "Choose a model first" : undefined} onChange={(on) => send(f, { enabled: on })} />
              ) : (
                <span className="tw:text-xs tw:text-muted-foreground">Not available yet</span>
              )}
            </div>
            {f.providerUnavailable && (
              <p className="error-text" role="status">
                {f.providerName ?? "The model this feature used"} is no longer shared with this household, so {f.name} can't run. Choose another model above.
              </p>
            )}
            {!f.providerUnavailable && f.providerSharedBy && (
              <div className="sub">
                Shared by {f.providerSharedBy}.{provider?.location === "cloud" ? " Agreeing to send your data to a cloud model is still your household's own choice." : ""}
              </div>
            )}
            {f.available &&
              (mine ? (
                <div role="status">
                  <div className="tw:flex tw:items-center tw:gap-2">
                    <div className="ai-progress" style={{ marginTop: 0 }}>
                      <i style={{ width: mine.total ? `${Math.max(3, (100 * mine.done) / mine.total)}%` : "3%" }} />
                    </div>
                    <Button variant="outline" size="control" onClick={stopEval}>
                      Stop
                    </Button>
                  </div>
                  <span className="sub">
                    Testing {mine.model}: {mine.total ? `question ${Math.min(mine.done + 1, mine.total)} of ${mine.total}` : "starting"} · {duration(now - mine.startedAt)} so far
                    {mine.waitUntil && mine.waitUntil > now
                      ? ` · waiting for the rate limit, trying again in ${duration(mine.waitUntil - now)}`
                      : left != null
                        ? ` · about ${duration(left)} left`
                        : mine.total
                          ? " · waiting for the first answer (slow models take a minute or more each)"
                          : ""}
                  </span>
                </div>
              ) : (
                <div className="sub">
                  <RatingBadge r={f.rating} /> {f.rating.why}
                  {f.providerId && f.model && (
                    <>
                      {" "}
                      <button type="button" className="link" disabled={!!running} onClick={() => runEval(f.id, f.providerId!, f.model!)}>
                        Run the built-in test
                      </button>
                    </>
                  )}
                </div>
              ))}
            <details className="ai-details">
              <summary>What it shares ({f.dataClasses.length} kinds of data)</summary>
              <ul>
                {f.dataClasses.map((d) => (
                  <li key={d.id} title={d.example}>
                    {d.label}
                  </li>
                ))}
              </ul>
              <div className="sub">Never sent: {ai.neverSent.join(", ")}.</div>
              <div style={{ marginTop: 8 }}>
                {preview[f.id] ? (
                  <button className="link" onClick={() => setPreview(({ [f.id]: _, ...rest }) => rest)}>
                    Hide the request
                  </button>
                ) : (
                  <button
                    className="link"
                    onClick={async () => {
                      const r = await api.aiPreview(f.id).catch((e) => ({ request: null, note: (e as Error).message, dataClasses: [] }));
                      setPreview((p) => ({ ...p, [f.id]: r.request ? JSON.stringify(r.request, null, 2) : (r.note ?? "") }));
                    }}
                  >
                    Preview a request
                  </button>
                )}
              </div>
              {preview[f.id] && <div className="ai-mono">{preview[f.id]}</div>}
            </details>
          </div>
        );
      })}
      {LOCAL_FEATURES.map((l) => {
        const on = ai.settings[l.key] !== "off";
        return (
          <Row key={l.key} className="tw:flex-nowrap">
            <RowName name={<span title={l.purpose}>{l.name}</span>} sub={on ? "Built in" : `Built in · ${l.off}`} />
            <Toggle
              on={on}
              label={`${l.name} on or off`}
              onChange={async (v) => {
                try {
                  apply(await api.setLocalAi(l.key, v));
                } catch (e) {
                  notify((e as Error).message, "trouble");
                }
              }}
            />
          </Row>
        );
      })}
      <Row className="tw:text-xs tw:text-muted-foreground">Watching for subscriptions and odd charges, and category guesses from a model, come in later updates.</Row>
      {anyway && (
        <Modal label="Turn it on anyway?" onClose={() => setAnyway(null)}>
          <div className="modal add-account">
            <header>
              <h1>Turn it on anyway?</h1>
            </header>
            <p>{anyway.message}</p>
            <p className="sub">This is advice, not a block. You can switch it off again any time.</p>
            <footer>
              <button onClick={() => setAnyway(null)}>Not now</button>
              <button
                className="primary"
                onClick={async () => {
                  const a = anyway;
                  setAnyway(null);
                  await send(a.feature, { ...a.body, acceptRating: true });
                }}
              >
                Turn it on anyway
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {asking && (
        <Modal label={`Let ${asking.feature.name} use ${asking.provider.name}?`} onClose={() => setAsking(null)}>
          <div className="modal add-account">
            <header>
              <h1>
                Let {asking.feature.name} use {asking.provider.name}? <WhereBadge loc="cloud" />
              </h1>
            </header>
            <p>{asking.provider.name} runs outside your home. To work, this feature sends it:</p>
            <ul>
              {asking.feature.dataClasses.map((d) => (
                <li key={d.id}>{d.label}</li>
              ))}
            </ul>
            <p>
              <b>Never sent:</b> {ai.neverSent.join(", ")}.
            </p>
            <p className="sub">What the provider does with it is up to them. You'll be asked again if this feature ever starts sending more. You can read every call under Activity.</p>
            <footer>
              <button onClick={() => setAsking(null)}>Not now</button>
              <button
                className="primary"
                onClick={async () => {
                  const a = asking;
                  setAsking(null);
                  await send(a.feature, { providerId: a.provider.id, model: a.model, consent: true });
                }}
              >
                Allow
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </Block>
  );
}

/** After a good connection test: how well this model suits each feature, in one line per rating. */
function ConnectSummary({ ai, model, ratings }: { ai: AiState; model: string; ratings: Record<string, AiRating> }) {
  const names = (r: AiRating["rating"]) => ai.features.filter((f) => ratings[f.id]?.rating === r).map((f) => f.name);
  const parts = ([["good", "Good for"], ["okay", "Okay for"], ["not_recommended", "Not recommended"]] as const).flatMap(([r, label]) => (names(r).length ? [`${label}: ${names(r).join(", ")}`] : []));
  const unrated = names("unrated");
  if (!parts.length && !unrated.length) return null;
  return (
    <div>
      {model && <b>{model}: </b>}
      {parts.length ? `${parts.join(". ")}.` : ""} {unrated.length ? `Not rated yet for ${unrated.join(", ")}; the built-in test under Features finds out, on made-up data.` : ""}
    </div>
  );
}

/** Settings → AI → Test results, folded away: the built-in test's results for each model, next to the published benchmarks. */
function TestResults({ ai, tick, running, runEval, stopEval }: { ai: AiState; tick: number; running: EvalProgress | null; runEval: RunEval; stopEval: () => void }) {
  const [data, setData] = useState<{ runs: AiEvalRun[]; benchmarks: AiBenchmark[] } | null>(null);
  // Try any model here without changing which one a feature uses.
  const testable = ai.features.filter((f) => f.available);
  const usable = ai.providers.filter((p) => p.usable);
  const [featureChoice, setFeatureId] = useState("");
  const [providerChoice, setProviderId] = useState("");
  const [modelChoice, setModel] = useState<string | null>(null);
  // What's chosen, or else a sensible default; worked out on each render so a provider added or removed since the page
  // opened is never a stale choice.
  const feature = testable.find((f) => f.id === featureChoice) ?? testable[0];
  const featureId = feature?.id ?? "";
  const providerId = usable.some((p) => p.id === providerChoice) ? providerChoice : usable.some((p) => p.id === feature?.providerId) ? feature!.providerId! : (usable[0]?.id ?? "");
  const model = providerChoice === providerId ? modelChoice : feature?.providerId === providerId ? (feature?.model ?? null) : null;
  // Opens by itself when a run starts, so its row can be watched filling in; the person can still fold it.
  const [open, setOpen] = useState(false);
  const runningNow = !!running;
  useEffect(() => {
    if (runningNow) setOpen(true);
  }, [runningNow]);
  useEffect(() => {
    api.aiEvals().then((r) => setData({ runs: r.runs, benchmarks: r.benchmarks.results })).catch(() => {});
  }, [tick]);
  if (!data) return null;
  const names = new Map(ai.providers.map((p) => [p.id, p.name]));
  const feat = (id: string) => ai.features.find((f) => f.id === id)?.name ?? id;
  const count = data.runs.length + data.benchmarks.length + (running ? 1 : 0);
  const live = running?.sofar;
  return (
    <details className={cn(ROW_LINE, "ai-fold")} open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <b>Test results</b> <span className="sub">{data.runs.length ? `${data.runs.length} run${data.runs.length === 1 ? "" : "s"}` : "none yet"}</span>
      </summary>
      <p className="sub">The built-in test asks about forty questions about a made-up household, so it is safe on any provider. Testing a model here doesn't change which one a feature uses. Benchmarks are dated runs by the project's maintainer that ship with the app{data.benchmarks.length ? "" : "; none have been run so far"}.</p>
      {testable.length > 0 && usable.length > 0 && (
        <div className="ai-runform">
          {testable.length > 1 && (
            <select aria-label="Feature to test" value={featureId} disabled={!!running} onChange={(e) => setFeatureId(e.target.value)}>
              {testable.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="Provider to test"
            value={providerId}
            disabled={!!running}
            onChange={(e) => {
              setProviderId(e.target.value);
              setModel(null);
            }}
          >
            {usable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({where(p.location)})
              </option>
            ))}
          </select>
          <ModelPicker
            id="ai-test-model"
            provider={usable.find((p) => p.id === providerId)}
            value={model}
            disabled={!!running}
            onChange={(m) => {
              setProviderId(providerId);
              setModel(m);
            }}
          />
          {running ? (
            <button onClick={stopEval}>Stop the test</button>
          ) : (
            <button className="primary" disabled={!featureId || !providerId || !model} title={!model ? "Choose a model first" : undefined} onClick={() => runEval(featureId, providerId, model!)}>
              {data.runs.length ? "Run another test" : "Run the test"}
            </button>
          )}
        </div>
      )}
      {count > 0 && (
        <table className="ai-calls">
          <thead>
            <tr>
              <th>Feature</th>
              <th>Model</th>
              <th>Right</th>
              <th>Confidently wrong</th>
              <th>Invalid</th>
              <th>Timed out</th>
              <th>Speed</th>
              <th>Tokens</th>
              <th>Per 100</th>
            </tr>
          </thead>
          <tbody>
            {running && (
              <tr className="live">
                <td>{feat(running.feature)}</td>
                <td>
                  {running.model} <span className="sub">({names.get(running.providerId) ?? "running"}, running: {running.done} of {running.total || "…"}{running.waitUntil && running.waitUntil > Date.now() ? ", waiting for the rate limit" : ""})</span>
                </td>
                <td>{live ? pct(live.accuracy) : "…"}</td>
                <td>{live ? pct(live.confidentWrong) : "…"}</td>
                <td>{live ? pct(live.invalid) : "…"}</td>
                <td>{live ? pct(live.timedOut ?? 0) : "…"}</td>
                <td>{live ? `${secs(live.p50Ms)} · ${secs(live.p95Ms)}` : "…"}</td>
                <td>{live ? `${live.tokensIn} / ${live.tokensOut}` : "…"}</td>
                <td>{live ? costLabel(live.costPer100, ai.providers.find((p) => p.id === running.providerId)?.location) : "…"}</td>
              </tr>
            )}
            {data.runs.map((r) => (
              <tr key={r.id}>
                <td>{feat(r.feature)}</td>
                <td>
                  {r.model} <span className="sub">({names.get(r.providerId ?? "") ?? "removed"}, {showDate(r.startedAt)})</span>
                </td>
                <td>{pct(r.metrics.accuracy)}</td>
                <td>{pct(r.metrics.confidentWrong)}</td>
                <td>{pct(r.metrics.invalid)}</td>
                <td>{r.metrics.timedOut == null ? "–" : pct(r.metrics.timedOut)}</td>
                <td>{secs(r.metrics.p50Ms)} · {secs(r.metrics.p95Ms)}</td>
                <td>{r.metrics.tokensIn} / {r.metrics.tokensOut}</td>
                <td>{costLabel(r.metrics.costPer100, r.location)}</td>
              </tr>
            ))}
            {data.benchmarks.map((b) => (
              <tr key={`${b.class}-${b.model}-${b.feature}`} className="dim">
                <td>{feat(b.feature)}</td>
                <td>
                  {CLASS_NAME[b.class]} <span className="sub">(benchmark: {b.model}, {showDate(b.date.slice(0, 10))})</span>
                </td>
                <td>{pct(b.metrics.accuracy)}</td>
                <td>{pct(b.metrics.confidentWrong)}</td>
                <td>{pct(b.metrics.invalid)}</td>
                <td>{b.metrics.timedOut == null ? "–" : pct(b.metrics.timedOut)}</td>
                <td>{secs(b.metrics.p50Ms)} · {secs(b.metrics.p95Ms)}</td>
                <td>{b.metrics.tokensIn} / {b.metrics.tokensOut}</td>
                <td>{costLabel(b.metrics.costPer100, b.class.endsWith("cloud") ? "cloud" : "network")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}

/** How often the open Activity list checks for new calls (a running test or Ask Glen adds them as you watch). */
const ACTIVITY_POLL_MS = 3000;

function Activity({ ai, apply, notify, running }: { ai: AiState; apply: (s: AiState) => void; notify: Notify; running: boolean }) {
  const owner = useIsOwner();
  const [calls, setCalls] = useState<AiCall[]>([]);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<AiCall | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    api.aiCalls().then((c) => { setCalls(c); setMore(c.length === 20); }).catch(() => {});
  }, [ai.providers.length]);
  // Calls are logged once finished and never change, so new ones go on top of what is already loaded (older pages stay).
  useEffect(() => {
    if (!shown) return;
    let live = true;
    const refresh = () => {
      if (document.hidden) return;
      api
        .aiCalls()
        .then((c) => {
          if (!live) return;
          setCalls((cur) => {
            const have = new Set(cur.map((x) => x.id));
            const fresh = c.filter((x) => !have.has(x.id));
            if (!fresh.length) return cur;
            // A whole page of new calls may have skipped some: start over from the newest.
            if (fresh.length === c.length && cur.length) {
              setMore(c.length === 20);
              return c;
            }
            return [...fresh, ...cur];
          });
        })
        .catch(() => {});
    };
    refresh();
    const t = setInterval(refresh, ACTIVITY_POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [shown, running]);
  const names = new Map(ai.providers.map((p) => [p.id, p.name]));
  const days = ai.settings.log_retention_days ?? "30";

  return (
    <details className={cn(ROW_LINE, "ai-fold")} onToggle={(e) => setShown((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <b>Activity</b> <span className="sub">{calls.length === 0 ? "no calls yet" : `last call ${showMoment(calls[0].started_at)}`}</span>
      </summary>
      <div className="row" style={{ justifyContent: "flex-start", marginTop: 6 }}>
        <label className="sub">
          Keep request and response text for{" "}
          <select
            disabled={!owner}
            value={days}
            onChange={async (e) => {
              try {
                apply(await api.setAiRetention(Number(e.target.value)));
              } catch (err) {
                notify((err as Error).message, "trouble");
              }
            }}
          >
            {[["0", "never"], ["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "a year"]].map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
            {!["0", "7", "30", "90", "365"].includes(days) && <option value={days}>{days} days</option>}
          </select>
        </label>
      </div>
      {calls.length === 0 ? (
        <p className="sub">No calls yet. Every call a feature or a connection test makes is listed here, including ones that were refused.</p>
      ) : (
        <table className="ai-calls">
          <thead>
            <tr>
              <th>When</th>
              <th>Feature</th>
              <th>Model</th>
              <th>Where</th>
              <th>Tokens in/out</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {calls.map((c) => (
              <tr key={c.id} className="pick" tabIndex={0} onClick={() => api.aiCall(c.id).then(setOpen)} onKeyDown={(e) => e.key === "Enter" && api.aiCall(c.id).then(setOpen)}>
                <td>{showMoment(c.started_at)}</td>
                <td>{c.feature === "test" ? "Test" : c.feature}</td>
                <td>{c.model ?? names.get(c.provider_id ?? "") ?? "–"}</td>
                <td>{c.location ? <WhereBadge loc={c.location} /> : "–"}</td>
                <td>{c.tokens_in != null ? `${c.tokens_in} / ${c.tokens_out ?? 0}` : "–"}</td>
                <td className={c.status === "ok" ? "" : "error-text"}>{c.status === "ok" ? "ok" : c.error ?? c.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {more && (
        <button className="link" onClick={() => api.aiCalls(calls[calls.length - 1].started_at).then((c) => { setCalls([...calls, ...c]); setMore(c.length === 20); })}>
          Show older
        </button>
      )}
      {open && (
        <div style={{ borderTop: "1px solid var(--line)", marginTop: 8, paddingTop: 8 }}>
          <div className="sub">
            Data classes sent: {open.data_classes.length ? open.data_classes.join(", ") : "none"}
            {open.cost_estimate != null && ` · est. cost $${open.cost_estimate.toFixed(5)}`}
            {open.body_expires_at && ` · text is cleared on ${showDate(open.body_expires_at)}`}
          </div>
          {open.request_body || open.response_body ? (
            <div className="row" style={{ alignItems: "flex-start" }}>
              <div className="grow">
                <b>Request</b>
                <div className="ai-mono">{pretty(open.request_body)}</div>
              </div>
              <div className="grow">
                <b>Response</b>
                <div className="ai-mono">{pretty(open.response_body)}</div>
              </div>
            </div>
          ) : (
            <p className="sub">The text of this call isn't kept (it was cleared, or you chose not to keep it). The summary stays.</p>
          )}
          <button className="link" onClick={() => setOpen(null)}>
            Close
          </button>
        </div>
      )}
      <p className="sub">Text is kept for 0 to 365 days (0: never kept); the summary rows stay.</p>
    </details>
  );
}

// ----- the model picker: searchable, with prices where the provider reports them -----

/** Live model lists with prices, fetched once per provider while the page is open (they carry no user data). */
const modelInfoCache = new Map<string, Promise<AiModelInfo[]>>();
const loadModelInfo = (providerId: string) => {
  let p = modelInfoCache.get(providerId);
  if (!p) {
    p = api
      .aiModels(providerId)
      .then((r) => r.info)
      .catch(() => {
        modelInfoCache.delete(providerId);
        return [];
      });
    modelInfoCache.set(providerId, p);
  }
  return p;
};

type PickerItem = { id: string; why?: string; price: string | null; typed?: boolean };

/** OpenRouter lists hundreds of models, so the list filters as you type. A name the list doesn't have can still be typed and kept with Enter. */
export function ModelPicker({ provider, value, onChange, disabled, title, id }: { provider: AiProvider | undefined; value: string | null; onChange: (model: string | null) => void; disabled?: boolean; title?: string; id?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [info, setInfo] = useState<AiModelInfo[] | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const moved = useRef(false);
  const pid = provider?.id;
  useEffect(() => {
    setInfo(null);
    if (!pid) return;
    let live = true;
    loadModelInfo(pid).then((r) => live && setInfo(r));
    return () => {
      live = false;
    };
  }, [pid]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const byId = new Map((info ?? []).map((m) => [m.id, m]));
  const ids = [...new Set([...(provider?.models ?? []), ...(info ?? []).map((m) => m.id)])].sort();
  const sug = (provider?.suggested ?? []).flatMap((x) => {
    const m = ids.find((i) => sameModel(i, x.model));
    return m ? [{ id: m, why: x.why }] : [];
  });
  const q = query.trim().toLowerCase();
  const item = (m: string, why?: string): PickerItem => ({ id: m, why, price: priceLabel(byId.get(m)) });
  const items: PickerItem[] = q ? ids.filter((m) => m.toLowerCase().includes(q)).map((m) => item(m)) : [...sug.map((s) => item(s.id, s.why)), ...ids.filter((m) => !sug.some((s) => s.id === m)).map((m) => item(m))];
  const typed = query.trim();
  const shown = items.slice(0, 200);
  // A name the list doesn't have can still be used: it is offered as the last row (the only one when nothing matches).
  if (typed && !ids.includes(typed)) shown.push({ id: typed, price: null, typed: true });
  const choose = (m: string | null) => {
    setOpen(false);
    setQuery("");
    if ((m ?? null) !== (value ?? null)) onChange(m);
  };
  const listId = `${id ?? "model"}-list`;
  const current = value ? priceLabel(byId.get(value)) : null;
  return (
    <div className="model-picker">
      <input
        id={id}
        role="combobox"
        aria-label="Model"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        title={title}
        placeholder={ids.length ? `Search ${ids.length} models` : "model name"}
        value={open ? query : (value ?? "")}
        onFocus={() => {
          moved.current = false;
          setOpen(true);
          setQuery("");
          setActive(0);
        }}
        onBlur={() => {
          setOpen(false);
          setQuery("");
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            moved.current = true;
            setActive((a) => Math.max(0, Math.min(a + 1, shown.length - 1)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            moved.current = true;
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            // Nothing typed and no arrow pressed: Enter just closes, rather than switching to the first model.
            if ((typed || moved.current) && shown[active]) choose(shown[active].id);
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") {
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {!open && current && <span className="model-price sub">{current === "free" ? "free" : `${current} per million tokens`}</span>}
      {open && (
        <ul className="model-list" id={listId} role="listbox" ref={listRef}>
          {shown.length === 0 && <li className="sub empty">This provider didn't list any models. Type a model name and press Enter.</li>}
          {shown.map((m, i) => (
            <li
              key={m.id}
              id={`${listId}-${i}`}
              data-i={i}
              role="option"
              aria-selected={m.id === value}
              className={`${i === active ? "active" : ""}${!q && sug.length > 0 && i === sug.length ? " first-all" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(m.id)}
            >
              <span className="grow">
                {m.typed ? `Use “${m.id}”` : m.id}
                {m.typed && <span className="sub"> · not in the provider's list</span>}
                {m.why && <span className="sub"> · suggested, {m.why}</span>}
              </span>
              {m.price && <span className="sub">{m.price}</span>}
            </li>
          ))}
          {items.length > 200 && <li className="sub empty">{items.length - 200} more: keep typing to narrow it down.</li>}
        </ul>
      )}
    </div>
  );
}
