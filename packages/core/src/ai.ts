import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError, type Command } from "./types.ts";
import { reguessWaiting } from "./categorize.ts";
import { LOCAL_AI } from "./local-ai.ts";

/**
 * AI settings in a household: a switch per feature, a few settings, and the call log. Features and settings are
 * changed through commands so they undo. Providers are not here: they are set up once per server and live in
 * users.db (providers.ts), so no key ever reaches a household's event log.
 */

type AiCommand = Extract<Command, { type: "setAiFeature" | "setAiSetting" }>;

/** The one feature that may follow Ask Glen's provider and model. */
export const FOLLOWS_ASK = "categorize";

const json = (v: unknown) => (v == null ? null : JSON.stringify(v));

export function applyAiCommand(ledger: Ledger, cmd: AiCommand): unknown {
  const db = ledger.db;
  switch (cmd.type) {
    case "setAiFeature": {
      const now = ledger.now();
      let cur = q.get(db, "SELECT * FROM ai_features WHERE feature = ?", cmd.feature);
      if (!cur) {
        ledger.insertRow(
          "ai_features",
          { feature: cmd.feature, enabled: 0, provider_id: null, model: null, options: null, consent_provider_id: null, consent_manifest_version: null, consented_at: null, consent_provider_epoch: null, created_at: now, updated_at: now, version: 1 },
          "ai.feature_set",
          {},
          { pk: "feature" },
        );
        cur = q.get(db, "SELECT * FROM ai_features WHERE feature = ?", cmd.feature)!;
      }
      if (cmd.follow && cmd.feature !== FOLLOWS_ASK) throw new CommandError("Only category guesses can use Ask Glen's model");
      const next = {
        enabled: cmd.enabled == null ? cur.enabled : cmd.enabled ? 1 : 0,
        provider_id: cmd.providerId === undefined ? cur.provider_id : cmd.providerId,
        model: cmd.model === undefined ? cur.model : cmd.model,
        options: cmd.options === undefined ? cur.options : json(cmd.options),
        consent_provider_id: cur.consent_provider_id,
        consent_manifest_version: cur.consent_manifest_version,
        consented_at: cur.consented_at,
        consent_provider_epoch: cur.consent_provider_epoch,
      };
      // The provider lives in users.db, so the caller (the /ai route) says where it runs and which consent epoch it is on.
      // With no provider and model of its own, `follow` means Ask Glen's, and consent is for that one.
      const follows = cmd.follow === true && !next.provider_id && !next.model;
      const uses = follows ? q.get(db, "SELECT provider_id, model FROM ai_features WHERE feature = 'ask'") : next;
      if (cmd.consent && uses?.provider_id) {
        next.consent_provider_id = uses.provider_id;
        next.consent_manifest_version = cmd.manifestVersion ?? null;
        next.consent_provider_epoch = cmd.providerEpoch ?? null;
        next.consented_at = now;
      }
      if (next.enabled) {
        if (!uses?.provider_id || !uses.model) throw new CommandError(follows ? "Choose a model for Ask Glen first" : "Choose a provider and a model first");
        if (cmd.providerLocation !== "network" && cmd.providerLocation !== "cloud") throw new CommandError("Provider not found", "not_found");
        if (cmd.providerLocation === "cloud" && (next.consent_provider_id !== uses.provider_id || next.consent_provider_epoch !== (cmd.providerEpoch ?? null) || cmd.providerEpoch == null || next.consent_manifest_version !== (cmd.manifestVersion ?? null) || cmd.manifestVersion == null)) {
          throw new CommandError("This sends data to a cloud service, so it needs your permission first.", "consent_required");
        }
      }
      ledger.updateRow("ai_features", cmd.feature, next, "ai.feature_set", { pk: "feature", expectedVersion: cmd.version });
      return q.get(db, "SELECT * FROM ai_features WHERE feature = ?", cmd.feature);
    }

    case "setAiSetting": {
      const cur = q.get(db, "SELECT key FROM ai_settings WHERE key = ?", cmd.key);
      if (!cur) ledger.insertRow("ai_settings", { key: cmd.key, value: String(cmd.value) }, "ai.setting_set", {}, { pk: "key" });
      else ledger.updateRow("ai_settings", cmd.key, { value: String(cmd.value) }, "ai.setting_set", { pk: "key" });
      // Rows waiting for review pick up (or drop) guesses from similar rows right away, undone along with the switch.
      if (cmd.key === LOCAL_AI.similar) {
        reguessWaiting(ledger);
        if (String(cmd.value) === "off") {
          for (const t of q.all(db, "SELECT id FROM transactions WHERE deleted = 0 AND approved = 0 AND category_source = 'similar'")) {
            ledger.updateRow("transactions", t.id as string, { category_id: null, category_source: null, category_confidence: null }, "transaction.reguessed");
          }
        }
      }
      return { key: cmd.key };
    }
  }
}

