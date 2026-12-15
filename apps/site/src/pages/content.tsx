/**
 * Pages rendered on the server by James Core (crawlable HTML, per-route metadata) and
 * pieces reused by the client-rendered homepage. Pure components: no browser APIs,
 * no data fetching. `html` props contain content already sanitised on the server.
 */
import type { ReactNode } from "react";
import { ROADMAP_STATUSES, ROADMAP_STATUS_LABELS, type ArticleSummary, type Article, type PublicRoadmap, type RoadmapStatus } from "@james/shared";
import { Badge, badgeVariants } from "@james/ui/badge";
import { cn } from "@james/ui/utils";
import { Footer, SiteCard, SiteHeader, cardClass, cta, formatDate, type NavKey } from "../chrome";

export function PageShell({ current, children }: { current: NavKey; children: ReactNode }) {
  return (
    <>
      <SiteHeader current={current} />
      <main id="main">{children}</main>
      <Footer />
    </>
  );
}

// ---------------------------------------------------------------------------
// Journal pieces
// ---------------------------------------------------------------------------

function ArticleMeta({ a }: { a: ArticleSummary }) {
  return (
    <p className="s-meta">
      <time dateTime={a.publishedAt}>{formatDate(a.publishedAt)}</time>
      {a.author ? <> · {a.author}</> : null}
      {a.readingTimeMin ? <> · {a.readingTimeMin} min read</> : null}
    </p>
  );
}

export function ArticleCard({ a, level = 3 }: { a: ArticleSummary; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <article className={cardClass("s-article-card overflow-hidden")}>
      {a.coverImage ? <img className="s-article-card-img" src={a.coverImage.url} alt={a.coverImage.alt} loading="lazy" decoding="async" /> : null}
      {a.categories.length > 0 ? (
        <p className="s-cats">
          {a.categories.map((c) => (
            <Badge key={c.slug} variant="teal" className="text-[0.78rem]">
              {c.name}
            </Badge>
          ))}
        </p>
      ) : null}
      <H>
        <a href={`/blog/${a.slug}`}>{a.title}</a>
      </H>
      <ArticleMeta a={a} />
      {a.excerpt ? <p>{a.excerpt}</p> : null}
    </article>
  );
}

export function ArticleGrid({ articles, level = 3 }: { articles: ArticleSummary[]; level?: 2 | 3 }) {
  return (
    <div className="s-cards s-article-grid">
      {articles.map((a) => (
        <ArticleCard key={a.slug} a={a} level={level} />
      ))}
    </div>
  );
}

const UPCOMING_TOPICS = [
  "Why a boat dashboard needs to work without the internet",
  "What anchor watch taught me about reliability",
  "From watching batteries to managing energy on board",
];

