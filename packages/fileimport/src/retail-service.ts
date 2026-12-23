// Store order files as the app takes them in (docs/specs/2026-12-16-retail-orders): stage an upload, preview what it
// would add, then commit. The staging works like a bank file's, but keeps only what was read, never the file.
import { createHash } from "node:crypto";
import { importRetailOrders, previewRetailOrders, retailChargesToReview, RETAILERS, type Ledger, type RetailEntry, type RetailInput, type RetailOrder, type RetailRefund } from "@gmoney/core";
import { parseRetailFile, type RetailFile } from "./retail.ts";
import { ImportError } from "./service.ts";

export interface RetailPreview {
  token: string;
  retailer: string;
  fileNames: string[];
  /** Order dates the files cover */
  from: string | null;
  to: string | null;
  added: number;
  updated: number;
  unchanged: number;
  cancelled: number;
  /** Items of orders already here that this gives a price */
  priced: number;
  /** Lines of the list of payments that are new */
  payments: number;
  /** Whole Foods orders on a pasted page, which were left out */
  wholeFoods: number;
  /** The newest few orders that weren't cancelled. `total` is the whole order, or its items' prices when no file says. */
  newest: { date: string; items: string[]; total: number }[];
  /** Rows of the files that couldn't be read, and orders that couldn't be stored */
  skipped: { file?: string; row?: number; reason: string }[];
}

export interface RetailImported {
  /** null when nothing was new */
  batchId: string | null;
  added: number;
  updated: number;
  unchanged: number;
  cancelled: number;
  priced: number;
  payments: number;
  /** Items now on the added and updated orders */
  items: number;
  /** Which store the import was of */
  retailer: string;
  /** Orders that couldn't be stored or read, with why */
  skipped: { reason: string }[];
  /** Charges now waiting for the user's yes */
  toReview: number;
}

interface Upload {
  /** By the file's content, so adding the same one twice adds nothing */
  files: Map<string, { name: string; parsed: RetailFile }>;
  at: number;
}

const TTL_MS = 30 * 60_000;
/** The zip also holds folders gmoney never reads, so it can be far larger than a bank export. */
export const MAX_RETAIL_BYTES = 100 * 1024 * 1024;
const MAX_UPLOADS = 5;
const MAX_FILES = 6;
const NEWEST = 4;

const refundKey = (r: RetailRefund) => `${r.orderRef}|${r.date}|${r.amount}`;
const entryKey = (e: RetailEntry) => `${refundKey(e)}|${e.paidWith}`;

/** Each key as many times as the file that lists it most often does. */
function most<T>(lists: T[][], key: (x: T) => string): T[] {
  const all = new Map<string, T[]>();
  for (const list of lists) {
    const mine = new Map<string, T[]>();
    for (const x of list) {
      const same = mine.get(key(x));
      if (same) same.push(x);
      else mine.set(key(x), [x]);
    }
    for (const [k, same] of mine) if (same.length > (all.get(k)?.length ?? 0)) all.set(k, same);
  }
  return [...all.values()].flat();
}

/** One input from several files. A refund two files both list counts once; one a file lists twice counts twice. */
function combine(files: RetailFile[]): RetailInput {
  return {
    retailer: files[0].retailer,
    orders: files.flatMap((f) => f.orders),
    refunds: most(files.map((f) => f.refunds), refundKey),
    entries: most(files.map((f) => f.entries), entryKey),
  };
}

/** The files may each know half of an order: the total in one, the items in the other. */
function newest(orders: RetailOrder[]) {
  const byRef = new Map<string, { date: string; total: number | null; card: number | null; items: string[]; sum: number; cancelled: boolean }>();
  for (const o of orders) {
    const cur = byRef.get(o.orderRef) ?? { date: o.date, total: null, card: null, items: [], sum: 0, cancelled: false };
    byRef.set(o.orderRef, cur);
    cur.total ??= o.total;
    cur.card ??= o.cardTotal ?? null;
    cur.cancelled ||= o.cancelled;
    if (o.items.length > cur.items.length) {
      cur.items = o.items.map((i) => i.name);
      cur.sum = o.items.reduce((s, i) => s + (i.total ?? i.amount ?? 0), 0);
    }
  }
  return [...byRef.values()]
    .filter((o) => !o.cancelled)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, NEWEST)
    .map((o) => ({ date: o.date, items: o.items, total: o.total ?? o.card ?? o.sum }));
}

