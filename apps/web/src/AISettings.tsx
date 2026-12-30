import { useIsOwner } from "./access.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Block, Box, FIELD, ROW_LINE, Row, RowName, Tag } from "./settings/Block.tsx";
import { showDate, showMoment } from "./dates.ts";
import { RowMenu } from "./settings/RowMenu.tsx";
import { Icon } from "./Icons.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Modal } from "./ui/modal.tsx";
import { ApiError, api, postEvents, type AiCall, type AiFeature, type AiHardware, type AiProvider, type AiProviderUsage, type AiRating, type AiSpeed, type AiState } from "./api.ts";
import { RatingBadge, WhereBadge, gb, isOllama, pct, pretty, sameModel, where } from "./settings/aiText.tsx";
import { evalWatch, followEval, useEvalRun, type EvalStart, type Notify } from "./settings/evalRun.ts";
import { Assistants } from "./settings/Assistants.tsx";
import { ModelPicker } from "./settings/ModelPicker.tsx";
import { TestResults, type TestTarget } from "./settings/TestResults.tsx";
import { Toggle } from "./settings/Toggle.tsx";

export { ModelPicker };

type Preset = { id: string; label: string; kind: "openai" | "anthropic"; name: string; url: string; local: boolean; keyUrl?: string; hint?: string };
const PRESETS: Preset[] = [
  { id: "openai", label: "OpenAI", kind: "openai", name: "OpenAI", url: "https://api.openai.com/v1", local: false, keyUrl: "https://platform.openai.com/api-keys", hint: "Pay as you go" },
  { id: "anthropic", label: "Anthropic", kind: "anthropic", name: "Anthropic", url: "https://api.anthropic.com", local: false, keyUrl: "https://console.anthropic.com/settings/keys", hint: "Pay as you go" },
  { id: "openrouter", label: "OpenRouter", kind: "openai", name: "OpenRouter", url: "https://openrouter.ai/api/v1", local: false, keyUrl: "https://openrouter.ai/settings/keys", hint: "Many providers, one key" },
  { id: "ollama-stack", label: "Ollama (this stack)", kind: "openai", name: "Ollama (this stack)", url: "http://ollama:11434/v1", local: true, hint: "The optional Compose service" },
  { id: "ollama-mac", label: "Ollama on this computer", kind: "openai", name: "Ollama on this computer", url: "http://host.docker.internal:11434/v1", local: true, hint: "The Ollama app on the host" },
  { id: "lmstudio", label: "LM Studio", kind: "openai", name: "LM Studio", url: "http://host.docker.internal:1234/v1", local: true, hint: "On the host" },
];

/**
 * Settings → AI (docs/mockups/AISettings.dc.html): models (with this computer folded into a local Ollama's row),
 * features, connecting your own assistant, then test results and activity folded away. Nothing here sends your data anywhere; "Test connection" and the
 * speed check send fixed prompts with none. Glen shows only in the empty Models card, and only when no other Glen is
 * on the Settings screen.
 */
