import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { draftFromSpecs, importTemplate, ingest, readCandidates, type Source } from "./ingest.js";
import { loadTemplates } from "./load.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dirs = { templates: path.join(root, "templates"), candidates: path.join(root, "candidates") };
const HELP = `Maintainer command for the boat catalogue. Never runs on the boat.

  ingest --model "Bavaria 39 Cruiser" [--variant "3 cabins"] (--url https://… | --file page.html [--url https://…]) [--force]
  draft <specs.json> [--out draft.json]
                            first drawing from main dimensions (see specs/example.json)
  import <template.json>    add a reviewed, approved template
  list                      templates that ship, and candidates waiting for review
`;

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "list") {
    const { templates, problems } = loadTemplates(dirs.templates);
    for (const t of templates) console.log(`template   ${t.id} v${t.version}  ${t.model}${t.variant ? `, ${t.variant}` : ""}`);
    for (const c of readCandidates(dirs.candidates)) console.log(`candidate  ${c.id}  ${c.reviewStatus}  reuse: ${c.reusePermission}  ${c.sourceUrl}`);
    for (const p of problems) console.error(`problem    ${p}`);
    return problems.length ? 1 : 0;
  }
  if (cmd === "import" && rest[0]) {
    const t = importTemplate(path.resolve(process.env.INIT_CWD ?? ".", rest[0]), dirs);
    console.log(`Added ${t.id} version ${t.version}.`);
    return 0;
  }
  const sources = JSON.parse(fs.readFileSync(path.join(root, "sources.json"), "utf8")) as Source[];
  if (cmd === "draft") {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: "string" } } });
    if (!positionals[0]) {
      console.error("Give a specification file. See specs/example.json.");
      return 2;
    }
    const cwd = process.env.INIT_CWD ?? ".";
    const t = draftFromSpecs(path.resolve(cwd, positionals[0]), dirs, sources);
    const out = path.resolve(cwd, values.out ?? `${t.id}.draft.json`);
    fs.writeFileSync(out, JSON.stringify(t, null, 1) + "\n", { flag: "wx" });
    console.log(`Draft written to ${out}. Add the rooms and furniture, check it, set review, then run: catalogue import <file>.`);
    return 0;
  }
  if (cmd === "ingest") {
    const { values: v } = parseArgs({ args: rest, options: { model: { type: "string" }, variant: { type: "string" }, url: { type: "string" }, file: { type: "string" }, force: { type: "boolean" } } });
    if (!v.model) {
      console.error("--model is required.");
      return 2;
    }
    const r = await ingest({ model: v.model, variant: v.variant, url: v.url, file: v.file && path.resolve(process.env.INIT_CWD ?? ".", v.file), force: v.force }, dirs, sources);
    for (const t of r.existing) console.log(`Already in the catalogue: ${t.model} (${t.id} v${t.version})`);
    if (r.stopped) console.log(r.stopped);
    for (const c of r.added) console.log(`New candidate (${c.view}, ${c.reviewStatus}): ${c.sourceUrl}`);
    if (!r.stopped) console.log(`${r.added.length} added, ${r.duplicates} already known.`);
    return 0;
  }
  console.log(HELP);
  return cmd ? 2 : 0;
}
main().then(
  (c) => process.exit(c),
  (e: Error) => {
    console.error(e.message);
    process.exit(1);
  },
);
