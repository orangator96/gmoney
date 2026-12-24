import { Modal } from "./ui/modal.tsx";
import { useEffect, useRef, useState } from "react";
import { showDate } from "./dates.ts";
import { PASTED_TABLE_NAME } from "./pasteTable.ts";
import { createForImport, ImportCategoryTable, ImportModeSwitch } from "./ImportCategories.tsx";
import { api, money, num, DATE_FORMAT_LABELS, type Account, type Category, type CsvMapping, type ImportChoices, type DateFormat, type ImportPreview, type ImportProfile, type StatementChoice, type StatementPreview } from "./api.ts";

export const ACCOUNT_TYPES: [string, string][] = [
  ["checking", "Checking"],
  ["savings", "Savings"],
  ["credit", "Credit card"],
  ["cash", "Cash"],
  ["investment", "Investment"],
  ["loan", "Loan"],
];

export type ImportResult = Awaited<ReturnType<typeof api.commitImport>>;

/** "1.5 MB", for the progress card. */
function fileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Above this a file takes long enough to say so. */
const LARGE_FILE = 300 * 1024;

/**
 * Shown while a dropped file is read and, when gmoney already knows it, imported, so a large file doesn't look
 * like nothing happened. A status card, not a modal: the rest of the app stays usable.
 */
export function ImportWorking(p: { name: string; size: number; step: "reading" | "importing" }) {
  return (
    <div className="import-working" role="status" aria-live="polite">
      <span className="import-spinner" aria-hidden="true" />
      <div>
        <div className="title">{p.step === "reading" ? "Reading" : "Importing"} {p.name}</div>
        <div className="sub">
          {fileSize(p.size)}
          {p.size >= LARGE_FILE ? " · a large file can take a minute" : ""}
        </div>
      </div>
    </div>
  );
}

/** The batch a finished history import can be undone by; null when it brought nothing. */
export const historyBatch = (r: ImportResult) => (r.history && r.history.added + r.history.matched ? r.history.batchId : null);

/** One line for a finished import, for the toast. */
export function describeImport(r: ImportResult) {
  if (r.history) {
    const { added, matched } = r.history;
    if (!added && !matched) return "Nothing new in this YNAB file";
    return `Added ${num(added)} ${added === 1 ? "transaction" : "transactions"} from YNAB${matched ? ` and matched ${num(matched)}` : ""}`;
  }
  const parts = r.results.map((x) => {
    const s = x.summary;
    const have = s.autoMatched + s.unchanged + s.updatedByBank;
    return s.created ? `${s.created} new in ${x.accountName}${have ? ` (${have} already there)` : ""}` : `nothing new in ${x.accountName}`;
  });
  return `${r.fileName === PASTED_TABLE_NAME ? "Pasted table" : r.fileName}: ${parts.join("; ")}.`;
}

/**
 * The preview shown the first time gmoney sees a kind of file, or when something in it is unclear.
 * Every change asks the server for a fresh preview, so the sample rows always show what will be imported.
 */
