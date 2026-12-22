// Writes the corpus to ./corpus as JSON so other tools (or other apps, such as Actual Budget) can use it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { allScenarios, describe } from "./index.ts";

const outDir = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../corpus"));
mkdirSync(outDir, { recursive: true });

const index = [];
for (const s of allScenarios()) {
  writeFileSync(join(outDir, `${s.name}.json`), JSON.stringify(s, null, 2) + "\n");
  index.push({ file: `${s.name}.json`, description: s.description, ...describe(s) });
}
writeFileSync(join(outDir, "index.json"), JSON.stringify(index, null, 2) + "\n");
console.log(`wrote ${index.length} scenarios to ${outDir}`);
for (const i of index) console.log(`  ${i.name.padEnd(34)} ${String(i.truthTransactions).padStart(4)} truth  ${String(i.sourceRows).padStart(4)} rows  ${i.days} days`);
