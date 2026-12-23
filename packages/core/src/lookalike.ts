import { createHash } from "node:crypto";
import { q, type Db } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CITY_STARTS, US_STATES, descriptionKey } from "./payee.ts";
import { CommandError, PROPOSAL_LIMITS } from "./types.ts";
import { LOCAL_AI, localAiOn } from "./local-ai.ts";

/**
 * Look-alike payees (docs/specs/2026-12-17-payee-merge): when an import creates a payee that looks like one the user
 * already has, a `payee_merge` proposal asks "Same as Starbucks?". Local rules only, no model.
 */
export const PAYEE_LOOKALIKE = {
  minLetters: 3,
  fuzzyMin: 0.92,
  fuzzyMinLetters: 6,
  prefixMaxExtra: 2,
  fillers: ["OIL", "COFFEE", "CAFE", "TEA", "AND", "RESTAURANT", "GRILL", "PIZZA", "BAKERY", "MARKET", "SUPERMARKET", "PHARMACY", "STORE", "STORES", "SHOP"],
  trailing: ["INC", "LLC", "CO", "CORP", "COMPANY", "LTD", "USA", "STORE", "STORES"],
  maxPerBatch: 50,
} as const;

export type LookalikeKind = "same" | "prefix" | "fuzzy";

/** A payee's name reduced to the part that says who it is: no "The", store numbers, places or company endings. */
export function lookalikeKey(name: string): string {
  let s = (name || "").toUpperCase();
  s = s.replace(/\b([A-Z]{1,3})&([A-Z]{1,3})\b/g, "$1$2").replace(/&/g, " AND ");
  s = s.replace(/['\u2019]/g, "");
  s = descriptionKey(s);
  s = s.replace(/[^A-Z0-9]+/g, " ").trim();
  let words = s.split(" ").filter(Boolean);
  if (words[0] === "THE") words = words.slice(1);
  const trailing: readonly string[] = PAYEE_LOOKALIKE.trailing;
  while (words.length > 1) {
    const last = words[words.length - 1];
    const drop =
      US_STATES.includes(last) ||
      CITY_STARTS.has(last) ||
      /^[A-Z]{1,2}$/.test(last) ||
      trailing.includes(last) ||
      /^\d{3,}$/.test(last) ||
      (/^\d{1,2}$/.test(last) && words.length >= 3);
    if (!drop) break;
    words.pop();
  }
  return words.join(" ");
}

/** Jaro-Winkler similarity, 0..1 (prefix scale 0.1, up to 4 characters). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const ma = new Array<boolean>(a.length).fill(false);
  const mb = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j <= Math.min(b.length - 1, i + range); j++) {
      if (!mb[j] && a[i] === b[j]) {
        ma[i] = mb[j] = true;
        matches++;
        break;
      }
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!ma[i]) continue;
    while (!mb[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let l = 0;
  while (l < 4 && l < a.length && l < b.length && a[l] === b[l]) l++;
  return jaro + l * 0.1 * (1 - jaro);
}

const letters = (key: string) => key.replace(/[^A-Z]/g, "").length;
const numberWords = (key: string) => key.split(" ").filter((w) => /^\d+$/.test(w)).join(" ");

/** How alike two payee names are, by the first rule that fires, or null. Symmetric. */
export function compareNames(a: string, b: string): { kind: LookalikeKind; score: number } | null {
  return compareKeys(lookalikeKey(a), lookalikeKey(b));
}

function compareKeys(ka: string, kb: string): { kind: LookalikeKind; score: number } | null {
  const P = PAYEE_LOOKALIKE;
  if (!ka || !kb) return null;
  if (letters(ka) < P.minLetters || letters(kb) < P.minLetters) return null;
  if (numberWords(ka) !== numberWords(kb)) return null;
  if (ka === kb) return { kind: "same", score: 1 };
  const wa = ka.split(" ");
  const wb = kb.split(" ");
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (long.length > short.length && short.every((w, i) => w === long[i])) {
    const extra = long.slice(short.length);
    const fillers: readonly string[] = P.fillers;
    if (extra.length <= P.prefixMaxExtra && (short.length >= 2 || extra.every((w) => fillers.includes(w)))) return { kind: "prefix", score: 0.95 };
  }
  if (wa.length === wb.length && letters(ka) >= P.fuzzyMinLetters && letters(kb) >= P.fuzzyMinLetters) {
    const jw = jaroWinkler(ka, kb);
    if (jw >= P.fuzzyMin) return { kind: "fuzzy", score: Math.round(jw * 1000) / 1000 };
  }
  return null;
}

const dedupeKey = (a: string, b: string) => createHash("sha256").update(["payee_merge", ...[a, b].sort()].join("\n")).digest("hex");

export interface Lookalike {
  payeeId: string;
  name: string;
  kind: LookalikeKind;
  score: number;
}

/**
 * The best existing payee the given one looks like, or null. Read only. `skip` holds payees that must not be
 * candidates (new ones the importer has not looked at yet, so a pair is asked once, newer into older).
 */
export function findLookalike(db: Db, payeeId: string, skip?: ReadonlySet<string>): Lookalike | null {
  const me = q.get(db, "SELECT id, name FROM payees WHERE id = ?", payeeId);
  return me ? bestFor(db, me.name, me.id, skip) : null;
}

/** The same check for a name typed in (the CLI): `gmoney payees lookalike <name>`. Read only. */
export function findLookalikeByName(db: Db, name: string): Lookalike | null {
  const me = q.get(db, "SELECT id FROM payees WHERE name = ? COLLATE NOCASE", name.trim());
  return bestFor(db, name, me?.id ?? null);
}

function bestFor(db: Db, name: string, selfId: string | null, skip?: ReadonlySet<string>): Lookalike | null {
  if (name === "Starting Balance") return null;
  const mine = lookalikeKey(name);
  if (letters(mine) < PAYEE_LOOKALIKE.minLetters) return null;
  const blocked = new Set(
    q
      .all(db, "SELECT dedupe_key FROM proposals WHERE kind = 'payee_merge' AND status IN ('open', 'dismissed') AND dedupe_key IS NOT NULL")
      .map((r) => r.dedupe_key as string),
  );
  const others = q.all(
    db,
    `SELECT p.id, p.name FROM payees p WHERE p.id != ? AND p.name != 'Starting Balance'
     AND EXISTS (SELECT 1 FROM transactions t WHERE t.payee_id = p.id AND t.deleted = 0 AND t.transfer_like = 0 AND t.is_starting_balance = 0)`,
    selfId ?? "",
  );
  let best: Lookalike | null = null;
  for (const o of others) {
    if (skip?.has(o.id)) continue;
    const hit = compareKeys(mine, lookalikeKey(o.name));
    if (!hit) continue;
    if (selfId && blocked.has(dedupeKey(selfId, o.id))) continue;
    const cand: Lookalike = { payeeId: o.id, name: o.name, kind: hit.kind, score: hit.score };
    if (!best || cand.score > best.score || (cand.score === best.score && (cand.name.localeCompare(best.name, "en", { sensitivity: "base" }) || (cand.payeeId < best.payeeId ? -1 : 1)) < 0)) best = cand;
  }
  return best;
}

export interface LookalikePair {
  /** the one to merge away: fewer transactions, the newer on a tie */
  from: { id: string; name: string; version: number; n: number };
  into: { id: string; name: string; version: number; n: number };
  kind: LookalikeKind;
  score: number;
}

interface Named {
  id: string;
  name: string;
  version: number;
  n: number;
  created: string;
  key: string;
  words: number;
  /** how many of each character of the key, for the quick bound below */
  chars: Uint8Array;
}

/**
 * Whether two keys can reach `fuzzyMin` at all, from their lengths, shared characters and common start. Jaro-Winkler
 * can't find more matches than the characters the two share, so this never rules out a pair that would pass.
 */
function canBeFuzzy(a: Named, b: Named): boolean {
  let start = 0;
  while (start < 4 && start < a.key.length && a.key[start] === b.key[start]) start++;
  const jaro = (PAYEE_LOOKALIKE.fuzzyMin - start * 0.1) / (1 - start * 0.1);
  const need = (3 * jaro - 1) / (1 / a.key.length + 1 / b.key.length) - 1e-9;
  if (Math.min(a.key.length, b.key.length) < need) return false;
  let shared = 0;
  for (let i = 0; i < a.chars.length; i++) shared += Math.min(a.chars[i], b.chars[i]);
  return shared >= need;
}

/** A space, a digit or a capital: everything `lookalikeKey` leaves. */
function charCounts(key: string): Uint8Array {
  const out = new Uint8Array(37);
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    const at = c >= 65 ? c - 65 : c >= 48 ? c - 48 + 26 : 36;
    if (out[at] < 255) out[at]++;
  }
  return out;
}

/**
 * The pairs on the payees page, by the same rules as the question an import asks: each payee at most once as the one
 * to merge away, with its best match. Hidden payees and pairs kept apart are left out; a pair already asked about in
 * To review is listed. Read only. Only names that can match are compared: `same` and `prefix` share a first word,
 * `fuzzy` the number of words (a typo can be in the first one).
 */
export function listLookalikes(db: Db): LookalikePair[] {
  if (!localAiOn(db, LOCAL_AI.lookalike)) return [];
  const apart = new Set(
    q.all(db, "SELECT dedupe_key FROM proposals WHERE kind = 'payee_merge' AND status = 'dismissed' AND dedupe_key IS NOT NULL").map((r) => r.dedupe_key as string),
  );
  const payees: Named[] = q
    .all(
      db,
      `SELECT p.id, p.name, p.version, p.created_at,
         (SELECT COUNT(*) FROM transactions t WHERE t.payee_id = p.id AND t.deleted = 0) AS n
       FROM payees p WHERE p.name != 'Starting Balance' AND p.hidden_at IS NULL
         AND EXISTS (SELECT 1 FROM transactions t WHERE t.payee_id = p.id AND t.deleted = 0 AND t.transfer_like = 0 AND t.is_starting_balance = 0)`,
    )
    .map((r) => {
      const key = lookalikeKey(r.name);
      return { id: r.id, name: r.name, version: r.version, n: r.n, created: r.created_at, key, words: key.split(" ").length, chars: charCounts(key) };
    })
    .filter((p) => letters(p.key) >= PAYEE_LOOKALIKE.minLetters);

  const best = new Map<string, { from: Named; into: Named; kind: LookalikeKind; score: number }>();
  const seen = new Set<string>();
  const consider = (a: Named, b: Named) => {
    const pair = a.id < b.id ? `${a.id}\n${b.id}` : `${b.id}\n${a.id}`;
    if (seen.has(pair)) return;
    seen.add(pair);
    const hit = compareKeys(a.key, b.key);
    if (!hit || (apart.size && apart.has(dedupeKey(a.id, b.id)))) return;
    const newer = (x: Named, y: Named) => x.created > y.created || (x.created === y.created && x.id > y.id);
    const [from, into] = a.n < b.n || (a.n === b.n && newer(a, b)) ? [a, b] : [b, a];
    const old = best.get(from.id);
    if (!old || hit.score > old.score || (hit.score === old.score && (into.name.localeCompare(old.into.name, "en", { sensitivity: "base" }) || (into.id < old.into.id ? -1 : 1)) < 0)) {
      best.set(from.id, { from, into, ...hit });
    }
  };

  const group = (key: (p: Named) => string) => {
    const out = new Map<string, Named[]>();
    for (const p of payees) {
      const k = key(p);
      const list = out.get(k);
      if (list) list.push(p);
      else out.set(k, [p]);
    }
    return out.values();
  };
  for (const list of group((p) => p.key.split(" ", 1)[0])) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) consider(list[i], list[j]);
  }
  const long = (p: Named) => letters(p.key) >= PAYEE_LOOKALIKE.fuzzyMinLetters;
  for (const list of group((p) => (long(p) ? `${p.words} ${numberWords(p.key)}` : ""))) {
    if (!long(list[0])) continue;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (canBeFuzzy(list[i], list[j])) consider(list[i], list[j]);
  }

  const side = (p: Named) => ({ id: p.id, name: p.name, version: p.version, n: p.n });
  return [...best.values()]
    .map((x) => ({ from: side(x.from), into: side(x.into), kind: x.kind, score: x.score }))
    .sort((a, b) => a.from.name.localeCompare(b.from.name, "en", { sensitivity: "base" }) || (a.from.id < b.from.id ? -1 : 1));
}

