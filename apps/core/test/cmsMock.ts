import http from "node:http";
import type { AddressInfo } from "node:net";
import { CROSS_SITE_FIXTURE } from "../src/content/ghostAdmin.js";

/**
 * Mock Ghost Content API with a small NQL subset (enough for James's queries).
 * `leaky` ignores filters and status entirely — like a misconfigured CMS — so tests can
 * prove that James's own checks still keep other sites' articles out.
 */

export interface MockPost {
  slug: string;
  title: string;
  html: string;
  status: string;
  visibility: string;
  published_at: string | null;
  updated_at: string;
  canonical_url: string | null;
  custom_excerpt: string | null;
  feature_image: string | null;
  feature_image_alt: string | null;
  tags: { slug: string; name: string; visibility: string }[];
  authors: { name: string }[];
}

export const slugify = (name: string): string =>
  name.startsWith("#") ? `hash-${slugify(name.slice(1))}` : name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function fixturePosts(now: number): MockPost[] {
  return CROSS_SITE_FIXTURE.map((p) => ({
    slug: p.slug,
    title: p.title,
    html: `<p>${p.title}</p><h1>Inner heading</h1><script>alert(1)</script><p><a href="javascript:alert(1)">x</a><a href="https://example.org/ok" rel="opener">ok</a><img src="https://evil.example/x.png" onerror="alert(1)"><img src="https://cms.test/content/images/ok.png" alt="A boat"></p>`,
    // The real Content API never returns drafts; "scheduled" is shown as published here to test date checks.
    status: p.status === "draft" ? "draft" : "published",
    visibility: p.visibility ?? "public",
    published_at: p.publishedInDays !== undefined ? new Date(now + p.publishedInDays * 86_400_000).toISOString() : null,
    updated_at: new Date(now - 3600_000).toISOString(),
    canonical_url: p.canonical_url ?? null,
    custom_excerpt: `Excerpt of ${p.title}`,
    feature_image: p.slug === "xsite-james-published" ? "https://cms.test/content/images/cover.jpg" : null,
    feature_image_alt: p.slug === "xsite-james-published" ? "Boat at anchor" : null,
    tags: p.tags.map((name) => ({ slug: slugify(name), name, visibility: name.startsWith("#") ? "internal" : "public" })),
    authors: [{ name: "Stefan van der Mark" }],
  }));
}

function matchTerm(p: MockPost, term: string): boolean {
  const m = /^([a-z_]+):(.*)$/.exec(term);
  if (!m) throw new Error(`unsupported term ${term}`);
  const [, field, raw] = m as unknown as [string, string, string];
  const tags = p.tags.map((t) => t.slug);
  if (field === "tag") {
    if (raw.startsWith("[")) return raw.slice(1, -1).split(",").some((t) => tags.includes(t));
    if (raw.startsWith("-")) return !tags.includes(raw.slice(1));
    return tags.includes(raw);
  }
  if (field === "slug") return raw.startsWith("-") ? p.slug !== raw.slice(1) : p.slug === raw;
  if (field === "visibility") return p.visibility === raw;
  if (field === "published_at") {
    const d = /^<='(.+)'$/.exec(raw);
    if (!d) throw new Error(`unsupported date term ${raw}`);
    return p.published_at !== null && Date.parse(p.published_at) <= Date.parse(d[1]!);
  }
  throw new Error(`unsupported field ${field}`);
}

export class MockGhost {
  server: http.Server;
  url = "";
  posts: MockPost[];
  leaky = false;
  failWith: number | null = null;
  delayMs = 0;
  requests: URL[] = [];
  readonly key = "0123456789abcdef0123456789";

  constructor(now: number) {
    this.posts = fixturePosts(now);
    this.server = http.createServer((req, res) => void this.handle(req, res));
  }

  async start(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const u = new URL(req.url ?? "/", this.url);
    this.requests.push(u);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failWith) {
      res.writeHead(this.failWith, { "content-type": "application/json" }).end('{"errors":[{"message":"boom"}]}');
      return;
    }
    if (u.pathname !== "/ghost/api/content/posts/" || u.searchParams.get("key") !== this.key) {
      res.writeHead(u.pathname === "/ghost/api/content/posts/" ? 401 : 404).end("{}");
      return;
    }
    let posts = this.posts;
    if (!this.leaky) {
      posts = posts.filter((p) => p.status === "published");
      const filter = u.searchParams.get("filter");
      if (filter) {
        const terms = filter.split("+");
        posts = posts.filter((p) => terms.every((t) => matchTerm(p, t)));
      }
    }
    posts = [...posts].sort((a, b) => Date.parse(b.published_at ?? "0") - Date.parse(a.published_at ?? "0"));
    const limit = Number(u.searchParams.get("limit") ?? 15);
    const page = Number(u.searchParams.get("page") ?? 1);
    const pages = Math.max(1, Math.ceil(posts.length / limit));
    const slice = posts.slice((page - 1) * limit, page * limit);
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({ posts: slice, meta: { pagination: { page, limit, pages, total: posts.length } } }),
    );
  }
}
