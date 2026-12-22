import { createHash } from "node:crypto";
import { q, type Db } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CITY_STARTS, US_STATES, descriptionKey } from "./payee.ts";
import { PROPOSAL_LIMITS } from "./proposals.ts";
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
