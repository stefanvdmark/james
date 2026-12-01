import fs from "node:fs";
import path from "node:path";

/**
 * Small, transparent retrieval over the bundled reference notes.
 * Each `##` section is one passage; passages are ranked with BM25 over a
 * lightly normalised bag of words. No embeddings, no external services.
 */

export interface Passage {
  /** Stable id: <doc-id>#<section-slug> */
  id: string;
  docId: string;
  docTitle: string;
  heading: string;
  text: string;
  tags: string[];
}

const STOPWORDS = new Set(
  "a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my no not of on or our so that the their them then there these this to was we were what when where which while who why will with would you your about after before more most any all also just than too very".split(
    " ",
  ),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map(stem);
}

function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function parseDocument(raw: string, fallbackId: string): Passage[] {
  let body = raw;
  const meta: Record<string, string> = {};
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  if (fm) {
    for (const line of fm[1]!.split("\n")) {
      const i = line.indexOf(":");
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    body = raw.slice(fm[0].length);
  }
  const docId = meta.id ?? fallbackId;
  const docTitle = meta.title ?? docId;
  const tags = (meta.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const passages: Passage[] = [];
  const parts = body.split(/^## /m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const heading = (nl === -1 ? part : part.slice(0, nl)).trim();
    const text = (nl === -1 ? "" : part.slice(nl + 1)).trim().replace(/\s+/g, " ");
    if (!text) continue;
    passages.push({ id: `${docId}#${slug(heading)}`, docId, docTitle, heading, text, tags });
  }
  return passages;
}

export class ReferenceIndex {
  readonly passages: Passage[];
  private readonly docTokens: string[][];
  private readonly df = new Map<string, number>();
  private readonly avgLen: number;

  constructor(passages: Passage[]) {
    this.passages = passages;
    this.docTokens = passages.map((p) => tokenize(`${p.docTitle} ${p.heading} ${p.heading} ${p.tags.join(" ")} ${p.text}`));
    for (const toks of this.docTokens) for (const t of new Set(toks)) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.avgLen = this.docTokens.reduce((a, t) => a + t.length, 0) / Math.max(1, this.docTokens.length);
  }

  static fromDirectory(dir: string): ReferenceIndex {
    const passages: Passage[] = [];
    for (const f of fs.readdirSync(dir).sort()) {
      if (!f.endsWith(".md") || f.toLowerCase() === "readme.md") continue;
      passages.push(...parseDocument(fs.readFileSync(path.join(dir, f), "utf8"), f.replace(/\.md$/, "")));
    }
    return new ReferenceIndex(passages);
  }

  search(query: string, limit = 3): { passage: Passage; score: number }[] {
    const q = [...new Set(tokenize(query))];
    if (q.length === 0) return [];
    const N = this.passages.length;
    const k1 = 1.2;
    const b = 0.75;
    const scored = this.passages.map((p, i) => {
      const toks = this.docTokens[i]!;
      let score = 0;
      for (const term of q) {
        const tf = toks.filter((t) => t === term).length;
        if (!tf) continue;
        const df = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + (b * toks.length) / this.avgLen));
      }
      return { passage: p, score };
    });
    return scored
      .filter((s) => s.score > 0)
      .sort((a, b2) => b2.score - a.score || a.passage.id.localeCompare(b2.passage.id))
      .slice(0, limit);
  }
}
