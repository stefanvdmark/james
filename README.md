# James

**Meet James. More time sailing. A better understanding of your boat.** James brings navigation,
anchor watch, energy and water into one onboard experience, with an assistant that helps explain
what needs attention, and keeps essential functions available without internet. *A Rumbline product.* Intended public address: `meetjames.rumbline.eu`
(demo at `/demo`).

v0.2 adds the founder story (`/our-story`), a public roadmap (`/roadmap`), a journal backed by a
self-hosted Ghost CMS (`/blog`), broader homepage positioning and optional Brevo sync for the
waiting list — see [docs/release-notes-0.2.0.md](docs/release-notes-0.2.0.md).

The v0.1 milestone delivered:

- **Landing page** (`/`) with a real product preview, honest status, FAQ, privacy notice and a
  working, persistent **waiting list**.
- **Interactive public demo** (`/demo/`): a fictional boat (*Saltwind*) with three
  deterministic scenarios (shore power lost, evening at anchor, sensor connection lost), all
  clearly labelled as simulated and isolated per visitor.
- **Onboard mode**: the same dashboard and core reading a real boat's Signal K server and
  Home Assistant **read-only**, behind a password, working without internet.
- **Optional AI assistant** (Claude via the official Anthropic SDK) that explains current
  readings with validated source citations, plus a deterministic **Local status summary**
  that always works.
- **Docker image, Compose files** (demo + onboard), CI and a manual multi-arch release workflow.

## Marine interface (v0.1, onboard)

`apps/marine-server` + `apps/marine-ui` + `packages/marine` are the **James Unified Marine
Interface**: a lightweight, read-only interface for the boat's Raspberry Pi that combines
OpenCPN (via the existing VNC desktop), native Signal K instruments, Hoeken's Anchor Alarm
status, Home Assistant sensors and the boat's applications. It is a separate service from the
v0.2 product below. Start at [docs/interface/README.md](docs/interface/README.md); install on
the Pi with [docs/interface/DEPLOYMENT.md](docs/interface/DEPLOYMENT.md). An experimental map of the equipment on board,
[My Boat](docs/interface/MY-BOAT.md), is included and off by default.

```bash
pnpm build:marine      # build UI + server bundle
pnpm package:marine    # release tarball for the Pi in dist/interface/
```

## Quick start (local demo, no paid services)

Requirements: Node.js **24.23.0** (see `.nvmrc`) and pnpm **10.28.0** (`corepack enable`).
A C/C++ toolchain (python3, make, g++) is needed once to compile the SQLite binding.

```bash
corepack enable
```

```bash
pnpm install
```

```bash
pnpm build
```

```bash
pnpm start:demo
```

Open http://localhost:8080 (landing page) and http://localhost:8080/demo/ (demo). Data is
stored in `./data/james.sqlite`. To enable live AI answers, copy `.env.example` to `.env`
and set `ANTHROPIC_API_KEY`; without it the demo shows the local status summary.

### Or with Docker (no Node needed)

```bash
docker build -t james:local .
```

```bash
docker run --rm -p 8080:8080 -v james-local-data:/data james:local
```

## Development

```bash
cp .env.example .env
```

```bash
pnpm dev
```

`pnpm dev` runs the core API on :8080 (auto-reload), the landing page on http://localhost:5173
and the dashboard on http://localhost:5174 (both proxy `/api` to the core).

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | TypeScript checks for all packages |
| `pnpm lint` | ESLint (TypeScript + React hooks rules) |
| `pnpm test` | Unit and integration tests (Vitest), incl. mock Signal K / Home Assistant / AI servers |
| `pnpm build` | Production build: site + dashboard → `apps/core/public`, core → `apps/core/dist` |
| `pnpm test:e2e` | Playwright browser flow against the production build (run `pnpm build` first) |
| `pnpm check` | typecheck + lint + test + build |
| `pnpm cli <command>` | Operator CLI (waiting list export/delete, password hash, …) |

For Playwright, install a browser once with `pnpm exec playwright install chromium`, or set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an existing Chromium.

## Repository layout

```
apps/site        Landing page + privacy notice (React, Vite)
apps/dashboard   James interface for demo and onboard (React, Vite)
apps/core        Node.js service: state, adapters, events, assistant, waiting list, CLI
packages/shared  Runtime-validated schemas (zod), measurement catalogue, formatting
packages/ui      Shared shadcn/ui components and theme (Tailwind CSS 4) for site and dashboard
fixtures         Fictional vessel, scenario definitions, demo reference notes
deploy/demo      Public demo Compose file + env example + notes
deploy/onboard   Onboard Compose file, mapping/vessel examples + integration notes
content          Founder story, roadmap and starter journal drafts (editable content)
deploy/cms       Isolated journal CMS stack (Ghost + MySQL)
docs             Architecture, API, operations, Portainer, handover, content, CMS, Brevo
e2e              Playwright browser tests
```

## Modes

`JAMES_MODE=demo` (default) serves the landing page, the demo and the waiting list.
`JAMES_MODE=onboard` serves only the dashboard, requires `JAMES_ONBOARD_PASSWORD_HASH`
and a vessel profile, and disables signup, simulator controls and demo endpoints. Onboard
mode never falls back to simulated readings: missing sources show as missing.

## Documentation

- [docs/architecture.md](docs/architecture.md) — components, data model, freshness rules, security
- [docs/api.md](docs/api.md) — REST and WebSocket API
- [docs/operations.md](docs/operations.md) — configuration, images, reverse proxy, backup/restore, rollback, AI budget, waiting-list operations
- [docs/portainer.md](docs/portainer.md) — deploying with Portainer from Git with prebuilt images
- [deploy/demo/README.md](deploy/demo/README.md) and [deploy/onboard/README.md](deploy/onboard/README.md)
- [docs/handover.md](docs/handover.md) — assumptions, limitations, completed checks and what is not yet verified
- [docs/content-workflow.md](docs/content-workflow.md) — publishing articles, editing the story and roadmap, local CMS
- [docs/cms-decision.md](docs/cms-decision.md) — why an isolated Ghost, site isolation, path to a shared CMS
- [docs/brevo-setup.md](docs/brevo-setup.md) — waiting-list e-mail provider set-up and operations
- [docs/release-notes-0.2.0.md](docs/release-notes-0.2.0.md) — changes, upgrade and rollback
