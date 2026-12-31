// File import as the app uses it: stage an upload, preview it (account, mapping, sample rows, what's new),
// commit it, and remember the answers so the next file from the same place imports with no questions.
import { descriptionKey, fileSource, listCategories, movedOutTo, q, recordWasMoved, reapplyRecords, type ImportSummary, type ImportTx, type Ledger, type Row } from "@gmoney/core";
import { applyCsvMapping, categoryColumnFromHeaders, categoryKeyFor, csvRowToTx, detectCsv, type CsvDetection, type CsvMapping } from "./csv.ts";
import { looksLikeOfx, parseOfx } from "./ofx.ts";
import type { AccountHint, FileFormat, FileStatement, ParsedFile, Review } from "./types.ts";
import { decodeText, type DateFormat } from "./values.ts";
import { commitYnab, previewYnab, type YnabChoices, type YnabPreview, type YnabResult } from "./ynab-service.ts";
import { isRegisterEntry, parseYnab, type YnabFile } from "./ynab.ts";
import { looksLikeZip, readZip } from "./zip.ts";

export interface StatementChoice {
  /** An existing account, or "new" to create one named `newName` */
  accountId?: string | null;
  newName?: string;
  newType?: string;
  /** Flip every sign (a bank that writes money out as positive) */
  invert?: boolean;
  skip?: boolean;
}

export interface Choices {
  /** CSV only: the mapping the user confirmed or edited */
  mapping?: CsvMapping;
  statements?: StatementChoice[];
  /**
   * The answer to "this file has its own categories": use them as guesses (`map`, with the user's pairing) or ignore
   * them. `label` names the source ("Empower"); it defaults to the preview's. Only used while there is no setting yet.
   */
  categories?: { mode: "map" | "ignore"; label?: string; map?: { sourceCategory: string; categoryId: string | null }[] };
  /** The answers for a YNAB register */
  ynab?: YnabChoices;
}

/** What a file's own categories will do, and the pairing to confirm. `mode: null` means nobody has decided yet. */
export interface CategoriesPreview {
  key: string;
  label: string;
  mode: "map" | "ignore" | null;
  /** The setting's version, or null while there is no setting yet */
  version: number | null;
  /** Set while the question is open: why the preview isn't ready */
  reason?: string;
  items: { text: string; count: number; categoryId: string | null; decided: boolean }[];
}

export interface StatementPreview {
  index: number;
  account: AccountHint;
  accountId: string | null;
  accountName: string | null;
  /** Why this account was picked, for the preview */
  accountReason: string | null;
  suggestedName: string;
  suggestedType: string;
  /**
   * What the file suggests about the kind of account, when it says something: why a new account would be that type,
   * or that the chosen account's type doesn't fit. Shown beside the account; never blocks the import.
   */
  typeNote: string | null;
  invert: boolean;
  review: Review;
  rows: number;
  range: { start: string; end: string } | null;
  skipped: FileStatement["skipped"];
  /** Newest first, as the app shows them */
  sample: { date: string; amount: number; description: string }[];
  /** From a dry run against the chosen account: how much of the file is already in gmoney */
  counts: { new: number; alreadyHave: number; possibleDuplicates: number } | null;
}

export interface Preview {
  token: string;
  fileName: string;
  /** "ynab": another app's whole history, described by `ynab` instead of `statements` */
  format: FileFormat | "ynab";
  notes: string[];
  /** Nothing to ask: every statement has an account and a trusted mapping */
  ready: boolean;
  statements: StatementPreview[];
  /** A YNAB register: which account and category each of its names goes to, and what would be added */
  ynab?: YnabPreview;
  /** A CSV with a category column: the source's own categories and what to do with them */
  categories?: CategoriesPreview;
  csv?: {
    mapping: CsvMapping;
    mappingSource: "saved" | "detected" | "edited";
    explain: string[];
    dateOptions: DateFormat[];
    headers: string[];
    /** The first rows as they appear in the file, for the column editor */
    rawSample: string[][];
    layout: string;
  };
}

export interface ImportProfile {
  id: string;
  format: FileFormat;
  layout: string;
  account_key: string;
  account_id: string;
  account_name: string;
  mapping: CsvMapping | null;
  invert: boolean;
  institution: string | null;
  download_url: string | null;
  last_import_at: string | null;
  last_through: string | null;
  version: number;
}

interface Staged {
  bytes: Uint8Array;
  fileName: string;
  at: number;
}