/** What the core left out, naming the order by its number; a receipt's is a hash that means nothing to anyone. */
const skippedOrders = (input: RetailInput, skipped: { orderRef: string; reason: string }[]) =>
  skipped.map((s) => ({ reason: s.orderRef && !RETAILERS[input.retailer].receipt(s.orderRef) ? `${s.reason} (order ${s.orderRef})` : s.reason }));

export class RetailImports {
  private uploads = new Map<string, Upload>();

  constructor(private ledger: Ledger) {}

  private get(token: string) {
    const u = this.uploads.get(token);
    if (!u || Date.now() - u.at > TTL_MS) throw new ImportError("That upload has expired. Drop the files in again.", "not_found");
    return u;
  }

  /**
   * Reads one file and previews it, together with the files already under `addTo`. Null when it isn't an order file,
   * so it can be read as a bank file.
   */
  add(bytes: Uint8Array, fileName: string, opts: { timeZone: string; addTo?: string }): RetailPreview | null {
    if (bytes.length > MAX_RETAIL_BYTES) throw new ImportError("This file is over 100 MB, which is more than any order history should be.");
    if (!bytes.length) throw new ImportError("This file is empty.");
    for (const [k, v] of this.uploads) if (Date.now() - v.at > TTL_MS) this.uploads.delete(k);
    const upload: Upload = opts.addTo ? this.get(opts.addTo) : { files: new Map(), at: 0 };
    let parsed: RetailFile | null;
    try {
      parsed = parseRetailFile(bytes, { timeZone: opts.timeZone });
    } catch (e) {
      throw new ImportError((e as Error).message);
    }
    if (!parsed) return null;
    const store = [...upload.files.values()][0]?.parsed.retailer;
    if (store && store !== parsed.retailer) throw new ImportError(`An import holds one store. Finish the ${RETAILERS[store].label} one first.`);
    const hash = createHash("sha256").update(bytes).digest("hex");
    // Each paste holds every page of its preview, so it replaces the one before.
    const replaced = parsed.source === "paste" ? [...upload.files].filter(([, f]) => f.parsed.source === "paste").map(([k]) => k) : [];
    if (!upload.files.has(hash) && upload.files.size - replaced.length >= MAX_FILES) throw new ImportError("That's more order files than one import takes. Import these first.");
    for (const k of replaced) upload.files.delete(k);
    upload.files.set(hash, { name: fileName, parsed });
    upload.at = Date.now();
    const token = opts.addTo ?? this.ledger.id();
    this.uploads.set(token, upload);
    while (this.uploads.size > MAX_UPLOADS) this.uploads.delete(this.uploads.keys().next().value!);
    return this.preview(token);
  }

  preview(token: string): RetailPreview {
    const files = [...this.get(token).files.values()];
    const input = combine(files.map((f) => f.parsed));
    const r = previewRetailOrders(this.ledger, input);
    return {
      token,
      retailer: input.retailer,
      fileNames: files.map((f) => f.name),
      from: r.from,
      to: r.to,
      ...r.orders,
      priced: r.priced,
      payments: r.entries.added,
      wholeFoods: files.reduce((s, f) => s + f.parsed.wholeFoods, 0),
      newest: newest(input.orders),
      skipped: [...files.flatMap((f) => f.parsed.skipped), ...skippedOrders(input, r.skipped)],
    };
  }

  commit(token: string, opts: { actor?: string } = {}): RetailImported {
    const files = [...this.get(token).files.values()];
    const input = combine(files.map((f) => f.parsed));
    const r = importRetailOrders(this.ledger, input, { actor: opts.actor, label: files.map((f) => f.name).join(", ").slice(0, 200) });
    this.uploads.delete(token);
    const skipped = [...files.flatMap((f) => f.parsed.skipped), ...skippedOrders(input, r.skipped)].map((s) => ({ reason: s.reason }));
    return { batchId: r.batchId, ...r.orders, priced: r.priced, payments: r.entries.added, items: r.items, retailer: input.retailer, skipped, toReview: retailChargesToReview(this.ledger.db) };
  }
}
