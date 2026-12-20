# Architecture — James marine interface v0.1

## Context

```
                         Raspberry Pi 5 (OpenPlotter, Debian 12 arm64)
 ┌───────────────────────────────────────────────────────────────────────────────┐
 │  Signal K 2.38 :3000 ──┐  (+ Hoeken's Anchor Alarm, Freeboard-SK)              │
 │  Home Assistant :8123 ─┤                                                       │
 │  websockify :6080 ─────┤◄── TigerVNC :5901 (scrapes the X11 desktop, OpenCPN)  │
 │                        │                                                       │
 │            ┌───────────▼───────────┐                                           │
 │            │ james-interface :8090 │  one Node process, unprivileged user      │
 │            │  · Signal K adapter   │  1 REST + 1 WS connection                 │
 │            │  · HA adapter         │  1 WS connection                          │
 │            │  · VNC WS proxy       │  1 upstream WS per open chart view        │
 │            │  · stream hub, API    │                                           │
 │            │  · static UI          │                                           │
 │            └───────────▲───────────┘                                           │
 └────────────────────────┼──────────────────────────────────────────────────────┘
                          │ same origin: HTML, JSON, 1 data WebSocket, 1 VNC WebSocket
         helm tablet · phone · laptop · kiosk browser (LAN, SSH tunnel or Tailscale Serve)
```

The browser talks to James only. James talks to the boat services. No upstream token, password
hash or internal URL reaches the browser, and the browser cannot pick an upstream: every
destination comes from the server's configuration file.

## Components

### `packages/marine` — shared model (browser + server)

- **units.ts** — SI in, display out, converted exactly once: m/s→kn, rad→°, K→°C, ratio→%.
  Relative angles show P/S; bearings are three-digit with T/M; positions in degrees and
  decimal minutes; no negative zero. `fromSourceUnit` converts Home Assistant values from
  the entity's own `unit_of_measurement` and refuses to guess when it is missing or wrong.
- **metrics.ts** — the metric catalogue: id, label, quantity, default Signal K path,
  per-metric stale threshold. Navigation ids equal their Signal K path.
- **model.ts** — `DataPoint` (value, source, path/entity, source time, receive time,
  freshness basis, status, provenance), `acceptSample`, `evaluateFreshness`, the wire format
  and stream messages, vessel modes, app definitions, capabilities (`control: false`).
- **widgets.ts** — widget registry (numeric, wind, status, battery, temperature, humidity,
  app shortcut, chartplotter), versioned layout schema `james.layout` v1, default Helm and
  Overview layouts, split presets. Profiles are part of the schema (only "sailing" ships).
- **demo.ts** — deterministic simulator: a sailing scenario off the Dutch coast (polar,
  apparent-wind vector maths, leeway, current, gusts, depth, energy with fridge cycling and
  solar) and an anchored scenario (swinging inside the radius, anchor watch on).
- **schema.ts** (server only, zod) — configuration, secrets, mapping and layout validation.

### `apps/marine-server`

- **SignalKAdapter** — `GET /signalk/v1/api/vessels/self` for the initial state, then
  `ws /signalk/v1/stream?subscribe=none` with an explicit subscription for the mapped paths
  only (`policy: instant, minPeriod: 200`). Optional Bearer token (read-only device token).
  Optional `$source` filter per metric. Ping-based liveness, exponential backoff with jitter,
  a distinct `auth_failed` state. It never sends PUTs or deltas (tested).
- **HomeAssistantAdapter** — WebSocket API with `subscribe_entities` for the mapped entities
  only (compressed `a/c/r` events). Outgoing messages are limited to an allowlist
  (`auth`, `subscribe_entities`, `get_states`, `ping`); anything else throws. There is no
  service call code path.
- **DataHub** — one per feed (live; one per demo scenario). Accepts a sample only from the
  metric's one authoritative source, applies `acceptSample`, coalesces changes and flushes at
  most every 250 ms, so a burst of upstream deltas becomes one message per browser.
- **DemoFeeds** — lazily started demo hubs (500 ms tick), paused 30 s after the last viewer.
  Separate DataHub instances: simulated values cannot reach the live hub, and nothing is ever
  sent upstream.
- **VncProxy** — `ws /api/v1/vnc` bridged to the configured websockify endpoint (or a VNC
  server over TCP). Origin and session checked before the upgrade; `maxClients` limit;
  ≤ 256 KiB buffered while the upstream connects. VNC authentication stays between noVNC in
  the browser and the VNC server; James never sees the password.
- **StateStore** — vessel mode (with history) and layouts as JSON files in the data
  directory, written atomically. No database.
- **System health** — `/proc` and `/sys` reads (CPU, temperature, memory, storage,
  Pi under-voltage via firmware `get_throttled` or hwmon), `systemctl is-active` for an
  allowlist of units configured in the file (`execFile`, no shell), TCP/HTTP probes, cached.
