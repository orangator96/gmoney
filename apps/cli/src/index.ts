// gmoney: command-line access to the ledger core.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { BUILD, Households, findLookalikeByName, MigrationGuardError, ProviderStore, listAiCalls, listAiFeatures, proposer } from "@gmoney/core";
import { createMcpServer } from "@gmoney/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AiRunner, FEATURES, classify } from "@gmoney/ai";
import { MODEL_CLASSES, categorizeRows, householdCategorizeRows, rateModel, replayCategorize, runBenchmark, runSuite, withoutModel, SHIPPED_BENCHMARKS, type ModelClass } from "@gmoney/eval/ai";
import { resetOwner } from "./reset-owner.ts";
import { openFromEnv, openUsersFromEnv, snapshotWriter } from "@gmoney/core/config";
import { FileImports, makeDebugBundle, scrubFile, type Choices } from "@gmoney/fileimport";
import { claim, compareSnapshots, connectSimplefin, formatReport, probe, syncSimplefin, type SfAccountSet } from "@gmoney/simplefin";

const HELP = `pnpm gmoney <command>

Bank connection (SimpleFIN)
  simplefin connect <setup-token> [--name NAME]   claim a token, store it encrypted, run a first sync
  simplefin sync [--dry-run]                      fetch new data and import it
  simplefin probe [--days 90] [--token TOKEN]     report on what SimpleFIN returns; saves a raw snapshot
  simplefin compare                               compare saved snapshots: how pending rows became posted

Files (OFX, QFX, QBO, CSV)
  import <file> [--account NAME | --new NAME] [--dry-run]
                                                  import a bank download; the first file from a bank
                                                  needs --account or --new, later ones need nothing
  import-settings                                 what gmoney remembers about each kind of file
  scrub <file> [--out FILE]                       a copy safe to share as a test case: no account
                                                  numbers, names or real amounts; same format and quirks

Ledger
  payees lookalike <name>                         the existing payee a name looks like, and the rule; changes nothing
  accounts                                        accounts with balances
  list [--account TEXT] [--limit 30]              recent transactions
  review                                          what needs your attention
  batches                                         recent imports
  undo-last-import                                revert the most recent import

Households
  households                                      list them; GMONEY_HOUSEHOLD=<name or id> picks one for any
                                                  command (default: the first)

AI assistants
  mcp [--suggest]                                 read-only tools over stdio for an MCP client (Claude Desktop,
                                                  Claude Code); nothing else is written to stdout. --suggest adds
                                                  tools that leave suggestions for you to review in the app
  ai                                              model providers (never their keys), which features are on,
                                                  and the last 20 calls
  ai eval --feature ask --provider NAME [--model M]
                                                  run the built-in test (made-up data) on a model and print
                                                  how it did; the run is kept in Settings, then AI
  ai eval --feature categorize [--source builtin|history]
                                                  compare payee history with history plus the local guess from
                                                  similar rows, on made-up rows (builtin) or your own approved
                                                  rows (history); no provider, nothing leaves this machine
  ai eval --feature categorize --provider NAME [--model M] [--source builtin|history] [--allow-cloud]
                                                  test a model's category guesses on made-up rows, or on your
                                                  own approved rows (history), which a cloud provider only gets
                                                  with --allow-cloud
  ai benchmark --providers A,B --class small|medium|large|fast-cloud|frontier-cloud [--model M]
                                                  run the built-in test on each provider and write
                                                  packages/eval/ai-benchmarks.json and
                                                  docs/ai-benchmarks.md (a maintainer's job)

Users
  users                                           who can sign in: households and roles, passkeys, password,
                                                  last sign-in
  users reset-owner                               type a new password for the owner (hidden), which signs
                                                  them out everywhere
  users reset-owner --code                        a one-time code (valid an hour) instead, to add a passkey or
                                                  where nothing can be typed; on the sign-in screen choose
                                                  "Use a recovery or reset code"

Troubleshooting
  debug-bundle [--out FILE] [--keep-amounts]      a scrubbed copy of the whole database for reproducing a
                                                  problem: links and matches kept, nothing personal
                                                  (the app's Settings page has the same button)

Environment: GMONEY_DATA sets the data folder (default ./data).`;