/**
 * The user says two payees aren't the same, having never been asked: recorded as a dismissed question, so the pair
 * isn't listed or asked about again. An open question about them is dismissed instead.
 */
export function keepPayeesApart(ledger: Ledger, cmd: { id: string; otherId: string }) {
  const db = ledger.db;
  const me = q.get(db, "SELECT id, name FROM payees WHERE id = ?", cmd.id);
  const other = q.get(db, "SELECT id, name FROM payees WHERE id = ?", cmd.otherId);
  if (!me || !other) throw new CommandError("Payee not found", "not_found");
  if (me.id === other.id) throw new CommandError("Pick two different payees.");
  const key = dedupeKey(me.id, other.id);
  const now = ledger.now();
  const asked = q.all(db, "SELECT id, status FROM proposals WHERE kind = 'payee_merge' AND dedupe_key = ? AND status IN ('open', 'dismissed')", key);
  const open = asked.filter((p) => p.status === "open");
  for (const p of open) ledger.updateRow("proposals", p.id, { status: "dismissed", resolved_at: now }, "proposal.dismissed");
  if (asked.length) return { id: asked[0].id as string };
  const hit = compareNames(me.name, other.name);
  const id = ledger.id();
  const stamp = { origin_kind: "gmoney", origin_name: "lookalike" };
  ledger.insertRow(
    "proposals",
    {
      id,
      kind: "payee_merge",
      status: "dismissed",
      payee_id: me.id,
      other_payee_id: other.id,
      match_type: hit?.kind ?? null,
      name: me.name,
      confidence: hit?.score ?? null,
      dedupe_key: key,
      ...stamp,
      created_at: now,
      updated_at: now,
      resolved_at: now,
    },
    "proposal.created",
    { kind: "payee_merge", payee_id: me.id, other_payee_id: other.id, ...stamp },
  );
  return { id };
}

