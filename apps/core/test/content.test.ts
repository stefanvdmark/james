import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type JamesApp } from "../src/app.js";
import { openMemoryDatabase } from "../src/db/database.js";
import { loadLocalContent, parseFrontmatter } from "../src/content/files.js";
import { sanitizeContent } from "../src/content/sanitize.js";
import { RoadmapSchema } from "@james/shared";
import { CROSS_SITE_FIXTURE } from "../src/content/ghostAdmin.js";
import { MockGhost } from "./cmsMock.js";
import { ROOT, testConfig } from "./helpers.js";
import path from "node:path";
import fs from "node:fs";

const T0 = Date.parse("2026-12-01T12:00:00Z");
const apps: JamesApp[] = [];
const ghosts: MockGhost[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (ghosts.length) await ghosts.pop()!.stop();
});

async function start(env: Record<string, string> = {}, opts: { ghost?: boolean } = { ghost: true }) {
  let now = T0;
  const ghost = opts.ghost ? await new MockGhost(T0).start() : null;
  if (ghost) ghosts.push(ghost);
  const config = testConfig({
    JAMES_PUBLIC_ORIGIN: "https://meetjames.example",
    ...(ghost
      ? {
          JAMES_CMS_PROVIDER: "ghost",
          JAMES_CMS_URL: ghost.url,
          JAMES_CMS_CONTENT_API_KEY: ghost.key,
          JAMES_CMS_MEDIA_ORIGINS: "https://cms.test",
          JAMES_CMS_TIMEOUT_MS: "500",
          JAMES_CMS_CACHE_TTL_SEC: "60",
          JAMES_CMS_STALE_MAX_HOURS: "1",
        }
      : {}),
    ...env,
  });
  const james = await buildApp({ config, db: openMemoryDatabase(), clock: () => now, startBackground: false, provider: null });
  apps.push(james);
  const get = (url: string) => james.app.inject({ url });
  return { james, ghost: ghost!, get, advance: (ms: number) => (now += ms) };
}

const JAMES_VISIBLE = CROSS_SITE_FIXTURE.filter((p) => p.expectOnJames).map((p) => p.slug);
const NOT_ON_JAMES = CROSS_SITE_FIXTURE.filter((p) => !p.expectOnJames).map((p) => p.slug);

describe("journal: site isolation", () => {
  for (const leaky of [false, true]) {
    it(`lists, renders, links and maps only published James articles${leaky ? " even when the CMS ignores filters" : ""}`, async () => {
      const { ghost, get } = await start();
      ghost.leaky = leaky;
      const api = (await get("/api/v1/content/articles?limit=6")).json();
      expect(api.status).toBe("ok");
      expect(api.articles.map((a: { slug: string }) => a.slug).sort()).toEqual([...JAMES_VISIBLE].sort());

      const index = await get("/blog");
      expect(index.statusCode).toBe(200);
      for (const s of JAMES_VISIBLE) expect(index.body).toContain(`/blog/${s}`);
      for (const s of NOT_ON_JAMES) expect(index.body).not.toContain(s);

      for (const s of NOT_ON_JAMES) {
        const r = await get(`/blog/${s}`);
        expect(r.statusCode, s).toBe(404);
        expect(r.body).toContain('name="robots" content="noindex"');
      }
      // With a filter-ignoring CMS, detail pages may 404 (safe); with a correct CMS they must work.
      if (!leaky) for (const s of JAMES_VISIBLE) expect((await get(`/blog/${s}`)).statusCode).toBe(200);

      const sitemap = (await get("/sitemap.xml")).body;
      expect(sitemap).toContain("https://meetjames.example/blog/xsite-james-published");
      // Cross-published articles are canonical on the other site, so they stay out of this sitemap.
      expect(sitemap).not.toContain("xsite-cross-published");
      for (const s of NOT_ON_JAMES) expect(sitemap).not.toContain(s);

      const rss = (await get("/blog/rss.xml")).body;
      for (const s of NOT_ON_JAMES) expect(rss).not.toContain(s);
      expect(rss).toContain("xsite-james-published");

      const related = (await get("/blog/xsite-james-published")).body;
      for (const s of NOT_ON_JAMES) expect(related).not.toContain(s);
    });
  }

  it("always sends the site, visibility and publication-date filter to the CMS", async () => {
    const { ghost, get } = await start();
    await get("/blog");
    await get("/blog/xsite-james-published");
    await get("/sitemap.xml");
    expect(ghost.requests.length).toBeGreaterThanOrEqual(3);
    for (const u of ghost.requests) {
      const f = u.searchParams.get("filter") ?? "";
      expect(f).toMatch(/^tag:hash-site-james\+visibility:public\+published_at:<='2026-12-01T12:00:00Z'/);
    }
  });

  it("rejects unknown and malformed slugs/categories with a real 404 and no CMS query injection", async () => {
    const { ghost, get } = await start();
    expect((await get("/blog/does-not-exist")).statusCode).toBe(404);
    const before = ghost.requests.length;
    for (const bad of ["/blog/Bad%2Bslug", "/blog/a+tag:hash-site-rumbline", "/blog/..%2F..", "/blog?category=energy%2Btag%3Ax", "/blog?page=0"]) {
      expect((await get(bad)).statusCode, bad).toBe(404);
    }
    expect(ghost.requests.length).toBe(before);
    expect((await get("/blog?category=energy")).statusCode).toBe(200);
    expect((await get("/blog?category=no-such-category")).statusCode).toBe(404);
  });
});