const args = process.argv.slice(2);
const opt = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const has = (name: string) => args.includes(`--${name}`);
const money = (cents: number) => `${cents < 0 ? "-" : " "}$${(Math.abs(cents) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;

// The users commands open only users.db, so a household that needs a migration decision doesn't stop them.
if (args[0] === "users") {
  try {
    const users = openUsersFromEnv();
    const owner = users.owner();
    // Anything after `reset-owner` but `--code` is refused: a password is never taken as an argument.
    if (args[1] === "reset-owner" && args.slice(2).every((a) => a === "--code")) {
      process.exitCode = await resetOwner(users, { codeOnly: has("code"), input: process.stdin, output: process.stdout });
    } else if (args[1]) {
      console.log(HELP);
    } else {
      const names = new Map(new Households(resolve(process.env.GMONEY_DATA ?? "data")).list().map((h) => [h.id, h.name]));
      const list = users.list();
      if (!list.length) console.log("No users yet: this server hasn't been claimed. Use the claim code from the server log.");
      for (const u of list) {
        const hh = u.memberships.map((m) => `${names.get(m.householdId) ?? m.householdId} (${m.role})`).join(", ") || "none";
        console.log(`${u.name}\n  households: ${hh}\n  passkeys: ${u.passkeys}, password: ${u.hasPassword ? "yes" : "no"}, recovery codes left: ${u.recoveryCodesLeft}\n  last sign-in: ${u.lastSignIn ?? "never"}, created ${u.createdAt}`);
      }
    }
  } catch (e) {
    if (!(e instanceof MigrationGuardError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
  process.exit();
}

// stdout carries the protocol for `mcp`, so anything else that prints goes to stderr, before anything opens.
if (args[0] === "mcp") {
  console.log = console.error;
  console.info = console.error;
}

let opened: ReturnType<typeof openFromEnv>;
try {
  opened = openFromEnv();
} catch (e) {
  if (!(e instanceof MigrationGuardError)) throw e;
  console.error(e.message);
  process.exit(1);
}
const { ledger, secrets, dataDir, households, householdId } = opened;
const snapshotDir = join(dataDir, "simplefin-snapshots");

async function main() {
  const [cmd, sub, arg] = args;
  switch (cmd) {
    case "simplefin": {
      if (sub === "connect") {
        if (!arg) throw new Error("Usage: pnpm gmoney simplefin connect <setup-token>");
        const id = await connectSimplefin(ledger, secrets, arg, { name: opt("name") });
        console.log("Connected. Running the first sync...");
        printSync(await syncSimplefin(ledger, secrets, id, { onRaw: snapshotWriter(dataDir) }));
        return;
      }
      if (sub === "sync") {
        const sources = ledger.listDataSources().filter((s) => s.kind === "simplefin");
        if (!sources.length) throw new Error("No SimpleFIN connection yet. Run: pnpm gmoney simplefin connect <setup-token>");
        for (const s of sources) printSync(await syncSimplefin(ledger, secrets, s.id, { dryRun: has("dry-run"), onRaw: has("dry-run") ? undefined : snapshotWriter(dataDir) }), has("dry-run"));
        return;
      }
      if (sub === "probe") {
        let accessUrl: string;
        const token = opt("token");
        if (token) {
          accessUrl = await claim(token);
          console.log("Claimed the token. Save this access URL somewhere safe if you want to probe again without a new token:\n" + accessUrl + "\n");
        } else {
          const s = ledger.listDataSources().find((x) => x.kind === "simplefin");
          if (!s) throw new Error("No SimpleFIN connection. Connect first, or pass --token with a fresh setup token.");
          accessUrl = secrets.decrypt(ledger.getDataSource(s.id)!.credentials);
        }
        const { report, raw } = await probe(accessUrl, { days: Number(opt("days", "90")) });
        mkdirSync(snapshotDir, { recursive: true });
        const file = join(snapshotDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
        writeFileSync(file, JSON.stringify(raw, null, 2), { mode: 0o600 });
        console.log(formatReport(report));
        console.log(`\nRaw snapshot saved to ${file}. Daily syncs also save snapshots; "pnpm gmoney simplefin compare" shows how pending rows posted.`);
        return;
      }
      if (sub === "compare") {
        const files = readdirSync(snapshotDir).filter((f) => f.endsWith(".json")).sort();
        if (files.length < 2) throw new Error(`Need at least two snapshots in ${snapshotDir}; run the probe on different days.`);
        const load = (f: string) => JSON.parse(readFileSync(join(snapshotDir, f), "utf8")) as SfAccountSet;
        for (let i = 1; i < files.length; i++) {
          console.log(`\n${files[i - 1]}  ->  ${files[i]}`);
          console.table(compareSnapshots(load(files[i - 1]), load(files[i])));
        }
        return;
      }
      break;
    }

    case "import": {
      if (!sub) throw new Error("Usage: pnpm gmoney import <file> [--account NAME | --new NAME]");
      const files = new FileImports(ledger);
      const token = files.stage(new Uint8Array(readFileSync(sub)), basename(sub));
      let choices: Choices = {};
      let p = files.preview(token);
      const named = opt("account");
      const fresh = opt("new");
      if (!p.ready && (named || fresh)) {
        if (p.statements.length > 1) throw new Error("This file holds several accounts; import it in the app, where you can pick each one.");
        const account = named ? ledger.listAccounts().find((a) => a.name.toLowerCase().includes(named.toLowerCase())) : undefined;
        if (named && !account) throw new Error(`No account matching "${named}"`);
        choices = { mapping: p.csv?.mapping, statements: [account ? { accountId: account.id } : { accountId: "new", newName: fresh }] };
        p = files.preview(token, choices);
      }
      for (const st of p.statements) {
        console.log(`${st.accountName ?? st.suggestedName}: ${st.rows} rows${st.range ? `, ${st.range.start} to ${st.range.end}` : ""}${st.counts ? ` (${st.counts.new} new, ${st.counts.alreadyHave} already in gmoney)` : ""}`);
        for (const t of st.sample.slice(0, 3)) console.log(`  ${t.date}  ${money(t.amount)}  ${t.description}`);
        for (const r of st.review.reasons) console.log(`  check: ${r}`);
      }
      if (p.csv) console.log("Columns: " + p.csv.explain.join("; "));
      if (!p.ready) {
        process.exitCode = 1;
        console.log("\nNot imported. Run again with --account NAME or --new NAME once the rows above read right, or import it in the app.");
        return;
      }
      if (has("dry-run")) return void console.log("\n[dry run] Nothing imported.");
      for (const r of files.commit(token, choices).results) {
        console.log(`\n${r.accountName}:`);
        printSummary(r.summary);
      }
      return;
    }

    case "scrub": {
      if (!sub) throw new Error("Usage: pnpm gmoney scrub <file> [--out FILE]");
      const r = scrubFile(new Uint8Array(readFileSync(sub)), basename(sub));
      const out = opt("out") ?? sub.replace(/(\.[^.]+)?$/, (ext) => `.scrubbed${ext || (r.format === "ofx" ? ".ofx" : ".csv")}`);
      writeFileSync(out, r.text);
      console.log(`Wrote ${out}`);
      for (const line of r.report) console.log("  " + line);
      return;
    }

    case "mcp": {
      const suggest = has("suggest");
      await createMcpServer({
        ledger,
        scope: suggest ? "suggest" : "read",
        households: { list: () => households.list(), current: () => householdId },
        ...(suggest ? { propose: proposer(ledger) } : {}),
      }).connect(new StdioServerTransport());
      console.error(`gmoney MCP: ${suggest ? "read tools and suggest tools (proposals you review in the app)" : "read-only tools"} for "${households.get(householdId).name}" on stdio`);
      return;
    }

    case "households": {
      console.table(households.list().map((h) => ({ name: h.name, id: h.id, "daily sync": h.autoSync, from: h.origin ?? "", current: h.id === householdId ? "←" : "" })));
      return;
    }

    case "debug-bundle": {
      const b = makeDebugBundle(ledger, { keepAmounts: has("keep-amounts") });
      const out = opt("out") ?? join(process.env.GMONEY_DATA ?? "data", b.fileName);
      writeFileSync(out, b.bytes);
      console.log(`Wrote ${out} (${(b.bytes.length / 1024).toFixed(0)} KB, sha256 ${b.sha256.slice(0, 12)})`);
      for (const line of b.report) console.log("  " + line);
      return;
    }

    case "import-settings": {
      console.table(new FileImports(ledger).listProfiles().map((p) => ({ account: p.account_name, format: p.format, institution: p.institution ?? "", "last file through": p.last_through ?? "", "signs flipped": !!p.invert, columns: p.mapping ? p.mapping.headers.filter((_: string, i: number) => i === p.mapping!.date.column || p.mapping!.description.includes(i)).join(", ") : "" })));
      return;
    }

    case "payees": {
      if (sub !== "lookalike" || !arg) throw new Error("Usage: pnpm gmoney payees lookalike <name>");
      const hit = findLookalikeByName(ledger.db, args.slice(2).join(" "));
      console.log(hit ? `${hit.name}: ${hit.kind} match, score ${hit.score}` : "none");
      return;
    }

    case "accounts": {
      console.table(
        ledger.listAccounts().map((a) => ({
          name: a.name,
          type: a.type,
          "with pending": money(a.balance),
          posted: money(a.posted_balance),
          bank: a.bank_balance == null ? "" : money(a.bank_balance),
          "off by": a.bank_check && !a.bank_check.agrees ? money(a.bank_check.difference) : "",
          unapproved: a.unapproved,
        })),
      );
      return;
    }

    case "list": {
      const filter = opt("account");
      const account = filter ? ledger.listAccounts().find((a) => a.name.toLowerCase().includes(filter.toLowerCase())) : undefined;
      if (filter && !account) throw new Error(`No account matching "${filter}"`);
      const rows = ledger.listTransactions({ accountId: account?.id, limit: Number(opt("limit", "30")) });
      console.table(
        rows.map((t) => ({
          date: t.date,
          account: t.account.slice(0, 22),
          payee: (t.payee ?? "").slice(0, 26),
          category: t.transfer_peer_id ? `Transfer: ${t.transfer_account}` : t.splits.length ? "Split" : t.category ?? "",
          amount: money(t.amount),
          status: [t.pending ? "pending" : "", t.approved ? "" : "new", t.changed_by_bank ? "changed" : "", t.transfer_state === "awaiting" || t.transfer_state === "expected" ? "transfer?" : "", t.transfer_state === "before_history" ? "transfer" : "", t.transfer_state === "suggested" ? "pair?" : ""].filter(Boolean).join(" "),
        })),
      );
      return;
    }

    case "review": {
      const r = ledger.reviewQueue();
      console.log(`${r.unapproved} transaction(s) not yet approved.`);
      if (r.suggestions.length) {
        console.log(`\nSuggestions (${r.suggestions.length}):`);
        for (const s of r.suggestions) {
          console.log(`  ${s.kind === "transfer" ? "Transfer?" : "Same transaction?"}  ${s.transaction?.date} ${s.transaction?.account} ${money(s.transaction!.amount)}  <->  ${s.other?.date} ${s.other?.account} ${money(s.other!.amount)}   (${s.reasons.join(", ")})`);
        }
      }
      for (const [label, list] of [["Waiting for the other side of a transfer", r.awaitingTransfers], ["Changed by the bank after you approved them", r.changedByBank], ["Needs a decision", r.needsReview]] as const) {
        if (!list.length) continue;
        console.log(`\n${label} (${list.length}):`);
        for (const t of list) console.log(`  ${t.date} ${t.account}  ${t.bank_description ?? t.payee}  ${money(t.amount)}${t.needs_review ? `  [${t.needs_review}]` : ""}`);
      }
      return;
    }

    case "ai": {
      // Providers are set up once per server and live in users.db; models saved in a household before that move over now.
      const users = openUsersFromEnv();
      const store = new ProviderStore(users.db);
      store.moveFromHouseholds(households, secrets, users.owner()?.id);
      const ownerName = (id: unknown) => (id ? users.byId(id as string)?.name : undefined) ?? "nobody";
      if (sub === "eval" && opt("feature") === "categorize" && !opt("provider")) {
        // No provider: the built-in local guess, replayed in memory. Nothing is stored or sent anywhere.
        const source = opt("source", "builtin");
        if (source !== "builtin" && source !== "history") throw new Error("Give --source builtin or history.");
        const rows = source === "history" ? householdCategorizeRows(ledger) : categorizeRows();
        const result = replayCategorize(rows);
        console.log(`Category guessers on ${rows.length} ${source === "history" ? "of your approved rows, oldest first" : "made-up rows"}`);
        for (const [name, m] of Object.entries(result)) {
          console.log(`  ${name.padEnd(16)} right ${m.right}, wrong ${m.wrong}, no guess ${m.none} of ${m.cases}; accuracy ${(m.accuracy * 100).toFixed(1)}%, precision ${(m.precision * 100).toFixed(1)}%`);
        }
        return;
      }
      if (sub === "eval" || sub === "benchmark") {
        const runner = new AiRunner(ledger, secrets, { providers: store, householdId });
        const pct = (n: number) => `${Math.round(n * 100)}%`;
        if (sub === "eval") {
          const name = opt("provider");
          const p = runner.findProvider(name ?? "");
          if (!p) throw new Error(`Give --provider with the name of a saved provider (${runner.listProviders().map((x) => x.name).join(", ") || "none saved"}).`);
          const model = opt("model") ?? (p.models as string[] | null)?.[0];
          if (!model) throw new Error("Give --model; this provider has none saved.");
          const feature = opt("feature", "ask")!;
          const source = opt("source", "builtin");
          if (source !== "builtin" && source !== "history") throw new Error("Give --source builtin or history.");
          if (source === "history" && feature !== "categorize") throw new Error("Only category guesses can be tested on your own transactions.");
          // Sending your own rows to a cloud service takes a yes for each run here, whatever the app was told.
          let allowed: { providerId: string; epoch: number } | undefined;
          if (source === "history" && (await classify(p.base_url as string)) === "cloud") {
            if (!has("allow-cloud")) throw new Error(`This sends your transactions (bank descriptions, payees and amounts, with category names) to ${p.name}. Add --allow-cloud to allow it for this run.`);
            const fresh = store.get(p.id as string)!;
            if (fresh.location !== "cloud") store.refreshLocation(p.id as string, "cloud");
            allowed = { providerId: p.id as string, epoch: store.get(p.id as string)!.consent_epoch as number };
          }
          const run = await runSuite({
            ledger, runner, feature, providerId: p.id as string, model, source, allowed, version: BUILD.commit,
            onProgress: (d, t) => process.stderr.write(`\r  ${d}/${t} questions`),
          });
          const m = run.metrics;
          process.stderr.write("\n");
          console.log(`${model} on ${p.name}: ${m.passed}/${m.cases} right (${pct(m.accuracy)}), ${feature === "categorize" ? `wrong ${pct(m.confidentWrong)}, no guess ${pct(m.noGuess ?? 0)}` : `confidently wrong ${pct(m.confidentWrong)}`}, invalid ${pct(m.invalid)}`);
          if (feature === "categorize") {
            const w = withoutModel(source, ledger)!;
            console.log(`  without a model, on the same rows: right ${pct(w.accuracy)}, wrong ${pct(w.wrong)}, no guess ${pct(w.noGuess)}`);
          }
          console.log(`  speed: median ${(m.p50Ms / 1000).toFixed(1)} s, slow end ${(m.p95Ms / 1000).toFixed(1)} s; tokens per question ${m.tokensIn} in, ${m.tokensOut} out; cost per 100 ${m.costPer100 == null ? "unpriced" : `$${m.costPer100.toFixed(2)}`}`);
          const r = rateModel(ledger, run.feature, p.id as string, model, SHIPPED_BENCHMARKS);
          console.log(`  rating: ${r.rating.replace("_", " ")}. ${r.why}`);
          return;
        }
        const klass = opt("class") as ModelClass;
        if (!MODEL_CLASSES.includes(klass)) throw new Error(`Give --class ${MODEL_CLASSES.join("|")}.`);
        const names = (opt("providers") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
        if (!names.length) throw new Error("Give --providers with saved provider names, separated by commas.");
        const file = await runBenchmark({
          ledger, runner, providers: names, klass, model: opt("model"), version: BUILD.commit,
          jsonPath: join("packages", "eval", "ai-benchmarks.json"), mdPath: join("docs", "ai-benchmarks.md"),
          onProgress: (prov, model, d, t) => process.stderr.write(`\r  ${prov} / ${model}: ${d}/${t}`),
        });
        process.stderr.write("\n");
        console.log(`Wrote packages/eval/ai-benchmarks.json and docs/ai-benchmarks.md (${file.results.length} results).`);
        return;
      }
      const providers = store.all();
      console.log("Providers (set up once for the whole server)");
      if (!providers.length) console.log("  none connected (gmoney works fully without one)");
      for (const p of providers) console.log(`  ${p.name}  ${p.adapter}  ${p.base_url}  ${p.location === "network" ? "on your network" : "cloud"}  ${p.has_key ? "key saved" : "no key"}  added by ${ownerName(p.owner_user_id)}, ${p.shared ? "shared with everyone" : "private"}`);
      console.log("Features");
      const rows = listAiFeatures(ledger);
      for (const f of FEATURES) {
        const r = rows.find((x) => x.feature === f.id);
        const p = providers.find((x) => x.id === r?.provider_id);
        console.log(`  ${f.name}  ${!f.available ? "not built yet" : r?.enabled ? `on  ${p?.name ?? "?"} / ${r.model}` : "off"}`);
      }
      console.log("Recent calls");
      const calls = listAiCalls(ledger, { limit: 20 });
      if (!calls.length) console.log("  none");
      for (const c of calls) console.log(`  ${c.started_at}  ${c.feature}  ${c.model ?? "-"}  ${c.location ?? "-"}  ${c.tokens_in ?? 0}/${c.tokens_out ?? 0} tokens  ${c.status}${c.error ? `  ${c.error}` : ""}`);
      return;
    }

    case "batches": {
      // An order import counts orders, not transactions.
      console.table(ledger.listBatches().map((b) => ({ started: b.started_at, source: b.source, created: b.summary?.created, matched: b.summary?.autoMatched, orders: b.summary?.orders && `${b.summary.orders.added} new, ${b.summary.orders.updated} updated`, undone: !!b.undone })));
      return;
    }

    case "undo-last-import": {
      const r = ledger.undoLastImport();
      console.log(r.batchId ? `Undid import ${r.batchId}: ${r.reverted} change(s) reverted, ${r.kept} edited transaction(s) kept.` : "Nothing to undo.");
      return;
    }
  }
  console.log(HELP);
}

function printSync(r: Awaited<ReturnType<typeof syncSimplefin>>, dry = false) {
  console.log(`${dry ? "[dry run] " : ""}${r.accounts} account(s), ${r.window.start} to ${r.window.end}: ${r.summary!.received} rows received`);
  printSummary(r.summary!);
}

function printSummary(s: NonNullable<Awaited<ReturnType<typeof syncSimplefin>>["summary"]>) {
  console.log(`  ${s.created} new, ${s.autoMatched} matched to existing, ${s.updatedByBank} updated by the bank, ${s.unchanged} unchanged`);
  const extra = [
    s.transferSuggestions && `${s.transferSuggestions} transfer pair(s) to review`,
    s.transfersAutoLinked && `${s.transfersAutoLinked} transfer(s) linked`,
    s.awaitingTransfers && `${s.awaitingTransfers} transfer(s) waiting for the other side`,
    s.duplicateSuggestions && `${s.duplicateSuggestions} possible duplicate(s) to review`,
    s.pendingRemoved && `${s.pendingRemoved} pending charge(s) dropped by the bank`,
    s.conflicts && `${s.conflicts} change(s) to reconciled transactions`,
  ].filter(Boolean);
  if (extra.length) console.log("  " + extra.join("; "));
  for (const n of s.notes) console.log("  note: " + n);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
