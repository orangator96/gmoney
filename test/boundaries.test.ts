/**
 * The module boundaries, checked from the source text. A failure here means a change reaches across modules in a
 * way the module map doesn't allow: fix the change, or, if the map itself should move, that is a design decision.
 * The exception lists name what broke a rule when it was written; they should only get shorter.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

/** module → the other modules its source may import. Tests may also use TEST_HELPERS. */
const MAY_USE: Record<string, string[]> = {
  "packages/core": [],
  "packages/corpus": [],
  "packages/simplefin": ["core"],
  "packages/fileimport": ["core"],
  "packages/mcp": ["core"],
  "packages/ai": ["core", "mcp"],
  "packages/eval": ["core", "corpus", "simplefin", "mcp", "ai", "mock-simplefin"],
  "apps/mock-simplefin": ["corpus"],
  "apps/server": ["core", "simplefin", "fileimport", "mcp", "ai", "eval"],
  "apps/cli": ["core", "simplefin", "fileimport", "mcp", "ai", "eval"],
  // The web app talks to the server over HTTP and imports no other module.
  "apps/web": [],
};
const TEST_HELPERS = ["corpus", "eval", "mock-simplefin"];

/** Tests that reach into another module's files on purpose, to check two copies of a rule still agree. */
const CROSS_MODULE_TESTS = [
  "apps/server/test/network.test.ts → apps/web/src/network.ts",
  "apps/web/test/accountKinds.test.ts → packages/core/src/commands.ts",
];

/** Import loops that exist today. Only the files are listed, so a new import between two files of one loop passes. */
const KNOWN_LOOPS: string[][] = [];

/** Folders inside a module with one public entry, `index.ts`: nothing outside the folder imports past it. */
const FOLDERS_WITH_AN_ENTRY = ["apps/web/src/transactions"];

/** Only core queries the database. The bundle copies every table and the scorecard grades them; service.ts is to be moved. */
const SQL_OUTSIDE_CORE = [
  "packages/eval/src/ai/suite.ts",
  "packages/eval/src/score.ts",
  "packages/fileimport/src/bundle.ts",
  "packages/fileimport/src/service.ts",
];

/**
 * Events that never appear in a transaction's history. A new event type gets a `case` in history.ts or goes in one
 * of these two lists.
 *
 * history.ts builds entries only from events of the row, its bank records and its proposals, plus an import's undo,
 * so these never make one (it does look some up for names):
 */
const NOT_ABOUT_A_TRANSACTION = `
  budget.envelope_added budget.envelope_removed budget.envelope_updated budget.money_moved budget.move_removed budget.move_repointed
  budget.budgeting budget.started budget.stopped
  account.created account.deleted account.reordered account.updated action.undone ai.feature_set ai.setting_set
  bank_balance.deleted_with_account
  batch.finished batch.reapplied batch.started category.created category.deleted category.hidden category.moved
  category.renamed category.reordered category.shown import_categories.created import_categories.updated
  import_category_map.category_moved import_category_map.set import_profile.created import_profile.deleted
  import_profile.deleted_with_account import_profile.updated import_profile.used payee.alias_learned
  payee.alias_merged payee.created payee.hidden payee.merged payee.renamed payee.shown retail.imported retail_charge.added retail_charge.candidate
  retail_charge.removed
  retail_charge.updated retail_charge_item.added retail_charge_item.removed retail_entry.added retail_entry.removed retail_order.gift_card_set retail_item.added retail_item.guessed retail_item.removed retail_item.updated
  retail_order.added retail_order.updated retail_product.category_moved retail_product.learned retail_product.removed
  rule.category_moved rule.created rule.payee_merged rule.payee_renamed
  source.created source.sync_failed source.synced source_account.linked source_account.unlinked split.added
  split.category_moved split.deleted_with_account split.removed suggestion.accepted suggestion.auto_accepted
  suggestion.created suggestion.deleted_with_account suggestion.rejected suggestion.superseded
`.trim().split(/\s+/);