export function AiSettings({ notify, showGlen, manageTokens }: { notify: Notify; showGlen: boolean; /** Goes to Sign-in and tokens. */ manageTokens: () => void }) {
  const owner = useIsOwner();
  const [ai, setAi] = useState<AiState | null>(null);
  const [hw, setHw] = useState<AiHardware | null>(null);
  const evalRun = useEvalRun(notify, owner);
  const evalTick = evalWatch.tick;
  // "Use it for Ask Glen" from a model's row goes through the feature's own choose(), so a cloud model still asks first.
  const [pick, setPick] = useState<FeaturePick | null>(null);
  const [target, setTarget] = useState<TestTarget | null>(null);
  const load = useCallback(
    () =>
      api
        .ai()
        .then((s) => {
          setAi(s);
          return s;
        })
        .catch(() => null),
    [],
  );
  const loadHw = useCallback(() => api.aiHardware().then(setHw).catch(() => {}), []);
  useEffect(() => {
    load();
    loadHw();
  }, [load, loadHw]);
  // A finished test can change a model's rating.
  useEffect(() => {
    if (evalTick) load();
  }, [evalTick, load]);
  // While guesses are being made (or are about to be), the row follows along.
  const job = ai?.features.find((f) => f.id === "categorize");
  const busy = !!job?.enabled && !!job.guesses && !job.guesses.paused && (!!job.guesses.running || job.guesses.due);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [busy, load]);
  if (!ai) return <p className="tw:m-0 tw:text-muted-foreground" role="status">Loading…</p>;
  const apply = (s: AiState) => setAi({ providers: s.providers, features: s.features, neverSent: s.neverSent, settings: s.settings, serverOwner: s.serverOwner });
  const runEval = async (start: EvalStart) => (evalRun ? undefined : followEval(start));
  const usePick = (feature: string, providerId: string, model: string) => setPick((p) => ({ feature, providerId, model, n: (p?.n ?? 0) + 1 }));
  const stopEval = () => {
    api.stopAiEval().catch((e) => notify((e as Error).message, "trouble"));
  };
  const hasOllama = ai.providers.some((p) => p.mine && isOllama(p));
  return (
    <>
      <Models ai={ai} hw={hw} apply={apply} notify={notify} showGlen={showGlen} reloadHw={loadHw} onPick={usePick} />
      {hw && !hasOllama && <ThisComputer hw={hw} notify={notify} onAdded={(s) => { apply(s); loadHw(); }} />}
      {/* Features and tests are the household's, so its owners'; the models above are each person's own. */}
      <fieldset className="plain" disabled={!owner}>
        {!owner && <p className="tw:m-0 tw:text-muted-foreground">Only an owner of this household can change its AI features.</p>}
        <Features ai={ai} apply={apply} notify={notify} reload={load} test={(feature) => setTarget((t) => ({ feature, n: (t?.n ?? 0) + 1 }))} pick={pick} />
      </fieldset>
      {/* Tokens are each person's own, so this is outside the owners' fieldset. */}
      <Assistants notify={notify} manageTokens={manageTokens} />
      <Box>
        <fieldset className="plain" disabled={!owner}>
          <TestResults ai={ai} tick={evalTick} running={evalRun} start={runEval} stop={stopEval} use={usePick} reload={load} target={target} />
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

function Features({ ai, apply, notify, reload, test, pick }: { ai: AiState; apply: (s: AiState) => void; notify: Notify; reload: () => Promise<AiState | null>; test: (feature: string) => void; pick: FeaturePick | null }) {
  const [anyway, setAnyway] = useState<{ feature: AiFeature; body: Record<string, unknown>; message: string } | null>(null);
  const [asking, setAsking] = useState<Permission | null>(null);
  const [shares, setShares] = useState<Record<string, boolean>>({});
  const [preview, setPreview] = useState<Record<string, string>>({});

  useEffect(() => {
    const f = pick && ai.features.find((x) => x.id === pick.feature);
    if (pick && f) choose(f, pick.providerId, pick.model);
    // Only a new pick runs this; the feature list changing must not choose again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick?.n]);

  const choose = async (f: AiFeature, providerId: string | null, chosen: string | null) => {
    const provider = ai.providers.find((p) => p.id === providerId);
    // A model is never picked for the person: suggestions show first in the list and on the model's row, and they choose.
    // (Only a provider with a single model has nothing to choose between.)
    const model = chosen ?? (provider && providerId !== f.providerId && provider.models?.length === 1 ? provider.models[0] : null);
    // Changing the model of a feature that's on asks about a Not recommended one, as switching on does.
    const body = { providerId, model, ...(f.enabled && providerId && model ? { enabled: true } : {}) };
    // A cloud provider (or a feature that now shares more) needs permission first.
    if (provider?.location === "cloud" && !(f.uses.providerId === provider.id && f.consented)) {
      setAsking({ feature: f, provider, body, now: f.enabled });
      return;
    }
    await send(f, body);
  };
  /** Permission for what a feature uses (or is about to follow): a follower's Allow says which provider the dialog showed. */
  const permit = (f: AiFeature, provider: AiProvider, enable: boolean, follow = f.follows, accepted?: unknown) => {
    const followed = follow ? { follow: true, consentProviderId: provider.id, consentEpoch: provider.consent_epoch } : { providerId: provider.id, model: f.uses.model };
    setAsking({ feature: f, provider, body: { ...followed, ...(enable ? { enabled: true } : {}), ...(accepted ? { acceptRating: true } : {}) }, now: true });
  };
  const toggle = (f: AiFeature, on: boolean) => {
    const provider = ai.providers.find((p) => p.id === f.uses.providerId);
    if (on && provider?.location === "cloud" && !f.consented) return permit(f, provider, true);
    send(f, { enabled: on, ...(f.follows ? { follow: true } : {}) });
  };
  const send = async (f: AiFeature, body: Record<string, unknown>) => {
    try {
      apply(await api.setAiFeature(f.id, { ...body, version: f.version ?? undefined }));
    } catch (e) {
      // Advice, never a block: a model rated Not recommended asks once before it is switched on.
      if (e instanceof ApiError && e.body?.code === "not_recommended") return setAnyway({ feature: f, body, message: e.message });
      const code = e instanceof ApiError ? e.body?.code : undefined;
      // Going back to Ask Glen's model may need permission for where that is.
      const asksPermission = code === "consent_required" && body.follow === true;
      if (!asksPermission) notify((e as Error).message, "trouble");
      if (!asksPermission && code !== "consent_stale") return;
      // Ask about where the model is now; it may have moved since the dialog opened.
      const now = await reload();
      const fresh = now?.features.find((x) => x.id === f.id);
      const follow = body.follow === true;
      const uses = follow ? now?.features.find((x) => x.id === "ask")?.uses : fresh?.uses;
      const provider = now?.providers.find((p) => p.id === uses?.providerId);
      if (fresh && provider?.location === "cloud") permit(fresh, provider, !!body.enabled, follow, body.acceptRating);
    }
  };

  return (
    <Block title="Features" hint="Each one that uses a model is off until you switch it on.">
      {ai.features.map((f) => {
        const provider = ai.providers.find((p) => p.id === f.uses.providerId);
        const follower = f.id === "categorize";
        const ready = !!f.uses.providerId && !!f.uses.model;
        const why = ready ? undefined : f.follows ? "Choose a model for Ask Glen first" : "Choose a model first";
        const guesses = f.enabled ? f.guesses : undefined;
        // On, but the permission doesn't cover it: an update can make a feature send more, or its provider can move.
        const needsAllow = f.enabled && !f.consented && !f.providerUnavailable && provider?.location === "cloud";
        const line = guesses?.line ?? (needsAllow ? `Paused: ${provider.name} isn't allowed yet` : null);
        return (
          <div key={f.id} data-feature={f.id} className={cn(ROW_LINE, "tw:py-2 tw:pr-2 tw:pl-4")}>
            <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
              <RowName
                className="tw:max-lg:basis-1/2"
                name={
                  <span className="tw:font-medium" title={f.purpose}>
                    {f.name} {f.note && <Tag>{f.note}</Tag>}
                  </span>
                }
              />
              {/* On a phone the switch stays beside the name and the two pickers go below, one above the other. */}
              <div className="tw:flex tw:w-[400px] tw:max-w-full tw:items-center tw:gap-2 tw:max-lg:order-last tw:max-lg:w-full tw:max-lg:flex-col tw:max-lg:items-stretch tw:max-lg:[&>.model-picker]:flex-none">
                <select
                  className={cn(FIELD, "tw:w-44 tw:max-lg:w-full")}
                  aria-label={`Model provider for ${f.name}`}
                  id={`ai-p-${f.id}`}
                  value={follower && f.follows ? "follow" : (f.providerId ?? "")}
                  onChange={(e) => (e.target.value === "follow" ? send(f, { follow: true, ...(f.enabled ? { enabled: true } : {}) }) : choose(f, e.target.value || null, null))}
                >
                  {follower ? <option value="follow">Same as Ask Glen</option> : <option value="">Choose a provider</option>}
                  {f.providerId && !ai.providers.some((p) => p.id === f.providerId) && <option value={f.providerId}>{f.providerName ?? "A model"} (no longer shared)</option>}
                  {ai.providers.filter((p) => p.usable).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({where(p.location)})
                    </option>
                  ))}
                </select>
                {follower && f.follows ? (
                  <span className="tw:w-[216px] tw:truncate tw:px-2 tw:text-muted-foreground tw:max-lg:hidden" title={f.uses.model ?? undefined}>
                    {f.uses.model}
                  </span>
                ) : (
                  <ModelPicker id={`ai-m-${f.id}`} provider={provider} value={f.model} disabled={!f.providerId} onChange={(m) => choose(f, f.providerId, m)} />
                )}
              </div>
              {f.available ? (
                <Toggle on={f.enabled} disabled={!ready && !f.enabled} label={`${f.name} on or off`} title={why} onChange={(on) => toggle(f, on)} />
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
            <div className="tw:mt-1 tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:text-xs tw:text-muted-foreground">
              {guesses?.running ? (
                <span role="status" className="tw:flex tw:items-center tw:gap-2">
                  Guessing {guesses.running.done} of {guesses.running.total}
                  <button
                    type="button"
                    className="link"
                    onClick={async () => {
                      try {
                        apply(await api.stopAiGuesses());
                      } catch (e) {
                        notify((e as Error).message, "trouble");
                      }
                    }}
                  >
                    Stop
                  </button>
                </span>
              ) : line ? (
                <span role="status" className="tw:flex tw:items-center tw:gap-2">
                  <span className="tw:text-warning">{line}</span>
                  {needsAllow && (
                    <button type="button" className="link" onClick={() => permit(f, provider, false)}>
                      Allow
                    </button>
                  )}
                </span>
              ) : (
                <>
                  <span title={f.rating.why}>
                    <RatingBadge r={f.rating} />
                  </span>
                  {f.rating.accuracy != null && <span>{pct(f.rating.accuracy)} right</span>}
                  <button type="button" className="link" onClick={() => test(f.id)}>
                    Test models
                  </button>
                </>
              )}
              {/* Not a <button>: the disabled fieldset around these rows would stop someone who isn't an owner reading it. */}
              <span
                role="button"
                tabIndex={0}
                className="tw:ml-auto tw:cursor-pointer tw:text-[color:var(--accent)]"
                aria-expanded={!!shares[f.id]}
                onClick={() => setShares((m) => ({ ...m, [f.id]: !m[f.id] }))}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  setShares((m) => ({ ...m, [f.id]: !m[f.id] }));
                }}
              >
                What it shares ({f.dataClasses.length}) {shares[f.id] ? "▾" : "▸"}
              </span>
            </div>
            {shares[f.id] && (
              <div className="ai-details">
                <ul>
                  {f.dataClasses.map((d) => (
                    <li key={d.id} title={d.example}>
                      {d.label}
                    </li>
                  ))}
                  {follower && <li>{EXAMPLES}</li>}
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
              </div>
            )}
          </div>
        );
      })}
      <Row className="tw:text-xs tw:text-muted-foreground">Watching for subscriptions and odd charges comes in a later update.</Row>
      {anyway && (
        <Modal label={anyway.feature.enabled ? "Use it anyway?" : "Turn it on anyway?"} onClose={() => setAnyway(null)}>
          <div className="modal add-account">
            <header>
              <h1>{anyway.feature.enabled ? "Use it anyway?" : "Turn it on anyway?"}</h1>
            </header>
            <p>{anyway.feature.enabled ? anyway.message.replace(/ Turn it on anyway\?$/, "") : anyway.message}</p>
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
                {anyway.feature.enabled ? "Use it anyway" : "Turn it on anyway"}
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
            <p>{permissionLead(asking)}</p>
            <ul>
              {asking.feature.dataClasses.map((d) => (
                <li key={d.id}>{d.label}</li>
              ))}
              {asking.feature.id === "categorize" && <li>{EXAMPLES}</li>}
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
                  await send(a.feature, { ...a.body, consent: true });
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

/** A permission being asked for: what Allow sends, and whether the sending starts with it. */
type Permission = { feature: AiFeature; provider: AiProvider; body: Record<string, unknown>; now: boolean };

const EXAMPLES = "Up to 40 payees and items you’ve categorized, as examples";

/** Category guesses start with the rows already waiting, so their dialog says how many. */
function permissionLead({ feature, provider, now }: Permission) {
  if (feature.id !== "categorize" || !now) return `${provider.name} runs outside your home. To work, this feature sends it:`;
  const counted = (n: number, what: string) => (n ? [`${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`] : []);
  const waiting = [...counted(feature.guesses?.waiting ?? 0, "waiting transaction"), ...counted(feature.guesses?.waitingItems ?? 0, "order item")].join(" and ");
  if (!waiting) return `${provider.name} runs outside your home. It sends this for new transactions and order items as they arrive:`;
  return `${provider.name} runs outside your home. It sends this for ${waiting} now, then for new ones as they arrive:`;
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
      {parts.length ? `${parts.join(". ")}.` : ""} {unrated.length ? `Not tested yet for ${unrated.join(", ")}; Test models under Features finds out.` : ""}
    </div>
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