const STAGE_TTL_MS = 30 * 60_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export class FileImports {
  private staged = new Map<string, Staged>();

  constructor(private ledger: Ledger) {}

  stage(bytes: Uint8Array, fileName: string): string {
    if (bytes.length > MAX_FILE_BYTES) throw new ImportError("This file is over 20 MB, which is more than any bank export should be.");
    if (!bytes.length) throw new ImportError("This file is empty.");
    // YNAB's export is a zip: only its register is kept.
    if (looksLikeZip(bytes)) bytes = reported(() => readZip(bytes, (path) => (isRegisterEntry(path) ? "register" : undefined)))[0]?.data ?? bytes;
    const now = Date.now();
    for (const [k, v] of this.staged) if (now - v.at > STAGE_TTL_MS) this.staged.delete(k);
    const token = this.ledger.id();
    this.staged.set(token, { bytes, fileName, at: now });
    return token;
  }

  private get(token: string) {
    const s = this.staged.get(token);
    if (!s) throw new ImportError("That upload has expired. Drop the file in again.", "not_found");
    return s;
  }

  preview(token: string, choices: Choices = {}): Preview {
    const s = this.get(token);
    return this.build(token, s, choices);
  }

  private build(token: string, s: Staged, choices: Choices): Preview {
    const text = decodeText(s.bytes);
    const ynab = this.readYnab(text, choices);
    if (ynab) return this.ynabPreview(token, s, ynab, choices);
    let parsed: ParsedFile;
    let csv: Preview["csv"];
    let detection: CsvDetection | null = null;
    let layout = "";
    const mappingReview: string[] = [];
    try {
      if (looksLikeOfx(text) || /\.(ofx|qfx|qbo)$/i.test(s.fileName)) {
        parsed = parseOfx(text);
      } else {
        detection = detectCsv(text, s.fileName);
        layout = detection.fingerprint;
        const saved = this.savedMapping(layout);
        const picked = choices.mapping ?? saved ?? detection.mapping;
        // A mapping saved (or sent) before categories existed gets the detected column; null is the user's "don't read them".
        let mapping = picked.category === undefined && detection.mapping.category != null ? { ...picked, category: detection.mapping.category } : picked;
        // The status column is only detected once a row needs skipping, so an earlier file of this layout may not have had it.
        if (mapping.status == null && detection.mapping.status != null) mapping = { ...mapping, status: detection.mapping.status };
        const source = choices.mapping ? "edited" : saved ? "saved" : "detected";
        parsed = applyCsvMapping(detection.rows, mapping, detection.last4, layout);
        if (source === "detected") mappingReview.push("First file with these columns: check that a few rows read right.", ...detection.review.reasons);
        if (source === "saved") {
          const bad = parsed.statements.reduce((n, st) => n + (st.skipped.find((x) => x.reason.startsWith("rows without"))?.count ?? 0), 0);
          if (bad > Math.max(1, detection.rows.length * 0.05)) mappingReview.push(`${bad} rows don't fit the saved columns any more; the bank may have changed its export.`);
        }
        csv = {
          mapping,
          mappingSource: source,
          explain: source === "detected" ? detection.explain : explainMapping(mapping),
          dateOptions: detection.dateOptions,
          headers: mapping.headers,
          rawSample: detection.rows.slice(0, 6),
          layout,
        };
      }
    } catch (e) {
      if (e instanceof ImportError) throw e;
      throw new ImportError((e as Error).message);
    }
    const format = parsed.format;
    const categories = csv ? this.categoriesPreview(parsed, layout, s.fileName, detection?.mapping.headers ?? [], choices) : undefined;

    const statements = parsed.statements.map((st, index): StatementPreview => {
      const choice = choices.statements?.[index] ?? {};
      const profile = this.findProfile(format, layout, st);
      const invert = choice.invert ?? !!profile.profile?.invert;
      const txs = invert ? st.transactions.map((t) => ({ ...t, amount: -t.amount })) : st.transactions;
      let accountId = choice.accountId && choice.accountId !== "new" ? choice.accountId : choice.accountId === "new" ? null : profile.accountId;
      let accountReason = choice.accountId ? "Your choice" : profile.reason;
      // What to ask, in three parts. Anything the user sent explicitly counts as their answer.
      const reasons: string[] = choices.mapping ? [] : [...mappingReview];
      if (choice.accountId === "new") {
        if (!choice.newName?.trim()) reasons.push("Give the new account a name.");
      } else if (!choice.accountId && !profile.profile) {
        // Several accounts share this CSV layout and nothing in the file says which: let the rows decide.
        if (!accountId && profile.candidates.length > 1) {
          const pick = this.byOverlap(format, profile.candidates, txs);
          if (pick) {
            accountId = pick;
            accountReason = "Most of these rows are already in this account";
          }
        }
        reasons.push(accountId ? "First file for this account: check that it's the right one." : "Which account is this? Pick one or create it.");
      }
      if (format === "ofx" && st.account.type === "credit" && !profile.profile && choice.invert == null) {
        const pos = txs.filter((t) => t.amount > 0).length;
        if (pos > txs.length * 0.6) reasons.push("Most amounts on this card are positive, which usually means the signs are flipped. Check them.");
      }

      const acct = accountId ? this.ledger.getAccount(accountId) : null;
      if (accountId && !acct) throw new ImportError("That account no longer exists.", "not_found");
      // A remembered file goes in without a question, which would put rows the user moved away back where they were.
      if (acct && !choice.accountId && profile.profile?.last_import_at) {
        const movedTo = movedOutTo(this.ledger.db, acct.id, format, profile.profile.last_import_at);
        const name = movedTo ? this.ledger.getAccount(movedTo)?.name : null;
        if (name) reasons.push(`You moved rows from this account to ${name}`);
      }
      let counts: StatementPreview["counts"] = null;
      if (acct && txs.length) {
        const dry = this.ledger.importBatch({ source: sourceFor(format, acct.id), accounts: [{ accountId: acct.id, transactions: this.stabilize(format, acct.id, txs) }], dryRun: true });
        counts = { new: dry.created, alreadyHave: dry.autoMatched + dry.unchanged + dry.updatedByBank, possibleDuplicates: dry.duplicateSuggestions };
      }
      // A CSV that doesn't say which account it's from was matched on its columns alone. A bank uses the same
      // columns for all its accounts, so go ahead only when some rows are already in that account; otherwise ask.
      if (format === "csv" && !st.account.key && profile.profile && !choice.accountId && acct && counts && counts.alreadyHave === 0) {
        accountReason = "This file doesn't say which account it's from";
        reasons.push(`None of these rows are in ${acct.name} yet. Check that it's the right account: your bank may use the same file layout for all its accounts.`);
      }
      const suggestedType = choice.newType ?? st.account.type ?? typeFromName(s.fileName);
      const sorted = [...txs].sort((a, b) => b.date.localeCompare(a.date));
      return {
        index,
        account: st.account,
        accountId: acct?.id ?? null,
        accountName: acct?.name ?? null,
        accountReason: acct ? accountReason : null,
        suggestedName: choice.newName?.trim() || suggestName(st.account, s.fileName),
        suggestedType,
        typeNote: acct ? typeNote(st.account, { name: acct.name, type: acct.type }) : suggestedType === st.account.type ? typeNote(st.account, null) : null,
        invert,
        review: { needed: !choice.skip && reasons.length > 0, reasons: choice.skip ? [] : reasons },
        rows: txs.length,
        range: st.range,
        skipped: st.skipped,
        sample: sorted.slice(0, 6).map((t) => ({ date: t.date, amount: t.amount, description: t.description })),
        counts,
      };
    });

    const active = statements.filter((st, i) => !choices.statements?.[i]?.skip);
    const hasAccount = (st: StatementPreview) => !!st.accountId || (choices.statements?.[st.index]?.accountId === "new" && !!choices.statements[st.index].newName?.trim());
    return {
      token,
      fileName: s.fileName,
      format,
      notes: parsed.notes,
      ready: active.length > 0 && active.every((st) => hasAccount(st) && !st.review.needed) && categories?.mode !== null,
      statements,
      categories,
      csv,
    };
  }

  /** Import a staged file with the user's answers (or none, when the preview was ready). */
  commit(token: string, choices: Choices = {}, opts: { /** Who is importing, for history. */ actor?: string } = {}): CommitResult {
    const s = this.get(token);
    const text = decodeText(s.bytes);
    const ynab = this.readYnab(text, choices);
    if (ynab) {
      const history = reported(() => commitYnab(this.ledger, ynab, choices.ynab ?? {}, { label: s.fileName, actor: opts.actor }));
      this.staged.delete(token);
      return { fileName: s.fileName, results: [], history };
    }
    const preview = this.build(token, s, choices);
    const parsed = preview.csv ? applyCsvMapping(detectCsv(text, s.fileName).rows, preview.csv.mapping, undefined, preview.csv.layout) : parseOfx(text);
    const results: { accountId: string; accountName: string; summary: ImportSummary }[] = [];
    // The source's categories are settled first, so the rows imported below are guessed with them.
    const categoryNote = this.settleCategories(preview.categories, choices, opts.actor);
    for (const st of preview.statements) {
      const choice = choices.statements?.[st.index] ?? {};
      if (choice.skip) continue;
      let accountId = st.accountId;
      if (!accountId && choice.accountId === "new") {
        const name = choice.newName?.trim() || st.suggestedName;
        const type = choice.newType ?? st.suggestedType;
        const out = this.ledger.execute({ type: "createAccount", name, accountType: type, last4: st.account.last4 ?? null, onBudget: !["investment", "loan"].includes(type) }, opts.actor);
        accountId = (out.result as Row).id;
      }
      if (!accountId) throw new ImportError(`Pick an account for ${st.account.name ?? st.suggestedName} first.`);
      const file = parsed.statements[st.index];
      const txs = this.stabilize((preview.format as FileFormat), accountId, st.invert ? file.transactions.map((t) => ({ ...t, amount: -t.amount })) : file.transactions);
      const acct = this.ledger.getAccount(accountId)!;
      // A file's balance never replaces a newer one from a bank connection.
      const useBalance = file.balance != null && !st.invert && (!acct.bank_balance_date || (file.balanceDate ?? "") >= acct.bank_balance_date);
      const summary = this.ledger.importBatch({
        source: sourceFor((preview.format as FileFormat), accountId),
        label: s.fileName,
        startedBy: opts.actor,
        accounts: [{ accountId, transactions: txs, balance: useBalance ? file.balance : undefined, balanceDate: useBalance ? file.balanceDate : undefined }],
      });
      const skipped = file.skipped.map((x) => `${x.count} ${x.reason}`);
      if (skipped.length) summary.notes.push(`Left out: ${skipped.join("; ")}.`);
      summary.notes.push(...preview.notes);
      this.saveProfile(preview, st, accountId, file);
      results.push({ accountId, accountName: acct.name, summary });
    }
    if (categoryNote && results.length) results[0].summary.notes.push(categoryNote);
    this.staged.delete(token);
    return { fileName: s.fileName, results };
  }

  // ---------- another app's history ----------

  private readYnab(text: string, choices: Choices): YnabFile | null {
    return reported(() => parseYnab(text, choices.ynab?.dateFormat));
  }

  private ynabPreview(token: string, s: Staged, file: YnabFile, choices: Choices): Preview {
    const { ynab, ready } = reported(() => previewYnab(this.ledger, file, choices.ynab ?? {}));
    return { token, fileName: s.fileName, format: "ynab", notes: file.notes, ready, statements: [], ynab };
  }

  // ---------- a file's own categories ----------

  /**
   * The categories the file carries, with what each is paired with. Items already decided in the setting show that
   * pairing; the rest are prefilled (a setting with the same label, then a category with exactly that name, then the
   * same ignoring case; two matches or none means no guess) without being saved until the user commits.
   */
  private categoriesPreview(parsed: ParsedFile, layout: string, fileName: string, headers: string[], choices: Choices): CategoriesPreview | undefined {
    const counts = new Map<string, number>();
    for (const st of parsed.statements) for (const t of st.transactions) if (t.category) counts.set(t.category.text, (counts.get(t.category.text) ?? 0) + 1);
    if (!counts.size) return undefined;
    const db = this.ledger.db;
    const key = categoryKeyFor(layout);
    const setting = q.get(db, "SELECT * FROM import_category_settings WHERE key = ?", key);
    const label = (setting?.label as string | undefined) ?? choices.categories?.label?.trim() ?? knownLabel(headers) ?? fileStem(fileName) ?? "CSV file";
    const siblings = q.all(db, "SELECT key FROM import_category_settings WHERE label = ? AND key != ?", label, key).map((r) => r.key as string);
    const nodes = listCategories(db).filter((c) => c.visible && !c.role);
    const byName = (test: (name: string) => boolean) => {
      const hit = nodes.filter((c) => test(c.name));
      return hit.length === 1 ? hit[0].id : null;
    };
    const answered = new Map((choices.categories?.map ?? []).map((m) => [m.sourceCategory, m.categoryId]));
    const items = [...counts]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([text, count]) => {
        const row = setting ? q.get(db, "SELECT category_id FROM import_category_maps WHERE key = ? AND source_category = ?", key, text) : undefined;
        if (row) return { text, count, categoryId: (row.category_id as string | null) ?? null, decided: true };
        if (answered.has(text)) return { text, count, categoryId: answered.get(text) ?? null, decided: false };
        let categoryId: string | null = null;
        for (const other of siblings) {
          const m = q.get(db, "SELECT category_id FROM import_category_maps WHERE key = ? AND source_category = ?", other, text);
          if (m?.category_id && nodes.some((c) => c.id === m.category_id)) {
            categoryId = m.category_id as string;
            break;
          }
        }
        categoryId ??= byName((n) => n === text) ?? byName((n) => n.toLowerCase() === text.toLowerCase());
        return { text, count, categoryId, decided: false };
      });
    const mode = (setting?.mode as "map" | "ignore" | undefined) ?? choices.categories?.mode ?? null;
    return {
      key,
      label,
      mode,
      version: (setting?.version as number | undefined) ?? null,
      ...(mode === null ? { reason: "This file has its own categories. Use them as guesses, or ignore them?" } : {}),
      items,
    };
  }

  /**
   * Save the user's answer before the rows come in. A new setting stores the answer and the pairings (the ones they
   * set, and the prefilled ones); an existing one only gains pairings for source categories it has no row for yet, and
   * only by name, so an earlier decision is never overridden. Returns a note about categories left without a guess.
   */
  private settleCategories(cat: CategoriesPreview | undefined, choices: Choices, actor?: string): string | null {
    if (!cat || cat.mode === null) return null;
    const answered = choices.categories?.map ?? [];
    if (cat.version === null) {
      const given = new Set(answered.map((m) => m.sourceCategory));
      const map = cat.mode === "map" ? [...answered, ...cat.items.filter((i) => !given.has(i.text) && i.categoryId).map((i) => ({ sourceCategory: i.text, categoryId: i.categoryId }))] : answered;
      this.ledger.execute({ type: "setImportCategories", key: cat.key, label: cat.label, mode: cat.mode, map }, actor);
    } else {
      const map = cat.items.filter((i) => !i.decided && i.categoryId).map((i) => ({ sourceCategory: i.text, categoryId: i.categoryId }));
      if (map.length) this.ledger.execute({ type: "setImportCategories", key: cat.key, version: cat.version, map }, actor);
    }
    if (cat.mode !== "map") return null;
    const decided = new Set((q.all(this.ledger.db, "SELECT source_category FROM import_category_maps WHERE key = ?", cat.key)).map((r) => r.source_category as string));
    const open = cat.items.filter((i) => !decided.has(i.text)).length;
    return open ? `${open} ${cat.label} ${open === 1 ? "category has" : "categories have"} no match yet. Set ${open === 1 ? "it" : "them"} in Settings → Files from your bank.` : null;
  }

  // ---------- profiles ----------

  listProfiles(): ImportProfile[] {
    return q
      .all(this.ledger.db, `SELECT p.*, a.name AS account_name FROM import_profiles p JOIN accounts a ON a.id = p.account_id ORDER BY a.name`)
      .map((p) => ({ ...(p as Omit<ImportProfile, "mapping" | "invert">), invert: !!p.invert, mapping: p.mapping ? (JSON.parse(p.mapping) as CsvMapping) : null }));
  }

  /**
   * Change how a profile reads files. With `reapply`, rows already imported through it are read again:
   * bank facts (date, amount, description) change; payee, category, splits and approval stay.
   */
  updateProfile(id: string, version: number, patch: { mapping?: CsvMapping; invert?: boolean; downloadUrl?: string | null }, reapply = false, actor?: string) {
    const p = q.get(this.ledger.db, "SELECT * FROM import_profiles WHERE id = ?", id);
    if (!p) throw new ImportError("That import setting no longer exists.", "not_found");
    const row: Row = {};
    if (patch.mapping) {
      if (p.format !== "csv") throw new ImportError("Only CSV files have a column mapping.");
      row.mapping = JSON.stringify(patch.mapping);
    }
    if (patch.invert != null) row.invert = patch.invert ? 1 : 0;
    if (patch.downloadUrl !== undefined) row.download_url = cleanUrl(patch.downloadUrl);
    this.ledger.transaction(() => this.ledger.updateRow("import_profiles", id, row, "import_profile.updated", { expectedVersion: version }));
    if (!reapply) return { profile: q.get(this.ledger.db, "SELECT * FROM import_profiles WHERE id = ?", id), reapplied: null };

    const source = sourceFor(p.format, p.account_id);
    const records = q.all(this.ledger.db, "SELECT * FROM imported_records WHERE source = ? AND account_id = ? AND gone = 0 AND raw IS NOT NULL ORDER BY first_seen_at, rowid", source, p.account_id);
    const items: { recordId: string; row: ImportTx }[] = [];
    const flip = patch.invert != null && !!patch.invert !== !!p.invert;
    const saved: CsvMapping | null = patch.mapping ?? (p.mapping ? JSON.parse(p.mapping) : null);
    // A mapping saved before source categories existed reads its category column from the saved headers.
    const mapping: CsvMapping | null = saved && saved.category === undefined ? { ...saved, category: categoryColumnFromHeaders(saved.headers) } : saved;
    for (const r of records) {
      // A moved row was read with the other account's columns and signs, which these would misread.
      if (recordWasMoved(this.ledger.db, r.id)) continue;
      const raw = JSON.parse(r.raw);
      let next: { date: string; amount: number; description: string; category?: { key: string; text: string } } | null = { date: r.date, amount: r.amount, description: r.description };
      if (p.format === "csv") {
        if (raw.layout !== p.layout || !Array.isArray(raw.cells) || !mapping) continue;
        next = csvRowToTx(raw.cells, mapping, p.layout);
        if (!next) continue;
        if (row.invert ?? p.invert) next.amount = -next.amount;
      } else if (flip) next.amount = -next.amount;
      else continue;
      items.push({ recordId: r.id, row: { externalId: r.external_id, ...next, pending: false, raw } });
    }
    const summary = reapplyRecords(this.ledger, source, items, actor);
    return { profile: q.get(this.ledger.db, "SELECT * FROM import_profiles WHERE id = ?", id), reapplied: summary };
  }

  deleteProfile(id: string) {
    this.ledger.transaction(() => this.ledger.deleteRow("import_profiles", id, "import_profile.deleted"));
  }

  /**
   * Accounts fed by files, with when they were last imported: the app's "time to download" reminder. `synced` marks
   * one a bank connection also keeps up to date, which never needs a reminder.
   */
  reminders() {
    return q
      .all(
        this.ledger.db,
        `SELECT p.account_id, a.name AS account_name, MAX(p.last_import_at) AS last_import_at, MAX(p.last_through) AS last_through, MAX(p.download_url) AS download_url,
                EXISTS (SELECT 1 FROM source_accounts s WHERE s.account_id = p.account_id) AS synced
         FROM import_profiles p JOIN accounts a ON a.id = p.account_id WHERE a.closed = 0 GROUP BY p.account_id ORDER BY last_through`,
      );
  }

  private savedMapping(layout: string): CsvMapping | null {
    const p = q.get(this.ledger.db, "SELECT mapping FROM import_profiles WHERE format = 'csv' AND layout = ? AND mapping IS NOT NULL ORDER BY updated_at DESC LIMIT 1", layout);
    return p ? JSON.parse(p.mapping) : null;
  }

  private findProfile(format: FileFormat, layout: string, st: FileStatement): { profile: Row | null; accountId: string | null; reason: string | null; candidates: string[] } {
    const db = this.ledger.db;
    const open = (id: string) => !!q.get(db, "SELECT 1 FROM accounts WHERE id = ? AND closed = 0", id);
    const exact = q.all(db, "SELECT * FROM import_profiles WHERE format = ? AND layout = ? AND account_key = ? ORDER BY last_import_at DESC", format, layout, st.account.key).filter((p) => open(p.account_id));
    if (exact.length === 1 || (exact.length > 1 && st.account.key)) return { profile: exact[0], accountId: exact[0].account_id, reason: "Same account as the last file like this", candidates: [] };
    let candidates: string[] = exact.map((p) => p.account_id);
    if (format === "csv" && !st.account.key) {
      const sameLayout = q.all(db, "SELECT * FROM import_profiles WHERE format = 'csv' AND layout = ? ORDER BY last_import_at DESC", layout).filter((p) => open(p.account_id));
      const ids = [...new Set(sameLayout.map((p) => p.account_id as string))];
      if (ids.length === 1) return { profile: sameLayout[0], accountId: ids[0], reason: "Same account as the last file like this", candidates: [] };
      candidates = ids;
    }
    if (st.account.last4) {
      const byLast4 = q.all(db, "SELECT id FROM accounts WHERE last4 = ? AND closed = 0", st.account.last4).map((r) => r.id as string);
      if (byLast4.length === 1) return { profile: null, accountId: byLast4[0], reason: `Ends in ${st.account.last4}`, candidates };
    }
    if (st.account.name) {
      const byName = q.all(db, "SELECT id FROM accounts WHERE name = ? COLLATE NOCASE AND closed = 0", st.account.name).map((r) => r.id as string);
      if (byName.length === 1) return { profile: null, accountId: byName[0], reason: "Same name", candidates };
    }
    return { profile: null, accountId: null, reason: null, candidates };
  }

  private byOverlap(format: FileFormat, accountIds: string[], txs: ImportTx[]): string | null {
    if (!txs.length) return null;
    const scores = accountIds.map((id) => {
      const d = this.ledger.importBatch({ source: sourceFor(format, id), accounts: [{ accountId: id, transactions: txs }], dryRun: true });
      return { id, have: d.autoMatched + d.unchanged + d.updatedByBank };
    });
    scores.sort((a, b) => b.have - a.have);
    return scores[0].have >= txs.length * 0.5 && (scores[1]?.have ?? 0) === 0 ? scores[0].id : null;
  }

  /**
   * Some banks hand out new transaction ids each time a file is downloaded. A row whose id is new but which
   * matches, field for field, a row from an earlier file whose id isn't in this file, keeps the earlier id.
   */
  private stabilize(format: FileFormat, accountId: string, txs: ImportTx[]): ImportTx[] {
    const source = sourceFor(format, accountId);
    const incoming = new Set(txs.map((t) => t.externalId).filter(Boolean));
    const claimed = new Set<string>();
    return txs.map((t) => {
      if (!t.externalId) return t;
      if (q.get(this.ledger.db, "SELECT 1 FROM imported_records WHERE source = ? AND external_id = ?", source, t.externalId)) return t;
      const key = descriptionKey(t.description);
      const old = q
        .all(this.ledger.db, "SELECT external_id, description FROM imported_records WHERE source = ? AND account_id = ? AND date = ? AND amount = ? AND gone = 0 AND external_id IS NOT NULL", source, accountId, t.date, t.amount)
        .find((r) => !incoming.has(r.external_id) && !claimed.has(r.external_id) && descriptionKey(r.description ?? "") === key);
      if (!old) return t;
      claimed.add(old.external_id);
      return { ...t, externalId: old.external_id };
    });
  }

  private saveProfile(preview: Preview, st: StatementPreview, accountId: string, file: FileStatement) {
    const db = this.ledger.db;
    const layout = preview.csv?.layout ?? "";
    const now = this.ledger.now();
    const through = file.range?.end ?? null;
    const existing = q.get(db, "SELECT * FROM import_profiles WHERE format = ? AND layout = ? AND account_key = ? AND account_id = ?", (preview.format as FileFormat), layout, st.account.key, accountId);
    this.ledger.transaction(() => {
      const fields: Row = {
        mapping: preview.csv ? JSON.stringify(preview.csv.mapping) : null,
        invert: st.invert ? 1 : 0,
        institution: st.account.institution ?? null,
        last_import_at: now,
        last_through: existing?.last_through && through && existing.last_through > through ? existing.last_through : through,
      };
      if (existing) this.ledger.updateRow("import_profiles", existing.id, fields, "import_profile.used");
      else this.ledger.insertRow("import_profiles", { id: this.ledger.id(), format: (preview.format as FileFormat), layout, account_key: st.account.key, account_id: accountId, created_at: now, updated_at: now, ...fields }, "import_profile.created");
    });
  }
}

