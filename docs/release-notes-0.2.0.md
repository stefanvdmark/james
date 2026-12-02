# James v0.2.0 — story, journal, roadmap, positioning and Brevo

Not deployed. This is a reviewable change on top of v0.1.0 (live at meetjames.rumbline.eu).

## What changes for visitors

- **Homepage**: new positioning ("Meet James. More time sailing. A better understanding of your
  boat."), five pillars (navigation with OpenCPN, anchor watch, energy and water, connectivity and
  resilience, assistant) each labelled *Available in the demo / In development / Next / Exploring*
  from verified implementation; story teaser, roadmap preview and latest journal articles. "Explore
  the demo" stays the primary call to action, "Join the waiting list" the secondary.
- **/our-story**: "Why I started building James" by Stefan van der Mark (476 words, text-only).
- **/roadmap**: nine items grouped by status, with benefit, scope/dependencies, optional related
  article, and a content-sourced "Last reviewed" date.
- **/blog**, **/blog/<slug>**: journal from a self-hosted Ghost CMS — server-rendered HTML with
  per-page title, description, canonical and social tags; category pages, pagination, RSS
  (`/blog/rss.xml`), `/sitemap.xml`, `/robots.txt`. Intentional empty state until the first article.
- **Waiting list**: consent version `2026-12-02.v2`. The form and privacy notice now say that
  e-mails are sent through Brevo, and the success message reflects whether a confirmation e-mail is sent.

Unchanged: demo scenarios, session isolation, AI boundaries, onboard mode (no CMS, no newsletter
code paths active on the boat), read-only behaviour.

## What changes for operators

| Area | Change |
| --- | --- |
| Database | Schema **v2** (additive): `newsletter_sync`, `newsletter_attempts`, `newsletter_backfill_runs`. Existing signups untouched; nothing is backfilled. |
| New env (all optional) | `JAMES_CMS_*`, `NEWSLETTER_PROVIDER`, `BREVO_*` (see `.env.example`, `deploy/demo/demo.env.example`). Defaults: no CMS, `local` newsletter. |
| New stack (optional) | `deploy/cms/compose.yaml` — Ghost 6.80.0 + MySQL 8.4.13, own volumes and credentials. |
| Image | Includes `content/`; `JAMES_CONTENT_DIR=/app/content`. Dockerfile: optional build-time CA secret now also applies to the pnpm bootstrap step. |
| CLI | `newsletter-status`, `newsletter-backfill`, `newsletter-retry`, `newsletter-refresh`, `content-check`, and local-only `cms-dev-bootstrap`, `cms-seed-drafts`, `cms-dev-fixtures`. |
| CI | Compose validation of `deploy/cms`; smoke test of `/our-story`, `/roadmap`, `/blog` and a 404. Playwright runs at 1440, 768 and Pixel 7. |

## Upgrade

1. Backup: `docker exec james-demo node dist/cli.mjs backup /data/backups/pre-0.2.0.sqlite`
   (and copy it off the server).
2. Publish the image: *Release image* workflow with `v0.2.0`.
3. Portainer → `james-demo` → `JAMES_TAG=v0.2.0` → *Update the stack*. Leave `JAMES_CMS_PROVIDER=none`
   and `NEWSLETTER_PROVIDER=local` for the first deploy.
4. Check `/api/v1/health/ready` → `"schemaVersion": 2`, `"journal": "not_configured"`,
   `"newsletter": "local"`; open `/`, `/our-story`, `/roadmap`, `/blog`, `/demo/`; submit one test signup.
5. Later, independently: journal CMS (`docs/content-workflow.md`) and Brevo (`docs/brevo-setup.md`),
   each enabled by stack variables + *Update the stack*.

Have the updated privacy notice reviewed before promoting the waiting list (it now names Brevo).

## Rollback

- Before Brevo/CMS are enabled: set `JAMES_TAG=v0.1.0`. v0.1.0 refuses the schema-2 database, so
  stop, restore `pre-0.2.0.sqlite` (procedure in `docs/operations.md`), start. Export signups made
  since the upgrade first (`waitlist-export`) — they are not in the backup.
- Brevo only: `NEWSLETTER_PROVIDER=local` + *Update the stack* (queue kept, nothing sent).
- Journal only: `JAMES_CMS_PROVIDER=none` (blog shows its empty state; article URLs 404).

## Verification done in development

See the v0.2 section of `docs/handover.md`.
