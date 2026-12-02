# CMS decision: isolated Ghost for the James journal

Status: implemented (v0.2.0). Decision date: 2 December 2026.

## 1. What was inspected (reuse of the Rumbline CMS)

The brief preferred reusing the existing Rumbline CMS. Evidence gathered in this session:

| Source | Result |
| --- | --- |
| Sibling repositories in the workspace | None — only `stefanvdmark/james` is checked out. |
| Repositories visible to the session | `james` plus five unrelated or unnamed private repositories; none named Rumbline. A private repository that may be the Rumbline platform could not be attached: the request to add it was **denied by the session's permission policy**, so its code was not read. |
| Public Rumbline sites (`rumbline.eu`, `meetjames.rumbline.eu`) | Blocked by this environment's network policy (HTTP 403 from the egress proxy). |
| Connected documentation (Notion) | Rumbline project notes mention blog ideas, but no CMS product, endpoint or content model. |
| James repository | No CMS code or configuration (the v0.1 handover states James was built independently of Rumbline). |

**The Rumbline CMS product, endpoint, content model and permissions could not be identified.**
Guessing them would risk exactly what the brief forbids (cross-site leakage, unsafe schema
changes). So, per the brief's fallback, James gets an **isolated CMS** plus an adapter that can be
pointed at a shared instance later.

## 2. Choice: Ghost 6 (self-hosted, MIT)

| Requirement | Ghost 6.80.0 |
| --- | --- |
| Licence suitable for a commercial project | **MIT** (checked in the npm package). Directus 12 was considered and rejected: its current licence is the source-available *Monospace Sustainable Core License* with license-key functionality, which adds legal review for commercial use. |
| Maintained, pinned | `ghost:6.80.0-alpine` (official Docker image), MySQL `8.4.13` (Ghost's supported production database). |
| Editorial workflow | Ghost Admin editor: drafts, scheduling, preview (inside Ghost Admin, authenticated), staff roles. |
| Fields | title, slug (unique per instance), excerpt, body, feature image + alt text, authors, published date, tags (categories), internal tags (site routing), meta title/description, social images, **canonical URL**. |
| Safe public read path | The **Content API key is read-only and only ever returns published content** — drafts and scheduled posts are physically unreachable with it (verified against a real Ghost, §5). |
| Independent of the boat | Separate stack (`deploy/cms`), separate volumes and credentials. Onboard James has no CMS code paths at all. |

Not built: a custom admin, a second CMS, or a preview path in James. Editors preview in Ghost Admin.

Known limitations: Ghost has no custom fields, so the roadmap and founder story are version-controlled
files instead (see `docs/content-workflow.md`, §"Why story and roadmap are files"); Ghost's own
newsletter/member features are switched off (James uses its own waiting list + Brevo).

## 3. Site model

- **Categories** = ordinary public tags (`Anchoring`, `Connectivity`, `Energy`, `Development updates`).
- **Publication sites** = Ghost *internal* tags (start with `#`, never shown publicly):
  `#site-james` (slug `hash-site-james`) and, in a shared instance, `#site-rumbline`.
  A post can carry both (deliberate cross-publication, with `canonical_url` set to the original).
- James's site tag is configurable (`JAMES_CMS_SITE_TAG`, default `hash-site-james`).

## 4. How James enforces isolation

Every query James sends (`apps/core/src/content/ghost.ts`) carries a mandatory filter:

```
tag:hash-site-james+visibility:public+published_at:<='<now>'
```

…plus `slug:<slug>` for detail pages (browse + filter instead of `/posts/slug/…`, so the site filter
applies there too), `tag:<category>` for category pages, `tag:[…]+slug:-<slug>` for related posts.
This covers **listing, detail, related, RSS feed, sitemap and the homepage “latest” list**. There
is no search endpoint.

Defence in depth — every returned post is re-checked in code before use: site tag present,
`visibility` public, status published (when present), `published_at` parseable and not in the future,
slug well-formed. A test runs the whole site against a mock CMS that **ignores filters entirely**
and proves nothing else leaks (`apps/core/test/content.test.ts`). Slugs and category names are
validated against `^[a-z0-9]+(-[a-z0-9]+)*$` before they reach a filter (no NQL injection).

Other rules: the Content API key stays server-side (never in HTML, JSON or the bundle — tested);
CMS HTML is sanitised with an allow-list (no scripts, styles, iframes, handlers, `javascript:`
links; images only from `JAMES_CMS_MEDIA_ORIGINS`, matching the CSP); articles that are canonical
elsewhere are left out of James's sitemap.

## 5. Verified against a real Ghost (local)

Using `deploy/cms/compose.yaml` (Ghost 6.80.0 + MySQL 8.4.13) and the cross-site dataset from
`cms-dev-fixtures`:

| Post | Tags / state | On James | Proposed Rumbline filter |
| --- | --- | --- | --- |
| `xsite-james-published` | `#site-james`, Energy | listed, 200 | excluded |
| `xsite-cross-published` | `#site-james` + `#site-rumbline`, canonical → rumbline | listed, 200, canonical to Rumbline, not in sitemap | included |
| `xsite-rumbline-only` | `#site-rumbline` | 404 | included |
| `xsite-legacy-unassigned` | no site tag | 404 | included |
| `xsite-james-draft` | draft | 404 | — |
| `xsite-james-scheduled` | scheduled +30 days | 404 | — |
| `xsite-james-members-only` | `#site-james`, visibility members | 404 | — |
| Ghost's default `coming-soon` | no site tag | 404 | included |

Sanitisation on the same run: `<script>` removed, `javascript:` href stripped, foreign image
dropped, `<h1>` demoted to `<h2>`.

## 6. Path to one shared CMS with Rumbline (not done — needs the Rumbline repository)

Reusing one Ghost instance for both sites is possible with this model, **if** Rumbline is also on
Ghost (unknown). The required, reviewable changes would be:

1. **Rumbline queries must filter too.** Adding `#site-james` posts to a shared instance would
   otherwise show them on every *unfiltered* Rumbline query. Rumbline's filter — verified on real
   Ghost above — is:

   ```
   (tag:hash-site-rumbline,tag:-hash-site-james)+visibility:public
   ```

   i.e. *explicitly Rumbline, or not James*. Legacy posts without any site tag therefore stay on
   Rumbline and never appear on James. It must be applied to Rumbline's listing, detail-by-slug,
   related posts, search, feeds and sitemap **before** the first James post exists in that instance.
   (Ghost's own theme frontend would also need routing changes; a headless Rumbline only needs the
   query change.)
2. **Migration/backfill:** none required — no bulk reclassification. Internal tags are created on
   first use. Optional, idempotent tidy-up later: add `#site-rumbline` to legacy posts (re-running it
   changes nothing). Rollback: remove the James tag from posts or stop James reading the instance;
   Rumbline is unaffected because its filter treats unassigned content as Rumbline.
3. **Separate integrations:** one Content API key per site; James never gets an Admin key.
4. **Editorial confidentiality:** shared infrastructure means Rumbline editors can see and edit
   James drafts and vice versa. Ghost staff roles are instance-wide; if drafts must stay
   confidential between the teams, keep separate instances.
5. **Test before switching:** run `cms-dev-fixtures` against a *staging copy*, check both sites, then
   point `JAMES_CMS_URL`/`JAMES_CMS_CONTENT_API_KEY` at the shared instance. No James code changes.

No production schema change or live reclassification was made as part of this work.
