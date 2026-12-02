import fs from "node:fs";
import path from "node:path";
import { Marked } from "marked";
import { RoadmapSchema, type Roadmap } from "@james/shared";
import { sanitizeContent } from "./sanitize.js";

/**
 * Version-controlled content (content/ in the repository, /app/content in the image).
 * Read once at start-up; a change is a commit + redeploy (see docs/content-workflow.md).
 */

export interface Frontmatter {
  [key: string]: string | string[];
}

/** Minimal frontmatter parser: `key: "value"`, `key: value` and `key: ["a", "b"]` lines. */
export function parseFrontmatter(src: string): { data: Frontmatter; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src);
  if (!m) return { data: {}, body: src };
  const data: Frontmatter = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const raw = kv[2]!.trim();
    if (raw.startsWith("[")) {
      data[kv[1]!] = JSON.parse(raw) as string[];
    } else if (raw.startsWith('"')) {
      data[kv[1]!] = JSON.parse(raw) as string;
    } else {
      data[kv[1]!] = raw;
    }
  }
  return { data, body: m[2]! };
}

const marked = new Marked({ gfm: true, breaks: false });

export function markdownToHtml(md: string): string {
  return marked.parse(md, { async: false });
}

export interface StoryContent {
  title: string;
  author: string;
  description: string;
  lastEdited: string;
  html: string;
}

export interface LocalContent {
  story: StoryContent;
  roadmap: Roadmap;
}

export class ContentFileError extends Error {}

function str(d: Frontmatter, key: string, file: string): string {
  const v = d[key];
  if (typeof v !== "string" || !v.trim()) throw new ContentFileError(`${file}: frontmatter "${key}" is required`);
  return v.trim();
}

export function loadStory(dir: string): StoryContent {
  const file = path.join(dir, "our-story.md");
  const { data, body } = parseFrontmatter(fs.readFileSync(file, "utf8"));
  return {
    title: str(data, "title", file),
    author: str(data, "author", file),
    description: str(data, "description", file),
    lastEdited: str(data, "lastEdited", file),
    html: sanitizeContent(markdownToHtml(body), { imageOrigins: [] }),
  };
}

export function loadRoadmap(dir: string): Roadmap {
  const file = path.join(dir, "roadmap.json");
  const parsed = RoadmapSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ContentFileError(`${file}: ${msg}`);
  }
  return parsed.data;
}

export function loadLocalContent(dir: string): LocalContent {
  return { story: loadStory(dir), roadmap: loadRoadmap(dir) };
}

export interface StarterPost {
  file: string;
  title: string;
  slug: string;
  excerpt: string;
  categories: string[];
  metaDescription: string;
  html: string;
}

export function loadStarterPosts(dir: string): StarterPost[] {
  const postsDir = path.join(dir, "starter-posts");
  return fs
    .readdirSync(postsDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const file = path.join(postsDir, f);
      const { data, body } = parseFrontmatter(fs.readFileSync(file, "utf8"));
      const categories = data.categories;
      if (!Array.isArray(categories) || categories.length === 0) throw new ContentFileError(`${file}: categories must be a non-empty list`);
      return {
        file: f,
        title: str(data, "title", file),
        slug: str(data, "slug", file),
        excerpt: str(data, "excerpt", file),
        categories,
        metaDescription: str(data, "metaDescription", file),
        html: markdownToHtml(body),
      };
    });
}
