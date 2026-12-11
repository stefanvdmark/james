// Assemble a release of the James marine interface for the boat server:
//   dist/interface/james-interface-<version>/  and  james-interface-<version>.tar.gz
// The release is self-contained (no npm install on the Pi): one server.mjs, the
// built UI, docs, licences, example config, systemd unit and install scripts.
// Run after `pnpm build:marine`.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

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
for (const doc of ["README.md", "ARCHITECTURE.md", "DEPLOYMENT.md", "ROADMAP.md", "LICENSES.md", "API.md", "MAPPING.md"]) {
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
fs.writeFileSync(path.join(out, "VERSION"), version + "\n");

execFileSync("tar", ["-czf", `${name}.tar.gz`, "--owner=0", "--group=0", name], { cwd: outRoot, stdio: "inherit" });
const size = (fs.statSync(path.join(outRoot, `${name}.tar.gz`)).size / 1024).toFixed(0);
console.log(`Release: dist/interface/${name}.tar.gz (${size} KiB)`);
