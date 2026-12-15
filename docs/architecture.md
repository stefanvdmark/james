# Architecture

## Overview

```
 Browser ──HTTPS──▶ reverse proxy ──HTTP──▶ James container (one port, 8080)
                                              ├─ /            landing page (static, apps/site)
                                              ├─ /demo/       dashboard (static, apps/dashboard)   [demo]
                                              ├─ /            dashboard                            [onboard]
                                              ├─ /our-story, /roadmap, /blog[/slug], /sitemap.xml, /blog/rss.xml
                                              │               server-rendered content pages        [demo/public only]
                                              ├─ /api/v1/*    REST
                                              └─ /api/v1/ws   WebSocket (live snapshots)
                                              │
                                     James Core (apps/core, Fastify, one Node process)
                                      ├─ state      VesselStateStore: normalised measurements, quality, events, history
                                      ├─ adapters   simulator (demo) · Signal K + Home Assistant (onboard, read-only)
                                      ├─ events     transition rules (shore power, battery, water, fridge, freshness, connections)
                                      ├─ derived    facts and estimates calculated in code (with assumptions)
                                      ├─ assistant  provider interface, Anthropic provider, retrieval, budgets, local summary
                                      ├─ waitlist   signup service + operator CLI
                                      ├─ newsletter outbox + Brevo adapter + worker (optional)   [demo/public only]
                                      ├─ content    story/roadmap files, Ghost journal adapter + cache, SSR [demo/public only]
                                      └─ SQLite     /data/james.sqlite (waiting list, AI usage, onboard auth + events)
```

Frontend assets and the API share one origin and one port. There is no separate database
or cache service. The optional journal CMS (Ghost, `deploy/cms`) is a separate stack that James
reads over HTTPS; Brevo is an external API. Neither exists in onboard mode, and neither is in the
local monitoring or alarm path.

## UI components and styling

- `apps/site` and `apps/dashboard` share `packages/ui` (`@james/ui`): shadcn/ui components
  (new-york-v4 sources, MIT, copied in and adapted — button, badge, card, alert, input, label,
  textarea, checkbox, collapsible, accordion, table, progress) on Radix primitives, with
  the James palette in `packages/ui/src/theme.css` (Tailwind CSS 4, built by `@tailwindcss/vite`).
- Page layout (hero, sections, pillars, prose, charts, power flow, header/footer grids) is still
  hand-written CSS (`apps/site/src/site.css`, `apps/dashboard/src/styles.css`), imported into the
  cascade layer `legacy`, which sits below Tailwind's `components` and `utilities` layers:
  `@layer theme, base, legacy, components, utilities`. `legacy-base.css` restores the browser
  typography defaults that Tailwind's preflight removes, so that layout CSS renders as before.
- The server-rendered content pages ship no JavaScript, so they use only static markup
  (`buttonVariants`, `Badge`, `Card`); Radix behaviour (accordion, checkbox, collapsible) is used
  only on the client-rendered homepage and dashboard.
- Stable test hooks kept on purpose: `.j-tile`, `.j-tile-label`, `.j-event`, `.j-health-row`,
  `.s-preview`, `.s-prose`, the pillar ids and `#waitlist`.

## Public content (v0.2)

- Content pages are rendered on the server with React (`renderToStaticMarkup`) from components in
  `apps/site/src/pages/content.tsx`, inserted into `apps/site/content.html` — a Vite-built shell that
  links the hashed site CSS. Each route sets its own title, description, canonical and Open Graph
  tags. Unknown articles return HTTP 404; a CMS outage without cache returns 503.
- Journal: `content/ghost.ts` (filtered Content API queries + per-post re-checks), `content/journal.ts`
  (TTL cache, stale-on-error, request coalescing), `content/sanitize.ts` (allow-list). Decision and
  isolation model: `docs/cms-decision.md`.
- Story and roadmap: `content/our-story.md`, `content/roadmap.json` (zod schema in `packages/shared`).
- Newsletter: `newsletter/config.ts` (non-fatal validation), `newsletter/brevo.ts` (API client),
  `newsletter/sync.ts` (outbox worker). Details: `docs/brevo-setup.md`.

## Data ownership

| Owner | Owns |
| --- | --- |
| **James** | Vessel profile, normalised state, bounded event history, connection health, explanatory context, waiting list |
| **Signal K** | Nautical telemetry and the anchor alarm (plugin). James subscribes read-only and shows its notifications. |
| **Home Assistant** | Its devices, automations and notification delivery. James reads mapped entity states read-only. |

Each measurement has exactly **one authoritative adapter** (`deploy/onboard/mapping.example.json`).
The store rejects updates from any other adapter (`not_authoritative`), and mirrored Home
Assistant entities are listed under `homeassistant.mirrors` and ignored. A measurement mapped
to two sources is a configuration error. This prevents duplicate events from mirrored entities.

## Measurement model

Every measurement (`packages/shared/src/measurements.ts`) has a canonical unit (SI, following
Signal K: ratio, V, A, W, K, m/s, m, bool) and carries `source`, `observedAt` (source time),
`receivedAt` (James receipt time), `quality`, `reason` and `ageSec`.