/** These are on a row, record or proposal that history does read, and are left out for the reason given. */
const LEFT_OUT: Record<string, string> = {
  "proposal.deleted_with_account": "read only once Undo brings the account back, and the row's own deleted line says it",
  "record.deleted_with_account": "read only once Undo brings the account back, and the row's own deleted line says it",
  "proposal.category_moved": "the category's own history already says it",
  "proposal.released": "a fix that goes with the row the person's undo takes back",
  "proposal.payee_released": "housekeeping on a proposal that was already closed",
  "record.moved": "the row's own move line says it",
  "record.refingerprinted": "internal matching key",
  "record.reissued": "the bank's new id for a row it already sent: nothing on the row changes",
  "record.reimported": "a row brought back keeps the history it had",
  "record.updated": "what it changes on the row has its own transaction line",
  "transaction.bank_update_kept": "marks which import's undo takes a bank change back; the row didn't change",
  "transaction.guess_cleared": "the dismissal already says it",
  "transaction.import_undone": "the import's own undone line says it",
  "transaction.marked_transfer": "the transfer link written with it has its own line",
  "transaction.merged": "written on the row that goes away; the kept row shows the merge",
  "transfer.awaiting": "matching state, nothing happened yet",
  "transfer.linked": "the row's transaction.transfer_set line already says it",
  "transfer.state_reset": "matching state",
  "transfer.suggested": "shown as a suggestion in To review, not as history",
};
const HIDDEN_EVENTS = [...NOT_ABOUT_A_TRANSACTION, ...Object.keys(LEFT_OUT)];

/** Text shaped like an event type that isn't one: property paths and file names. */
const NOT_EVENTS = [
  "backups.json", "bundle.db", "ctx.scope", "data_sources.credentials", "events.action_id", "households.json", "index.html", "index.json",
  "ledger.db", "manifest.json", "northwind.example", "o.id", "opts.eval", "riverstone.example", "secret.key", "similar.ts",
  "s.amount", "s.category_id", "summitcard.example", "t.amount", "undo.before", "users.db",
];