export interface CommitResult {
  fileName: string;
  results: { accountId: string; accountName: string; summary: ImportSummary }[];
  /** Set for another app's history, which `results` doesn't list account by account */
  history?: YnabResult;
}

/** What a reader or the core says is wrong with a file, as an import error. */
function reported<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ImportError) throw e;
    throw new ImportError((e as Error).message);
  }
}

export class ImportError extends Error {
  constructor(message: string, public code = "invalid") {
    super(message);
  }
}

/** File rows get their own source per format and account, so ids from one file type never collide with another's. */
export function sourceFor(format: string, accountId: string) {
  return fileSource(format, accountId);
}

/** Export layouts whose maker is known, for the label of their category setting (display only, never read by the parser). */
const KNOWN_EXPORTS: { headers: string[]; label: string }[] = [
  // Sample: fixture empower-transactions.csv.
  { headers: ["Date", "Account", "Description", "Category", "Tags", "Amount"], label: "Empower" },
  // With the bank's original description as well, as some aggregator exports have it.
  { headers: ["Date", "Account", "Original Description", "Description", "Category", "Tags", "Amount"], label: "Empower" },
];

function knownLabel(headers: string[]): string | null {
  const norm = (hs: string[]) => hs.map((h) => h.trim().toLowerCase()).sort().join("|");
  const mine = norm(headers);
  return KNOWN_EXPORTS.find((k) => norm(k.headers) === mine)?.label ?? null;
}

