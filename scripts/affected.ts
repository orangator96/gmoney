/** Which tests a set of changed files calls for. Used by test-affected.ts; kept apart so it can be tested. */

export interface Module {
  /** e.g. "packages/mcp" */
  dir: string;
  name: string;
  /** Names of the modules it uses, from its package.json and any tests that reach across. */
  uses: string[];
}

export type Plan = { kind: "all"; why: string } | { kind: "none" } | { kind: "some"; folders: string[] };

/** Checks on the whole source tree: cheap, and any change to a module can break them. */
const ALWAYS = ["test/boundaries"];

/** Changes here can break things far away: the ledger, the database and everything else in core. */
const SHARED = ["packages/core"];

/** Writing that no test reads. */
const isDoc = (file: string) => file.startsWith("docs/") || (/\.md$/.test(file) && !file.includes("/test/"));

export function plan(changed: string[], modules: Module[]): Plan {
  const touched = new Set<string>();
  for (const file of changed) {
    if (isDoc(file)) continue;
    const module = modules.find((m) => file.startsWith(`${m.dir}/`));
    if (!module) return { kind: "all", why: `${file} belongs to no module` };
    if (SHARED.includes(module.dir)) return { kind: "all", why: `${file} is in shared code` };
    touched.add(module.name);
  }
  if (!touched.size) return { kind: "none" };
  // Everything that uses a changed module, directly or through another.
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of modules) {
      if (!touched.has(m.name) && m.uses.some((u) => touched.has(u))) {
        touched.add(m.name);
        grew = true;
      }
    }
  }
  return { kind: "some", folders: [...ALWAYS, ...modules.filter((m) => touched.has(m.name)).map((m) => `${m.dir}/test/`)] };
}
