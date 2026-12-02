import { z } from "zod";

// ---------------------------------------------------------------------------
// Public roadmap (content/roadmap.json)
// ---------------------------------------------------------------------------

export const ROADMAP_STATUSES = ["available_in_demo", "in_development", "next", "exploring"] as const;
export type RoadmapStatus = (typeof ROADMAP_STATUSES)[number];

export const ROADMAP_STATUS_LABELS: Record<RoadmapStatus, string> = {
  available_in_demo: "Available in the demo",
  in_development: "In development",
  next: "Next",
  exploring: "Exploring",
};

const slug = z
  .string()
  .max(191)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be a lower-case slug");

export const RoadmapItemSchema = z.object({
  id: slug.max(64),
  title: z.string().min(3).max(120),
  benefit: z.string().min(10).max(300),
  status: z.enum(ROADMAP_STATUSES),
  scope: z.string().min(10).max(500),
  relatedPostSlug: slug.nullable().default(null),
});

export const RoadmapSchema = z
  .object({
    $comment: z.string().optional(),
    lastReviewed: z.iso.date(),
    intro: z.string().min(10).max(600),
    items: z.array(RoadmapItemSchema).min(1).max(40),
  })
  .superRefine((r, ctx) => {
    const seen = new Set<string>();
    r.items.forEach((item, i) => {
      if (seen.has(item.id)) ctx.addIssue({ code: "custom", path: ["items", i, "id"], message: `duplicate id "${item.id}"` });
      seen.add(item.id);
    });
  });

export type RoadmapItem = z.infer<typeof RoadmapItemSchema>;
export type Roadmap = z.infer<typeof RoadmapSchema>;

/** Public roadmap as served by the API: related links resolved to published articles only. */
export interface PublicRoadmap {
  lastReviewed: string;
  intro: string;
  items: (Omit<RoadmapItem, "relatedPostSlug"> & { statusLabel: string; relatedPost: { slug: string; title: string } | null })[];
}

// ---------------------------------------------------------------------------
// Journal (blog) — shapes served to the browser. Only published James articles.
// ---------------------------------------------------------------------------

export interface ArticleCategory {
  slug: string;
  name: string;
}

export interface ArticleSummary {
  slug: string;
  title: string;
  excerpt: string;
  publishedAt: string;
  author: string | null;
  categories: ArticleCategory[];
  coverImage: { url: string; alt: string } | null;
  readingTimeMin: number | null;
}

export interface Article extends ArticleSummary {
  /** Sanitised HTML. */
  html: string;
  updatedAt: string | null;
  canonicalUrl: string | null;
  seo: { title: string | null; description: string | null; ogImage: string | null };
}

export type JournalStatus = "ok" | "not_configured" | "unavailable";

export interface LatestArticlesResponse {
  status: JournalStatus;
  /** True when served from the last successful CMS response because the CMS is currently unreachable. */
  stale: boolean;
  articles: ArticleSummary[];
}