/** "Chase_Activity_2026.csv" to "Chase", for a setting named after its file; null when nothing is left. */
function fileStem(fileName: string): string | null {
  const stem = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\b(activity|transactions?|export|download|statement|history|pasted|table|\d+)\b/gi, " ").replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
  return stem ? stem.slice(0, 60) : null;
}

function suggestName(a: AccountHint, fileName: string) {
  if (a.name) return a.name;
  const type = a.type ?? typeFromName(fileName);
  const kind = type === "credit" ? "Credit Card" : type === "savings" ? "Savings" : type === "investment" ? "Brokerage" : "Checking";
  if (!a.institution && !a.last4) {
    // Nothing in the file says whose account it is: the file name usually does ("Chase_Activity_2026.csv").
    const stem = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\b(activity|transactions?|export|download|statement|history|pasted|table|\d+)\b/gi, " ").replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
    if (stem && stem.length <= 40) return /card|visa|master|amex|discover|credit|sav|check|brokerage|invest/i.test(stem) ? stem : `${stem} ${kind}`;
  }
  return [a.institution, kind, a.last4 ? `••${a.last4}` : ""].filter(Boolean).join(" ");
}

const TYPE_LABEL: Record<string, string> = { checking: "a checking account", savings: "a savings account", credit: "a credit card", cash: "cash", investment: "an investment account", loan: "a loan", other: "another kind of account" };

