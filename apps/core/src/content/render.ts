import fs from "node:fs";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Server-side rendering for the public content pages (story, roadmap, journal).
 *
 * The HTML shell is `apps/site/content.html`, built by Vite so it links the hashed site
 * CSS. Core fills two markers: `<!--james-head-->` (title + metadata) and
 * `<!--james-body-->` (page markup). Without a build (unit tests) a minimal shell is used.
 */

const HEAD = "<!--james-head-->";
const BODY = "<!--james-body-->";

const FALLBACK_SHELL = `<!doctype html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />${HEAD}<link rel="icon" href="/favicon.svg" type="image/svg+xml" /></head><body>${BODY}</body></html>`;

export function loadShell(staticDir: string | null, sourceFallback: string | null): string {
  const candidates = [staticDir ? path.join(staticDir, "site", "content.html") : null, sourceFallback].filter((x): x is string => !!x);
  for (const file of candidates) {
    try {
      const html = fs.readFileSync(file, "utf8");
      if (html.includes(HEAD) && html.includes(BODY)) return html;
    } catch {
      /* try next */
    }
  }
  return FALLBACK_SHELL;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export interface PageMeta {
  title: string;
  description: string;
  canonical: string;
  type?: "website" | "article";
  image?: string | null;
  imageAlt?: string | null;
  publishedTime?: string | null;
  modifiedTime?: string | null;
  noindex?: boolean;
  feedUrl?: string | null;
}

export const SITE_NAME = "James by Rumbline";

export function buildHead(m: PageMeta): string {
  const tags: string[] = [];
  const meta = (attr: "name" | "property", key: string, value: string | null | undefined) => {
    if (value) tags.push(`<meta ${attr}="${key}" content="${escapeHtml(value)}" />`);
  };
  tags.push(`<title>${escapeHtml(m.title)}</title>`);
  meta("name", "description", m.description);
  if (m.noindex) meta("name", "robots", "noindex");
  else tags.push(`<link rel="canonical" href="${escapeHtml(m.canonical)}" />`);
  meta("property", "og:site_name", SITE_NAME);
  meta("property", "og:title", m.title);
  meta("property", "og:description", m.description);
  meta("property", "og:type", m.type ?? "website");
  if (!m.noindex) meta("property", "og:url", m.canonical);
  meta("property", "og:image", m.image ?? null);
  meta("property", "og:image:alt", m.image ? (m.imageAlt ?? null) : null);
  meta("name", "twitter:card", m.image ? "summary_large_image" : "summary");
  meta("property", "article:published_time", m.publishedTime ?? null);
  meta("property", "article:modified_time", m.modifiedTime ?? null);
  if (m.feedUrl) tags.push(`<link rel="alternate" type="application/rss+xml" title="James journal" href="${escapeHtml(m.feedUrl)}" />`);
  return tags.join("\n    ");
}

export function renderPage<P extends object>(shell: string, meta: PageMeta, component: ComponentType<P>, props: P): string {
  const body = renderToStaticMarkup(createElement(component, props));
  // Function replacers: page content must never be interpreted as a replacement pattern ($&, $1 …).
  return shell.replace(HEAD, () => buildHead(meta)).replace(BODY, () => body);
}
