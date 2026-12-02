import crypto from "node:crypto";
import type { StarterPost } from "./files.js";

/**
 * Development-only Ghost Admin API helpers used by two explicit CLI commands:
 *
 *   cms-dev-bootstrap  — first-run setup of a *local* Ghost (owner, private site, members off,
 *                        a "James website" integration) and print its keys.
 *   cms-seed-drafts    — create the starter articles as DRAFTS (never published).
 *
 * Both refuse anything but a local Ghost URL unless the host is explicitly allowed. James
 * itself never holds an Admin API key: the running site uses the read-only Content API key.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function assertDevCms(url: string, allowHosts: string[]): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("The CMS admin URL is not a valid URL.");
  }
  if (!LOCAL_HOSTS.has(u.hostname) && !allowHosts.includes(u.hostname)) {
    throw new Error(
      `Refusing to write to ${u.hostname}: this command is for a local development CMS only. ` +
        "Pass --allow-host <hostname> for a non-production development server.",
    );
  }
  return u;
}

/** Short-lived Admin API token (HS256, 5 minutes) from an "id:secret" Admin API key. */
export function adminToken(adminKey: string, now = Date.now()): string {
  const [id, secret] = adminKey.split(":");
  if (!id || !secret || !/^[a-f0-9]+$/.test(secret)) throw new Error("JAMES_CMS_ADMIN_API_KEY must be a Ghost Admin API key (id:secret).");
  const b64 = (v: object | Buffer) => (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString("base64url");
  const iat = Math.floor(now / 1000);
  const head = b64({ alg: "HS256", typ: "JWT", kid: id });
  const body = b64({ iat, exp: iat + 300, aud: "/admin/" });
  const sig = crypto.createHmac("sha256", Buffer.from(secret, "hex")).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

async function ghostJson(url: string, init: RequestInit): Promise<{ status: number; json: unknown; headers: Headers }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

export interface SeedResult {
  slug: string;
  result: "created_draft" | "exists";
}

export async function seedDrafts(opts: { url: string; adminKey: string; siteTagName: string; posts: StarterPost[] }): Promise<SeedResult[]> {
  const base = opts.url.replace(/\/+$/, "");
  const headers = () => ({ Authorization: `Ghost ${adminToken(opts.adminKey)}`, "Accept-Version": "v6.0", "Content-Type": "application/json" });
  const out: SeedResult[] = [];
  for (const p of opts.posts) {
    // Admin API sees drafts too, so an existing draft with the same slug is detected.
    const existing = await ghostJson(`${base}/ghost/api/admin/posts/slug/${encodeURIComponent(p.slug)}/?formats=mobiledoc`, { headers: headers() });
    if (existing.status === 200) {
      out.push({ slug: p.slug, result: "exists" });
      continue;
    }
    if (existing.status !== 404) throw new Error(`Ghost answered HTTP ${existing.status} while checking "${p.slug}".`);
    const created = await ghostJson(`${base}/ghost/api/admin/posts/?source=html`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        posts: [
          {
            title: p.title,
            slug: p.slug,
            html: p.html,
            custom_excerpt: p.excerpt,
            meta_description: p.metaDescription,
            status: "draft",
            // Internal site tag first is not required; categories are public tags.
            tags: [{ name: opts.siteTagName }, ...p.categories.map((name) => ({ name }))],
          },
        ],
      }),
    });
    if (created.status !== 201) throw new Error(`Ghost answered HTTP ${created.status} while creating "${p.slug}": ${JSON.stringify(created.json).slice(0, 300)}`);
    const status = (created.json as { posts?: { status?: string }[] }).posts?.[0]?.status;
    if (status !== "draft") throw new Error(`Unexpected status "${status}" for "${p.slug}" — expected a draft.`);
    out.push({ slug: p.slug, result: "created_draft" });
  }
  return out;
}

export interface BootstrapResult {
  contentKey: string;
  adminKey: string;
  ownerCreated: boolean;
}

/**
 * First-run setup of a local Ghost: owner account, private site (no public Ghost frontend),
 * members/newsletters off (James uses its own waiting list), and a "James website"
 * integration whose Content API key James reads with.
 */
export async function bootstrapLocalGhost(opts: { url: string; email: string; password: string; name: string }): Promise<BootstrapResult> {
  const base = opts.url.replace(/\/+$/, "");
  const origin = new URL(base).origin;
  const h = { "Content-Type": "application/json", "Accept-Version": "v6.0", Origin: origin };

  const setup = await ghostJson(`${base}/ghost/api/admin/authentication/setup/`, { headers: h });
  const isSetup = (setup.json as { setup?: { status?: boolean }[] })?.setup?.[0]?.status === true;
  let ownerCreated = false;
  if (!isSetup) {
    const r = await ghostJson(`${base}/ghost/api/admin/authentication/setup/`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ setup: [{ name: opts.name, email: opts.email, password: opts.password, blogTitle: "James journal (local)" }] }),
    });
    if (r.status !== 201) throw new Error(`Ghost setup failed: HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`);
    ownerCreated = true;
  }

  const session = await ghostJson(`${base}/ghost/api/admin/session/`, {
    method: "POST",
    headers: h,
    body: JSON.stringify({ username: opts.email, password: opts.password }),
  });
  if (session.status !== 201) throw new Error(`Ghost sign-in failed: HTTP ${session.status}. Check the owner e-mail and password.`);
  const cookie = (session.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const auth = { ...h, Cookie: cookie };

  const settings = await ghostJson(`${base}/ghost/api/admin/settings/`, {
    method: "PUT",
    headers: auth,
    body: JSON.stringify({
      settings: [
        { key: "is_private", value: true },
        { key: "password", value: crypto.randomBytes(18).toString("base64url") },
        { key: "members_signup_access", value: "none" },
      ],
    }),
  });
  if (settings.status !== 200) throw new Error(`Ghost settings update failed: HTTP ${settings.status} ${JSON.stringify(settings.json).slice(0, 300)}`);

  const list = await ghostJson(`${base}/ghost/api/admin/integrations/?include=api_keys&limit=all`, { headers: auth });
  type Integration = { name?: string; api_keys?: { type?: string; id?: string; secret?: string }[] };
  let integration = ((list.json as { integrations?: Integration[] })?.integrations ?? []).find((i) => i.name === "James website");
  if (!integration) {
    const created = await ghostJson(`${base}/ghost/api/admin/integrations/?include=api_keys`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ integrations: [{ name: "James website", description: "Read-only journal access for meetjames (Content API) and local draft seeding (Admin API, development only)." }] }),
    });
    if (created.status !== 201) throw new Error(`Creating the integration failed: HTTP ${created.status} ${JSON.stringify(created.json).slice(0, 300)}`);
    integration = (created.json as { integrations: Integration[] }).integrations[0];
  }
  const content = integration?.api_keys?.find((k) => k.type === "content");
  const admin = integration?.api_keys?.find((k) => k.type === "admin");
  if (!content?.secret || !admin?.id || !admin.secret) throw new Error("Ghost did not return the integration keys.");
  // Ghost 6 returns the admin secret already as "id:secret"; older versions return the bare hex secret.
  const adminKey = admin.secret.includes(":") ? admin.secret : `${admin.id}:${admin.secret}`;
  return { contentKey: content.secret, adminKey, ownerCreated };
}