describe("journal: rendering and metadata", () => {
  it("renders crawlable article HTML with per-route title, description, canonical and social metadata", async () => {
    const { get } = await start();
    const r = await get("/blog/xsite-james-published");
    expect(r.headers["content-type"]).toContain("text/html");
    expect(r.body).toContain("<title>James: published · James by Rumbline</title>");
    expect(r.body).toContain('<link rel="canonical" href="https://meetjames.example/blog/xsite-james-published" />');
    expect(r.body).toContain('<meta property="og:type" content="article" />');
    expect(r.body).toContain('<meta property="og:image" content="https://cms.test/content/images/cover.jpg" />');
    expect(r.body).toContain('<meta name="description" content="Excerpt of James: published" />');
    expect(r.body).toMatch(/<h1>James: published<\/h1>/);
    expect(r.body).toContain('alt="Boat at anchor"');

    const cross = await get("/blog/xsite-cross-published");
    expect(cross.body).toContain('<link rel="canonical" href="https://rumbline.example/blog/xsite-cross-published" />');

    const index = await get("/blog");
    expect(index.body).toContain('<link rel="canonical" href="https://meetjames.example/blog" />');
    expect(index.body).toContain('type="application/rss+xml"');
  });

  it("sanitises CMS content: no scripts, handlers, javascript: links, foreign images or extra h1", async () => {
    const { get } = await start();
    const body = (await get("/blog/xsite-james-published")).body;
    const article = body.slice(body.indexOf('class="s-prose'));
    expect(article).not.toContain("<script");
    expect(article).not.toContain("onerror");
    expect(article).not.toContain("javascript:");
    expect(article).not.toContain("evil.example");
    expect(article).toContain('<img src="https://cms.test/content/images/ok.png" alt="A boat"');
    expect(article).toContain('<a href="https://example.org/ok" rel="noopener noreferrer nofollow">ok</a>');
    expect(body.match(/<h1[ >]/g)).toHaveLength(1);
    expect(article).toContain("<h2>Inner heading</h2>");
  });

  it("allows the configured CMS media origin in the CSP, and never exposes the Content API key", async () => {
    const { get, ghost } = await start();
    const r = await get("/blog/xsite-james-published");
    expect(r.headers["content-security-policy"]).toContain("img-src 'self' data: https://cms.test");
    for (const url of ["/blog", "/blog/xsite-james-published", "/api/v1/content/articles", "/api/v1/config", "/roadmap", "/"]) {
      expect((await get(url)).body).not.toContain(ghost.key);
    }
  });

  it("unit: sanitizer keeps safe structure", () => {
    const out = sanitizeContent('<h1>T</h1><p style="x" class="y">a<iframe src="https://x"></iframe></p><a href="/blog/x" target="_blank">in</a>', { imageOrigins: [] });
    expect(out).toBe('<h2>T</h2><p>a</p><a href="/blog/x">in</a>');
  });
});