// ---------- reading ----------

export function aiSetting(ledger: Ledger, key: string, fallback: string): string {
  return (q.get(ledger.db, "SELECT value FROM ai_settings WHERE key = ?", key)?.value as string | undefined) ?? fallback;
}

export function listAiFeatures(ledger: Ledger): Row[] {
  return q.all(ledger.db, "SELECT * FROM ai_features ORDER BY feature").map((f) => ({ ...f, options: parse(f.options) }));
}

export function listAiSettings(ledger: Ledger): Record<string, string> {
  return Object.fromEntries(q.all(ledger.db, "SELECT key, value FROM ai_settings").map((r) => [r.key as string, r.value as string]));
}

function parse(v: unknown) {
  if (typeof v !== "string") return null;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

// ---------- the call log ----------

export interface AiCallRow {
  id: string;
  feature: string;
  provider_id: string | null;
  model: string | null;
  location: string | null;
  client?: string | null;
  started_at: string;
  duration_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_estimate: number | null;
  status: string;
  error?: string | null;
  data_classes: string[];
  request_body?: string | null;
  response_body?: string | null;
  body_expires_at?: string | null;
}

/** A log row, written directly: outside the event log and undo, since it records what happened rather than user data. */
export function logAiCall(ledger: Ledger, c: AiCallRow) {
  q.run(
    ledger.db,
    `INSERT INTO ai_calls (id, feature, provider_id, model, location, client, started_at, duration_ms, tokens_in, tokens_out,
       cost_estimate, status, error, data_classes, request_body, response_body, body_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.id, c.feature, c.provider_id, c.model, c.location, c.client ?? null, c.started_at, c.duration_ms, c.tokens_in, c.tokens_out,
    c.cost_estimate, c.status, c.error ?? null, JSON.stringify(c.data_classes), c.request_body ?? null, c.response_body ?? null, c.body_expires_at ?? null,
  );
}

/** Clears request and response bodies whose time has passed; the summary rows stay. Returns how many were cleared. */
export function pruneAiCalls(ledger: Ledger, now = new Date()): number {
  const r = q.run(
    ledger.db,
    "UPDATE ai_calls SET request_body = NULL, response_body = NULL, body_expires_at = NULL WHERE body_expires_at IS NOT NULL AND body_expires_at <= ?",
    now.toISOString(),
  );
  return Number(r.changes);
}

const SUMMARY = "id, feature, provider_id, model, location, client, started_at, duration_ms, tokens_in, tokens_out, cost_estimate, status, error, data_classes, (request_body IS NOT NULL) AS has_body";

export function listAiCalls(ledger: Ledger, opts: { before?: string; limit?: number } = {}): Row[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = opts.before
    ? q.all(ledger.db, `SELECT ${SUMMARY} FROM ai_calls WHERE started_at < ? ORDER BY started_at DESC, id DESC LIMIT ?`, opts.before, limit)
    : q.all(ledger.db, `SELECT ${SUMMARY} FROM ai_calls ORDER BY started_at DESC, id DESC LIMIT ?`, limit);
  return rows.map((r) => ({ ...r, data_classes: parse(r.data_classes) ?? [], has_body: !!r.has_body }));
}

export function getAiCall(ledger: Ledger, id: string): Row | undefined {
  const r = q.get(ledger.db, "SELECT * FROM ai_calls WHERE id = ?", id);
  return r && { ...r, data_classes: parse(r.data_classes) ?? [] };
}

/** Calls made today (UTC day) and tokens used this month by one provider, for its limits. Only calls that went out count. */
export function aiUsage(ledger: Ledger, providerId: string, now: Date): { callsToday: number; tokensMonth: number } {
  const day = now.toISOString().slice(0, 10);
  const month = now.toISOString().slice(0, 7);
  const a = q.get(ledger.db, "SELECT COUNT(*) AS n FROM ai_calls WHERE provider_id = ? AND substr(started_at, 1, 10) = ? AND status != 'refused'", providerId, day) as Row;
  const b = q.get(ledger.db, "SELECT COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0) AS n FROM ai_calls WHERE provider_id = ? AND substr(started_at, 1, 7) = ? AND status != 'refused'", providerId, month) as Row;
  return { callsToday: a.n as number, tokensMonth: b.n as number };
}

// ---------- eval runs ----------

export interface EvalRunRow {
  id: string;
  feature: string;
  provider_id: string | null;
  model: string;
  location: string | null;
  suite: string;
  source: string;
  started_at: string;
  gmoney_version: string | null;
}

export interface EvalResultRow {
  case_id: string;
  passed: boolean;
  confident: boolean;
  invalid: boolean;
  latency_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  /** Only ever kept for the built-in suite (made-up data). */
  output?: unknown;
}

/** Eval runs are a log like ai_calls: written directly, outside the event log and undo. */
export function startEvalRun(ledger: Ledger, r: EvalRunRow) {
  q.run(
    ledger.db,
    "INSERT INTO ai_eval_runs (id, feature, provider_id, model, location, suite, source, started_at, gmoney_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    r.id, r.feature, r.provider_id, r.model, r.location, r.suite, r.source, r.started_at, r.gmoney_version,
  );
}

export function addEvalResult(ledger: Ledger, runId: string, r: EvalResultRow, keepOutput: boolean) {
  q.run(
    ledger.db,
    "INSERT OR REPLACE INTO ai_eval_results (run_id, case_id, passed, confident, invalid, latency_ms, tokens_in, tokens_out, output) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    runId, r.case_id, r.passed ? 1 : 0, r.confident ? 1 : 0, r.invalid ? 1 : 0, r.latency_ms, r.tokens_in, r.tokens_out,
    keepOutput && r.output !== undefined ? JSON.stringify(r.output) : null,
  );
}

export function finishEvalRun(ledger: Ledger, id: string, metrics: unknown, finishedAt: string) {
  q.run(ledger.db, "UPDATE ai_eval_runs SET metrics = ?, finished_at = ? WHERE id = ?", JSON.stringify(metrics), finishedAt, id);
}

export function listEvalRuns(ledger: Ledger, opts: { feature?: string; limit?: number } = {}): Row[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = opts.feature
    ? q.all(ledger.db, "SELECT * FROM ai_eval_runs WHERE feature = ? AND finished_at IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT ?", opts.feature, limit)
    : q.all(ledger.db, "SELECT * FROM ai_eval_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT ?", limit);
  return rows.map((r) => ({ ...r, metrics: parse(r.metrics) }));
}

export function listEvalResults(ledger: Ledger, runId: string): Row[] {
  return q.all(ledger.db, "SELECT * FROM ai_eval_results WHERE run_id = ? ORDER BY case_id", runId).map((r) => ({ ...r, passed: !!r.passed, confident: !!r.confident, invalid: !!r.invalid, output: parse(r.output) }));
}

/** A run that couldn't finish (the model was unreachable) leaves nothing behind. */
export function discardEvalRun(ledger: Ledger, id: string) {
  q.run(ledger.db, "DELETE FROM ai_eval_results WHERE run_id = ?", id);
  q.run(ledger.db, "DELETE FROM ai_eval_runs WHERE id = ?", id);
}

// ---------- what a model was already asked ----------

/** A log like ai_calls: written directly, outside the event log and undo. */
export function recordAsked(ledger: Ledger, transactionIds: string[], a: { feature: string; providerId: string; model: string; callId: string }) {
  const at = ledger.now();
  ledger.transaction(() => {
    for (const id of transactionIds) {
      q.run(ledger.db, "INSERT OR REPLACE INTO ai_asked (transaction_id, feature, provider_id, model, asked_at, call_id) VALUES (?, ?, ?, ?, ?, ?)", id, a.feature, a.providerId, a.model, at, a.callId);
    }
  });
}