export function JournalEmpty() {
  return (
    <SiteCard className="s-empty">
      <h2>The first articles are being written</h2>
      <p>The journal will follow the development of James — what we build, what we test on board and what we learn. Topics we're working on:</p>
      <ul className="s-list">
        {UPCOMING_TOPICS.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <p>
        Meanwhile, you can <a href="/demo/">explore the demo</a> or <a href="/our-story">read why James exists</a>.
      </p>
    </SiteCard>
  );
}

export interface JournalIndexProps {
  articles: ArticleSummary[];
  page: number;
  pages: number;
  category: { slug: string; name: string } | null;
}

export function JournalIndexPage({ articles, page, pages, category }: JournalIndexProps) {
  const pageHref = (p: number) => {
    const qs = new URLSearchParams();
    if (category) qs.set("category", category.slug);
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return s ? `/blog?${s}` : "/blog";
  };
  return (
    <PageShell current="journal">
      <section className="s-page-head">
        <div className="s-wrap s-narrow">
          <p className="s-kicker">Journal</p>
          <h1>{category ? category.name : "Notes from building James"}</h1>
          <p className="s-lead-dark">
            {category ? (
              <>
                Articles about {category.name.toLowerCase()}. <a href="/blog">Show all articles</a>
              </>
            ) : (
              "Anchoring, connectivity, energy on board and updates on how James is developing."
            )}
          </p>
        </div>
      </section>
      <section className="s-section s-section-tight">
        <div className="s-wrap">
          {articles.length === 0 ? (
            category ? (
              <SiteCard className="s-empty">
                <h2>No articles in this category yet</h2>
                <p>
                  <a href="/blog">Show all articles</a>
                </p>
              </SiteCard>
            ) : (
              <JournalEmpty />
            )
          ) : (
            <ArticleGrid articles={articles} level={2} />
          )}
          {pages > 1 ? (
            <nav className="s-pager" aria-label="Pagination">
              {page > 1 ? <a href={pageHref(page - 1)} rel="prev">← Newer articles</a> : <span />}
              <span>
                Page {page} of {pages}
              </span>
              {page < pages ? <a href={pageHref(page + 1)} rel="next">Older articles →</a> : <span />}
            </nav>
          ) : null}
        </div>
      </section>
      <ClosingCta />
    </PageShell>
  );
}

export function ArticlePage({ article, related }: { article: Article; related: ArticleSummary[] }) {
  return (
    <PageShell current="journal">
      <article>
        <header className="s-page-head">
          <div className="s-wrap s-narrow">
            <p className="s-kicker">
              <a href="/blog">Journal</a>
            </p>
            <h1>{article.title}</h1>
            <ArticleMeta a={article} />
            {article.categories.length > 0 ? (
              <p className="s-cats">
                {article.categories.map((c) => (
                  <a
                    key={c.slug}
                    className={cn(badgeVariants(), "bg-teal-glow/15 text-[0.78rem] text-[#c9f1ec] hover:underline [a&]:hover:bg-teal-glow/25")}
                    href={`/blog?category=${encodeURIComponent(c.slug)}`}
                  >
                    {c.name}
                  </a>
                ))}
              </p>
            ) : null}
          </div>
        </header>
        <div className="s-section s-section-tight">
          <div className="s-wrap s-narrow">
            {article.coverImage ? (
              <figure className="s-cover">
                <img src={article.coverImage.url} alt={article.coverImage.alt} decoding="async" />
              </figure>
            ) : null}
            <div className="s-prose s-article-body" dangerouslySetInnerHTML={{ __html: article.html }} />
            {article.canonicalUrl ? (
              <p className="s-fine">
                This article was first published at <a href={article.canonicalUrl}>{new URL(article.canonicalUrl).host}</a>.
              </p>
            ) : null}
          </div>
        </div>
      </article>
      {related.length > 0 ? (
        <section className="s-section s-section-alt" aria-labelledby="related-title">
          <div className="s-wrap">
            <h2 id="related-title">Related articles</h2>
            <ArticleGrid articles={related} />
          </div>
        </section>
      ) : null}
      <ClosingCta />
    </PageShell>
  );
}

// ---------------------------------------------------------------------------
// Roadmap
// ---------------------------------------------------------------------------

export const ROADMAP_STATUS_HELP: Record<RoadmapStatus, string> = {
  available_in_demo: "You can try this today in the public demo, with simulated data.",
  in_development: "Code for this exists in James and is being tested. Not yet proven on real boats.",
  next: "What we intend to work on next.",
  exploring: "Ideas we are investigating. No commitment yet.",
};

type RoadmapItemView = PublicRoadmap["items"][number];

/** Same vocabulary and colours everywhere a roadmap status appears. */
const STATUS_TONE: Record<RoadmapStatus, string> = {
  available_in_demo: "bg-ok-bg text-[#1f5f39]",
  in_development: "bg-[#eaf0f8] text-[#284b72]",
  next: "bg-[#fbf1d9] text-[#6b4a07]",
  exploring: "bg-neutral-bg text-muted-foreground",
};

export function StatusTag({ status, label, large = false }: { status: RoadmapStatus; label?: string; large?: boolean }) {
  return (
    <Badge className={cn("px-3 py-[3px] text-[0.82rem] font-bold", large && "px-3.5 py-1 text-base", STATUS_TONE[status])}>{label ?? ROADMAP_STATUS_LABELS[status]}</Badge>
  );
}

function RoadmapCard({ item, headingLevel }: { item: RoadmapItemView; headingLevel: 3 | 4 }) {
  const H = headingLevel === 3 ? "h3" : "h4";
  return (
    <li className={cardClass("s-roadmap-item")} id={`item-${item.id}`}>
      <H>{item.title}</H>
      <p className="s-roadmap-benefit">{item.benefit}</p>
      <p className="s-roadmap-scope">
        <strong>Scope and dependencies: </strong>
        {item.scope}
      </p>
      {item.relatedPost ? (
        <p className="s-roadmap-link">
          Read more: <a href={`/blog/${item.relatedPost.slug}`}>{item.relatedPost.title}</a>
        </p>
      ) : null}
    </li>
  );
}

export function RoadmapGroups({ roadmap }: { roadmap: PublicRoadmap }) {
  return (
    <>
      {ROADMAP_STATUSES.map((status) => {
        const items = roadmap.items.filter((i) => i.status === status);
        if (items.length === 0) return null;
        return (
          <section key={status} className="s-roadmap-group" aria-labelledby={`status-${status}`}>
            <h2 id={`status-${status}`}>
              <StatusTag status={status} large />
            </h2>
            <p className="s-fine">{ROADMAP_STATUS_HELP[status]}</p>
            <ul className="s-roadmap-list">
              {items.map((item) => (
                <RoadmapCard key={item.id} item={item} headingLevel={3} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

/** Compact preview for the homepage: one line per item, linked to the full roadmap. */
export function RoadmapPreview({ roadmap, limit = 6 }: { roadmap: PublicRoadmap; limit?: number }) {
  return (
    <ul className="s-roadmap-preview">
      {roadmap.items.slice(0, limit).map((item) => (
        <li key={item.id}>
          <StatusTag status={item.status} label={item.statusLabel} />
          <a href={`/roadmap#item-${item.id}`}>{item.title}</a>
        </li>
      ))}
    </ul>
  );
}

export function RoadmapPage({ roadmap, contactEmail }: { roadmap: PublicRoadmap; contactEmail: string | null }) {
  return (
    <PageShell current="roadmap">
      <section className="s-page-head">
        <div className="s-wrap s-narrow">
          <p className="s-kicker">Roadmap</p>
          <h1>Where James is heading</h1>
          <p className="s-lead-dark">{roadmap.intro}</p>
          <p className="s-fine s-fine-dark">
            Last reviewed: <time dateTime={roadmap.lastReviewed}>{formatDate(roadmap.lastReviewed)}</time>
          </p>
        </div>
      </section>
      <div className="s-section s-section-tight">
        <div className="s-wrap">
          <RoadmapGroups roadmap={roadmap} />
          <SiteCard className="s-roadmap-feedback">
            <h2>Tell us what matters on your boat</h2>
            <p>
              The order changes with what we learn from testing and from boat owners. Join the waiting list and use the optional field to tell
              us about your boat and equipment
              {contactEmail ? (
                <>
                  , or write to <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
                </>
              ) : null}
              .
            </p>
            <p>
              <a className={cta("primary")} href="/#waitlist">
                Join the waiting list
              </a>
            </p>
          </SiteCard>
        </div>
      </div>
    </PageShell>
  );
}

// ---------------------------------------------------------------------------
// Story
// ---------------------------------------------------------------------------

export interface StoryView {
  title: string;
  author: string;
  html: string;
}

export function StoryPage({ story }: { story: StoryView }) {
  return (
    <PageShell current="story">
      <article>
        <header className="s-page-head">
          <div className="s-wrap s-narrow">
            <p className="s-kicker">Our story</p>
            <h1>{story.title}</h1>
            <p className="s-meta s-meta-dark">By {story.author}</p>
          </div>
        </header>
        <div className="s-section s-section-tight">
          <div className="s-wrap s-narrow">
            <div className="s-prose s-story" dangerouslySetInnerHTML={{ __html: story.html }} />
            <p className="s-signature">— {story.author}</p>
          </div>
        </div>
      </article>
      <ClosingCta />
    </PageShell>
  );
}

export function ClosingCta() {
  return (
    <section className="s-section s-section-alt" aria-labelledby="cta-title">
      <div className="s-wrap s-narrow s-cta-block">
        <h2 id="cta-title">See what James does today</h2>
        <p>The demo runs on simulated data for a fictional boat. No registration needed.</p>
        <div className="s-ctas">
          <a className={cta("primary", "lg")} href="/demo/">
            Explore the demo
          </a>
          <a className={cta("outline", "lg")} href="/#waitlist">
            Join the waiting list
          </a>
        </div>
        <p className="s-fine">Prefer to just follow along? The waiting list sends occasional updates. Pilot interest is a separate, optional tick box.</p>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function MessagePage({ title, children, current = null }: { title: string; children: ReactNode; current?: NavKey }) {
  return (
    <PageShell current={current}>
      <section className="s-section">
        <div className="s-wrap s-narrow s-message">
          <h1>{title}</h1>
          {children}
        </div>
      </section>
    </PageShell>
  );
}

export function NotFoundPage() {
  return (
    <MessagePage title="Page not found">
      <p>
        This page doesn't exist or is no longer published. Go to the <a href="/">James homepage</a>, the <a href="/blog">journal</a> or{" "}
        <a href="/demo/">explore the demo</a>.
      </p>
    </MessagePage>
  );
}

export function JournalUnavailablePage() {
  return (
    <MessagePage title="The journal is temporarily unavailable" current="journal">
      <p>
        We couldn't load the articles right now. Please try again in a few minutes. The <a href="/demo/">demo</a>, <a href="/our-story">our story</a>{" "}
        and the <a href="/roadmap">roadmap</a> are still available.
      </p>
    </MessagePage>
  );
}