describe("journal: cache, unpublishing and CMS failures", () => {
  it("serves from cache within the TTL and reflects unpublishing after it", async () => {
    const { ghost, get, advance } = await start();
    expect((await get("/blog/xsite-james-published")).statusCode).toBe(200);
    const n = ghost.requests.length;
    expect((await get("/blog/xsite-james-published")).statusCode).toBe(200);
    expect(ghost.requests.length).toBe(n); // cached

    ghost.posts = ghost.posts.filter((p) => p.slug !== "xsite-james-published"); // unpublished in the CMS
    advance(30_000);
    expect((await get("/blog/xsite-james-published")).statusCode).toBe(200); // still within TTL (60 s)
    advance(31_000);
    expect((await get("/blog/xsite-james-published")).statusCode).toBe(404);
    expect((await get("/api/v1/content/articles")).json().articles.map((a: { slug: string }) => a.slug)).not.toContain("xsite-james-published");
  });

  it("serves the last successful public result while the CMS is down, then an explicit unavailable state", async () => {
    const { ghost, get, advance, james } = await start();
    expect((await get("/blog")).statusCode).toBe(200);
    ghost.failWith = 500;
    advance(61_000);
    const stale = await get("/blog");
    expect(stale.statusCode).toBe(200);
    expect(stale.body).toContain("xsite-james-published");
    expect(james.journal!.status().status).toBe("unavailable");
    advance(3600_000);
    const down = await get("/blog");
    expect(down.statusCode).toBe(503);
    expect(down.body).toContain("The journal is temporarily unavailable");
    expect((await get("/blog/never-cached")).statusCode).toBe(503);
    expect((await get("/api/v1/content/articles")).json()).toMatchObject({ status: "unavailable", articles: [] });
    // The rest of the site keeps working.
    expect((await get("/roadmap")).statusCode).toBe(200);
    expect((await get("/our-story")).statusCode).toBe(200);
    expect((await get("/sitemap.xml")).statusCode).toBe(200);
  });

  it("times out a hanging CMS instead of hanging the page", async () => {
    const { ghost, get } = await start();
    ghost.delayMs = 2000;
    const t = Date.now();
    expect((await get("/blog")).statusCode).toBe(503);
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("does not mistake a CMS 'not found' for an outage", async () => {
    const { get } = await start();
    expect((await get("/blog/unknown-but-valid")).statusCode).toBe(404);
  });
});

describe("journal: not configured / misconfigured", () => {
  it("shows an intentional empty state and 404s articles when no CMS is configured", async () => {
    const { get } = await start({}, { ghost: false });
    const r = await get("/blog");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("The first articles are being written");
    expect((await get("/blog/anything")).statusCode).toBe(404);
    expect((await get("/api/v1/content/articles")).json()).toEqual({ status: "not_configured", stale: false, articles: [] });
    expect((await get("/blog/rss.xml")).statusCode).toBe(200);
  });

  it("reports misconfiguration (e.g. an admin key) without breaking the rest of the site", async () => {
    const { get, james } = await start(
      { JAMES_CMS_PROVIDER: "ghost", JAMES_CMS_URL: "https://cms.test", JAMES_CMS_CONTENT_API_KEY: "abc:def0123" },
      { ghost: false },
    );
    expect(james.journal!.configured).toBe(false);
    expect((await get("/blog")).statusCode).toBe(503);
    expect((await get("/")).statusCode).not.toBe(500);
    expect((await get("/roadmap")).statusCode).toBe(200);
    expect((await get("/api/v1/health/ready")).json().status).toBe("ready");
  });
});

describe("story and roadmap", () => {
  it("serves the founder story from content files, credited to Stefan van der Mark, within the target length", async () => {
    const { get } = await start({}, { ghost: false });
    const r = await get("/our-story");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("<h1>Why I started building James</h1>");
    expect(r.body).toContain("By Stefan van der Mark");
    expect(r.body).toContain('href="/demo/"');
    expect(r.body).toContain('href="/#waitlist"');
    const words = loadLocalContent(path.join(ROOT, "content")).story.html.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
    expect(words).toBeGreaterThanOrEqual(450);
    expect(words).toBeLessThanOrEqual(650);
  });

  it("renders the roadmap from content with a content-sourced review date and statuses", async () => {
    const { get } = await start({}, { ghost: false });
    const r = await get("/roadmap");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Last reviewed: <time dateTime="2026-12-01">1 December 2026</time>');
    for (const label of ["Available in the demo", "In development", "Next", "Exploring"]) expect(r.body).toContain(label);
    expect(r.body).toContain("No chart licences, route synchronisation or autopilot control.");
    const api = (await get("/api/v1/content/roadmap")).json();
    expect(api.lastReviewed).toBe("2026-12-01");
    // No CMS: related article links are omitted rather than pointing to 404s.
    expect(api.items.every((i: { relatedPost: unknown }) => i.relatedPost === null)).toBe(true);
  });

  it("links roadmap items only to articles that are published for James", async () => {
    const { ghost, get } = await start();
    const item = CROSS_SITE_FIXTURE[0]!;
    ghost.posts.push({ ...ghost.posts.find((p) => p.slug === item.slug)!, slug: "why-a-boat-dashboard-needs-to-work-without-the-internet", title: "Offline article" });
    const api = (await get("/api/v1/content/roadmap")).json();
    const linked = api.items.filter((i: { relatedPost: unknown }) => i.relatedPost !== null);
    expect(linked.map((i: { id: string }) => i.id).sort()).toEqual(["connectivity", "signalk-homeassistant"]);
    expect(linked[0].relatedPost.title).toBe("Offline article");
  });

  it("validates roadmap content: stable unique ids and known statuses", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "content/roadmap.json"), "utf8"));
    expect(RoadmapSchema.safeParse(raw).success).toBe(true);
    const dup = { ...raw, items: [...raw.items, raw.items[0]] };
    expect(RoadmapSchema.safeParse(dup).success).toBe(false);
    const badStatus = { ...raw, items: [{ ...raw.items[0], status: "done" }] };
    expect(RoadmapSchema.safeParse(badStatus).success).toBe(false);
  });

  it("parses frontmatter strictly enough for starter posts", () => {
    const { data, body } = parseFrontmatter('---\ntitle: "A: b"\ncategories: ["Energy", "Development updates"]\nplain: x\n---\nBody');
    expect(data).toEqual({ title: "A: b", categories: ["Energy", "Development updates"], plain: "x" });
    expect(body).toBe("Body");
  });
});

describe("public content is absent in onboard mode", () => {
  it("does not register story, roadmap, journal or newsletter routes on the boat", async () => {
    const { hashPassword } = await import("../src/onboard/auth.js");
    const config = testConfig({
      JAMES_MODE: "onboard",
      JAMES_ONBOARD_PASSWORD_HASH: hashPassword("correct horse battery"),
      JAMES_VESSEL_PROFILE_FILE: path.join(ROOT, "fixtures/vessel/profile.json"),
      JAMES_CMS_PROVIDER: "ghost",
      JAMES_CMS_URL: "https://cms.test",
      JAMES_CMS_CONTENT_API_KEY: "0123456789abcdef0123456789",
      NEWSLETTER_PROVIDER: "brevo",
    });
    const james = await buildApp({ config, db: openMemoryDatabase(), startBackground: false, provider: null });
    apps.push(james);
    expect(james.journal).toBeNull();
    expect(james.newsletter).toBeNull();
    for (const url of ["/our-story", "/roadmap", "/blog", "/blog/x", "/sitemap.xml", "/api/v1/content/articles", "/api/v1/content/roadmap"]) {
      const r = await james.app.inject({ url });
      expect(r.statusCode, url).not.toBe(200);
    }
  });
});
