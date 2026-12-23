/**
 * Settings → AI → Test results (docs/mockups/GuessModel.dc.html): the one place a model is tested. A tab for each
 * feature; category guesses get a ranking with the similar-rows guess to beat, and Use puts a model on the feature.
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { api, type AiEvalMetrics, type AiEvalRun, type AiEvals, type AiFeature, type AiMiss, type AiProvider, type AiState } from "../api.ts";
import { showDate } from "../dates.ts";
import { PHONE, useMedia } from "../layout.ts";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { Tabs } from "../ui/tabs.tsx";
import { CLASS_NAME, costLabel, pct, sameModel, secs, where } from "./aiText.tsx";
import { FIELD, ROW_LINE, Tag } from "./Block.tsx";
import type { EvalProgress, EvalStart } from "./evalRun.ts";
import { ModelPicker } from "./ModelPicker.tsx";

type Source = "history" | "builtin";
const EXAMPLES = "Up to 40 payees you’ve categorized, as examples";
/** How long a run takes for a hundred rows: seconds, then whole minutes. */
const took = (ms: number | undefined) => (ms == null ? "" : ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
/** A category path by its own name; the whole path is in the title. */
const leaf = (path: string | null) => path?.split(" › ").pop() ?? "Uncategorized";
const link = "tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:font-medium tw:text-primary";

export interface TestTarget {
  feature: string;
  n: number;
}

export function TestResults({ ai, tick, running, start, stop, use, reload, target }: {
  ai: AiState;
  tick: number;
  running: EvalProgress | null;
  start: (s: EvalStart) => Promise<string | undefined>;
  stop: () => void;
  use: (feature: string, providerId: string, model: string) => void;
  reload: () => Promise<AiState | null>;
  /** "Test models" on a feature's row: open here on that feature. */
  target: TestTarget | null;
}) {
  const phone = useMedia(PHONE);
  const testable = ai.features.filter((f) => f.available);
  const usable = ai.providers.filter((p) => p.usable);
  const [open, setOpen] = useState(false);
  const [tabChoice, setTab] = useState("");
  const [sourceChoice, setSource] = useState<Source | null>(null);
  const [providerChoice, setProvider] = useState("");
  const [modelChoice, setModel] = useState<string | null>(null);
  const [loaded, setData] = useState<{ tab: string; data: AiEvals } | null>(null);
  const [misses, setMisses] = useState<{ run: string; list: AiMiss[] | null; all: boolean } | null>(null);
  const [asking, setAsking] = useState<{ provider: AiProvider; model: string } | null>(null);
  const head = useRef<HTMLButtonElement>(null);

  const feature: AiFeature | undefined = testable.find((f) => f.id === tabChoice) ?? testable[0];
  const tab = feature?.id ?? "";
  const guessing = tab === "categorize";

  useEffect(() => {
    if (!target) return;
    setTab(target.feature);
    setOpen(true);
    head.current?.focus();
    head.current?.scrollIntoView?.({ block: "start" });
  }, [target]);
  // A running test opens its tab by itself, so its row can be watched filling in.
  const runningFeature = running?.feature;
  useEffect(() => {
    if (!runningFeature) return;
    setOpen(true);
    setTab(runningFeature);
  }, [runningFeature]);
  useEffect(() => {
    if (!tab) return;
    let live = true;
    setMisses(null);
    api.aiEvals(tab).then((data) => live && setData({ tab, data })).catch(() => {});
    return () => {
      live = false;
    };
  }, [tab, tick]);
  if (!feature) return null;
  const data = loaded?.tab === tab ? loaded.data : null;

  const history = data?.history;
  const enough = !!history && history.rows >= history.need;
  const source: Source = !guessing ? "builtin" : running?.feature === tab ? (running.source as Source) : sourceChoice === "builtin" || !enough ? "builtin" : "history";
  const providerId = usable.some((p) => p.id === providerChoice) ? providerChoice : usable.some((p) => p.id === feature.uses.providerId) ? feature.uses.providerId! : (usable[0]?.id ?? "");
  const provider = usable.find((p) => p.id === providerId);
  const model = providerChoice === providerId ? modelChoice : feature.uses.providerId === providerId ? feature.uses.model : null;
  const providers = new Map(ai.providers.map((p) => [p.id, p]));
  const providerName = (id: string | null) => providers.get(id ?? "")?.name ?? "removed";

  const run = async (yes?: AiProvider) => {
    if (!provider || !model) return;
    const code = await start({ feature: tab, providerId, model, source, ...(yes ? { consentProviderId: yes.id, consentEpoch: yes.consent_epoch } : {}) });
    if (!code) return;
    // Ask with the provider as it is now, which may have moved since the last time.
    const now = await reload();
    const p = now?.providers.find((x) => x.id === providerId);
    if (p) setAsking({ provider: p, model });
  };
  const showMisses = async (r: AiEvalRun) => {
    if (misses?.run === r.id) return setMisses(null);
    setMisses({ run: r.id, list: null, all: false });
    const got = await api.aiEvalMisses(r.id).then((x) => x.misses ?? []).catch(() => []);
    setMisses((m) => (m?.run === r.id ? { ...m, list: got } : m));
  };

  const runs = data?.runs ?? [];
  const live = running?.feature === tab ? running : null;
  const benchmarks = (data?.benchmarks.results ?? []).filter((b) => b.feature === tab);
  // One line for each model, its newest run on these rows, best first.
  const newest = new Map<string, AiEvalRun>();
  for (const r of runs) if (r.source === source && !newest.has(`${r.providerId}\n${r.model}`)) newest.set(`${r.providerId}\n${r.model}`, r);
  const ranked = [...newest.values()].filter((r) => !live || r.providerId !== live.providerId || r.model !== live.model).sort((a, b) => b.metrics.accuracy - a.metrics.accuracy || a.metrics.confidentWrong - b.metrics.confidentWrong);
  const without = data?.withoutModel?.[source];
  const inUse = (r: AiEvalRun) => !!feature.uses.model && r.providerId === feature.uses.providerId && sameModel(r.model, feature.uses.model);

  const useCell = (r: AiEvalRun) =>
    inUse(r) ? (
      <Tag plain>In use</Tag>
    ) : usable.some((p) => p.id === r.providerId) ? (
      <Button variant="outline" size="inline" aria-label={`Use ${r.model}`} onClick={() => use(tab, r.providerId!, r.model)}>
        Use
      </Button>
    ) : null;
  const wrongCell = (r: AiEvalRun, text: string) =>
    r.metrics.confidentWrong > 0 ? (
      <button type="button" className={cn(link, "tw:underline tw:underline-offset-2")} aria-expanded={misses?.run === r.id} onClick={() => showMisses(r)}>
        {text}
      </button>
    ) : (
      text
    );
  const missList = (r: AiEvalRun) => {
    if (misses?.run !== r.id) return null;
    const list = misses.list;
    if (!list) return <p className="tw:m-0 tw:text-muted-foreground">Loading…</p>;
    const shown = misses.all ? list : list.slice(0, 3);
    return (
      <>
        <table className="tw:w-full tw:border-collapse" aria-label={`Wrong guesses by ${r.model}`}>
          <thead>
            <tr className="tw:text-left tw:text-xs tw:text-muted-foreground">
              <th className="tw:w-[46%] tw:py-1 tw:pr-2 tw:font-semibold">Bank’s description</th>
              <th className="tw:py-1 tw:pr-2 tw:font-semibold">Guess</th>
              <th className="tw:py-1 tw:font-semibold">Yours</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((m, i) => (
              <tr key={i} className="tw:align-top">
                <td className="tw:py-1 tw:pr-2 tw:text-xs tw:break-words">{m.description}</td>
                <td className="tw:py-1 tw:pr-2" title={m.guess ?? undefined}>{leaf(m.guess)}</td>
                <td className="tw:py-1" title={m.right ?? undefined}>{leaf(m.right)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length > shown.length && (
          <button type="button" className={cn(link, "tw:mt-1")} onClick={() => setMisses({ ...misses, all: true })}>
            Show all {list.length}
          </button>
        )}
      </>
    );
  };

  const liveSub = live ? `${providerName(live.providerId)} · ${live.done} of ${live.total || "…"}${live.waitUntil && live.waitUntil > Date.now() ? " · waiting for the rate limit" : ""}` : "";
  const sofar: AiEvalMetrics | undefined = live?.sofar;
  const runSub = (r: AiEvalRun) => `${providerName(r.providerId)} · ${showDate(r.startedAt)}`;
  const modelCell = (name: string, sub: string) => (
    <>
      <span className="tw:block tw:font-medium tw:break-all">{name}</span>
      <span className="tw:block tw:text-xs tw:text-muted-foreground">{sub}</span>
    </>
  );
  const cost = (m: AiEvalMetrics | Omit<AiEvalMetrics, "cases" | "passed">, location: string | null | undefined) => costLabel(m.costPer100, location);

  const cell = "tw:border-0 tw:border-b tw:border-solid tw:border-border tw:px-2 tw:py-1";
  const num = cn(cell, "tw:text-right tw:tabular-nums");
  const th = "tw:h-9 tw:border-0 tw:border-y tw:border-solid tw:border-border tw:px-2 tw:text-right tw:text-xs tw:font-semibold tw:text-muted-foreground";

  const guessRows = (
    <>
      {(live || ranked.length > 0 || !!without || (source === "builtin" && benchmarks.length > 0)) &&
        (phone ? (
          <ul className="tw:m-0 tw:list-none tw:border-0 tw:border-t tw:border-solid tw:border-border tw:p-0" aria-label="Results">
            {live && (
              <li className={cn(ROW_LINE, "tw:flex tw:min-h-16 tw:items-center tw:gap-2 tw:px-4 tw:py-2")}>
                <span className="tw:min-w-0 tw:flex-1">{modelCell(live.model, liveSub)}</span>
                <span className="tw:text-right">
                  <b className="tw:block">{sofar ? `${pct(sofar.accuracy)} right` : "…"}</b>
                  {sofar && <span className="tw:block tw:text-xs tw:text-muted-foreground">{`${pct(sofar.confidentWrong)} wrong · ${pct(sofar.noGuess ?? 0)} none`}</span>}
                </span>
              </li>
            )}
            {ranked.map((r) => (
              <li key={r.id} className={cn(ROW_LINE, "tw:px-4 tw:py-2")}>
                <div className="tw:flex tw:min-h-12 tw:items-center tw:gap-2">
                  <span className="tw:min-w-0 tw:flex-1">{modelCell(r.model, `${took(r.metrics.msPer100)} · ${cost(r.metrics, r.location)}`)}</span>
                  <span className="tw:text-right">
                    <b className="tw:block">{pct(r.metrics.accuracy)} right</b>
                    <span className="tw:block tw:text-xs tw:text-muted-foreground">
                      {wrongCell(r, `${pct(r.metrics.confidentWrong)} wrong`)} · {pct(r.metrics.noGuess ?? 0)} none
                    </span>
                  </span>
                  <span className="tw:flex tw:w-16 tw:flex-none tw:justify-end">{useCell(r)}</span>
                </div>
                {missList(r)}
              </li>
            ))}
            {without && (
              <li className={cn(ROW_LINE, "tw:flex tw:min-h-16 tw:items-center tw:gap-2 tw:px-4 tw:py-2 tw:text-muted-foreground")}>
                <span className="tw:min-w-0 tw:flex-1">{modelCell("Without a model", "Similar rows")}</span>
                <span className="tw:text-right">
                  <b className="tw:block">{pct(without.accuracy)} right</b>
                  <span className="tw:block tw:text-xs">{`${pct(without.wrong)} wrong · ${pct(without.noGuess)} none`}</span>
                </span>
                <span className="tw:w-16 tw:flex-none" />
              </li>
            )}
          </ul>
        ) : (
          <table className="tw:w-full tw:border-separate tw:border-spacing-0">
            <thead>
              <tr>
                <th className={cn(th, "tw:pl-4 tw:text-left")}>Model</th>
                <th className={th}>Right</th>
                <th className={th}>Wrong</th>
                <th className={th}>No guess</th>
                <th className={th}>Time</th>
                <th className={th}>Cost</th>
                <th className={cn(th, "tw:w-[92px]")} aria-label="Use" />
              </tr>
            </thead>
            <tbody>
              {live && (
                <tr>
                  <td className={cn(cell, "tw:h-[45px] tw:pl-4")}>{modelCell(live.model, liveSub)}</td>
                  <td className={cn(num, "tw:font-semibold")}>{sofar ? pct(sofar.accuracy) : "…"}</td>
                  <td className={num}>{sofar ? pct(sofar.confidentWrong) : "…"}</td>
                  <td className={num}>{sofar ? pct(sofar.noGuess ?? 0) : "…"}</td>
                  <td className={num}>{sofar ? took(sofar.msPer100) : "…"}</td>
                  <td className={num}>{sofar ? cost(sofar, providers.get(live.providerId)?.location) : "…"}</td>
                  <td className={cell} />
                </tr>
              )}
              {ranked.map((r) => (
                <Fragment key={r.id}>
                  <tr>
                    <td className={cn(cell, "tw:h-[45px] tw:pl-4")}>{modelCell(r.model, runSub(r))}</td>
                    <td className={cn(num, "tw:font-semibold")}>{pct(r.metrics.accuracy)}</td>
                    <td className={num}>{wrongCell(r, pct(r.metrics.confidentWrong))}</td>
                    <td className={num}>{pct(r.metrics.noGuess ?? 0)}</td>
                    <td className={num}>{took(r.metrics.msPer100)}</td>
                    <td className={num}>{cost(r.metrics, r.location)}</td>
                    <td className={cn(cell, "tw:text-right")}>{useCell(r)}</td>
                  </tr>
                  {misses?.run === r.id && (
                    <tr>
                      <td colSpan={7} className={cn(cell, "tw:bg-background tw:px-4 tw:py-2")}>
                        {missList(r)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {source === "builtin" &&
                benchmarks.map((b) => (
                  <tr key={`${b.class}-${b.model}`} className="tw:text-muted-foreground">
                    <td className={cn(cell, "tw:h-[45px] tw:pl-4")}>{modelCell(b.model, `${CLASS_NAME[b.class]} benchmark · ${showDate(b.date.slice(0, 10))}`)}</td>
                    <td className={cn(num, "tw:font-semibold")}>{pct(b.metrics.accuracy)}</td>
                    <td className={num}>{pct(b.metrics.confidentWrong)}</td>
                    <td className={num}>{pct(b.metrics.noGuess ?? 0)}</td>
                    <td className={num}>{took(b.metrics.msPer100)}</td>
                    <td className={num}>{cost(b.metrics, b.class.endsWith("cloud") ? "cloud" : "network")}</td>
                    <td className={cell} />
                  </tr>
                ))}
              {without && (
                <tr className="tw:text-muted-foreground">
                  <td className={cn(cell, "tw:h-[45px] tw:pl-4")}>{modelCell("Without a model", "Similar rows")}</td>
                  <td className={cn(num, "tw:font-semibold")}>{pct(without.accuracy)}</td>
                  <td className={num}>{pct(without.wrong)}</td>
                  <td className={num}>{pct(without.noGuess)}</td>
                  <td className={num} />
                  <td className={num} />
                  <td className={cell} />
                </tr>
              )}
            </tbody>
          </table>
        ))}
    </>
  );

  const askRows = (live || runs.length > 0 || benchmarks.length > 0) && (
    <div className="tw:overflow-x-auto tw:px-4 tw:pb-3">
      <table className="ai-calls">
        <thead>
          <tr>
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
          {live && (
            <tr className="live">
              <td>
                {live.model} <span className="sub">({providerName(live.providerId)}, running: {live.done} of {live.total || "…"}{live.waitUntil && live.waitUntil > Date.now() ? ", waiting for the rate limit" : ""})</span>
              </td>
              <td>{sofar ? pct(sofar.accuracy) : "…"}</td>
              <td>{sofar ? pct(sofar.confidentWrong) : "…"}</td>
              <td>{sofar ? pct(sofar.invalid) : "…"}</td>
              <td>{sofar ? pct(sofar.timedOut ?? 0) : "…"}</td>
              <td>{sofar ? `${secs(sofar.p50Ms)} · ${secs(sofar.p95Ms)}` : "…"}</td>
              <td>{sofar ? `${sofar.tokensIn} / ${sofar.tokensOut}` : "…"}</td>
              <td>{sofar ? cost(sofar, providers.get(live.providerId)?.location) : "…"}</td>
            </tr>
          )}
          {runs.map((r) => (
            <tr key={r.id}>
              <td>
                {r.model} <span className="sub">({runSub(r)})</span>
              </td>
              <td>{pct(r.metrics.accuracy)}</td>
              <td>{pct(r.metrics.confidentWrong)}</td>
              <td>{pct(r.metrics.invalid)}</td>
              <td>{r.metrics.timedOut == null ? "–" : pct(r.metrics.timedOut)}</td>
              <td>{secs(r.metrics.p50Ms)} · {secs(r.metrics.p95Ms)}</td>
              <td>{r.metrics.tokensIn} / {r.metrics.tokensOut}</td>
              <td>{cost(r.metrics, r.location)}</td>
            </tr>
          ))}
          {benchmarks.map((b) => (
            <tr key={`${b.class}-${b.model}`} className="dim">
              <td>
                {CLASS_NAME[b.class]} <span className="sub">(benchmark: {b.model}, {showDate(b.date.slice(0, 10))})</span>
              </td>
              <td>{pct(b.metrics.accuracy)}</td>
              <td>{pct(b.metrics.confidentWrong)}</td>
              <td>{pct(b.metrics.invalid)}</td>
              <td>{b.metrics.timedOut == null ? "–" : pct(b.metrics.timedOut)}</td>
              <td>{secs(b.metrics.p50Ms)} · {secs(b.metrics.p95Ms)}</td>
              <td>{b.metrics.tokensIn} / {b.metrics.tokensOut}</td>
              <td>{cost(b.metrics, b.class.endsWith("cloud") ? "cloud" : "network")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className={ROW_LINE}>
      <button ref={head} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="tw:m-0 tw:flex tw:min-h-[45px] tw:w-full tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:px-4 tw:py-1 tw:text-left tw:text-sm tw:text-foreground">
        <span aria-hidden="true" className="tw:flex tw:text-muted-foreground">
          <Icon name={open ? "chevronDown" : "chevronRight"} size={16} />
        </span>
        <span className="tw:font-semibold">Test results</span>
      </button>
      {open && (
        <div>
          {testable.length > 1 && (
            <div className="tw:px-4 tw:pb-3">
              {phone ? (
                <select aria-label="Feature to test" className={cn(FIELD, "tw:w-full")} value={tab} disabled={!!running} onChange={(e) => setTab(e.target.value)}>
                  {testable.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              ) : (
                <Tabs label="Feature to test" className="tw:w-fit" items={testable.map((f) => ({ key: f.id, label: f.name }))} value={tab} onChange={setTab} />
              )}
            </div>
          )}
          {usable.length > 0 && data && (
            <div className="tw:flex tw:flex-wrap tw:items-start tw:gap-2 tw:px-4 tw:pb-3 tw:max-lg:flex-col tw:max-lg:items-stretch">
              {guessing && (
                <select aria-label="Test on" className={cn(FIELD, "tw:w-56 tw:max-lg:w-full")} value={source} disabled={!!running} onChange={(e) => setSource(e.target.value as Source)}>
                  <option value="history" disabled={!enough}>
                    {enough ? `${Math.min(history!.rows, 100)} of your transactions` : `Your transactions (${history?.rows ?? 0} of ${history?.need ?? 20})`}
                  </option>
                  <option value="builtin">60 made-up transactions</option>
                </select>
              )}
              <select
                aria-label="Provider to test"
                className={cn(FIELD, "tw:w-44 tw:max-lg:w-full")}
                value={providerId}
                disabled={!!running}
                onChange={(e) => {
                  setProvider(e.target.value);
                  setModel(null);
                }}
              >
                {usable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({where(p.location)})
                  </option>
                ))}
              </select>
              <div className="tw:w-[216px] tw:max-lg:w-full">
                <ModelPicker
                  id="ai-test-model"
                  provider={provider}
                  value={model}
                  disabled={!!running}
                  onChange={(m) => {
                    setProvider(providerId);
                    setModel(m);
                  }}
                />
              </div>
              {running ? (
                <Button variant="outline" size="control" className="tw:ml-auto tw:max-lg:ml-0" onClick={stop}>
                  Stop
                </Button>
              ) : (
                <Button variant="primary" size="control" className="tw:ml-auto tw:max-lg:ml-0" disabled={!providerId || !model} title={!model ? "Choose a model first" : undefined} onClick={() => run()}>
                  Run test
                </Button>
              )}
            </div>
          )}
          {data && (guessing ? guessRows : askRows)}
        </div>
      )}
      {asking && (
        <Modal label="Test with your transactions?" onClose={() => setAsking(null)}>
          <div className="modal add-account">
            <header>
              <h1>Test with your transactions?</h1>
            </header>
            <p>
              It sends {asking.provider.name} this for {Math.min(history?.rows ?? 0, 100)} transactions you approved:
            </p>
            <ul>
              {feature.dataClasses.map((d) => (
                <li key={d.id}>{d.label}</li>
              ))}
              <li>{EXAMPLES}</li>
            </ul>
            <p>
              <b>Never sent:</b> {ai.neverSent.join(", ")}.
            </p>
            <footer>
              <button onClick={() => setAsking(null)}>Not now</button>
              <button
                className="primary"
                onClick={() => {
                  const p = asking.provider;
                  setAsking(null);
                  run(p);
                }}
              >
                Run test
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </div>
  );
}
