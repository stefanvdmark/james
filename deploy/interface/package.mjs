// Assemble a release of the James marine interface for the boat server:
//   dist/interface/james-interface-<version>/  and  james-interface-<version>.tar.gz
// The release is self-contained (no npm install on the Pi): one server.mjs, the
// built UI, docs, licences, example config, systemd unit and install scripts.
// Run after `pnpm build:marine`.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const server = path.join(root, "apps/marine-server");
const version = JSON.parse(fs.readFileSync(path.join(server, "package.json"), "utf8")).version;
const outRoot = path.join(root, "dist/interface");
const name = `james-interface-${version}`;
const out = path.join(outRoot, name);

const must = (f) => {
  if (!fs.existsSync(f)) {
    console.error(`Missing ${path.relative(root, f)} — run: pnpm build:marine`);
    process.exit(1);
  }
  return f;
};
must(path.join(server, "dist/server.mjs"));
must(path.join(server, "dist/public/index.html"));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "app"), { recursive: true });
fs.mkdirSync(path.join(out, "config/layouts"), { recursive: true });

const cp = (from, to) => fs.cpSync(from, to, { recursive: true });
cp(path.join(server, "dist/server.mjs"), path.join(out, "app/server.mjs"));
if (fs.existsSync(path.join(server, "dist/server.mjs.LEGAL.txt"))) cp(path.join(server, "dist/server.mjs.LEGAL.txt"), path.join(out, "app/server.mjs.LEGAL.txt"));
cp(path.join(server, "dist/public"), path.join(out, "app/public"));
cp(path.join(server, "dist/catalogue"), path.join(out, "app/catalogue"));
for (const doc of ["README.md", "ARCHITECTURE.md", "DEPLOYMENT.md", "ROADMAP.md", "LICENSES.md", "API.md", "MAPPING.md", "TEST-REPORT.md", "NAVIGATION-EXPERIMENT.md", "MY-BOAT.md"]) {
  const f = path.join(root, "docs/interface", doc);
  if (fs.existsSync(f)) cp(f, path.join(out, "app", doc));
}
const d = path.join(root, "deploy/interface");
for (const f of ["james.config.example.json", "secrets.example.json", "james-interface.env.example", "james-interface.service"]) cp(path.join(d, f), path.join(out, "config", f));
for (const f of fs.readdirSync(path.join(d, "layouts"))) cp(path.join(d, "layouts", f), path.join(out, "config/layouts", f));
for (const f of ["install.sh", "uninstall.sh"]) {
  cp(path.join(d, f), path.join(out, f));
  fs.chmodSync(path.join(out, f), 0o755);
}
// Source of the optional OpenCPN bridge plugin (experimental Navigation view); built on the Pi.
const bridgeSrc = path.join(root, "integrations/opencpn/james_bridge_pi");
fs.cpSync(bridgeSrc, path.join(out, "opencpn-bridge"), { recursive: true, filter: (f) => path.basename(f) !== "build" });
fs.chmodSync(path.join(out, "opencpn-bridge/install.sh"), 0o755);
// Licence texts of the third-party code bundled into server.mjs and the UI (see LICENSES.md).
const reqServer = createRequire(path.join(server, "package.json"));
const third = path.join(out, "app/THIRD-PARTY-LICENSES");
fs.mkdirSync(third, { recursive: true });
const pkgDirFrom = (r, name) => {
  try {
    return path.dirname(r.resolve(`${name}/package.json`));
  } catch {
    // packages without an exported package.json: walk up from the entry point
    let dir = path.dirname(r.resolve(name));
    while (!fs.existsSync(path.join(dir, "package.json"))) dir = path.dirname(dir);
    return dir;
  }
};
// UI: every runtime dependency of @james/marine-ui, followed transitively (a superset of what
// Vite actually bundles, e.g. all Radix primitives behind the radix-ui umbrella package).
// Resolved like Node does (ancestor node_modules folders), without relying on "exports".
const findPkg = (fromDir, name) => {
  for (let d = fromDir; ; d = path.dirname(d)) {
    const cand = path.join(d, "node_modules", name, "package.json");
    if (fs.existsSync(cand)) return path.dirname(fs.realpathSync(cand));
    if (path.dirname(d) === d) throw new Error(`Cannot find ${name} from ${fromDir}`);
  }
};
const readPkg = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
const shipped = new Map();
const walk = (fromDir, deps) => {
  for (const name of Object.keys(deps ?? {})) {
    if (name.startsWith("@james/")) continue;
    const dir = findPkg(fromDir, name);
    if (shipped.has(dir)) continue;
    shipped.set(dir, { name, dir });
    walk(dir, readPkg(dir).dependencies);
  }
};
const uiDir = path.join(root, "apps/marine-ui");
walk(uiDir, readPkg(uiDir).dependencies);
// Server: bundled into server.mjs by esbuild.
for (const name of ["ws", "zod"]) shipped.set(name, { name, dir: pkgDirFrom(reqServer, name) });
if (![...shipped.values()].some((p) => p.name === "scheduler")) throw new Error("scheduler (react-dom) licence missing");
// Published without a licence file; made in the React repository under the same MIT licence text.
const licenceOf = { "react-compiler-runtime": "react" };
for (const { name, dir: own } of shipped.values()) {
  const dir = licenceOf[name] ? [...shipped.values()].find((p) => p.name === licenceOf[name]).dir : own;
  const lic = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!lic) throw new Error(`No licence file for ${name}`);
  fs.copyFileSync(path.join(dir, lic), path.join(third, `${name.replace("/", "__")}.${lic}`));
  if (name === "@novnc/novnc") fs.copyFileSync(path.join(dir, "vendor/pako/LICENSE"), path.join(third, "@novnc__novnc.vendor-pako.LICENSE"));
}

fs.writeFileSync(path.join(out, "VERSION"), version + "\n");

execFileSync("tar", ["-czf", `${name}.tar.gz`, "--owner=0", "--group=0", name], { cwd: outRoot, stdio: "inherit" });
const size = (fs.statSync(path.join(outRoot, `${name}.tar.gz`)).size / 1024).toFixed(0);
console.log(`Release: dist/interface/${name}.tar.gz (${size} KiB)`);
