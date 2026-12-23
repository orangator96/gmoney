// Bundles the server, CLI and health check into plain JavaScript files in dist/,
// so the production image needs only Node: no node_modules, no TypeScript runtime.
import { build } from "esbuild";

const entries = {
  server: "apps/server/src/index.ts",
  gmoney: "apps/cli/src/index.ts",
  healthcheck: "scripts/healthcheck.ts",
};

await build({
  entryPoints: entries,
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  legalComments: "external",
  logLevel: "info",
  // Some dependencies (tar-stream's) are CommonJS and require Node's own modules, which an ES module can't without this.
  banner: { js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);' },
  // Release or dev build (see packages/core/src/build.ts): CI passes GMONEY_CHANNEL=release only for the default branch.
  define: {
    __GMONEY_CHANNEL__: JSON.stringify(process.env.GMONEY_CHANNEL === "release" ? "release" : "dev"),
    __GMONEY_COMMIT__: JSON.stringify(process.env.GMONEY_COMMIT ?? ""),
  },
});
