import { randomUUID } from "node:crypto";
import { q, type Db, type Row } from "./db.ts";
import { CommandError, ConflictError } from "./types.ts";
import type { Households } from "./households.ts";
import type { Secrets } from "./secrets.ts";

/**
 * AI model providers, set up once per server and kept in users.db beside the households (docs/specs/2026-12-17-ai-features,
 * "Models are set up once per server"). Not a ledger: no event log and no undo. A provider belongs to the user who added
 * it and is usable in a household when it is shared or its owner is a member of that household. Its key is sealed with
 * the server's secret key; nothing here ever returns it except `get`, which only the runner calls.
 */
export interface ProviderInput {
  name: string;
  adapter: string;
  baseUrl: string;
  location: "network" | "cloud";
  models?: string[] | null;
  prices?: unknown;
  limits?: unknown;
  /** "keep" (default) leaves the key alone, "clear" removes it, an object stores a newly sealed one. */
  key?: "keep" | "clear" | { enc: string };
}

const json = (v: unknown) => (v == null ? null : JSON.stringify(v));
const parse = (v: unknown) => {
  if (typeof v !== "string") return null;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export class ProviderStore {
  constructor(private db: Db, private now: () => Date = () => new Date()) {}

  private shape(r: Row): Row {
    return { ...r, shared: !!r.shared, models: parse(r.models), prices: parse(r.prices), limits: parse(r.limits) };
  }
  /** The same without the key: the shape every response is built from. */
  static publicView(r: Row): Row {
    const { api_key_enc, ...rest } = r;
    return { ...rest, has_key: !!api_key_enc };
  }

  /** Whether a provider may be used in a household: shared, or its owner is a member there. */
  usableIn(p: Row, householdId: string): boolean {
    if (p.shared) return true;
    if (!p.owner_user_id) return false;
    return !!q.get(this.db, "SELECT 1 AS x FROM memberships WHERE user_id = ? AND household_id = ?", p.owner_user_id, householdId);
  }

  /** One provider with its sealed key, for the runner only. */
  get(id: string): Row | undefined {
    const r = q.get(this.db, "SELECT * FROM ai_providers WHERE id = ?", id);
    return r && this.shape(r);
  }

  /** Every provider, without keys, for the CLI and for finding one by name. */
  all(): Row[] {
    return q.all(this.db, "SELECT p.*, u.name AS owner_name FROM ai_providers p LEFT JOIN users u ON u.id = p.owner_user_id ORDER BY p.created_at, p.id").map((r) => ProviderStore.publicView(this.shape(r)));
  }

  /** Providers a person can pick from in a household: their own and the ones shared with everyone, without keys. */
  listFor(userId: string, householdId: string): Row[] {
    const rows = q.all(
      this.db,
      `SELECT p.*, u.name AS owner_name FROM ai_providers p LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE p.owner_user_id = ? OR p.shared = 1 ORDER BY p.created_at, p.id`,
      userId,
    );
    return rows.map((r) => {
      const p = this.shape(r);
      const mine = p.owner_user_id === userId;
      const { owner_name, ...rest } = ProviderStore.publicView(p);
      return { ...rest, mine, shared_by: mine ? null : owner_name ?? null, usable: this.usableIn(p, householdId) };
    });
  }

  /** What a household's feature row needs to say about its provider, whoever owns it: name and where it runs, never the key. */
  label(id: string, householdId: string): { name: string; location: string; usable: boolean; sharedBy: string | null; shared: boolean } | undefined {
    const r = q.get(this.db, "SELECT p.*, u.name AS owner_name FROM ai_providers p LEFT JOIN users u ON u.id = p.owner_user_id WHERE p.id = ?", id);
    if (!r) return undefined;
    const p = this.shape(r);
    return { name: p.name, location: p.location, usable: this.usableIn(p, householdId), sharedBy: p.shared ? p.owner_name ?? null : null, shared: p.shared };
  }

  private check(i: ProviderInput) {
    const name = String(i.name ?? "").trim();
    if (!name) throw new CommandError("Give the provider a name");
    if (!["openai", "anthropic"].includes(i.adapter)) throw new CommandError("Unknown provider kind");
    if (!/^https?:\/\//i.test(i.baseUrl ?? "")) throw new CommandError("The address must start with http:// or https://");
    if (i.location !== "network" && i.location !== "cloud") throw new CommandError("Unknown location");
    return name;
  }

  create(ownerUserId: string, i: ProviderInput, id: string = randomUUID()): Row {
    const name = this.check(i);
    // A request still in flight when its person was removed must not leave their key behind.
    if (q.get(this.db, "SELECT 1 AS x FROM users WHERE id = ? AND removed_at IS NOT NULL", ownerUserId)) throw new CommandError("Sign in first", "not_found");
    const ts = this.now().toISOString();
    const key = typeof i.key === "object" ? i.key.enc : null;
    q.run(
      this.db,
      `INSERT INTO ai_providers (id, owner_user_id, name, adapter, base_url, api_key_enc, location, models, prices, limits, shared, consent_epoch, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, 1)`,
      id, ownerUserId, name, i.adapter, i.baseUrl.replace(/\/+$/, ""), key, i.location, json(i.models ?? null), json(i.prices), json(i.limits), ts, ts,
    );
    return this.get(id)!;
  }

  /** Owner only. A changed address or location bumps the consent epoch, so households that agreed to the old one must agree again. */
  update(userId: string, id: string, i: ProviderInput, version?: number): Row {
    const cur = this.owned(userId, id);
    if (version != null && version !== cur.version) throw new ConflictError(ProviderStore.publicView(this.shape(cur)));
    const name = this.check(i);
    const baseUrl = i.baseUrl.replace(/\/+$/, "");
    const moved = cur.base_url !== baseUrl || cur.location !== i.location;
    q.run(
      this.db,
      `UPDATE ai_providers SET name = ?, adapter = ?, base_url = ?, location = ?, models = ?, prices = ?, limits = ?, consent_epoch = consent_epoch + ?, updated_at = ?, version = version + 1 WHERE id = ?`,
      name, i.adapter, baseUrl, i.location, json(i.models ?? null), json(i.prices), json(i.limits), moved ? 1 : 0, this.now().toISOString(), id,
    );
    if (typeof i.key === "object") q.run(this.db, "UPDATE ai_providers SET api_key_enc = ? WHERE id = ?", i.key.enc, id);
    else if (i.key === "clear") q.run(this.db, "UPDATE ai_providers SET api_key_enc = NULL WHERE id = ?", id);
    return this.get(id)!;
  }

  /** The runner's check at call time: where the address really points. Bumps the epoch when that differs from what's saved. */
  refreshLocation(id: string, location: "network" | "cloud") {
    q.run(this.db, "UPDATE ai_providers SET location = ?, consent_epoch = consent_epoch + 1, updated_at = ?, version = version + 1 WHERE id = ? AND location <> ?", location, this.now().toISOString(), id, location);
  }

  setShared(userId: string, id: string, shared: boolean): Row {
    this.owned(userId, id);
    q.run(this.db, "UPDATE ai_providers SET shared = ?, updated_at = ?, version = version + 1 WHERE id = ?", shared ? 1 : 0, this.now().toISOString(), id);
    return this.get(id)!;
  }

  /**
   * The owner can always delete; so can the server's owner, but only a shared provider (or one whose owner is gone), so a
   * private model stays private. Features in households that used it say it is no longer there.
   */
  delete(userId: string, id: string, serverOwnerId?: string) {
    const p = this.get(id);
    if (!p) throw new CommandError("Provider not found", "not_found");
    const isOwner = p.owner_user_id === userId;
    if (!isOwner && !(serverOwnerId === userId && (p.shared || !p.owner_user_id))) throw new CommandError("Provider not found", "not_found");
    q.run(this.db, "DELETE FROM ai_provider_usage WHERE provider_id = ?", id);
    q.run(this.db, "DELETE FROM ai_providers WHERE id = ?", id);
  }

  /** The provider only if this person owns it; 404 otherwise, the same answer as one that doesn't exist. */
  owned(userId: string, id: string): Row {
    const p = this.get(id);
    if (!p || p.owner_user_id !== userId) throw new CommandError("Provider not found", "not_found");
    return p;
  }

  // ---------- usage, counted across every household (one key, one bill) ----------

  recordUsage(providerId: string, householdId: string, at: Date, calls: number, tokensIn: number, tokensOut: number) {
    q.run(
      this.db,
      `INSERT INTO ai_provider_usage (provider_id, household_id, day, calls, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id, household_id, day) DO UPDATE SET calls = calls + excluded.calls, tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out`,
      providerId, householdId, dayOf(at), calls, tokensIn, tokensOut,
    );
  }

  /** Calls made today (UTC) and tokens used this month, across every household. */
  usage(providerId: string, now: Date): { callsToday: number; tokensMonth: number } {
    const a = q.get(this.db, "SELECT COALESCE(SUM(calls), 0) AS n FROM ai_provider_usage WHERE provider_id = ? AND day = ?", providerId, dayOf(now))!;
    const b = q.get(this.db, "SELECT COALESCE(SUM(tokens_in + tokens_out), 0) AS n FROM ai_provider_usage WHERE provider_id = ? AND substr(day, 1, 7) = ?", providerId, dayOf(now).slice(0, 7))!;
    return { callsToday: a.n as number, tokensMonth: b.n as number };
  }

  /** Per household and day, for the owner's view. Household ids only: the route turns them into names. */
  usageByHousehold(providerId: string, days = 30, now = this.now()): { householdId: string; day: string; calls: number; tokensIn: number; tokensOut: number }[] {
    const since = dayOf(new Date(now.getTime() - days * 86_400_000));
    return q
      .all(this.db, "SELECT * FROM ai_provider_usage WHERE provider_id = ? AND day >= ? ORDER BY day DESC, household_id", providerId, since)
      .map((r) => ({ householdId: r.household_id as string, day: r.day as string, calls: r.calls as number, tokensIn: r.tokens_in as number, tokensOut: r.tokens_out as number }));
  }

  // ---------- moving over from household databases ----------

  /**
   * The one-time move: providers saved in household databases (before they were set up once per server) become the
   * server owner's, private until shared. Identical adapter, address and key collapse into one; each household's
   * features are repointed to the survivor. Idempotent: a household with nothing left to move is untouched. A household
   * that needs a migration decision is skipped and picked up next start.
   */
  moveFromHouseholds(households: Households, secrets: Secrets, ownerUserId: string | undefined): number {
    if (!ownerUserId) return 0;
    const seen = new Map<string, string>();
    for (const p of q.all(this.db, "SELECT * FROM ai_providers")) {
      seen.set(this.fingerprint(p.adapter, p.base_url, this.open(secrets, p.api_key_enc)), p.id);
    }
    let moved = 0;
    for (const h of households.list()) {
      const r = households.open(h.id);
      if ("issues" in r) continue;
      const L = r.ledger.db;
      const rows = q.all(L, "SELECT * FROM ai_providers ORDER BY created_at, id");
      if (!rows.length) continue;
      const remap = new Map<string, string>();
      for (const p of rows) {
        const fp = this.fingerprint(p.adapter, p.base_url, this.open(secrets, p.api_key_enc));
        let target = seen.get(fp);
        if (!target) {
          target = p.id as string;
          // An id already used by another household's different provider keeps the survivor distinct.
          if (q.get(this.db, "SELECT 1 AS x FROM ai_providers WHERE id = ?", target)) target = randomUUID();
          q.run(
            this.db,
            `INSERT INTO ai_providers (id, owner_user_id, name, adapter, base_url, api_key_enc, location, models, prices, limits, shared, consent_epoch, created_at, updated_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, 1)`,
            target, ownerUserId, p.name, p.adapter, p.base_url, p.api_key_enc, p.location, p.models, p.prices, p.limits, p.created_at, p.updated_at,
          );
          seen.set(fp, target);
          moved++;
        }
        if (target !== p.id) remap.set(p.id as string, target);
      }
      // One pass over the complete old-to-new map, so a repoint never chains into another.
      if (remap.size) {
        const olds = [...remap.keys()];
        const marks = olds.map(() => "?").join(",");
        const cases = olds.map(() => "WHEN ? THEN ?").join(" ");
        const args = olds.flatMap((o) => [o, remap.get(o)!]);
        for (const col of ["provider_id", "consent_provider_id"]) {
          q.run(L, `UPDATE ai_features SET ${col} = CASE ${col} ${cases} END WHERE ${col} IN (${marks})`, ...args, ...olds);
        }
      }
      q.run(L, "DELETE FROM ai_providers");
    }
    return moved;
  }

  private open(secrets: Secrets, enc: string | null): string {
    if (!enc) return "";
    try {
      return secrets.decrypt(enc);
    } catch {
      return `sealed:${enc}`;
    }
  }
  private fingerprint(adapter: string, baseUrl: string, key: string) {
    return JSON.stringify([adapter, String(baseUrl).replace(/\/+$/, ""), key]);
  }
}
