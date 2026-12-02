# Operations

## Configuration

All configuration is environment variables, validated at start-up (invalid values stop the
process with exit code 78 and a clear message). Secrets are never committed: use a local
`.env`, a Compose `--env-file` outside Git, or Portainer stack variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `JAMES_MODE` | `demo` | `demo` or `onboard` |
| `JAMES_PORT` / `JAMES_HOST` | `8080` / `0.0.0.0` | Listen address (container internal) |
| `JAMES_DATA_DIR` | `./data` (`/data` in image) | SQLite database location (persistent volume) |
| `JAMES_PUBLIC_ORIGIN` | — | e.g. `https://meetjames.rumbline.eu`; allowed origin for POST/WebSocket |
| `JAMES_ALLOWED_ORIGINS` | — | Extra allowed origins (comma separated; dev servers) |
| `JAMES_TRUST_PROXY` | off | Number of proxy hops (`1`), `true`, or a comma list of proxy IPs/CIDRs |
| `JAMES_COOKIE_SECURE` | `auto` | `auto` sets `Secure` when the request arrived over HTTPS (needs trust proxy) |
| `JAMES_LOG_LEVEL` | `info` | JSON logs to stdout; no per-request access logs |
| `JAMES_OPERATOR_NAME`, `JAMES_CONTACT_EMAIL` | — | Shown in the privacy notice. **Required before promoting the waiting list.** |
| `JAMES_HISTORY_SAMPLE_SEC` / `JAMES_HISTORY_RETENTION_MIN` | 30 / 90 (demo), 1560 (onboard) | Bounded in-memory history |
| `JAMES_EVENT_RETENTION_COUNT` / `_DAYS` | 100 (demo), 2000 (onboard) / 30 | Bounded event history (onboard persisted) |
| `JAMES_DEMO_MAX_SESSIONS` | 200 | Concurrent demo sessions |
| `JAMES_DEMO_IDLE_MINUTES` / `JAMES_DEMO_MAX_AGE_HOURS` | 30 / 4 | Session expiry |
| `JAMES_DEMO_SESSIONS_PER_IP_PER_HOUR` | 30 | New sessions per IP |
| `JAMES_DEMO_STALE_AFTER_SEC` | 45 | Fridge sensor freshness threshold in the demo |
| `JAMES_WAITLIST_ENABLED` | `true` | Demo mode only; always off onboard |
| `JAMES_WAITLIST_IP_LIMIT` / `_IP_WINDOW_MIN` / `_GLOBAL_HOURLY` | 5 / 15 / 300 | Signup rate limits |
| `JAMES_AI_ENABLED` | `true` | Operator switch for live AI |
| `JAMES_AI_PROVIDER` | `anthropic` | `anthropic` or `none` |
| `ANTHROPIC_API_KEY` | — | Provider key (server side only). Without it AI is "not configured". |
| `JAMES_AI_MODEL` | `claude-opus-5-5` | Model id |
| `JAMES_AI_EFFORT` | `low` | `low`/`medium`/`high` (thinking depth and token spend) |
| `JAMES_AI_FALLBACKS` | `default` | Server-side refusal fallback (`off` to disable) |
| `JAMES_AI_TIMEOUT_MS` | 25000 | Per-request timeout |
| `JAMES_AI_MAX_OUTPUT_TOKENS` / `_MAX_CONTEXT_CHARS` / `_MAX_HISTORY_TURNS` | 2000 / 16000 / 4 | Bounded request size |
| `JAMES_AI_SESSION_LIMIT_PER_HOUR` / `_IP_LIMIT_PER_HOUR` | 12 / 30 | Per-visitor limits |
| `JAMES_AI_DAILY_CAP` | 300 | Global requests per UTC day, persisted in SQLite |
| `JAMES_AI_MAX_CONCURRENCY` | 3 | Parallel provider calls |
| `JAMES_AI_BASE_URL` | — | Override API base URL (testing/proxies) |
| `JAMES_CONTENT_DIR` | `content/` (`/app/content` in image) | Story, roadmap and starter drafts |
| `JAMES_CMS_PROVIDER` | `none` | `none` or `ghost` (journal). Demo/public mode only. |
| `JAMES_CMS_URL` / `JAMES_CMS_CONTENT_API_KEY` | — | Ghost URL and its **read-only Content API key** (never an Admin key; rejected) |
| `JAMES_CMS_SITE_TAG` | `hash-site-james` | Internal tag slug that marks James articles |
| `JAMES_CMS_MEDIA_ORIGINS` | origin of `JAMES_CMS_URL` | Image origins allowed in articles and the CSP |
| `JAMES_CMS_TIMEOUT_MS` / `_CACHE_TTL_SEC` / `_STALE_MAX_HOURS` | 4000 / 60 / 24 | CMS timeout; refresh interval (bounds how fast publish/unpublish shows); stale-on-error window |
| `NEWSLETTER_PROVIDER` | `local` | `local` or `brevo` (waiting-list sync). See `docs/brevo-setup.md`. |
| `BREVO_API_KEY`, `BREVO_LIST_ID`, `BREVO_OPT_IN_MODE` (`double`), `BREVO_DOI_TEMPLATE_ID`, `BREVO_DOI_REDIRECT_URL`, `BREVO_ATTRIBUTE_MAP`, `BREVO_TIMEOUT_MS` (10000), `BREVO_MAX_ATTEMPTS` (8) | | Brevo settings; problems are reported (log, readiness, `newsletter-status`), never fatal |
| Onboard: `JAMES_ONBOARD_PASSWORD_HASH`, `JAMES_ONBOARD_SESSION_HOURS`, `JAMES_VESSEL_PROFILE_FILE`, `JAMES_MAPPING_FILE`, `JAMES_SIGNALK_URL`, `JAMES_SIGNALK_TOKEN`, `JAMES_HA_URL`, `JAMES_HA_TOKEN`, `JAMES_OPENCPN_URL` | | See `deploy/onboard/README.md` |

