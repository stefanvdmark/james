import type { Article, ArticleSummary, JournalStatus } from "@james/shared";
import { CmsUnavailableError, type ArticleListResult, type JournalSource, type SitemapEntry } from "./ghost.js";

/**
 * Public-content cache in front of the CMS.
 *
 * - Every entry holds a *published, public* result only (James has no preview/draft path).
 * - Fresh for `ttlMs`: after that the next request refetches, so unpublishing, edits and
 *   newly published articles are reflected within the TTL. "Not found" is cached the same
 *   way, so an unpublished article returns 404 within one TTL.
 * - When the CMS is unreachable, the last successful result is served for up to
 *   `staleMaxMs` and marked stale. A CMS "not found" is authoritative and is never
 *   replaced by an older cached article.
 * - Concurrent misses for one key share one CMS request; the cache is size-bounded.
 */

export interface Cached<T> {
  value: T;
  stale: boolean;
}

export class JournalUnavailableError extends Error {}

interface Entry {
  value: unknown;
  fetchedAt: number;
}

export interface JournalOptions {
  ttlMs: number;
  staleMaxMs: number;
  maxEntries?: number;
  clock?: () => number;
  onError?: (err: CmsUnavailableError) => void;
}

export class JournalService {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly clock: () => number;
  private lastError: { at: number; reason: string } | null = null;
  private lastSuccessAt: number | null = null;

  constructor(
    private readonly source: JournalSource | null,
    private readonly opts: JournalOptions,
  ) {
    this.clock = opts.clock ?? Date.now;
  }

  get configured(): boolean {
    return this.source !== null;
  }

  status(): { status: JournalStatus; lastSuccessAt: string | null; lastError: { at: string; reason: string } | null; cachedEntries: number } {
    const recentFailure = this.lastError && (this.lastSuccessAt === null || this.lastError.at > this.lastSuccessAt);
    return {
      status: !this.source ? "not_configured" : recentFailure ? "unavailable" : "ok",
      lastSuccessAt: this.lastSuccessAt ? new Date(this.lastSuccessAt).toISOString() : null,
      lastError: this.lastError ? { at: new Date(this.lastError.at).toISOString(), reason: this.lastError.reason } : null,
      cachedEntries: this.entries.size,
    };
  }

  /** Drop everything (tests, operator). */
  clear(): void {
    this.entries.clear();
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<Cached<T>> {
    const now = this.clock();
    const entry = this.entries.get(key);
    if (entry && now - entry.fetchedAt < this.opts.ttlMs) return { value: entry.value as T, stale: false };

    let p = this.inflight.get(key) as Promise<T> | undefined;
    if (!p) {
      p = load();
      this.inflight.set(key, p);
      p.finally(() => this.inflight.delete(key)).catch(() => undefined);
    }
    try {
      const value = await p;
      this.lastSuccessAt = this.clock();
      this.entries.delete(key);
      this.entries.set(key, { value, fetchedAt: this.clock() });
      this.evict();
      return { value, stale: false };
    } catch (err) {
      if (!(err instanceof CmsUnavailableError)) throw err;
      this.lastError = { at: this.clock(), reason: err.reason };
      this.opts.onError?.(err);
      if (entry && this.clock() - entry.fetchedAt < this.opts.staleMaxMs) return { value: entry.value as T, stale: true };
      throw new JournalUnavailableError(err.message);
    }
  }

  private evict(): void {
    const max = this.opts.maxEntries ?? 500;
    while (this.entries.size > max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  private requireSource(): JournalSource {
    if (!this.source) throw new JournalUnavailableError("The journal is not configured.");
    return this.source;
  }

  list(page: number, limit: number, category: string | null): Promise<Cached<ArticleListResult>> {
    const src = this.requireSource();
    return this.cached(`list:${page}:${limit}:${category ?? ""}`, () => src.list({ page, limit, category }));
  }

  article(slug: string): Promise<Cached<Article | null>> {
    const src = this.requireSource();
    return this.cached(`post:${slug}`, () => src.bySlug(slug));
  }

  related(slug: string, categories: string[], limit = 3): Promise<Cached<ArticleSummary[]>> {
    const src = this.requireSource();
    return this.cached(`related:${slug}:${categories.join(",")}`, () => src.related(slug, categories, limit));
  }

  sitemap(): Promise<Cached<SitemapEntry[]>> {
    const src = this.requireSource();
    return this.cached("sitemap", () => src.sitemap());
  }
}