const walk = (dir: string): string[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "node_modules" || e.name === "fixtures" ? [] : walk(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const rel = (path: string) => relative(ROOT, path).replaceAll("\\", "/");
const moduleOf = (path: string) => path.split("/").slice(0, 2).join("/");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const modules = ["packages", "apps"].flatMap((group) => readdirSync(join(ROOT, group)).map((name) => `${group}/${name}`)).filter((m) => existsSync(join(ROOT, m, "package.json")));
const filesIn = (folder: "src" | "test") => modules.flatMap((m) => walk(join(ROOT, m, folder)).map(rel));
const sources = filesIn("src");
const everything = [...sources, ...filesIn("test")];

const GAP = String.raw`(?:\s|\/\*[\s\S]*?\*\/)*`;
const IMPORT = new RegExp(String.raw`(?:\bfrom|\bimport${GAP}\(|\brequire${GAP}\(|^import)${GAP}["']([^"']+)["']`, "gm");
const importsOf = (file: string) => [...read(file).matchAll(IMPORT)].map((m) => m[1]);
/** What a file needs when it runs: `import type` and `typeof import()` vanish at build time, so they can't make a loop. */
const RUNTIME_IMPORT = new RegExp(
  String.raw`^(?:import|export)\b(?!\s+type\b)[^;"']*?\bfrom\s*["']([^"']+)["']|^import\s*["']([^"']+)["']|(?<!typeof )\b(?:import|require)${GAP}\(${GAP}["']([^"']+)["']`,
  "gm",
);

describe("module boundaries", () => {
  it("knows every module", () => {
    expect(modules.sort()).toEqual(Object.keys(MAY_USE).sort());
  });

  it("modules import each other only through a public entry", () => {
    const entries = modules.flatMap((m) => {
      const pkg = JSON.parse(read(`${m}/package.json`));
      return Object.keys(pkg.exports ?? {}).map((key) => pkg.name + key.slice(1));
    });
    const private_: string[] = [];
    const reaching: string[] = [];
    for (const file of everything) {
      for (const spec of importsOf(file)) {
        if (spec.startsWith("@gmoney/") && !entries.includes(spec)) private_.push(`${file} → ${spec}`);
        if (!spec.startsWith(".")) continue;
        const target = rel(resolve(ROOT, dirname(file), spec));
        if (moduleOf(target) !== moduleOf(file)) reaching.push(`${file} → ${target}`);
      }
    }
    expect(private_).toEqual([]);
    expect(reaching.sort()).toEqual([...CROSS_MODULE_TESTS].sort());
  });

  it("dependencies follow the module map", () => {
    const bad: string[] = [];
    for (const file of everything) {
      const own = moduleOf(file);
      const name = own.split("/")[1];
      const allowed = [name, ...(MAY_USE[own] ?? []), ...(file.startsWith(`${own}/test/`) ? TEST_HELPERS : [])];
      for (const spec of importsOf(file)) {
        const used = /^@gmoney\/([^/]+)/.exec(spec)?.[1];
        if (used && !allowed.includes(used)) bad.push(`${file} → ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("folders with a public entry are used only through it", () => {
    const past: string[] = [];
    for (const folder of FOLDERS_WITH_AN_ENTRY) {
      for (const file of everything.filter((f) => !f.startsWith(`${folder}/`))) {
        for (const spec of importsOf(file).filter((x) => x.startsWith("."))) {
          const target = rel(resolve(ROOT, dirname(file), spec));
          if (target.startsWith(`${folder}/`) && target !== `${folder}/index.ts`) past.push(`${file} → ${target}`);
        }
      }
    }
    expect(past).toEqual([]);
  });

  it("has no new import loops", () => {
    const graph = new Map<string, string[]>(
      sources.map((file) => [
        file,
        [...read(file).matchAll(RUNTIME_IMPORT)]
          .map((m) => m[1] ?? m[2] ?? m[3])
          .filter((spec) => spec.startsWith("."))
          .map((spec) => rel(resolve(ROOT, dirname(file), spec)))
          .flatMap((t) => [t, `${t}.ts`, `${t}.tsx`].filter((x) => sources.includes(x)).slice(0, 1)),
      ]),
    );
    // Tarjan: the strongly connected groups of more than one file are the loops.
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const loops: string[][] = [];
    let next = 0;
    const visit = (file: string) => {
      index.set(file, next);
      low.set(file, next++);
      stack.push(file);
      for (const dep of graph.get(file)!) {
        if (!index.has(dep)) {
          visit(dep);
          low.set(file, Math.min(low.get(file)!, low.get(dep)!));
        } else if (stack.includes(dep)) low.set(file, Math.min(low.get(file)!, index.get(dep)!));
      }
      if (low.get(file) === index.get(file)) {
        const group = stack.splice(stack.indexOf(file));
        if (group.length > 1) loops.push(group.sort());
      }
    };
    for (const file of sources) if (!index.has(file)) visit(file);
    const byFirst = (a: string[], b: string[]) => a[0].localeCompare(b[0]);
    expect(loops.sort(byFirst)).toEqual(KNOWN_LOOPS.map((l) => [...l].sort()).sort(byFirst));
  });

  it("only core queries the database", () => {
    const sql = new RegExp(
      [
        String.raw`\bSELECT\b[^\n]*?\bFROM\b`,
        String.raw`\b(?:INSERT|REPLACE)(?:\s+OR\s+\w+)?\s+INTO\b`,
        String.raw`\bDELETE\s+FROM\b`,
        String.raw`\bUPDATE\b[^\n]*?\bSET\b`,
        String.raw`\.prepare\(|\bq\.(?:all|get|run)\(|\b(?:db|database)\.exec\(|node:sqlite`,
      ].join("|"),
    );
    const found = sources.filter((f) => moduleOf(f) !== "packages/core" && sql.test(read(f)));
    expect(found.sort()).toEqual([...SQL_OUTSIDE_CORE].sort());
  });

  it("every event type is shown in history or hidden on purpose", () => {
    const shown = new Set([...read("packages/core/src/history.ts").matchAll(/case (?:"([a-z_0-9]+\.[a-z_0-9]+)"|TRANSFER_SIDE_ADDED)/g)].map((m) => m[1] ?? "transaction.transfer_side_added"));
    const written = new Set<string>();
    const templated: string[] = [];
    for (const file of sources.filter((f) => !f.startsWith("apps/web/"))) {
      for (const [, text] of read(file).matchAll(/["'`]([a-z_0-9]+\.[a-z_0-9]+)["'`]/g)) {
        if (/[a-z]/.test(text) && !/^\d/.test(text) && !NOT_EVENTS.includes(text)) written.add(text);
      }
      // A type built from parts can't be checked, so write each one out.
      for (const [found] of read(file).matchAll(/`[a-z_]+\.\$\{/g)) templated.push(`${file} → ${found}`);
    }
    expect(templated).toEqual([]);
    expect([...written].filter((e) => !shown.has(e) && !HIDDEN_EVENTS.includes(e)).sort(), "add to history.ts or HIDDEN_EVENTS").toEqual([]);
    expect(HIDDEN_EVENTS.filter((e) => shown.has(e) || !written.has(e)), "no longer hidden or no longer written").toEqual([]);
  });
});