/** Writes one `payee_merge` proposal for the new payee's best look-alike. Returns its id, or null when none. */
export function proposeLookalike(ledger: Ledger, payeeId: string, txId: string, skip?: ReadonlySet<string>): string | null {
  const db = ledger.db;
  if (!localAiOn(db, LOCAL_AI.lookalike)) return null;
  if ((q.get(db, "SELECT COUNT(*) AS n FROM proposals WHERE status = 'open'")!.n as number) >= PROPOSAL_LIMITS.openPerHousehold) return null;
  const hit = findLookalike(db, payeeId, skip);
  if (!hit) return null;
  const me = q.get(db, "SELECT name FROM payees WHERE id = ?", payeeId)!;
  const id = ledger.id();
  const now = ledger.now();
  const stamp = { origin_kind: "gmoney", origin_name: "lookalike" };
  ledger.insertRow(
    "proposals",
    {
      id,
      kind: "payee_merge",
      status: "open",
      transaction_id: txId,
      payee_id: payeeId,
      other_payee_id: hit.payeeId,
      match_type: hit.kind,
      name: me.name,
      confidence: hit.score,
      reason: null,
      dedupe_key: dedupeKey(payeeId, hit.payeeId),
      ...stamp,
      created_at: now,
      updated_at: now,
    },
    "proposal.created",
    { kind: "payee_merge", transaction_id: txId, payee_id: payeeId, other_payee_id: hit.payeeId, ...stamp, match_kind: hit.kind, score: hit.score },
  );
  return id;
}
