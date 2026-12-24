// Bundles the marine server (and its CLI) into one dependency-free ESM file that
// runs on the boat's system Node.js (>= 18.17). Then pre-compresses the UI assets.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { build } from "esbuild";

await build({
  entryPoints: ["src/server.ts"],
  outfile: "dist/server.mjs",
  bundle: true,
  platform: "node",
  target: "node18",
  format: "esm",
  sourcemap: false,
  legalComments: "external",
  // ws has optional native accelerators; the pure-JS fallback is used.
  external: ["bufferutil", "utf-8-validate"],
  banner: { js: "import { createRequire as __jamesRequire } from 'node:module'; const require = __jamesRequire(import.meta.url);" },
  logLevel: "info",
});

// Boat drawings: approved templates only. Candidates and unreviewed files never ship.
const catalogue = path.resolve("../../packages/boat-catalogue/templates");
fs.rmSync("dist/catalogue", { recursive: true, force: true });
fs.mkdirSync("dist/catalogue", { recursive: true });
let shipped = 0;
for (const f of fs.readdirSync(catalogue).filter((x) => x.endsWith(".json"))) {
  const t = JSON.parse(fs.readFileSync(path.join(catalogue, f), "utf8"));
  if (t.review?.status !== "approved") continue;
  fs.writeFileSync(path.join("dist/catalogue", f), JSON.stringify(t));
  shipped++;
}
console.log(`boat catalogue: ${shipped} approved template(s)`);

const pub = path.resolve("dist/public");
if (fs.existsSync(pub)) {
  let n = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(js|css|html|svg|json|webmanifest|txt)$/.test(e.name)) {
        const src = fs.readFileSync(f);
        if (src.length < 1024) continue;
        fs.writeFileSync(f + ".gz", zlib.gzipSync(src, { level: 9 }));
        n++;
      }
    }
  };
  walk(pub);
  console.log(`pre-compressed ${n} UI files`);
} else {
  console.warn("dist/public not found: build the UI first (pnpm build:marine)");
}
