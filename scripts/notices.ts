// Writes the license texts of everything bundled into the image: each package's runtime dependencies, and the two
// pieces copied into the source. Run by the Dockerfile: node scripts/notices.ts <out file>
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const ISC = `Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

const COPIED = [
  `## shadcn/ui components (apps/web/src/ui), MIT\n\nCopyright (c) 2023 shadcn\n\n${MIT}`,
  `## Lucide (the chain icon), ISC\n\nCopyright (c) Lucide Icons and Contributors\n\n${ISC}`,
];

const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

function find(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

export function notices(root: string): string {
  const found = new Map<string, string>();
  const seen = new Set<string>();
  const walk = (dir: string) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const pkg = json(join(dir, "package.json"));
    if (!pkg.name?.startsWith("@gmoney/") && dir !== root) {
      const texts = readdirSync(dir)
        .filter((f) => /^(licen[cs]e|copying|notice)/i.test(f))
        .map((f) => readFileSync(join(dir, f), "utf8").trim());
      found.set(`${pkg.name} ${pkg.version}`, `## ${pkg.name} ${pkg.version}, ${pkg.license ?? "see text"}\n\n${texts.join("\n\n")}`);
    }
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      const next = find(name, dir);
      if (next) walk(next);
    }
  };
  for (const group of ["apps", "packages"]) for (const name of readdirSync(join(root, group))) walk(join(root, group, name));
  const packages = [...found.keys()].sort().map((k) => found.get(k)!);
  return ["# Third-party software in gmoney", ...COPIED, ...packages].join("\n\n") + "\n";
}

if (import.meta.main) writeFileSync(process.argv[2]!, notices(join(import.meta.dirname, "..")));