## AI budget controls

Public inference is protected in layers (all in `apps/core/src/assistant/service.ts`):

1. Operator switch `JAMES_AI_ENABLED=false` (restart to apply) or no key → AI unavailable; the demo stays fully usable with the local status summary.
2. Per demo session and per IP hourly limits.
3. Concurrency limit; extra requests get "busy" immediately (no queue).
4. **Persistent global daily cap** reserved atomically in SQLite *before* each call (failed calls count too).
5. Timeout, question ≤ 500 chars, bounded context (`_MAX_CONTEXT_CHARS`), bounded history and output tokens.

Worst-case daily spend ≈ `JAMES_AI_DAILY_CAP × (max input + max output tokens) × price`. With the
defaults (~6k input tokens incl. system prompt, ≤ 2k output) check current model prices before
raising the cap. Inspect usage with the CLI: `ai-usage`. Use a provider key dedicated to this
service with a spend limit set in the provider console as an additional backstop.

## Operator CLI

Inside the container (`docker exec <container> node dist/cli.mjs <command>`), or `pnpm cli <command>` locally:

| Command | |
| --- | --- |
| `waitlist-count` | Number of signups |
| `waitlist-export [--out FILE]` | CSV export (file mode 600; formula-injection safe) |
| `waitlist-delete <email>` | Erase one signup (case-insensitive) |
| `backup <FILE>` | Consistent online SQLite backup |
| `ai-usage` | Today's AI requests and tokens |
| `hash-password` | Create `JAMES_ONBOARD_PASSWORD_HASH` (reads stdin or prompts without echo) |
| `revoke-sessions` | Sign out all onboard browsers |
| `check-mapping <FILE>` | Validate an onboard mapping |
| `newsletter-status [--json]` | Brevo configuration problems and queue counts (no addresses, no secrets) |
| `newsletter-backfill [--apply] [--consent-version V] [--limit N]` | Queue existing signups for Brevo; dry run unless `--apply` |
| `newsletter-retry [--failed] [--uncertain]` | Re-queue failed (and, explicitly, uncertain) rows |
| `newsletter-refresh` | Mark confirmed double opt-ins from Brevo's contact data |
| `content-check` | Validate story, roadmap and starter drafts |
| `cms-dev-bootstrap`, `cms-seed-drafts`, `cms-dev-fixtures` | Local development Ghost only (see `docs/content-workflow.md`) |

There is deliberately **no** HTTP endpoint for exporting or administering the waiting list.

Example export to the host:

```bash
docker exec james-demo node dist/cli.mjs waitlist-export > waitlist-$(date +%F).csv
```

## Waiting list and consent

- Stored per signup: normalised email (lower case), created time, consent flag, **consent text
  version** (`WAITLIST_CONSENT_VERSION` in `packages/shared/src/schemas.ts`), consent time, pilot
  preference, optional name/boat type/equipment, bounded source label.
- When the consent wording changes, update the text **and** bump the version. Old signups keep the
  version they agreed to; the form rejects submissions from stale pages.
- Duplicate submissions return the same success response and do not modify the existing record.
- E-mail goes out only through Brevo when `NEWSLETTER_PROVIDER=brevo` (double opt-in by default);
  see `docs/brevo-setup.md`. Pilot interest is stored separately and is not newsletter consent.
- Consent `2026-12-01.v1` signups were promised "no marketing platforms" and are excluded from
  `newsletter-backfill` unless explicitly included. Erasure (`waitlist-delete`) also removes sync
  history; delete the Brevo contact by hand when the command says it was synchronised.
