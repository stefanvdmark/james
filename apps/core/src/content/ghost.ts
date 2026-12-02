import type { Article, ArticleCategory, ArticleSummary } from "@james/shared";
import { sanitizeContent, toPlainText } from "./sanitize.js";

/**
 * Read-only adapter for the Ghost Content API.
 *
 * Isolation rules (see docs/cms-decision.md):
 * - every query carries the James site tag, `visibility:public` and a `published_at <= now`
 *   filter, so the CMS never returns other sites' articles to James;
 * - every returned post is checked again here (site tag, visibility, publication date,
 *   status when present) — a mis-configured or ignored filter cannot leak an article;
 * - slugs and category slugs are validated before they are put into a filter (no NQL injection);
 * - the Content API key is read-only and only reaches published content. It is never sent
 *   to the browser; there is no draft/preview path in James.
 */

export class CmsUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: "timeout" | "network" | "http" | "invalid_response",
  ) {
    super(message);
  }
}

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isSlug = (s: string) => s.length <= 191 && SLUG_PATTERN.test(s);

export interface ArticleListResult {
  articles: ArticleSummary[];
  page: number;
  pages: number;
  total: number;
}

export interface SitemapEntry {
  slug: string;
  updatedAt: string | null;
  /** Set when the article is deliberately canonical elsewhere (cross-published). */
  canonicalUrl: string | null;
}

export interface JournalSource {
  list(q: { page: number; limit: number; category: string | null }): Promise<ArticleListResult>;
  bySlug(slug: string): Promise<Article | null>;
  related(slug: string, categorySlugs: string[], limit: number): Promise<ArticleSummary[]>;
  sitemap(): Promise<SitemapEntry[]>;
}

export interface GhostOptions {
  url: string;
  contentKey: string;
  /** Slug of the internal site tag, e.g. "hash-site-james" for the Ghost tag "#site-james". */
  siteTag: string;
  timeoutMs: number;
  imageOrigins: string[];
  clock?: () => number;
  fetchFn?: typeof fetch;
}

interface GhostTag {
  slug?: string;
  name?: string;
  visibility?: string;
}

interface GhostPost {
  slug?: string;
  title?: string;
  html?: string | null;
  status?: string;
  visibility?: string;
  custom_excerpt?: string | null;
  excerpt?: string | null;
  feature_image?: string | null;
  feature_image_alt?: string | null;
  published_at?: string | null;
  updated_at?: string | null;
  canonical_url?: string | null;
  reading_time?: number | null;
  meta_title?: string | null;
  meta_description?: string | null;
  og_image?: string | null;
  tags?: GhostTag[];
  authors?: { name?: string }[];
  primary_author?: { name?: string } | null;
}

interface GhostBrowse {
  posts?: GhostPost[];
  meta?: { pagination?: { page?: number; pages?: number; total?: number } };
}

/** NQL date literal. */
function nqlDate(ms: number): string {
  return `'${new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")}'`;
}

