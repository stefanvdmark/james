// Bundles the core service and CLI into two ESM files. Only the native SQLite
// binding stays external; it is installed as the single runtime dependency.
import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  legalComments: "none",
  external: ["better-sqlite3", "bufferutil", "utf-8-validate"],
  // Some bundled CommonJS dependencies call require(); provide it in ESM output.
  banner: {
    js: "import { createRequire as __jamesCreateRequire } from 'node:module'; const require = __jamesCreateRequire(import.meta.url);",
  },
  logLevel: "info",
};

await build({ ...common, entryPoints: ["src/server.ts"], outfile: "dist/server.mjs" });
await build({ ...common, entryPoints: ["src/cli.ts"], outfile: "dist/cli.mjs" });