/** The preview's note on the account's kind: why a new one gets its type, or that a chosen one's type looks wrong. */
function typeNote(a: AccountHint, acct: { name: string; type: string } | null): string | null {
  if (!a.type) return null;
  const looks = TYPE_LABEL[a.type] ?? a.type;
  const why = a.typeWhy ? ` (${a.typeWhy})` : "";
  if (!acct) return `Looks like ${looks}${why}.`;
  // Checking and cash spend the same way; anything else that differs changes how the balance and budget read.
  const same = (t: string) => (t === "cash" ? "checking" : t);
  if (same(acct.type) === same(a.type)) return null;
  return `This looks like ${looks}${why}, but ${acct.name} is set up as ${TYPE_LABEL[acct.type] ?? acct.type}. You can change that in its Account details.`;
}

function typeFromName(fileName: string) {
  if (/card|visa|master|amex|discover|credit/i.test(fileName)) return "credit";
  if (/sav/i.test(fileName)) return "savings";
  if (/brokerage|invest|ira\b|401k/i.test(fileName)) return "investment";
  return "checking";
}

function explainMapping(m: CsvMapping): string[] {
  const h = (i: number) => m.headers[i] ?? `Column ${i + 1}`;
  const out = [`Date: ${h(m.date.column)}`];
  const a = m.amount;
  if (a.mode === "split") out.push(`Money out: ${h(a.debit)}; money in: ${h(a.credit)}`);
  else if (a.mode === "typed") out.push(`Amount: ${h(a.column)}, with ${h(a.typeColumn)} saying which way the money went`);
  else out.push(`Amount: ${h(a.column)}; ${a.outflow} amounts are money out`);
  out.push(`Description: ${m.description.map(h).join(" + ")}`);
  if (m.account != null) out.push(`Account: ${h(m.account)}`);
  if (m.category != null) out.push(`Category: ${h(m.category)}`);
  if (m.quantity != null) out.push(`Rows with a quantity in ${h(m.quantity)} are trades inside the account and are left out`);
  return out;
}

function cleanUrl(u: string | null) {
  if (!u?.trim()) return null;
  try {
    const url = new URL(u.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    return url.toString();
  } catch {
    throw new ImportError("The download page needs to be a web address (https://…).");
  }
}
