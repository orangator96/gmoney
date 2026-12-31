import { Ledger, Secrets, importRetailOrders, openDb } from "@gmoney/core";
import { addDays, rowVisibleOn, type Scenario } from "@gmoney/corpus";
import { createMockSimplefin } from "@gmoney/mock-simplefin";
import { connectSimplefin, syncSimplefin, type FetchLike } from "@gmoney/simplefin";
import { asPasted, listedEntries, type PasteMode } from "./paste.ts";
import { score, sourceAccounts, truthMap, type Score } from "./score.ts";

export interface ReplayOptions {
  /** sync every N days (1 = daily) */
  every?: number;
  /** act like a careful user each day: accept correct suggestions, reject wrong ones */
  oracleUser?: boolean;
  /** keep replaying this many days past the scenario end so late rows settle */
  tailDays?: number;
  /** the store orders arrive as pasted pages instead of the export */
  paste?: PasteMode;
  /** also import a file per account every 14 days, its rows dated by the day of purchase */
  files?: boolean;
}

export interface ReplayResult {
  scenario: string;
  ledger: Ledger;
  score: Score;
  syncs: number;
}

/** Replay a scenario day by day through the real SimpleFIN client against the mock server. */
export async function replay(scenario: Scenario, opts: ReplayOptions = {}): Promise<ReplayResult> {
  const ledger = new Ledger(openDb(":memory:"));
  const secrets = Secrets.ephemeral();
  const mock = createMockSimplefin({ scenarios: [scenario] });
  const fetchImpl: FetchLike = (url, init) => Promise.resolve(mock.app.fetch(new Request(url, init)));
  const token = Buffer.from(`http://mock.local/claim/${scenario.name}`).toString("base64");
  const dsId = await connectSimplefin(ledger, secrets, token, { fetch: fetchImpl });

  const every = opts.every ?? 1;
  const last = addDays(scenario.endDate, opts.tailDays ?? 0);
  let syncs = 0;
  const orderFiles = [...(scenario.orderFiles ?? [])];
  const known = [] as Parameters<typeof asPasted>[0];
  const bankFiles = [...(scenario.files ?? [])];
  for (let day = scenario.startDate, i = 0; day <= last; day = addDays(day, 1), i++) {
    const fileDue = !!opts.files && ((i > 0 && i % 14 === 0) || day === last);
    if (i % every !== 0 && day !== last) {
      if (fileDue) importFiles(ledger, scenario, day);
      continue;
    }
    mock.setDay(scenario.name, day);
    await syncSimplefin(ledger, secrets, dsId, { today: day, fetch: fetchImpl, startDate: i === 0 ? scenario.startDate : undefined });
    syncs++;
    while (orderFiles.length && orderFiles[0].availableFrom <= day) {
      const { retailer = "amazon", orders, refunds } = orderFiles.shift()!;
      // Only Amazon's pages are pasted two ways; a Costco copy is complete by itself.
      const asPages = opts.paste && retailer === "amazon";
      if (retailer === "amazon") known.push(...orders);
      importRetailOrders(ledger, { retailer, orders: asPages ? asPasted(orders) : orders, refunds: asPages ? [] : refunds });
    }
    // The list of payments is copied again each day, so it overlaps what was already pasted.
    if (opts.paste === "listed") importRetailOrders(ledger, { retailer: "amazon", orders: [], refunds: [], entries: listedEntries(scenario, known, day) });
    if (fileDue) importFiles(ledger, scenario, day);
    while (bankFiles.length && bankFiles[0].availableFrom <= day) importBankFile(ledger, scenario, bankFiles.shift()!);
    if (opts.oracleUser) actLikeUser(ledger, scenario);
  }
  return { scenario: scenario.name, ledger, score: score(ledger, scenario, last, { pasted: !!opts.paste }), syncs };
}

/** A file export per account: the posted rows of the last 30 days, without ids, dated when they were bought. */
function importFiles(ledger: Ledger, scenario: Scenario, day: string) {
  const bought = new Map(scenario.truth.map((t) => [t.id, t.purchaseDate]));
  for (const a of sourceAccounts(ledger)) {
    const transactions = scenario.rows
      .filter((r) => r.accountId === a.external_account_id && !r.pending && rowVisibleOn(r, day) && bought.get(r.truthId)! >= addDays(day, -30))
      .map((r) => ({ externalId: null, date: bought.get(r.truthId)!, amount: r.amount, description: r.description, pending: false, raw: { truth: r.truthId } }));
    if (transactions.length) ledger.importBatch({ source: `file:csv:${a.account_id}`, accounts: [{ accountId: a.account_id, transactions }] });
  }
}

/** A scenario's own bank file: the named rows, dated the day they posted. */
function importBankFile(ledger: Ledger, scenario: Scenario, file: NonNullable<Scenario["files"]>[number]) {
  const truth = new Map(scenario.truth.map((t) => [t.id, t]));
  const account = sourceAccounts(ledger).find((a) => a.external_account_id === file.accountId)!;
  const transactions = file.rows.map((r) => {
    const t = truth.get(r.truthId)!;
    return { externalId: file.ids ? `${file.format}-${file.layout ?? ""}-${t.id}` : null, date: t.postDate!, amount: t.amount, description: r.description, pending: false, raw: { truth: t.id, ...(file.layout ? { layout: file.layout } : {}) } };
  });
  ledger.importBatch({ source: `file:${file.format}:${account.account_id}`, accounts: [{ accountId: account.account_id, transactions }] });
}

/** Accept suggestions that are right according to the truth, reject the rest. */
function actLikeUser(ledger: Ledger, scenario: Scenario) {
  const map = truthMap(ledger, scenario);
  const truthById = new Map(scenario.truth.map((t) => [t.id, t]));
  for (const s of ledger.reviewQueue().suggestions) {
    const a = map.txToTruth.get(s.transaction_id);
    const b = map.txToTruth.get(s.other_transaction_id);
    let right = false;
    if (s.kind === "duplicate") right = !!a && a === b;
    if (s.kind === "transfer") right = !!a && !!b && truthById.get(a)?.transferPeer === b;
    ledger.execute({ type: right ? "acceptSuggestion" : "rejectSuggestion", suggestionId: s.id });
  }
}
