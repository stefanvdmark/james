# James by Rumbline — Unified Marine Interface v0.1

One touch-friendly interface for the boat's existing systems: OpenCPN on the shared boat
desktop, native sailing instruments from Signal K, Hoeken's Anchor Alarm status, Home
Assistant / Zigbee sensors and the other boat applications. It runs on the OpenPlotter
Raspberry Pi next to them, works without internet and changes nothing in the existing setup.

![Helm Mode: OpenCPN over VNC and live Signal K instruments](screenshots/helm-70-30.png)

> **Status:** v0.1 for evaluation aboard. Read-only: James does not control equipment,
> autopilot or the anchor alarm. It is a supplementary display, not a certified primary
> navigation instrument.
>
> The experimental **Navigation view** (`experiments.navigation`, off by default) is the one
> place where James can act in OpenCPN (draw routes, move the chart, save weather routes, and —
> only on OpenCPN ≥ 5.10 with an extra opt-in — activate a route). It never controls the autopilot.

| Document | What it covers |
| --- | --- |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Install on the Pi, first configuration, SSH-tunnel test, Tailscale access, LAN access, rollback |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Components, data flow, freshness model, security model, design decisions |
| [MAPPING.md](MAPPING.md) | Metric catalogue, Signal K paths, Home Assistant entity mapping, units |
| [API.md](API.md) | HTTP and WebSocket API of the James server |
| [ROADMAP.md](ROADMAP.md) | What comes next |
| [LICENSES.md](LICENSES.md) | Dependency and licence inventory |
| [TEST-REPORT.md](TEST-REPORT.md) | What was tested against which real services, resource measurements, known limitations |
| [NAVIGATION-EXPERIMENT.md](NAVIGATION-EXPERIMENT.md) | Experimental Navigation view (off by default): OpenCPN touch layer, bridge plugin, capability matrix, safety model, install and rollback |
| [MY-BOAT.md](MY-BOAT.md) | Experimental My Boat (off by default): map of the equipment on board, import from Signal K Wiring, boat drawings, local start, recovery |

## What it does

- **Overview** — vessel position/SOG/COG, quick actions, energy (house bank, solar, shore),
  saloon climate, anchor status, connectivity and system health of the Pi.
- **Helm Mode** — OpenCPN (the existing desktop, via noVNC) next to native instruments:
  wind dial (AWA/AWS/TWA/TWS), SOG, STW, COG, heading, depth (below keel/transducer), VMG
  when a source exists. Splits 80/20, 70/30, 60/40, chart only, instruments only; stacks
  vertically in portrait. View-only by default; an explicit toggle enables interaction with
  the shared desktop. Immersive and kiosk (`/helm?kiosk=1`) modes. Freeboard-SK can be
  chosen as the chart instead (browser chartplotter, no desktop needed).
- **Anchor** — what Hoeken's Anchor Alarm publishes in Signal K (watch state, notification,
  distance, radius, bearing, swing circle). James never drops, raises, silences or resets the
  alarm and never claims the anchor is watched when the plugin's watch is off or GPS is stale.
- **Boat systems** — read-only energy, climate, water, lighting, other equipment, connectivity.
- **Applications** — OpenCPN, Freeboard-SK, Anchor Alarm, Home Assistant, Remote Desktop;
  Signal K admin, Zigbee2MQTT and OpenPlotter behind "Show advanced tools".
- **Vessel mode** — Harbour / Away / At anchor / Underway, stored on the server with a
  timestamp and history. It is a label only: it switches nothing on board.
- **My Boat** (experiment, `experiments.boatModel`, off by default) — which equipment is on board, where it is
  and what depends on what, as a diagram, a plan and in 3D. A description only; it controls nothing.
- **Settings** — night / day / red-night theme, chart dimming, VNC quality, demo mode and
  scenario, instrument and card layout, data mapping overview, Home Assistant sensor discovery.
- **Demo mode** — realistic simulated sailing or anchored data, clearly marked DEMO in violet,
  in a separate data feed that never reaches Signal K, Home Assistant or the live data.

Every value shows where it came from and how fresh it is. Missing data is shown as missing
(never as 0), stale data is marked stale, and a broken connection to Signal K marks all of
its values stale even if the last ones were recent.

## Repository layout

```
packages/marine      shared model: units, metric catalogue, freshness, widgets/layouts, demo simulator, My Boat rules
packages/boat-catalogue  boat drawings for My Boat and the maintainer command to add them
apps/marine-server   Node backend (plain node:http + ws): adapters, stream hub, VNC proxy, API, CLI
apps/marine-ui       React 19 + Vite + Tailwind 4 + shadcn/ui + lucide; noVNC lazy-loaded
deploy/interface     example config, systemd unit, install/uninstall, release packaging, default layouts
docs/interface       this documentation
```

The existing James v0.2 product (`apps/core`, `apps/dashboard`, `apps/site`) is untouched; the
interface is a separate, much lighter service that reuses the James brand and conventions.

## Build and test (development machine)

Requirements: Node.js 24.23 and pnpm 10.28 for development (the built server runs on the
Pi's own Node.js ≥ 18.17; tested with 22 and 24).

```bash
corepack enable && pnpm install
pnpm typecheck && pnpm lint && pnpm test   # all workspaces, incl. 84 interface tests
pnpm build:marine                          # UI → apps/marine-server/dist/public, server → dist/server.mjs
pnpm test:e2e:marine                       # My Boat owner journeys in a browser (after build:marine)
pnpm package:marine                        # release tarball in dist/interface/
```

Run locally against your own config (see `deploy/interface/james.config.example.json`):

```bash
JAMES_CONFIG=./my.config.json JAMES_DATA_DIR=./data node apps/marine-server/dist/server.mjs
```

UI development with hot reload: start the server as above on 8090, then
`pnpm --filter @james/marine-ui dev` (port 5175, proxies `/api` to 8090).

To try it without a boat, set `"signalk": {"enabled": false}`, `"homeassistant": {"enabled": false}`,
`"vnc": {"enabled": false}` and `"auth": {"mode": "none"}` (loopback only), open
`http://127.0.0.1:8090/?demo=1`.

## Screenshots

| Overview (live bench) | Applications | Anchor (demo, anchored scenario) |
| --- | --- | --- |
| ![](screenshots/overview.png) | ![](screenshots/applications.png) | ![](screenshots/anchor-demo.png) |

| Day theme | Phone, Helm stacked |
| --- | --- |
| ![](screenshots/overview-day.png) | ![](screenshots/phone-helm.png) |

Screenshots were taken on the test bench described in [TEST-REPORT.md](TEST-REPORT.md)
(real Signal K 2.38 with sample NMEA data, real OpenCPN over TigerVNC/websockify, a stand-in
for Home Assistant). The OpenCPN window shows its first-run dialog because the bench desktop
is a fresh install.
