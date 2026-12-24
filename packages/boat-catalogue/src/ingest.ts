/**
 * Maintainer-side discovery: looks at one allowlisted page (or a local file) and
 * records where candidate plans are. It stores references, never the files, and
 * everything it finds starts as "needs-review".
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createLocalCatalogue, draftTemplate, normaliseModel, type BoatTemplate, type TemplateSummary } from "@james/marine/boat";
import { SpecsSchema, TemplateSchema } from "@james/marine/boat-schema";
import { loadTemplates } from "./load.js";
import { fetchBounded, FetchRefused, robotsAllows, type FetchOptions } from "./net.js";

export interface Source {
  host: string;
  attribution: string;
  /** reference-only: keep the link. Only a written permission changes that. */
  reuse: "reference-only" | "permitted";
  /** manual: the source does not allow automated reading. The command never contacts it. */
  access?: "automated" | "manual";
  note?: string;
}
export interface Candidate {
  schema: "james.boat-candidate";
  id: string;
  model: string;
  variant: string | null;
  sourceUrl: string;
  foundOn: string;
  attribution: string;
  retrievedAt: string;
  format: string;
  view: "plan" | "profile" | "plan-and-profile" | "3d" | "brochure" | "unknown";
  reviewStatus: "needs-review" | "approved" | "rejected";
  reusePermission: "unknown" | "reference-only" | "permitted";
  sha256: string | null;
  note: string | null;
}
export interface CatalogueDirs {
  templates: string;
  candidates: string;
}

const EXT = /\.(pdf|svg|png|jpe?g|webp|glb|gltf|stl|step|stp)$/i;
const WORDS = /layout|plan|deck|interior|accommodation|brochure|profile|cutaway|section|riss|grundriss|innen/i;

