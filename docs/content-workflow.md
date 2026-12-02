# Content workflow: journal, story and roadmap

| Content | Where it lives | How a change goes live |
| --- | --- | --- |
| Journal articles (`/blog`, `/blog/<slug>`) | Ghost CMS (`deploy/cms`), Admin at `<GHOST_URL>/ghost/` | Publish in Ghost → visible on James within `JAMES_CMS_CACHE_TTL_SEC` (default 60 s) |
| Founder story (`/our-story`) | `content/our-story.md` | Commit → new image → redeploy |
| Roadmap (`/roadmap`, homepage preview) | `content/roadmap.json` | Commit → new image → redeploy |
| Homepage copy and pillar labels | `apps/site/src/content.ts` | Commit → new image → redeploy |
| Starter article drafts | `content/starter-posts/*.md` | Seeded into a *development* Ghost with `cms-seed-drafts` |

`pnpm cli content-check` validates the story, the roadmap and the starter drafts (also covered by the tests).

## Writing and publishing a James article

1. Sign in to Ghost Admin (`<GHOST_URL>/ghost/`) and create a post.
2. Fill in: title, **slug** (lower case, hyphens — it becomes `/blog/<slug>`), body, *Post settings →
   Excerpt*, *Feature image* + its **alt text**, author, and *Meta data* (meta title/description).
3. Tags:
   - add the internal tag **`#site-james`** — without it the article never appears on James;
   - add one or more category tags: `Anchoring`, `Connectivity`, `Energy`, `Development updates`.
4. Keep **Post access** on *Public* (members-only posts are never shown by James).
5. Only if the article was first published elsewhere (e.g. on Rumbline), set *Post settings →
   Canonical URL* to the original. James then points search engines there and leaves it out of its sitemap.
6. Preview inside Ghost Admin. James has no preview mode, so nothing unpublished can leak through it.
7. **Publish** (or **Schedule**). James shows it within one cache interval (default 60 s); a
   scheduled article appears after its time.

Unpublishing or deleting a post removes it from James (404) within the same interval.
Images: use Ghost's image upload; James only shows images from `JAMES_CMS_MEDIA_ORIGINS` (by default
the CMS origin), so images hot-linked from other sites are dropped.

Writing rules (from the brief): describe verified behaviour only; label planned features as
planned; never present automation as delivered; no invented incidents, places or dates.

## Editing the roadmap

Edit `content/roadmap.json` — the single source for `/roadmap` and the homepage preview:

```json
{
  "id": "energy-water-planning",          // stable, lower-case; used as #item-<id> anchor — don't rename
  "title": "Energy and water planning",
  "benefit": "What the owner gains, in one sentence.",
  "status": "next",                        // available_in_demo | in_development | next | exploring
  "scope": "Scope, dependencies and what is NOT included.",
  "relatedPostSlug": "from-watching-batteries-to-managing-energy-onboard"   // or null
}
```

- Order in the file = order on the page within each status group.
- `available_in_demo` only for things the public demo shows; `in_development` only when the code
  exists in this repository. Website features count as shipped only after they are deployed.
- `relatedPostSlug` is linked only while that article is published for James; otherwise the link
  is silently omitted (never a 404).
- Update **`lastReviewed`** (YYYY-MM-DD) whenever you review the list. The page shows this date; it is
  never generated from today's date.
- Run `pnpm test` (or `pnpm cli content-check`) before committing; invalid statuses or duplicate
  ids fail validation.

## Editing the founder story

`content/our-story.md`: frontmatter (`title`, `author`, `description` for search/social, `lastEdited`)
plus Markdown body. Keep it to the agreed facts (see the brief) and 450–650 words (tested). No
portrait or boat photo is shown until an authorised image exists.

### Why story and roadmap are files, not CMS entries

- Ghost has no custom fields, so a roadmap item (status, benefit, scope, related link) would have to
  be squeezed into free text — and then it couldn't be validated.
- Roadmap statuses must match repository evidence; keeping them in the repository means a status
  change is reviewed together with the code that justifies it.
- `/our-story` and `/roadmap` keep working when the CMS is not deployed or down.

The trade-off: edits need a commit and a redeploy instead of a CMS click.

## Local development CMS

```bash
cp deploy/cms/local.env.example deploy/cms/.env.local
```

```bash
docker compose -f deploy/cms/compose.yaml --env-file deploy/cms/.env.local up -d
```

When Ghost answers on http://localhost:2368, create the owner, a private site, members off and the
"James website" integration (prints development keys; keep them out of Git):

```bash
GHOST_DEV_OWNER_EMAIL=you@example.com GHOST_DEV_OWNER_PASSWORD='a-long-unique-password' pnpm cli cms-dev-bootstrap > deploy/cms/.env.keys
```

Seed the three starter articles as **drafts** (explicit, idempotent, local Ghost only — the command
refuses other hosts unless `--allow-host` names a non-production development server):

```bash
set -a; . deploy/cms/.env.keys; set +a; pnpm cli cms-seed-drafts
```

Optional cross-site isolation dataset (`xsite-…` posts for James, Rumbline, legacy, draft,
scheduled, members-only):

```bash
pnpm cli cms-dev-fixtures
```

Then run James with `JAMES_CMS_PROVIDER`, `JAMES_CMS_URL` and `JAMES_CMS_CONTENT_API_KEY` from
`.env.keys` (never the admin key) and open http://localhost:8080/blog.

Seeding never runs automatically, and never on production start-up.

## Production CMS (Portainer)

See `docs/portainer.md` → *Journal CMS stack*. In short: separate stack from `deploy/cms/compose.yaml`
with its own `cms.env` values, a hostname for Ghost Admin on the reverse proxy, then in Ghost Admin:
create the owner, *Settings → General → Make this site private* (James is the public frontend),
*Settings → Membership → Subscription access: Nobody*, delete the sample post, and *Settings →
Integrations → Add custom integration “James website”* → copy the **Content API key** into the James
stack (`JAMES_CMS_CONTENT_API_KEY`), `JAMES_CMS_URL=<GHOST_URL>`, `JAMES_CMS_PROVIDER=ghost`, then
redeploy James. Publish the starter articles by hand after review (they are drafts in the repository;
`cms-seed-drafts` is for development CMSs only).

Backups: the `james-cms-db` (MySQL) and `james-cms-content` (images) volumes, e.g.
`docker exec james-cms-db sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" ghost' > ghost-$(date +%F).sql`
plus a tar of the content volume. Ghost Admin also offers *Settings → Labs → Export*.

## Cache behaviour

| Situation | Result |
| --- | --- |
| Within `JAMES_CMS_CACHE_TTL_SEC` | Served from memory |
| After the TTL | Refetched; edits, new posts and unpublishing show up |
| CMS down, earlier good result ≤ `JAMES_CMS_STALE_MAX_HOURS` old | Last good public result |
| CMS down, nothing cached | `503` page "The journal is temporarily unavailable" (rest of site unaffected) |
| CMS says "not found" | `404` (never replaced by an older cached copy) |
| No CMS configured | `/blog` shows an intentional empty state; article URLs 404 |

The cache is in memory (restart = empty) and holds only published, public content.
