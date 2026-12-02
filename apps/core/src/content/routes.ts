import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  ROADMAP_STATUS_LABELS,
  type ArticleSummary,
  type LatestArticlesResponse,
  type PublicRoadmap,
  type Roadmap,
} from "@james/shared";
import {
  ArticlePage,
  JournalIndexPage,
  JournalUnavailablePage,
  NotFoundPage,
  RoadmapPage,
  StoryPage,
} from "@james/site/pages";
import type { Config } from "../config.js";
import type { LocalContent } from "./files.js";
import { JournalService, JournalUnavailableError } from "./journal.js";
import { isSlug } from "./ghost.js";
import { escapeHtml, loadShell, renderPage, type PageMeta } from "./render.js";

const PAGE_SIZE = 9;

export interface ContentRoutesDeps {
  config: Config;
  local: LocalContent;
  journal: JournalService;
}

function origin(req: FastifyRequest, config: Config): string {
  return config.publicOrigin ?? `${req.protocol}://${req.host}`;
}

/** Resolve within `ms`, else fall back — the roadmap must not wait on a slow CMS. */
async function withDeadline<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export function registerContentRoutes(app: FastifyInstance, deps: ContentRoutesDeps): { publicRoadmap: () => Promise<PublicRoadmap> } {
  const { config, local, journal } = deps;
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Built shell (production) or the source template (development, served through Vite).
  const shell = loadShell(config.staticDir, path.resolve(here, "../../../site/content.html"));

  const html = (reply: FastifyReply, status: number, body: string) =>
    reply.code(status).header("Cache-Control", "no-cache").type("text/html; charset=utf-8").send(body);

  const notFound = (req: FastifyRequest, reply: FastifyReply) =>
    html(
      reply,
      404,
      renderPage(shell, { title: "Page not found · James by Rumbline", description: "This page doesn't exist.", canonical: `${origin(req, config)}${req.url}`, noindex: true }, NotFoundPage, {}),
    );

  const unavailable = (req: FastifyRequest, reply: FastifyReply) =>
    html(
      reply.header("Retry-After", "120"),
      503,
      renderPage(
        shell,
        { title: "Journal temporarily unavailable · James by Rumbline", description: "The journal could not be loaded.", canonical: `${origin(req, config)}/blog`, noindex: true },
        JournalUnavailablePage,
        {},
      ),
    );

  const journalUsable = () => journal.configured && config.cms.problems.length === 0;

  // ------------------------------------------------------------------ roadmap

  const publicRoadmap = async (): Promise<PublicRoadmap> => {
    const roadmap: Roadmap = local.roadmap;
    const slugs = [...new Set(roadmap.items.map((i) => i.relatedPostSlug).filter((s): s is string => !!s))];
    const titles = new Map<string, string>();
    if (journalUsable() && slugs.length) {
      // Link only to articles that are published for James right now.
      const results = await withDeadline(
        Promise.allSettled(slugs.map((s) => journal.article(s))),
        1500,
        [] as PromiseSettledResult<Awaited<ReturnType<JournalService["article"]>>>[],
      );
      results.forEach((r, i) => {
        if (r.status === "fulfilled" && r.value.value) titles.set(slugs[i]!, r.value.value.title);
      });
    }
    return {
      lastReviewed: roadmap.lastReviewed,
      intro: roadmap.intro,
      items: roadmap.items.map(({ relatedPostSlug, ...item }) => ({
        ...item,
        statusLabel: ROADMAP_STATUS_LABELS[item.status],
        relatedPost: relatedPostSlug && titles.has(relatedPostSlug) ? { slug: relatedPostSlug, title: titles.get(relatedPostSlug)! } : null,
      })),
    };
  };

  app.get("/roadmap", async (req, reply) => {
    const roadmap = await publicRoadmap();
    return html(
      reply,
      200,
      renderPage(
        shell,
        {
          title: "Roadmap · James by Rumbline",
          description: "What James can do today, what is in development and what comes next — navigation, anchor watch, energy, water and connectivity.",
          canonical: `${origin(req, config)}/roadmap`,
        },
        RoadmapPage,
        { roadmap, contactEmail: config.operator.contactEmail },
      ),
    );
  });

  app.get("/api/v1/content/roadmap", async () => publicRoadmap());

  // -------------------------------------------------------------------- story

  app.get("/our-story", async (req, reply) =>
    html(
      reply,
      200,
      renderPage(
        shell,
        {
          title: `${local.story.title} · James by Rumbline`,
          description: local.story.description,
          canonical: `${origin(req, config)}/our-story`,
          type: "article",
        },
        StoryPage,
        { story: local.story },
      ),
    ),
  );

  // ------------------------------------------------------------------ journal

  app.get("/api/v1/content/articles", async (req): Promise<LatestArticlesResponse> => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(6).default(3) }).safeParse(req.query);
    if (!journalUsable()) return { status: config.cms.problems.length ? "unavailable" : "not_configured", stale: false, articles: [] };
    try {
      const r = await journal.list(1, q.success ? q.data.limit : 3, null);
      return { status: "ok", stale: r.stale, articles: r.value.articles };
    } catch (err) {
      if (err instanceof JournalUnavailableError) return { status: "unavailable", stale: false, articles: [] };
      throw err;
    }
  });

  const feedUrl = (req: FastifyRequest) => `${origin(req, config)}/blog/rss.xml`;

  app.get("/blog", async (req, reply) => {
    const q = z
      .object({ page: z.coerce.number().int().min(1).max(1000).default(1), category: z.string().max(191).optional() })
      .safeParse(req.query);
    if (!q.success) return notFound(req, reply);
    const category = q.data.category ?? null;
    if (category !== null && !isSlug(category)) return notFound(req, reply);
    const base: PageMeta = {
      title: "Journal · James by Rumbline",
      description: "Notes from building James: anchoring, connectivity, energy on board and development updates.",
      canonical: `${origin(req, config)}/blog`,
      feedUrl: feedUrl(req),
    };
    if (!journalUsable()) {
      if (config.cms.problems.length) return unavailable(req, reply);
      return html(reply, 200, renderPage(shell, base, JournalIndexPage, { articles: [], page: 1, pages: 0, category: null }));
    }
    try {
      const { value } = await journal.list(q.data.page, PAGE_SIZE, category);
      if (value.articles.length === 0 && (q.data.page > 1 || category)) return notFound(req, reply);
      const cat = category ? (value.articles.flatMap((a) => a.categories).find((c) => c.slug === category) ?? null) : null;
      const qs = new URLSearchParams();
      if (category) qs.set("category", category);
      if (q.data.page > 1) qs.set("page", String(q.data.page));
      const meta: PageMeta = {
        ...base,
        title: cat ? `${cat.name} · Journal · James by Rumbline` : base.title,
        canonical: qs.size ? `${base.canonical}?${qs.toString()}` : base.canonical,
      };
      return html(reply, 200, renderPage(shell, meta, JournalIndexPage, { articles: value.articles, page: value.page, pages: value.pages, category: cat }));
    } catch (err) {
      if (err instanceof JournalUnavailableError) return unavailable(req, reply);
      throw err;
    }
  });

  app.get("/blog/rss.xml", async (req, reply) => {
    let articles: ArticleSummary[] = [];
    if (journalUsable()) {
      try {
        articles = (await journal.list(1, 20, null)).value.articles;
      } catch (err) {
        if (err instanceof JournalUnavailableError) return reply.code(503).header("Retry-After", "120").type("text/plain").send("Journal temporarily unavailable.");
        throw err;
      }
    }
    const o = origin(req, config);
    const items = articles
      .map(
        (a) => `    <item>
      <title>${escapeHtml(a.title)}</title>
      <link>${o}/blog/${a.slug}</link>
      <guid isPermaLink="true">${o}/blog/${a.slug}</guid>
      <pubDate>${new Date(a.publishedAt).toUTCString()}</pubDate>
      <description>${escapeHtml(a.excerpt)}</description>
    </item>`,
      )
      .join("\n");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>James journal</title>
    <link>${o}/blog</link>
    <description>Notes from building James, an onboard companion for your boat. A Rumbline product.</description>
    <language>en</language>
${items}
  </channel>
</rss>
`;
    return reply.header("Cache-Control", "no-cache").type("application/rss+xml; charset=utf-8").send(xml);
  });

  app.get("/blog/:slug", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!isSlug(slug)) return notFound(req, reply);
    // Not configured → no articles exist (404). Misconfigured → we can't know (503).
    if (!journalUsable()) return config.cms.problems.length ? unavailable(req, reply) : notFound(req, reply);
    try {
      const { value: article } = await journal.article(slug);
      if (!article) return notFound(req, reply);
      let related: ArticleSummary[] = [];
      try {
        related = (await journal.related(slug, article.categories.map((c) => c.slug))).value;
      } catch {
        related = [];
      }
      const o = origin(req, config);
      return html(
        reply,
        200,
        renderPage(
          shell,
          {
            title: `${article.seo.title ?? article.title} · James by Rumbline`,
            description: article.seo.description ?? article.excerpt,
            // Deliberately cross-published articles point search engines at the original.
            canonical: article.canonicalUrl ?? `${o}/blog/${article.slug}`,
            type: "article",
            image: article.seo.ogImage ?? article.coverImage?.url ?? null,
            imageAlt: article.seo.ogImage ? null : (article.coverImage?.alt ?? null),
            publishedTime: article.publishedAt,
            modifiedTime: article.updatedAt,
            feedUrl: feedUrl(req),
          },
          ArticlePage,
          { article, related },
        ),
      );
    } catch (err) {
      if (err instanceof JournalUnavailableError) return unavailable(req, reply);
      throw err;
    }
  });

  // Trailing-slash variants → canonical paths.
  for (const p of ["/our-story/", "/roadmap/", "/blog/"]) {
    app.get(p, async (req, reply) => reply.redirect(p.slice(0, -1) + (req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""), 301));
  }
  app.get("/blog/:slug/", async (req, reply) => reply.redirect(`/blog/${(req.params as { slug: string }).slug}`, 301));

  // ------------------------------------------------------------ sitemap/robots

  app.get("/sitemap.xml", async (req, reply) => {
    const o = origin(req, config);
    const urls: { loc: string; lastmod?: string | null }[] = [
      { loc: `${o}/` },
      { loc: `${o}/demo/` },
      { loc: `${o}/our-story`, lastmod: local.story.lastEdited },
      { loc: `${o}/roadmap`, lastmod: local.roadmap.lastReviewed },
      { loc: `${o}/blog` },
      { loc: `${o}/privacy/` },
    ];
    if (journalUsable()) {
      try {
        for (const e of (await journal.sitemap()).value) {
          // Articles that are canonical elsewhere belong in the other site's sitemap.
          if (!e.canonicalUrl) urls.push({ loc: `${o}/blog/${e.slug}`, lastmod: e.updatedAt?.slice(0, 10) ?? null });
        }
      } catch (err) {
        if (!(err instanceof JournalUnavailableError)) throw err;
      }
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`;
    return reply.header("Cache-Control", "no-cache").type("application/xml; charset=utf-8").send(xml);
  });

  app.get("/robots.txt", async (req, reply) =>
    reply.type("text/plain; charset=utf-8").send(`User-agent: *\nDisallow: /api/\nAllow: /\n\nSitemap: ${origin(req, config)}/sitemap.xml\n`),
  );

  // The raw shell is an implementation detail.
  app.get("/content.html", async (req, reply) => notFound(req, reply));

  return { publicRoadmap };
}