| Quality | Meaning |
| --- | --- |
| `ok` | Fresh value from the authoritative source |
| `stale` | A value exists but was not refreshed within `staleAfterSec`, or the source connection is down (`source_disconnected`). Shown greyed and labelled, never green. |
| `unavailable` | The source reports it has no valid value (HA `unavailable`/`unknown`, Signal K `null`) |
| `missing` | Never received (`never_received`) or not configured (`not_configured`) |

Zero is a normal `ok` value.

**Freshness rules** (`apps/core/src/state/store.ts`):

- Liveness uses **receipt time**. A measurement's freshness time is
  `min(receivedAt, observedAt)` when the source timestamp is plausible (not more than 5 s in
  the future; otherwise receipt time is used — clock skew protection).
- A replayed observation (same or older `observedAt`, e.g. the full state Signal K sends after
  reconnecting) is ignored, so **old cached data never looks fresh after a reconnect**.
- When an adapter disconnects, all its measurements become `stale/source_disconnected` at once
  and one `connection_lost` event is created (no per-sensor flood).

**History** is a bounded ring per context (default 30 s samples; 90 min in demo, 26 h onboard).
Only fresh values are recorded; gaps stay gaps.

**Events** are bounded (`JAMES_EVENT_RETENTION_COUNT`, onboard also `JAMES_EVENT_RETENTION_DAYS`
and persisted in SQLite). They are created by transition rules, not by polling, and the first
observation after start never creates an event. Events capture the related readings at the
time, including the value *before* the change (used by the assistant to explain "what changed").

## Demo

- `DemoSessionManager` gives each visitor an isolated context: own store, own deterministic
  `ScenarioEngine`, own conversation. Opaque 256-bit session id in an `HttpOnly; SameSite=Lax`
  cookie (`Secure` behind HTTPS). REST and WebSocket resolve only that session.
- Limits: max sessions (LRU eviction of sessions idle > 5 min, otherwise 503), new sessions per
  IP per hour, idle expiry (30 min), absolute lifetime (4 h), max 4 sockets per session,
  periodic sweep.
- `ScenarioEngine` is a pure function of scenario baseline, integrated model state and
  simulated time (no randomness). Time moves only via `advanceTo`/`skip`, so tests are exact.
  Sixty minutes of history are back-filled on start so charts and estimates have data.
  Different sensors report at realistic rates (energy 2 s, tanks 10 s, Zigbee sensors 30 s).
- Anchor alarms in the demo are emitted by the simulator as Signal-K-style notifications and
  are flagged `simulated`. James has no anchor detection algorithm of its own.
- Reset/scenario switch rebuilds the session from the baseline: events and conversation are cleared.

## Onboard

- `OnboardRuntime` builds one store from the mapping, starts the configured adapters, ticks
  every second and persists events. Browser sessions get their own assistant conversation.
- `SignalKAdapter`: REST full model for initial state → WebSocket `subscribe=none` + explicit
  subscriptions for mapped paths and notification paths; Bearer token if configured; ping/pong
  liveness; exponential backoff with jitter; auth failures back off to the maximum.
- `HomeAssistantAdapter`: WebSocket API with long-lived token (`auth`), `get_states`,
  `subscribe_events: state_changed`, ping/pong, same reconnect policy. Unit conversion per mapping.
- Adapters only ever send read messages (tested).

## Assistant

- `AssistantProvider` interface (`assistant/provider.ts`); `AnthropicProvider` uses the official
  `@anthropic-ai/sdk` Messages API with `output_config.effort` and (optional) server-side
  refusal fallbacks. Replaceable by implementing one method.
- Narrow read capabilities with zod-validated inputs (`assistant/context.ts`): vessel profile,
  current status (measurements + computed facts), recent events, reference-note search.
  No tools that act, no filesystem, network, configuration, device or waiting-list access.
- Context is rebuilt from the caller's context on every request. Each item gets a source id
  (`[S1]…`) with timestamps and quality flags; reference notes are fenced and labelled as data.
  Returned citations are validated against the ids actually supplied; unknown ids are removed and
  counted. Output is rendered as React text nodes (no HTML).
- Numbers and estimates come from `state/derived.ts`. The assistant is outside alarm detection;
  model failures only produce an "unavailable" answer.
- Retrieval: BM25 over `##` sections of `fixtures/docs/*.md` (no vector DB).

## Security notes

- CSP `default-src 'self'` (no third-party scripts, fonts or analytics), `frame-ancestors 'none'`,
  `nosniff`, strict referrer policy.
- State-changing requests and WebSocket upgrades require an allowed `Origin` (same origin or
  `JAMES_PUBLIC_ORIGIN`/`JAMES_ALLOWED_ORIGINS`) and JSON bodies; body limit 16 KB.
- Onboard: scrypt password hash in the environment; server-side sessions store only a SHA-256 of
  the cookie token; `SameSite=Strict`; login rate limit. Integration tokens stay in the backend.
- Provider keys are only read server-side, never sent to the browser, and redacted from logs.
  Per-request access logs are disabled (bounded logs, no visitor IP logging).
- Container: non-root, read-only root filesystem, all capabilities dropped, no Docker socket.
