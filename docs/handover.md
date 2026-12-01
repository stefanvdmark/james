# Handover — James v0.1

## What works

- **Landing page** (`/`): positioning, two CTAs, three benefits, a live preview rendered with the real
  dashboard components from the simulator baseline, local-first/optional-AI explanation, a clear
  split between *in the demo today*, *built, being tested on board* and *planned*, honest status, FAQ,
  "A Rumbline product", privacy notice (`/privacy/`), 404 page. English only. No tracking, no external
  fonts or scripts.
- **Waiting list**: validated form (email + explicit update consent; separate optional pilot interest;
  optional name/boat/equipment), honeypot, per-IP and global rate limits, field limits, origin check,
  idempotent duplicate handling that reveals nothing, success shown only after the database write,
  persistence in SQLite with consent version/time, operator CLI for CSV export/deletion/backup.
- **Demo** (`/demo/`): fictional *Saltwind*, overview / energy / water / events / system health /
  assistant, three deterministic scenarios with actions, skip-ahead and reset, per-visitor isolated
  sessions (cookie, origin checks, idle + absolute expiry, caps, cleanup), live updates over WebSocket,
  disconnected/stale/empty/loading states, technical view, keyboard-accessible charts with table views.
- **Onboard mode**: password-protected read-only dashboard, Signal K + Home Assistant read adapters
  (auth, initial state, subscriptions, reconnect/backoff, freshness, unavailable handling), configurable
  mapping with one authoritative source per measurement and ignored mirrors, persisted bounded events,
  optional OpenCPN link, no simulated fallback, works offline.
- **Assistant**: provider-independent interface; Anthropic provider (official SDK, `claude-opus-5-5`,
  low effort, optional server-side refusal fallback); per-request context with source ids, timestamps
  and quality flags; validated citations; local status summary when AI is unavailable; full budget
  controls.
- **Delivery**: lockfile, `.env.example`, `.gitignore`, `.dockerignore`, multi-stage Dockerfile
  (non-root, read-only-compatible, health check, graceful shutdown), demo and onboard Compose files,
  CI and a manual multi-arch release workflow, documentation.

## Assumptions and decisions

- The working directory was an empty `james` repository, so James was built here, independent of any
  Rumbline application.
- Node **24.23.0** (Active LTS) pinned in `.nvmrc`, `engines` and the Dockerfile; pnpm 10.28.0.
- SQLite via `better-sqlite3` (mature; compiled from source on install — needs python3/make/g++).
- Fastify for HTTP/WebSocket, zod for runtime validation, React 19 + Vite 8, Vitest, Playwright.
- AI provider: Anthropic Claude (`claude-opus-5-5`, effort `low` for short chat answers). Context is
  supplied per request instead of a model-driven tool loop: simpler, cheaper and deterministic; the
  "capabilities" are server-side read functions with validated inputs.
- The anchor alarm in the demo is produced by the simulator in the same notification format as the
  Signal K anchor alarm plugin, labelled "Simulated".
- Demo stale threshold for the fridge sensor is 45 s (configurable) so the scenario can be followed
  without waiting long; "Skip ahead" moves simulated time.