export function ImportDialog(p: { preview: ImportPreview; accounts: Account[]; categories: Category[]; onClose: () => void; onDone: (r: ImportResult) => void }) {
  const [preview, setPreview] = useState(p.preview);
  const [mapping, setMapping] = useState<CsvMapping | undefined>(p.preview.csv?.mapping);
  const [choices, setChoices] = useState<StatementChoice[]>(() =>
    p.preview.statements.map((st) => (st.accountId ? { accountId: st.accountId, invert: st.invert } : { accountId: "new", newName: st.suggestedName, newType: st.suggestedType, invert: st.invert })),
  );
  const [editColumns, setEditColumns] = useState(() => !!p.preview.csv && p.preview.statements.some((s) => s.review.reasons.some((r) => /date|sign|money|description/i.test(r) && !/First file/.test(r))));
  // The answer to "this file has its own categories": what to do with them, and the pairings the user changed.
  const [catMode, setCatMode] = useState<"map" | "ignore" | undefined>();
  const [catMap, setCatMap] = useState<Record<string, string | null>>({});
  const categoriesChoice: ImportChoices["categories"] = catMode ? { mode: catMode, label: preview.categories?.label, map: Object.entries(catMap).map(([sourceCategory, categoryId]) => ({ sourceCategory, categoryId })) } : undefined;
  const [busy, setBusy] = useState(false);
  const pasted = preview.fileName === PASTED_TABLE_NAME;
  const [error, setError] = useState<string | null>(null);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = window.setTimeout(() => {
      api
        .previewImport(preview.token, { mapping, statements: choices, categories: categoriesChoice })
        .then((np) => {
          setPreview(np);
          setError(null);
        })
        .catch((e) => setError(e.message));
    }, 250);
    return () => window.clearTimeout(t);
  }, [mapping, choices, preview.token, catMode, catMap]);

  const setChoice = (i: number, patch: StatementChoice) => setChoices((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const active = preview.statements.filter((_, i) => !choices[i]?.skip);
  // A file with its own categories and no answer yet waits for one.
  const asking = preview.categories?.mode === null;
  // A file whose every row was left out, such as a cut-off download, would only make an empty account.
  const nothing = active.every((st) => st.rows === 0) && active.some((st) => st.skipped.length);
  const canImport = !asking && !nothing && active.length > 0 && active.every((st) => (choices[st.index].accountId === "new" ? !!choices[st.index].newName?.trim() : !!choices[st.index].accountId));

  const commit = async () => {
    setBusy(true);
    try {
      p.onDone(await api.commitImport(preview.token, { mapping, statements: choices, categories: categoriesChoice }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal label={pasted ? "Import a pasted table" : `Import ${preview.fileName}`} onClose={p.onClose} locked={busy}>
      <div className="modal">
        <header>
          <div>
            <h1>{pasted ? "Import a pasted table" : `Import ${preview.fileName}`}</h1>
            <p className="sub">
              {preview.format === "ofx" ? "OFX/QFX file" : pasted ? "Pasted table" : "CSV file"} · check that a few rows read right. gmoney remembers your answers, so the next {pasted ? "table" : "file"} like this imports without asking.
            </p>
          </div>
        </header>

        {preview.csv && mapping && (
          <section className="columns">
            <div className="row">
              <div className="grow">
                <b>Columns</b>
                <span className="sub"> {preview.csv.mappingSource === "saved" ? "· as you set them last time" : preview.csv.mappingSource === "edited" ? "· as you set them" : "· worked out from the file"}</span>
                {!editColumns && <div className="sub">{preview.csv.explain.join(" · ")}</div>}
              </div>
              <button className="link" onClick={() => setEditColumns(!editColumns)}>
                {editColumns ? "Done" : "Change columns"}
              </button>
            </div>
            {editColumns && <ColumnEditor mapping={mapping} onChange={setMapping} dateOptions={preview.csv.dateOptions} rawSample={preview.csv.rawSample} />}
          </section>
        )}

        {preview.categories && preview.categories.version === null && (
          <section className="card file-categories">
            <b>Categories in this file</b>
            <p className="sub">This file has its own categories. Use them as guesses, or ignore them? Guesses wait in To review until you approve them; your own choices are never changed.</p>
            <ImportModeSwitch label={preview.categories.label} mode={catMode ?? null} onChange={setCatMode} />
            {catMode === "map" && (
              <ImportCategoryTable
                items={preview.categories.items}
                categories={p.categories}
                label={preview.categories.label}
                onPick={(text, id) => setCatMap((m) => ({ ...m, [text]: id }))}
                onCreate={(create) => createForImport(create)}
              />
            )}
          </section>
        )}

        {preview.statements.map((st) => (
          <StatementCard key={st.index} st={st} choice={choices[st.index]} accounts={p.accounts} multiple={preview.statements.length > 1} showInvert={preview.format === "ofx"} onChange={(patch) => setChoice(st.index, patch)} />
        ))}

        {preview.notes.map((n) => (
          <p key={n} className="hint">
            {n}
          </p>
        ))}
        {error && <p className="error-text">{error}</p>}

        <footer>
          {busy && (
            <span className="import-busy" role="status" aria-live="polite">
              <span className="import-spinner" aria-hidden="true" />
              Importing {active.reduce((n, st) => n + st.rows, 0).toLocaleString()} rows{active.length > 1 ? ` into ${active.length} accounts` : ""}…
            </span>
          )}
          <button onClick={p.onClose} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={!canImport || busy} onClick={commit}>
            {busy ? "Importing…" : "Import"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}

function StatementCard(p: { st: StatementPreview; choice: StatementChoice; accounts: Account[]; multiple: boolean; showInvert: boolean; onChange: (c: StatementChoice) => void }) {
  const { st, choice } = p;
  const ending = st.account.last4 ? `ending ${st.account.last4}` : null;
  const title = st.account.name ?? (st.account.institution ? [st.account.institution, ending && `account ${ending}`].filter(Boolean).join(", ") : ending ? `Account ${ending}` : "");
  const reasons = st.review.reasons.filter((r) => !/^Which account|^Give the new account|^First file for this account/.test(r));
  return (
    <section className={`card statement ${choice.skip ? "skipped" : ""}`}>
      <div className="row">
        <div className="grow">
          <b>{title || "Transactions"}</b>
          <div className="sub">
            {st.rows} row{st.rows === 1 ? "" : "s"}
            {st.range ? `, ${st.range.start} to ${st.range.end}` : ""}
            {st.skipped.map((s) => ` · ${s.count} ${s.count === 1 ? s.reason.replace(/(row|amount|trade)s\b/, "$1") : s.reason} left out`).join("")}
          </div>
        </div>
        {p.multiple && (
          <label className="toggle">
            <input type="checkbox" checked={!!choice.skip} onChange={(e) => p.onChange({ skip: e.target.checked })} /> Skip
          </label>
        )}
      </div>
      {!choice.skip && (
        <>
          <div className="row account-pick">
            <label>
              Into{" "}
              <select value={choice.accountId ?? "new"} onChange={(e) => p.onChange(e.target.value === "new" ? { accountId: "new", newName: choice.newName ?? st.suggestedName, newType: choice.newType ?? st.suggestedType } : { accountId: e.target.value })}>
                <option value="new">A new account…</option>
                {p.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            {choice.accountId === "new" ? (
              <>
                <input className="grow" value={choice.newName ?? ""} placeholder="Account name" onChange={(e) => p.onChange({ newName: e.target.value })} />
                <select value={choice.newType ?? st.suggestedType} onChange={(e) => p.onChange({ newType: e.target.value })}>
                  {ACCOUNT_TYPES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              st.accountReason && <span className="sub">{st.accountReason}</span>
            )}
          </div>
          {st.typeNote && <p className="hint">{st.typeNote}</p>}
          {reasons.map((r) => (
            <p key={r} className="check">
              {r}
            </p>
          ))}
          <table className="sample">
            <tbody>
              {st.sample.map((t, i) => (
                <tr key={i}>
                  <td className="d">{showDate(t.date)}</td>
                  <td className="desc">{t.description}</td>
                  <td className={`r amt ${t.amount < 0 ? "neg" : "pos"}`}>{money(t.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row foot">
            <span className="sub">
              {st.counts
                ? [`${st.counts.new} new`, st.counts.alreadyHave ? `${st.counts.alreadyHave} already in gmoney` : "", st.counts.possibleDuplicates ? `${st.counts.possibleDuplicates} possible duplicates to review` : ""].filter(Boolean).join(" · ")
                : `Newest ${Math.min(6, st.rows)} of ${st.rows}. Red is money out.`}
            </span>
            {p.showInvert && (
              <label className="toggle">
                <input type="checkbox" checked={!!choice.invert} onChange={(e) => p.onChange({ invert: e.target.checked })} /> Flip signs
              </label>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function ColumnSelect({ headers, value, onChange, allowNone }: { headers: string[]; value: number | undefined; onChange: (i: number | undefined) => void; allowNone?: string }) {
  return (
    <select value={value ?? -1} onChange={(e) => onChange(Number(e.target.value) < 0 ? undefined : Number(e.target.value))}>
      {allowNone && <option value={-1}>{allowNone}</option>}
      {headers.map((h, i) => (
        <option key={i} value={i}>
          {h}
        </option>
      ))}
    </select>
  );
}

/** Pick which column is which. Shows the file's first rows so the choices are easy to check. */
export function ColumnEditor({ mapping, onChange, dateOptions, rawSample }: { mapping: CsvMapping; onChange: (m: CsvMapping) => void; dateOptions?: DateFormat[]; rawSample?: string[][] }) {
  const m = mapping;
  const h = m.headers;
  const set = (patch: Partial<CsvMapping>) => onChange({ ...m, ...patch });
  const a = m.amount;
  return (
    <div className="column-editor">
      {rawSample && rawSample.length > 0 && (
        <div className="raw">
          <table>
            <thead>
              <tr>
                {h.map((x, i) => (
                  <th key={i}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rawSample.slice(0, 4).map((r, i) => (
                <tr key={i}>
                  {h.map((_, j) => (
                    <td key={j}>{r[j]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="grid">
        <label>Date</label>
        <div>
          <ColumnSelect headers={h} value={m.date.column} onChange={(i) => i != null && set({ date: { ...m.date, column: i } })} />
          <select value={m.date.format} onChange={(e) => set({ date: { ...m.date, format: e.target.value as DateFormat } })}>
            {(Object.keys(DATE_FORMAT_LABELS) as DateFormat[]).map((f) => (
              <option key={f} value={f}>
                {DATE_FORMAT_LABELS[f]}
                {dateOptions?.length && !dateOptions.includes(f) ? " (doesn't fit)" : ""}
              </option>
            ))}
          </select>
        </div>

        <label>Amount</label>
        <div>
          <select
            value={a.mode}
            onChange={(e) => {
              const mode = e.target.value;
              if (mode === "split") set({ amount: { mode: "split", debit: a.mode === "split" ? a.debit : a.column, credit: a.mode === "split" ? a.credit : a.column } });
              else set({ amount: { mode: "signed", column: a.mode === "split" ? a.debit : a.column, outflow: "negative" } });
            }}
          >
            <option value="signed">One column</option>
            <option value="split">Money out and money in in separate columns</option>
            {a.mode === "typed" && <option value="typed">One column, with a column saying which way</option>}
          </select>
          {a.mode === "signed" && (
            <>
              <ColumnSelect headers={h} value={a.column} onChange={(i) => i != null && set({ amount: { ...a, column: i } })} />
              <select value={a.outflow} onChange={(e) => set({ amount: { ...a, outflow: e.target.value as "negative" | "positive" } })}>
                <option value="negative">money out is negative (−12.34)</option>
                <option value="positive">money out is positive (12.34)</option>
              </select>
            </>
          )}
          {a.mode === "split" && (
            <>
              <span className="sub">out</span>
              <ColumnSelect headers={h} value={a.debit} onChange={(i) => i != null && set({ amount: { ...a, debit: i } })} />
              <span className="sub">in</span>
              <ColumnSelect headers={h} value={a.credit} onChange={(i) => i != null && set({ amount: { ...a, credit: i } })} />
            </>
          )}
          {a.mode === "typed" && (
            <>
              <ColumnSelect headers={h} value={a.column} onChange={(i) => i != null && set({ amount: { ...a, column: i } })} />
              <span className="sub">direction in</span>
              <ColumnSelect headers={h} value={a.typeColumn} onChange={(i) => i != null && set({ amount: { ...a, typeColumn: i } })} />
            </>
          )}
          <select value={m.decimal} onChange={(e) => set({ decimal: e.target.value as "." | "," })} title="Decimal separator">
            <option value=".">1,234.56</option>
            <option value=",">1.234,56</option>
          </select>
        </div>

        <label>Description</label>
        <div>
          <ColumnSelect headers={h} value={m.description[0]} onChange={(i) => i != null && set({ description: [i, ...m.description.slice(1)] })} />
          <span className="sub">plus</span>
          <ColumnSelect headers={h} value={m.description[1]} allowNone="nothing" onChange={(i) => set({ description: i == null ? [m.description[0]] : [m.description[0], i] })} />
        </div>

        <label>Account</label>
        <div>
          <ColumnSelect headers={h} value={m.account} allowNone="one account per file" onChange={(i) => set({ account: i })} />
        </div>

        <label title="The category the file puts on each row. Used only as a guess, if you choose to">Category</label>
        <div>
          <ColumnSelect headers={h} value={m.category ?? undefined} allowNone="don't read categories" onChange={(i) => set({ category: i ?? null })} />
        </div>

        <label title="A brokerage's trades swap cash for shares inside the account, so they don't change its total">Leave out trades</label>
        <div>
          <span className="sub">rows with a quantity in</span>
          <ColumnSelect headers={h} value={m.quantity} allowNone="no quantity column" onChange={(i) => set({ quantity: i })} />
        </div>
      </div>
    </div>
  );
}

/** What gmoney remembers about an account's files: how to read them, and where to download the next one. */
export function ImportSettings(p: { accountId: string; accountName: string; onClose: () => void; notify: (t: string, k?: any) => void }) {
  const [profiles, setProfiles] = useState<ImportProfile[] | null>(null);
  useEffect(() => {
    api
      .importProfiles()
      .then((ps) => setProfiles(ps.filter((x) => x.account_id === p.accountId)))
      .catch((e) => p.notify(e.message, "error"));
  }, [p.accountId]);
  return (
    <Modal label="Import settings" onClose={p.onClose}>
      <div className="modal">
        <header>
          <div>
            <h1>File import: {p.accountName}</h1>
            <p className="sub">How gmoney reads this account's files. Changing it can re-read rows already imported: dates, amounts and descriptions update; your payees, categories, splits and approvals stay.</p>
          </div>
        </header>
        {profiles?.map((pr) => <ProfileCard key={pr.id} profile={pr} notify={p.notify} onGone={() => setProfiles(profiles.filter((x) => x.id !== pr.id))} />)}
        {profiles?.length === 0 && <p className="sub">Nothing saved for this account.</p>}
        <footer>
          <button onClick={p.onClose}>Close</button>
        </footer>
      </div>
    </Modal>
  );
}

function ProfileCard({ profile, notify, onGone }: { profile: ImportProfile; notify: (t: string, k?: any) => void; onGone: () => void }) {
  const [pr, setPr] = useState(profile);
  const [mapping, setMapping] = useState(profile.mapping);
  const [invert, setInvert] = useState(profile.invert);
  const [url, setUrl] = useState(profile.download_url ?? "");
  const [reapply, setReapply] = useState(true);
  const [busy, setBusy] = useState(false);
  const changedReading = JSON.stringify(mapping) !== JSON.stringify(pr.mapping) || invert !== pr.invert;
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.updateImportProfile(pr.id, { version: pr.version, mapping: mapping ?? undefined, invert, downloadUrl: url || null, reapply: reapply && changedReading });
      setPr({ ...pr, mapping, invert, download_url: url || null, version: pr.version + 1 });
      notify(r.reapplied ? `Saved. Re-read ${r.reapplied.received} rows; ${r.reapplied.updatedByBank} changed.` : "Saved", "done");
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <b>{pr.format === "ofx" ? "OFX / QFX / QBO files" : "CSV files"}</b>
      {pr.institution && <span className="sub"> · {pr.institution}</span>}
      <div className="sub">{pr.last_through ? `Last file ran through ${showDate(pr.last_through)}` : ""}</div>
      {mapping && <ColumnEditor mapping={mapping} onChange={setMapping} />}
      {pr.format === "ofx" && (
        <label className="toggle">
          <input type="checkbox" checked={invert} onChange={(e) => setInvert(e.target.checked)} /> Flip signs (this bank writes money out as positive)
        </label>
      )}
      <div className="row account-pick">
        <label>Download page</label>
        <input className="grow" placeholder="https://… where you download this account's transactions" value={url} onChange={(e) => setUrl(e.target.value)} />
      </div>
      {changedReading && (
        <label className="toggle">
          <input type="checkbox" checked={reapply} onChange={(e) => setReapply(e.target.checked)} /> Also re-read the rows already imported this way
        </label>
      )}
      <div className="buttons">
        <button className="primary" disabled={busy} onClick={save}>
          Save
        </button>
        <button
          className="link"
          onClick={async () => {
            await api.deleteImportProfile(pr.id);
            onGone();
          }}
        >
          Forget this
        </button>
      </div>
    </section>
  );
}