function httpUrl(v: string | null | undefined): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export class GhostContentSource implements JournalSource {
  private readonly clock: () => number;
  private readonly fetchFn: typeof fetch;
  private readonly base: string;

  constructor(private readonly opts: GhostOptions) {
    this.clock = opts.clock ?? Date.now;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.base = opts.url.replace(/\/+$/, "");
    if (!isSlug(opts.siteTag)) throw new Error("The CMS site tag must be a slug, e.g. hash-site-james");
  }

  /** The mandatory part of every James filter. */
  private baseFilter(): string {
    return `tag:${this.opts.siteTag}+visibility:public+published_at:<=${nqlDate(this.clock())}`;
  }

  private async browse(params: Record<string, string>): Promise<GhostBrowse> {
    const qs = new URLSearchParams({ ...params, key: this.opts.contentKey });
    const url = `${this.base}/ghost/api/content/posts/?${qs.toString()}`;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        headers: { "Accept-Version": "v6.0", Accept: "application/json" },
        signal: AbortSignal.timeout(this.opts.timeoutMs),
        redirect: "error",
      });
    } catch (err) {
      const name = (err as Error).name;
      if (name === "TimeoutError" || name === "AbortError") throw new CmsUnavailableError("CMS request timed out", "timeout");
      throw new CmsUnavailableError("CMS unreachable", "network");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new CmsUnavailableError(`CMS responded with HTTP ${res.status}`, "http");
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new CmsUnavailableError("CMS returned invalid JSON", "invalid_response");
    }
    if (!body || typeof body !== "object" || !Array.isArray((body as GhostBrowse).posts)) {
      throw new CmsUnavailableError("CMS returned an unexpected response", "invalid_response");
    }
    return body as GhostBrowse;
  }

  /** Second line of defence: only published, public, James-tagged, already-published posts pass. */
  private eligible(p: GhostPost): boolean {
    if (!p.slug || !isSlug(p.slug) || !p.title) return false;
    if (p.status !== undefined && p.status !== "published") return false;
    if (p.visibility !== undefined && p.visibility !== "public") return false;
    if (!(p.tags ?? []).some((t) => t.slug === this.opts.siteTag)) return false;
    const published = Date.parse(p.published_at ?? "");
    return Number.isFinite(published) && published <= this.clock();
  }

  private categories(p: GhostPost): ArticleCategory[] {
    return (p.tags ?? [])
      .filter((t) => t.visibility !== "internal" && t.slug && t.name && !t.name.startsWith("#") && isSlug(t.slug))
      .map((t) => ({ slug: t.slug!, name: t.name! }));
  }

  private image(url: string | null | undefined): string | null {
    const u = httpUrl(url);
    if (!u) return null;
    return this.opts.imageOrigins.includes(new URL(u).origin) ? u : null;
  }

  private summary(p: GhostPost): ArticleSummary {
    const cover = this.image(p.feature_image);
    return {
      slug: p.slug!,
      title: p.title!.slice(0, 300),
      excerpt: toPlainText(p.custom_excerpt || p.excerpt || "", 300),
      publishedAt: new Date(Date.parse(p.published_at!)).toISOString(),
      author: p.primary_author?.name ?? p.authors?.[0]?.name ?? null,
      categories: this.categories(p),
      coverImage: cover ? { url: cover, alt: (p.feature_image_alt ?? "").slice(0, 300) } : null,
      readingTimeMin: typeof p.reading_time === "number" && p.reading_time > 0 ? Math.round(p.reading_time) : null,
    };
  }

  private article(p: GhostPost): Article {
    const updated = Date.parse(p.updated_at ?? "");
    return {
      ...this.summary(p),
      html: sanitizeContent(p.html ?? "", { imageOrigins: this.opts.imageOrigins }),
      updatedAt: Number.isFinite(updated) ? new Date(updated).toISOString() : null,
      canonicalUrl: httpUrl(p.canonical_url),
      seo: {
        title: p.meta_title?.slice(0, 300) || null,
        description: p.meta_description?.slice(0, 500) || null,
        ogImage: this.image(p.og_image),
      },
    };
  }

  async list(q: { page: number; limit: number; category: string | null }): Promise<ArticleListResult> {
    if (q.category !== null && !isSlug(q.category)) return { articles: [], page: 1, pages: 0, total: 0 };
    const filter = this.baseFilter() + (q.category ? `+tag:${q.category}` : "");
    const res = await this.browse({
      filter,
      include: "tags,authors",
      fields: "slug,title,custom_excerpt,excerpt,feature_image,feature_image_alt,published_at,visibility,status,reading_time",
      limit: String(q.limit),
      page: String(q.page),
      order: "published_at desc",
    });
    const p = res.meta?.pagination ?? {};
    return {
      articles: res.posts!.filter((x) => this.eligible(x)).map((x) => this.summary(x)),
      page: p.page ?? q.page,
      pages: p.pages ?? 1,
      total: p.total ?? res.posts!.length,
    };
  }

  async bySlug(slug: string): Promise<Article | null> {
    if (!isSlug(slug)) return null;
    // Browse with a filter (not /posts/slug/:slug) so the site filter is enforced by the CMS too.
    const res = await this.browse({ filter: `${this.baseFilter()}+slug:${slug}`, include: "tags,authors", formats: "html", limit: "1" });
    const post = res.posts!.find((x) => x.slug === slug && this.eligible(x));
    return post ? this.article(post) : null;
  }

  async related(slug: string, categorySlugs: string[], limit: number): Promise<ArticleSummary[]> {
    const cats = categorySlugs.filter(isSlug).slice(0, 5);
    if (!isSlug(slug) || cats.length === 0) return [];
    const res = await this.browse({
      filter: `${this.baseFilter()}+tag:[${cats.join(",")}]+slug:-${slug}`,
      include: "tags,authors",
      fields: "slug,title,custom_excerpt,excerpt,feature_image,feature_image_alt,published_at,visibility,status,reading_time",
      limit: String(limit),
      order: "published_at desc",
    });
    return res.posts!.filter((x) => x.slug !== slug && this.eligible(x)).map((x) => this.summary(x));
  }

  async sitemap(): Promise<SitemapEntry[]> {
    const out: SitemapEntry[] = [];
    for (let page = 1; page <= 20; page++) {
      const res = await this.browse({
        filter: this.baseFilter(),
        include: "tags",
        fields: "slug,title,published_at,updated_at,canonical_url,visibility,status",
        limit: "100",
        page: String(page),
        order: "published_at desc",
      });
      for (const p of res.posts!) {
        if (!this.eligible(p)) continue;
        const updated = Date.parse(p.updated_at ?? "");
        out.push({ slug: p.slug!, updatedAt: Number.isFinite(updated) ? new Date(updated).toISOString() : null, canonicalUrl: httpUrl(p.canonical_url) });
      }
      if ((res.meta?.pagination?.pages ?? 1) <= page) break;
    }
    return out;
  }
}
