/**
 * `pnpm test:affected`: the tests for what changed since the branch left main (committed or not), plus those of the
 * modules that use it. A change to core or to anything outside a module runs everything. Prints only failures and a
 * summary. The whole suite and the scorecard still run before a merge.
 *
 * `pnpm test:affected --base <ref>` compares with another ref than origin/main.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { plan, type Module } from "./affected.ts";

const root = resolve(import.meta.dirname, "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\n").filter(Boolean);

function changedFiles(base: string): string[] {
  const from = git("merge-base", base, "HEAD")[0];
  // --no-renames lists a moved file at both ends, so the module it left is tested too.
  return [...new Set([...git("diff", "--name-only", "--no-renames", from), ...git("ls-files", "--others", "--exclude-standard")])];
}

function modules(): Module[] {
  const dirs = ["packages", "apps"].flatMap((g) => readdirSync(join(root, g)).map((n) => `${g}/${n}`)).filter((d) => existsSync(join(root, d, "package.json")));
  return dirs.map((dir) => {
    const pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    const uses = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) => d.startsWith("@gmoney/")).map((d) => d.slice("@gmoney/".length)));
    // A few tests read another module's files by path (see test/boundaries.test.ts).
    const tests = join(root, dir, "test");
    if (existsSync(tests)) {
      for (const file of readdirSync(tests, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f))) {
        for (const [, other] of readFileSync(join(tests, file), "utf8").matchAll(/from "(?:\.\.\/)+(?:(?:packages|apps)\/)?([a-z-]+)\/src\//g)) uses.add(other);
      }
    }
    return { dir, name: dir.split("/")[1], uses: [...uses] };
  });
}

const at = process.argv.indexOf("--base");
const base = at > 0 ? process.argv[at + 1] : "origin/main";

let chosen: ReturnType<typeof plan>;
try {
  chosen = plan(changedFiles(base), modules());
} catch {
  chosen = { kind: "all", why: `can't compare with ${base}` };
}

if (chosen.kind === "none") {
  console.log("No code changed: no tests to run.");
} else {
  console.log(chosen.kind === "all" ? `Running all tests: ${chosen.why}.` : `Running tests in: ${chosen.folders.join(", ")}`);
  const run = spawnSync("pnpm", ["exec", "vitest", "run", "--reporter=agent", "--silent=passed-only", ...(chosen.kind === "some" ? chosen.folders : [])], { cwd: root, stdio: "inherit" });
  process.exit(run.status ?? 1);
}