- The waiting list is never part of demo sessions or AI context.

## Building and publishing images

Fetching a Compose file from Git (Portainer) is **separate** from building and publishing the
image. A Compose file that references a tag that does not exist in the registry is not a working
deployment.

**Local build** (runs before any registry exists):

```bash
docker build -t james:local --build-arg JAMES_VERSION=0.2.0 .
```

Then set `JAMES_IMAGE=james` and `JAMES_TAG=local` in the Compose env file.

**Multi-arch build** (amd64 + arm64, needs Docker Buildx; QEMU for the foreign arch):

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/stefanvdmark/james:v0.2.0 --push .
```

**Via CI (recommended):** GitHub Actions → *Release image* → *Run workflow* with an explicit version
(e.g. `v0.2.0`, must match `package.json`). It runs all checks, then (after approval if the
`release` environment has required reviewers) builds `linux/amd64` + `linux/arm64` and pushes
`ghcr.io/<owner>/james:<version>` and `:sha-<commit>`. There is no `latest` tag. If the package
is private, the server needs `docker login ghcr.io` with a read-only token.

## Reverse proxy and public port

James listens on one port (container `8080`). The demo Compose file publishes it on
`127.0.0.1:${JAMES_HOST_PORT:-8081}` so only the reverse proxy on the same host can reach it.
(If the proxy runs as a container on a Docker network, attach James to that network instead
and drop the port mapping.)

Proxy requirements, whatever the product:

- Route `meetjames.rumbline.eu` (all paths) to `http://127.0.0.1:8081`.
- Terminate TLS; redirect HTTP to HTTPS.
- Pass `Host`, `X-Forwarded-For`, `X-Forwarded-Proto`; set `JAMES_TRUST_PROXY=1` (one hop).
- Support WebSocket upgrade on `/api/v1/ws` (`Upgrade`/`Connection` headers, read timeout ≥ 60 s;
  James sends a heartbeat every 10 s).
- Optional: request body limit 32 KB on `/api/`.

nginx sketch:

```nginx
location / {
  proxy_pass http://127.0.0.1:8081;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection $connection_upgrade;  # map $http_upgrade → upgrade/close
  proxy_read_timeout 75s;
}
```

Caddy: `meetjames.rumbline.eu { reverse_proxy 127.0.0.1:8081 }` (WebSockets work by default).

DNS, certificates and the proxy itself were **not** changed as part of this milestone.

## Backup and restore

The only persistent state is the volume mounted at `/data` (`james.sqlite` + WAL files).

Backup (online, consistent):

```bash
docker exec james-demo node dist/cli.mjs backup /data/backups/james-$(date +%F).sqlite
```

```bash
docker cp james-demo:/data/backups/james-$(date +%F).sqlite ./
```

Restore:

```bash
docker compose -f deploy/demo/compose.yaml --env-file demo.env stop
```

```bash
docker run --rm -v james-demo-data:/data -v "$PWD":/backup alpine sh -c "rm -f /data/james.sqlite-wal /data/james.sqlite-shm && cp /backup/james-2026-12-01.sqlite /data/james.sqlite && chown 1000:1000 /data/james.sqlite"
```

```bash
docker compose -f deploy/demo/compose.yaml --env-file demo.env start
```

Schedule backups with the host's cron/systemd timer and copy them off the server.

## Upgrades, migrations and rollback

- The database has ordered, append-only migrations (`apps/core/src/db/database.ts`) recorded in
  `schema_migrations`. A release applies newer migrations on start.
- A release **refuses to start** on a database written by a newer schema (exit 78). Rolling back to
  an older image is therefore only safe if no migration ran in between; otherwise restore the backup
  taken before the upgrade.
- v0.1.0 has schema version 1; **v0.2.0 has schema version 2** (adds `newsletter_sync`,
  `newsletter_attempts`, `newsletter_backfill_runs`; existing rows untouched; nothing is backfilled).
  Back up before upgrading — rolling back to v0.1.0 needs that backup.

Procedure: take a backup → change `JAMES_TAG` to the new explicit version → redeploy → check
`/api/v1/health/ready`. Rollback: set `JAMES_TAG` back to the previous version; if the start log says
the schema is too new, stop, restore the pre-upgrade backup, start again.

## Health and logs

- Liveness `GET /api/v1/health`; readiness `GET /api/v1/health/ready` (used by the image HEALTHCHECK).
- Logs: JSON on stdout, bounded by the Compose `json-file` options (10 MB × 3 for the demo).
- Graceful shutdown on SIGTERM: closes sockets, stops adapters, closes the database (forced exit after 10 s).