export function viewOf(url: string, label: string): Candidate["view"] {
  const s = `${decodeURIComponent(url)} ${label}`.toLowerCase();
  if (/\.(glb|gltf|stl|step|stp)(\?|#|$)/.test(url.toLowerCase())) return "3d";
  const plan = /layout|plan|accommodation|interior|grundriss|deck/.test(s);
  const profile = /profile|side|section|cutaway|riss(?!.*grund)/.test(s) && !/grundriss/.test(s);
  if (plan && profile) return "plan-and-profile";
  if (plan) return "plan";
  if (profile) return "profile";
  return /\.pdf(\?|#|$)/.test(url.toLowerCase()) ? "brochure" : "unknown";
}

/** Links and images on one page that could be a plan. No other page is opened. */
export function discover(html: string, base: string): { url: string; label: string }[] {
  const out = new Map<string, string>();
  const tag = /<(a|img)\b([^>]*)>(?:([^<]{0,200}))?/gi;
  for (let m = tag.exec(html); m && out.size < 200; m = tag.exec(html)) {
    const attr = (n: string) => new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(m![2]!)?.slice(1).find(Boolean) ?? "";
    const href = attr(m[1]!.toLowerCase() === "a" ? "href" : "src").replace(/&amp;/g, "&");
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    if (!EXT.test(u.pathname)) continue;
    const label = `${attr("alt")} ${attr("title")} ${m[1]!.toLowerCase() === "a" ? (m[3] ?? "") : ""}`.replace(/\s+/g, " ").trim();
    const vector = /\.(glb|gltf|stl|step|stp|pdf)$/i.test(u.pathname);
    if (!vector && !WORDS.test(`${u.pathname} ${label}`)) continue;
    if (!out.has(u.toString())) out.set(u.toString(), label);
  }
  return [...out].slice(0, 40).map(([url, label]) => ({ url, label }));
}

export function readCandidates(dir: string): Candidate[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as Candidate);
}

export interface IngestRequest {
  model: string;
  variant?: string | null;
  url?: string;
  /** Local fixture or saved page instead of a download. */
  file?: string;
  force?: boolean;
}
export interface IngestResult {
  existing: TemplateSummary[];
  added: Candidate[];
  duplicates: number;
  stopped: string | null;
}

export async function ingest(req: IngestRequest, dirs: CatalogueDirs, sources: Source[], fetchOptions: Omit<FetchOptions, "allowedHosts"> = {}, now = new Date().toISOString()): Promise<IngestResult> {
  const existing = createLocalCatalogue(loadTemplates(dirs.templates).templates).search(req.model).map((m) => m.template);
  if (existing.length && !req.force) return { existing, added: [], duplicates: 0, stopped: "The catalogue already has this model. Use --force to look for more sources." };
  if (!req.url && !req.file) throw new FetchRefused("Give a source address or a local file.");

  let body: Buffer;
  let contentType: string;
  let pageUrl: string;
  let attribution: string;
  let reuse: Candidate["reusePermission"] = "unknown";
  if (req.file) {
    body = fs.readFileSync(req.file);
    contentType = /\.html?$/i.test(req.file) ? "text/html" : /\.pdf$/i.test(req.file) ? "application/pdf" : "application/octet-stream";
    pageUrl = req.url ?? `https://local.invalid/${encodeURIComponent(path.basename(req.file))}`;
    attribution = req.url ? new URL(req.url).hostname : "Local file";
  } else {
    const source = sources.find((s) => s.host === hostOf(req.url!));
    if (source?.access === "manual") throw new FetchRefused(`${source.attribution} does not allow automated reading. Look the model up yourself, fill in a specification file and run: catalogue draft <file>.`);
    const allowedHosts = sources.filter((s) => s.access !== "manual").map((s) => s.host);
    const opts = { ...fetchOptions, allowedHosts };
    const u = new URL(req.url!);
    const robots = await fetchBounded(new URL("/robots.txt", u).toString(), { ...opts, maxBytes: 256 * 1024 }).catch((e: Error) => {
      throw e instanceof FetchRefused ? e : new FetchRefused(`Could not read robots.txt: ${e.message}`);
    });
    if (robots.status >= 500) throw new FetchRefused("The source could not say whether this page may be read (robots.txt).");
    if (robots.status === 200 && !robotsAllows(robots.body.toString("utf8"), u.pathname + u.search)) throw new FetchRefused("The source does not allow automated reading of this page (robots.txt).");
    const page = await fetchBounded(req.url!, opts);
    if (page.status !== 200) throw new FetchRefused(`The source answered with HTTP ${page.status}.`);
    body = page.body;
    contentType = page.contentType;
    pageUrl = page.url + u.hash;
    attribution = source?.attribution ?? u.hostname;
    reuse = source?.reuse ?? "unknown";
  }

  const found = contentType === "text/html" ? discover(body.toString("utf8"), pageUrl).map((f) => ({ ...f, sha256: null as string | null })) : [{ url: pageUrl, label: "", sha256: createHash("sha256").update(body).digest("hex") as string | null }];
  const known = readCandidates(dirs.candidates);
  const added: Candidate[] = [];
  let duplicates = 0;
  fs.mkdirSync(dirs.candidates, { recursive: true });
  for (const f of found) {
    const bare = f.url.replace(/#.*$/, "");
    if ([...known, ...added].some((c) => c.sourceUrl.replace(/#.*$/, "") === bare || (f.sha256 && c.sha256 === f.sha256))) {
      duplicates++;
      continue;
    }
    const c: Candidate = {
      schema: "james.boat-candidate",
      id: `${normaliseModel(req.model).replace(/ /g, "-")}-${createHash("sha256").update(bare).digest("hex").slice(0, 10)}`,
      model: req.model,
      variant: req.variant ?? null,
      sourceUrl: f.url,
      foundOn: pageUrl,
      attribution,
      retrievedAt: now,
      format: (EXT.exec(new URL(f.url).pathname)?.[1] ?? contentType).toLowerCase(),
      view: viewOf(f.url, f.label),
      reviewStatus: "needs-review",
      reusePermission: reuse,
      sha256: f.sha256,
      note: f.label || null,
    };
    fs.writeFileSync(path.join(dirs.candidates, `${c.id}.json`), JSON.stringify(c, null, 1) + "\n");
    added.push(c);
  }
  return { existing, added, duplicates, stopped: null };
}
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** First drawing from main dimensions. The result is a draft: a person completes and approves it. */
export function draftFromSpecs(file: string, dirs: CatalogueDirs, sources: Source[]): BoatTemplate {
  const parsed = SpecsSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`Not a valid specification: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  const s = parsed.data;
  const source = sources.find((x) => x.host === hostOf(s.source.url));
  if (s.source.obtained === "licensed" && source?.reuse !== "permitted") throw new Error(`No permission is recorded for ${hostOf(s.source.url)} in sources.json.`);
  const base = createLocalCatalogue(loadTemplates(dirs.templates).templates).generic();
  if (!base) throw new Error("The general outline is missing from the catalogue.");
  return TemplateSchema.parse(draftTemplate(s, base));
}

/** Put a reviewed template into the shipped catalogue. Published versions never change. */
export function importTemplate(file: string, dirs: CatalogueDirs): BoatTemplate {
  const parsed = TemplateSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`Not a valid template: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  const t = parsed.data;
  if (t.review.status !== "approved") throw new Error("This template has not been approved. Set review.status, by and at after reviewing it.");
  if (loadTemplates(dirs.templates).templates.some((x) => x.id === t.id && x.version === t.version)) throw new Error(`${t.id} version ${t.version} already exists. Raise the version: boats stay on the version they chose.`);
  fs.writeFileSync(path.join(dirs.templates, `${t.id}.v${t.version}.json`), JSON.stringify(t, null, 1) + "\n");
  return t;
}
