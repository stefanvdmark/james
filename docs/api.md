# API (v1)

All endpoints are under `/api/v1`, JSON, same origin as the frontends. Schemas live in
`packages/shared/src/schemas.ts`. `POST` requests must send `Content-Type: application/json`
and an allowed `Origin` header (else `403 forbidden_origin`). Errors: `{ "error": code, "message": text }`.

"Context" endpoints resolve the caller's vessel context: the demo session cookie
(`james_demo`) in demo mode, or the onboard auth cookie (`james_auth`) in onboard mode.
Without it they return `401`.

## Public

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Liveness: `{status, mode, version, uptimeSec}` |
| GET | `/health/ready` | Readiness: database check, schema version, source status (reported, not required), AI availability. 503 if the DB fails. |
| GET | `/config` | `PublicConfig`: mode, version, AI availability + reason, waitlist enabled, operator details, OpenCPN link (onboard), `newsletter.confirmationEmail`, demo scenarios |

Readiness also reports `journal` (`ok` · `not_configured` · `unavailable`) and `newsletter`
(`local` · `brevo` · `misconfigured` · `invalid`) in demo mode — no counts, addresses or secrets.

## Public content (demo/public mode only)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/content/roadmap` | `PublicRoadmap` from `content/roadmap.json`; `relatedPost` only for articles published for James |
| GET | `/content/articles?limit=1..6` | `{status, stale, articles: ArticleSummary[]}` — latest published James articles |

Server-rendered HTML (outside `/api`): `/our-story`, `/roadmap`, `/blog` (`?page=`, `?category=`),
`/blog/<slug>` (404 when unknown/unpublished, 503 when the CMS is unreachable and nothing is cached),
`/blog/rss.xml`, `/sitemap.xml`, `/robots.txt`.

## Demo mode only (404 in onboard mode)

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| POST | `/demo/session` | `{}` | Creates (or reuses) the visitor's session and sets the cookie. 503 `demo_full`, 429 `rate_limited`. |
| GET | `/demo/preview` | — | Baseline snapshot for the landing page preview (no session, cached 30 s) |
| POST | `/demo/scenario` | `{scenarioId}` | `shore-power-lost` · `evening-at-anchor` · `sensor-connection-lost`. Resets the session. Returns a snapshot. |
| POST | `/demo/action` | `{action}` | `disconnect_shore`, `restore_shore`, `simulate_anchor_drag`, `reset_anchor`, `disconnect_fridge_sensor`, `restore_fridge_sensor`. 409 if not available now. |
| POST | `/demo/reset` | `{}` | Restores the baseline, clears events and conversation |
| POST | `/demo/advance` | `{seconds: 60\|300\|600}` | Moves simulated time forward |
| POST | `/waitlist` | see below | Only when `JAMES_WAITLIST_ENABLED` (never onboard) |

`POST /waitlist` body: `{ email, consentUpdates: true, consentVersion, pilotInterest?, name?, boatType?, equipment?, source?, website? }`.
`website` is a honeypot. Responses: `200 {ok:true}` only after the database write (identical
for new and already registered addresses), `400 {error:"invalid", message, field}`, `429`.

## Onboard mode only

| Method | Path | Body |
| --- | --- | --- |
| GET | `/auth/status` | — → `{authenticated}` |
| POST | `/auth/login` | `{password}` → sets `james_auth` (`HttpOnly; SameSite=Strict`) |
| POST | `/auth/logout` | `{}` |

## Context endpoints (both modes)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/state` | `StateSnapshot`: profile, all measurements with quality, derived facts/estimates/attention items, recent events, connections, scenario (demo) |
| GET | `/events?limit=100` | Newest first, bounded |
| GET | `/history?minutes=60&ids=a,b` | Sampled history `[[ts, value\|null], …]` per measurement |
| GET | `/assistant/summary` | Deterministic `LocalSummary` (no AI, works offline) |
| POST | `/assistant/ask` | `{question}` (≤ 500 chars) → `AssistantAnswer`: `{mode:"ai", text, citations, removedCitations, provider, model, generatedAt}` or `{mode:"unavailable", code, reason}` with code `disabled`, `not_configured`, `rate_limited`, `daily_cap`, `busy`, `timeout`, `provider_error`, `declined` |

## WebSocket `/ws`

Same cookie and origin rules (401/403 before upgrade, max 4 sockets per context). Server → client only:

```json
{ "type": "snapshot", "data": { /* StateSnapshot */ } }
{ "type": "heartbeat", "ts": "2026-12-01T12:00:00.000Z" }
{ "type": "session_expired" }
```

Snapshots are pushed on change, at most once per second; heartbeats every 10 s. The dashboard
treats 25 s of silence as a dead connection and reconnects with backoff.