/**
 * Small cross-site dataset for checking site isolation against a real (local) Ghost.
 * Slugs start with "xsite-". Only the first entry may ever appear on the James site
 * (plus the cross-published one, with its canonical pointing at Rumbline).
 */
export interface FixturePost {
  slug: string;
  title: string;
  tags: string[];
  status: "published" | "draft" | "scheduled";
  visibility?: "public" | "members";
  canonical_url?: string;
  /** Days from now; negative = past. */
  publishedInDays?: number;
  expectOnJames: boolean;
  expectOnRumbline: boolean;
}

export const CROSS_SITE_FIXTURE: FixturePost[] = [
  { slug: "xsite-james-published", title: "James: published", tags: ["#site-james", "Energy"], status: "published", publishedInDays: -2, expectOnJames: true, expectOnRumbline: false },
  {
    slug: "xsite-cross-published",
    title: "Both sites: cross-published",
    tags: ["#site-james", "#site-rumbline", "Development updates"],
    status: "published",
    canonical_url: "https://rumbline.example/blog/xsite-cross-published",
    publishedInDays: -1,
    expectOnJames: true,
    expectOnRumbline: true,
  },
  { slug: "xsite-rumbline-only", title: "Rumbline only", tags: ["#site-rumbline", "Energy"], status: "published", publishedInDays: -2, expectOnJames: false, expectOnRumbline: true },
  { slug: "xsite-legacy-unassigned", title: "Legacy article without a site tag", tags: ["Energy"], status: "published", publishedInDays: -30, expectOnJames: false, expectOnRumbline: true },
  { slug: "xsite-james-draft", title: "James: draft", tags: ["#site-james", "Energy"], status: "draft", expectOnJames: false, expectOnRumbline: false },
  { slug: "xsite-james-scheduled", title: "James: scheduled for the future", tags: ["#site-james", "Energy"], status: "scheduled", publishedInDays: 30, expectOnJames: false, expectOnRumbline: false },
  {
    slug: "xsite-james-members-only",
    title: "James: members-only visibility",
    tags: ["#site-james", "Energy"],
    status: "published",
    visibility: "members",
    publishedInDays: -1,
    expectOnJames: false,
    expectOnRumbline: false,
  },
];

export async function createCrossSiteFixture(opts: { url: string; adminKey: string; now?: number }): Promise<{ slug: string; result: string }[]> {
  const base = opts.url.replace(/\/+$/, "");
  const now = opts.now ?? Date.now();
  const headers = () => ({ Authorization: `Ghost ${adminToken(opts.adminKey)}`, "Accept-Version": "v6.0", "Content-Type": "application/json" });
  const out: { slug: string; result: string }[] = [];
  for (const p of CROSS_SITE_FIXTURE) {
    const existing = await ghostJson(`${base}/ghost/api/admin/posts/slug/${p.slug}/`, { headers: headers() });
    if (existing.status === 200) {
      out.push({ slug: p.slug, result: "exists" });
      continue;
    }
    const post: Record<string, unknown> = {
      title: p.title,
      slug: p.slug,
      html: `<p>Cross-site isolation test article: ${p.title}.</p><h1>Heading one</h1><script>alert(1)</script><p><a href="javascript:alert(1)">bad link</a> <img src="https://evil.example/x.png" onerror="alert(1)"></p>`,
      status: p.status,
      tags: p.tags.map((name) => ({ name })),
      visibility: p.visibility ?? "public",
      ...(p.canonical_url ? { canonical_url: p.canonical_url } : {}),
      ...(p.publishedInDays !== undefined ? { published_at: new Date(now + p.publishedInDays * 86_400_000).toISOString() } : {}),
    };
    const created = await ghostJson(`${base}/ghost/api/admin/posts/?source=html`, { method: "POST", headers: headers(), body: JSON.stringify({ posts: [post] }) });
    if (created.status !== 201) throw new Error(`Creating ${p.slug} failed: HTTP ${created.status} ${JSON.stringify(created.json).slice(0, 300)}`);
    out.push({ slug: p.slug, result: `created (${(created.json as { posts: { status: string }[] }).posts[0]!.status})` });
  }
  return out;
}