- Duplicate signups keep the original record (an unverified resubmission cannot change someone
  else's entry). Honeypot hits get a generic 400, never a fake success.
- Image name defaults to `ghcr.io/stefanvdmark/james`; override with `JAMES_IMAGE`.
- Onboard default host port 8090 (Zigbee2MQTT's frontend commonly occupies 8080).
- Password hash uses `:` separators so it survives Compose/Portainer `$` interpolation.
- No financial projections, prices, testimonials, customer numbers or guarantees are used anywhere.

## Completed checks (this environment)

| Check | Result |
| --- | --- |
| `pnpm typecheck` (all 4 packages) | passed |
| `pnpm lint` | passed (0 problems) |
| `pnpm test` — 6 files, 54 tests | passed |
| `pnpm build` | passed |
| `pnpm test:e2e` — 14 Playwright tests (desktop 1440 + Pixel 7 mobile) | passed |
| Manual screenshots at 390 / 768 / 1440 px | no horizontal overflow, no console errors |
| `docker compose config` for demo and onboard (with example env) | valid; missing `JAMES_TAG` is rejected |
| `docker build` (linux/amd64) | succeeded (≈392 MB) |
| Container smoke test (read-only rootfs, cap-drop ALL, no-new-privileges) | non-root `node` user, readiness OK, landing/demo served, signup persisted across restart, SIGTERM exit 0 in ~0.2 s, CLI export works, Docker health `healthy` |
| Onboard container with `--network none` | demo endpoints 404, auth required, data missing/disconnected (not simulated), AI fails cleanly, local summary works |

Test coverage includes: scenario progression, reset, determinism, two simultaneous isolated sessions
(engine, REST, WebSocket, browser), session expiry/caps; missing/zero/stale/unavailable; replayed old
data after reconnect; clock skew; authoritative-source/mirror handling; event dedupe and bounds;
Signal K and Home Assistant initial state, auth success/failure, disconnect, reconnect and resubscribe;
waiting-list persistence after restart, duplicates, invalid input, honeypot, oversize bodies, rate
limits, CLI export/delete/backup; assistant context isolation, no waiting-list data in context,
citation validation, disabled/not-configured provider, timeout, persistent daily cap, per-session and
concurrency limits; Anthropic provider request shape and error mapping through the real SDK against a
mock HTTP API; demo-only endpoints rejected in onboard mode; private endpoints rejected without auth;
onboard data flow with the AI provider unreachable; newer-schema refusal.

## Not verified — and how to verify

| Item | Why | How |
| --- | --- | --- |
| **Real AI provider call** | No API key in this environment; tested only via a mock API server | Set `ANTHROPIC_API_KEY`, run `pnpm start:demo`, ask "What changed when shore power disappeared?" after disconnecting shore power; check citations. |
| **Real Signal K / Home Assistant** | No access to the boat's Pi; tested with mock servers | Follow `deploy/onboard/README.md`, then check System health → technical view. |
| **arm64 image** | No QEMU/binfmt in this sandbox; only amd64 was built | Release workflow, or `docker buildx build --platform linux/arm64 -t james:arm64 --load .` on a machine with QEMU or on the Pi itself. |
| **CI workflows** | Not run on GitHub from here | Push the branch and check the *CI* workflow; run *Release image* manually when ready. |
| **Reverse proxy, DNS, TLS, Portainer** | Out of scope; nothing deployed | See `docs/operations.md` and `docs/portainer.md`. |
| **Screen readers** | Semantics and keyboard paths were built and checked in code/tests, no assistive-technology session | Test with VoiceOver/NVDA before launch. |

Note on local builds: in this sandbox, Docker Hub rate-limited one base-image pull; the identical
locally cached `node:24-bookworm-slim` (24.23.0) was tagged as `node:24.23.0-bookworm-slim` to build.
The Dockerfile itself is unchanged.

## Known limitations

- Measurement history is in memory (bounded): charts restart empty after an onboard restart; events persist.
- Home Assistant sensors that only report on change need generous `staleAfterSec` values.
- Signal K self-context: deltas for other vessels are ignored; multiple values per path from different
  `$source`s are not merged (the last update wins).
- Demo sessions live in one process's memory (single instance); horizontal scaling would need shared state.
- The privacy notice is a draft without operator details; it needs review before launch.
- No emails are sent; no unsubscribe flow exists yet (deletion via CLI).
- Onboard auth is a single shared password (no user accounts); intended for the boat's private network only.
- The assistant answers in English only; conversation memory is kept per session (bounded) and cleared on reset.
- The dashboard has a light theme only.

## Operator configuration needed for deployment

1. Publish the image (release workflow with `v0.1.0`) or build on the server.
2. Set `JAMES_OPERATOR_NAME` and `JAMES_CONTACT_EMAIL` (**missing** — not invented) and review the privacy text.
3. DNS + TLS for `meetjames.rumbline.eu`, reverse-proxy route with WebSocket support, `JAMES_TRUST_PROXY=1`.
4. Decide on live AI: dedicated `ANTHROPIC_API_KEY` with a provider-side spend limit and `JAMES_AI_DAILY_CAP`.
5. Backups of the `james-demo-data` volume.
6. Onboard: vessel profile, mapping, password hash, Signal K/HA tokens (see `deploy/onboard/README.md`).