- **reliability/** — `ReliabilityMonitor` runs one serialized check per `sampleIntervalSec`
  (default 60 s): system figures from `/proc`/`/sys` (`collect.ts`), all systemd units in **one**
  `systemctl show` call, process scan of `/proc/<pid>/comm`, HTTP/TCP/MQTT probes on loopback,
  adapter freshness (`checks.ts`); connectivity; backup status file (`backup.ts`); data rules on
  the live hub only (`rules.ts`). Conditions are debounced (`conditions.ts`) and become alarms
  in the notification engine. History is kept in typed-array ring buffers (5 min / 48 h and
  1 h / 30 days) and written as one gzip file every 15 min (`history.ts`). `heartbeat.ts` is the
  optional signed heartbeat sender. Readers are injectable, so tests run the monitor against a
  fake host. See [RELIABILITY.md](RELIABILITY.md).
- **notify/** — `NotificationEngine` (dedup, cooldown, repeats, escalation, recovery, retries
  with backoff and expiry, policies per category and vessel mode), `EventStore` (append-only
  `events.jsonl` with compaction and retention), delivery adapters (`InAppChannel`,
  `HomeAssistantNotifier` — REST, `notify.<configured service>` only — and planned
  placeholders), `simulate.ts`. See [NOTIFICATIONS.md](NOTIFICATIONS.md).
- **app.ts** — HTTP routes, cookie sessions (scrypt password, HttpOnly, SameSite=Strict,
  Secure behind HTTPS), login rate limit, origin check on every state change and WebSocket
  upgrade, strict CSP, static files with pre-compressed assets and SPA fallback.
- **cli.ts** — `set-password`, `set-ha-token`, `set-ha-notify-token`, `set-heartbeat-token`,
  `request-signalk-token`, `discover-ha`, `discover-services`, `check-config`, `hash-password`. Hidden input; secrets file written with mode 600.

- **opencpn/** (only with `experiments.navigation`) — `NavigationController` polls the
  `james_bridge_pi` OpenCPN plugin over loopback HTTP (`BridgeClient`, bearer token): status
  3 s, navigation 1 s while a Navigation client is connected (5 s otherwise), routes 15 s (faster
  while something changes) and a long-poll of OpenCPN's route events. It keeps one shared
  `NavigationState`, detects OpenCPN restarts, owns the per-device route-drawing lock and runs
  commands with read-back confirmation, using the bridge's 5.14 calls (route mode, follow,
  activation) when its `features` say they exist and older mechanisms otherwise. `OpenCpnRest`
  talks to OpenCPN ≥ 5.10's REST server (pinned certificate, PIN pairing) for route activation
  only, when the bridge cannot. `weather.ts`/`grib.ts`/`gpx.ts`
  read the Weather Routing and GRIB plugins' own files (through the bridge) for checks and
  results. See [NAVIGATION-EXPERIMENT.md](NAVIGATION-EXPERIMENT.md).

The server is bundled by esbuild into one dependency-free `server.mjs` (~1 MB, no native
modules), so the Pi needs no `npm install`: it uses the Node.js already installed for Signal K.

### `apps/marine-ui`

React 19, Tailwind 4 and shadcn/ui (Radix primitives; sources in `src/components/ui/`,
touch-sized for use aboard), lucide icons, Inter (bundled, OFL). Theme tokens use the shadcn
names (`background`, `card`, `primary`, `muted-foreground`, …) plus marine extras (`port`,
`stbd`, `true`, `ok`, `warn`, `demo`) with night, day and red-night palettes in `src/app.css`.
James-specific building blocks (cards, availability tags, segmented controls, sheets, status
banners, meters) live in `src/components/common.tsx` on top of shadcn. To keep the first load
small, the Radix-based slide-out panel (`SheetPanel.tsx`) and the phone split picker
(`SplitSelect.tsx`) are separate chunks loaded on first use. noVNC is loaded only when a chart or desktop view opens. One
`DataStore` holds a single WebSocket for the whole app; components subscribe per metric, and
one shared 1 Hz tick re-evaluates freshness, so stale states appear without new data.

## Data flow and freshness

```
upstream sample ──► adapter: interpret (SI, status ok/unavailable/invalid) ──► DataHub.ingest
   ──► acceptSample (dedupe, order, clock-skew) ──► 250 ms coalesce ──► WS delta ──► DataStore
   ──► useMetric(): evaluateFreshness(now) ──► value + availability + age + provenance
```

- **One authoritative source per metric.** The mapping resolves each metric to exactly one
  Signal K path or one Home Assistant entity; configuring both is a configuration error.
- **Freshness basis.** The first sample of a metric is aged from its source timestamp when that
  is plausible, so a value Signal K cached hours ago appears stale immediately. Later samples
  are aged from the time James received them, which is robust against a source with a wrong
  clock. Replays (same timestamp and value, e.g. after reconnect) and out-of-order samples are
  ignored; future timestamps are distrusted.
- **Availability.** `live`, `stale` (older than the metric's threshold, or source disconnected),
  `unavailable` (source says null/unavailable), `invalid` (wrong type or unit), `waiting`
  (configured, no value yet), `not_configured`. Values are never substituted, interpolated or
  zero-filled. The browser additionally marks everything stale when its own link to James
  drops.
- **Independent freshness.** The chart (VNC connection state) and each instrument have
  independent indicators; a frozen chart does not make instruments look stale and vice versa.

## Security model

| Concern | Measure |
| --- | --- |
| Sign-in | scrypt-hashed password in a mode-600 secrets file; in-memory sessions (SHA-256 of a 256-bit token); 10 attempts / 15 min per client |
| Session cookie | `HttpOnly; SameSite=Strict`, `Secure` when served over HTTPS (Tailscale Serve) |
| CSRF / cross-site WebSocket hijacking | Origin must match the host (or `allowedOrigins`) for every non-GET request and every WebSocket upgrade |
| Upstream credentials | Signal K and HA tokens only in the secrets file, never in env, logs, URLs or API responses (tested) |
| VNC password | Asked interactively; held in a JS variable only; not in URLs, logs, cookies or browser storage (tested); never reaches James |
| Open proxy | None: VNC and data destinations are fixed in configuration; no generic HTTP proxy route |
| Unauthenticated exposure | Binds to 127.0.0.1 by default; `auth.mode: none` is refused on non-loopback addresses |
| Clickjacking / injection | CSP `default-src 'self'`, `script-src 'self'`, `frame-ancestors 'self'`, `frame-src` limited to configured iframe apps; `X-Frame-Options: SAMEORIGIN`; `nosniff` |
| Process privileges | Dedicated `james-interface` system user; systemd hardening (`ProtectSystem=strict`, no capabilities, `NoNewPrivileges`, `PrivateDevices`, write access only to its state directory); no shell execution, no Docker access |
| Equipment / navigation safety | No control code paths (Signal K: subscribe only; HA: allowlisted read messages); no autopilot; anchor alarm display only; demo data in separate hubs, never published |
| Navigation experiment (off by default) | Browser never reaches OpenCPN directly; bridge loopback-only, token in secrets, browser origins refused; allowlisted keys only for the drawing-lock holder after verified chart focus (with the 5.14 bridge only Ctrl+Z); activation/deactivation need confirmation and are confirmed only by read-back; route activation from James additionally needs two opt-ins (`navigationCommands: "enabled"` and the plugin's `navigation-commands` file; or REST pairing on 5.10+), never replaces an active route; never any autopilot command |
| Shared desktop | View-only by default; interactive mode is explicit and labelled "input goes to the shared boat desktop"; James never launches, closes or rearranges applications |

VNC shares the whole desktop: James cannot isolate the OpenCPN window. The Helm view shows the
desktop scaled into the chart pane; what OpenCPN shows on the boat screen is what every viewer
sees and controls.

## Decisions

- **Separate service instead of extending `apps/core`.** Core carries SQLite (native module),
  the waiting list, CMS and AI integrations. The boat interface needs none of those and must be
  small, dependency-free on the Pi and independently restartable.
- **Plain `node:http` + `ws`.** Few routes, two WebSockets; no framework needed. One bundled
  file runs on the system Node.js.
- **Same-origin VNC proxy rather than linking to the existing noVNC page.** Lets the Helm view
  embed the chart with James' own session, without exposing websockify to the network and
  without disabling any upstream security. The existing noVNC page and its Tailscale Serve
  mapping keep working unchanged and are linked as an alternative.
- **Iframes only where upstream allows it.** Freeboard-SK and the Anchor Alarm webapp send no
  frame-blocking headers (checked on Signal K 2.38), so they can be shown inside James. Home
  Assistant and the Signal K admin open in a new tab; James does not strip upstream headers.
- **No database.** Two small JSON files are enough for mode and layouts. The reliability
  history uses fixed-size ring buffers in memory flushed as one compressed file; events use an
  append-only JSONL journal with compaction. Bounded by construction, no native module
  (`node:sqlite` is not available on the Pi's Node.js), about 200 small writes (≈ 5 MB) a day.
- **Monitoring without privileges.** No root, no Docker socket, no new capabilities: systemd
  state via `systemctl show` (readable by any user), containers through their own HTTP/TCP/MQTT
  ports, NVMe facts from sysfs. What needs root (SMART log) is reported as not accessible
  rather than worked around.
- **One alarm per problem.** Integration links (Signal K, HA) do not raise alarms; their service
  check does. Stale-sensor and GPS rules stay quiet while their source is disconnected.
- **Notification policies in the config file.** Version-controlled and reviewable; the UI shows
  them read-only. Push channels are empty by default so that enabling James never duplicates
  existing Home Assistant automations.
- **Home Assistant notify over REST, separate from the read-only adapter.** The WebSocket
  adapter keeps its read-only allowlist; the notifier is a separate client that can only call
  `notify.<service>` for configured recipients, optionally with its own HA token.
- **OpenCPN through a plugin, not screen automation.** OpenCPN has no external API for state;
  a small loopback plugin gives exact state, chart moves and (5.14 API) route mode, follow and
  route activation. A key is sent only where OpenCPN has no API (undo last route point) and
  only after the plugin confirms focus. No OpenCPN fork.
- **Polling-free UI.** Data arrives by WebSocket; health and app status poll slowly (5–30 s).
