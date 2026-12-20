# Test report — James marine interface v0.1 (2026-12-11)

## Environment actually available

The work was done in a cloud development container, **not on the boat**. The Raspberry Pi's
Tailscale address (100.87.195.45) was not reachable from there, and no computer of the owner
was attached, so the Pi itself could not be inspected. Everything below that says "bench" ran
in the container (Ubuntu 24.04, x86_64, 4 vCPU), with real copies of the boat software where
possible:

| Component | Bench | Boat | Fidelity |
| --- | --- | --- | --- |
| Signal K server | 2.38.0 (npm), `--sample-nmea0183-data` | 2.38.0 | Same version; sample NMEA 0183 data instead of the boat's sensors; **security disabled** |
| Hoeken's Anchor Alarm | 2.13.3 plugin, enabled, no anchor set | installed | Same plugin; anchor never dropped on the bench |
| Freeboard-SK | 3.5.0 | installed | Same app |
| OpenCPN | 5.8.4 on Xvfb 1280×800 + openbox | OpenPlotter desktop (X11) | Real OpenCPN, smaller desktop, first-run dialog open |
| TigerVNC scraping server | x0vncserver 1.13.1 on 127.0.0.1:5901, VncAuth | same setup | Same software family |
| websockify / noVNC | 0.10.0 / 1.3.0 on 127.0.0.1:6080 | Debian 12 packages, same versions | Same versions |
| Home Assistant | **stand-in**: a small WebSocket server implementing auth, `subscribe_entities`, `get_states`, `ping` with `saloon_climate` entities | HA Container | Protocol-level stand-in, not real HA |
| Node.js | 24.23 and 22.23 | Signal K's Node (version not checked) | Server bundle targets Node ≥ 18.17 |

## Automated tests (`pnpm test`)

180 tests in 16 files pass, 84 of them for the interface:

- **packages/marine (46)** — unit conversions (kn, °, °C, %), formatting (P/S, T/M, 000–359,
  DM positions, no negative zero), missing ≠ zero, Home Assistant unit handling (refuses
  missing/wrong units), freshness (first sample aged from source time, replay after reconnect
  ignored, out-of-order rejected, clock skew, stale per metric, disconnected source ⇒ stale),
  mapping resolution (one authoritative source, overrides, `$source` filter, extra metrics,
  validation of the example config), layouts (defaults valid, shipped JSON = built-in defaults,
  schema rejects duplicates/wrong versions), demo simulator (deterministic, physically
  plausible apparent wind and polar, anchored boat stays inside the radius, demo-tagged).
- **apps/marine-server (38)** — Signal K adapter against a mock server (REST snapshot, explicit
  subscription for mapped paths only, other vessels ignored, invalid/null values, `$source`
  filter, token sent and `auth_failed` on rejection, reconnect and re-subscribe, unreachable
  server, read-only: only subscriptions sent and only GET requests); Home Assistant adapter
  against a mock (auth, `subscribe_entities` for mapped ids only, unit conversion,
  unavailable state, `call_service` impossible, `auth_failed`, no connection without token,
  discovery); HTTP API (auth required, wrong password, cookie flags, logout, rate limit,
  cross-origin rejection, mode persistence with history, layout validation, CSP and frame
  rules, path traversal); streams (unauthenticated and cross-origin upgrades rejected, live
  Signal K data end to end, demo feed separate from live and never sent upstream); VNC proxy
  (auth/origin checks, byte bridging, upstream not selectable, `maxClients`); config loader,
  sessions, rate limiter, state store, data hub coalescing.

`pnpm typecheck` and `pnpm lint` pass for all workspaces.

## Bench end-to-end (Playwright, Chromium)

James built and running from the bundle with **password sign-in**, connected to the bench
Signal K, the HA stand-in and websockify → TigerVNC → OpenCPN:

| Check | Result |
| --- | --- |
| Wrong James password rejected; session cookie `HttpOnly`, `SameSite=Strict` | pass |
| Nothing secret in `localStorage` / `sessionStorage` | pass |
| Helm: VNC password prompt, wrong VNC password → "Password not accepted", correct one → OpenCPN shown | pass |
| VNC password not in URL or browser storage; asked again after reload | pass |
| Splits 80/20, 70/30, 60/40 measured within 2 %; chart only; instruments only | pass |
| Interactive toggle shows "input goes to the shared boat desktop"; view-only by default | pass |
| Overview, Anchor, Systems, Apps, Settings, Remote Desktop render with live data | pass |
| Demo mode: violet DEMO badges, demo instruments next to live chart labelled "Chart: live boat desktop · Instruments: demo", anchored scenario | pass |
| Day and red-night themes; tablet landscape 1180×820; phone 390×844 (stacked Helm, bottom nav); kiosk `/helm?kiosk=1` | pass (visual check) |
| Anchor Alarm web app and Freeboard-SK embedded (iframe) | pass |
| Installer: fresh install, upgrade, `--previous` rollback, `--purge`; running as `james-interface` with the config in root-owned `/etc/james-interface` | pass (systemctl replaced by a stub: the container has no systemd) |
| CLI: `set-password` (also with piped input), `set-ha-token`, `check-config`, `discover-ha`; `request-signalk-token` correctly reports that security is disabled | pass |

After the move to shadcn/ui (December 2026) the full bench pass above was repeated on every
page, in all three themes and on desktop, tablet, phone and kiosk: all checks pass. The narrow
Helm bar now uses a shadcn Select for the split, and the source chips truncate instead of
running under it. Hover-only tooltips were dropped (useless on a touchscreen; icon buttons keep
their accessible names and a native `title`), and panel close buttons are 44 px again.

Issues found and fixed during these runs: CLI prompts failed with piped input; installer
aborted silently on a fresh install and mis-recorded the previous release; service user name
could collide with an existing account; Signal K version probe omitted the token; demo anchor
data read like a real watch; anchor status said "unknown" when the plugin simply had no anchor
set.

Expected console messages in the run: the 401 from the deliberate wrong password, the VNC
authentication failure from the deliberate wrong VNC password, and a few "upstream closed"
reconnects right after it — TigerVNC refuses new connections for a short time after a failed
password (its blacklist); James retried with backoff and connected.

## Experimental Navigation view (2026-12-16)

Bench: OpenCPN **5.8.4** (Ubuntu package) with the `james_bridge_pi` plugin built from this
repository, on Xvfb 1280×800 + openbox, x0tigervnc + websockify as above, a small NMEA 0183
simulator (RMC/position at 6 kn into OpenCPN over UDP); James built from source with
`experiments.navigation: true`, `navigationCommands: "disabled"`, REST disabled. Playwright
Chromium with **iPhone 14** and **iPad Pro 11 landscape** device emulation. Bench-only change to
OpenCPN: `GRIBDirectory` set in `opencpn.conf`. No autopilot or NMEA output connection existed.

Automated: 218 tests in 20 files pass (38 new for the experiment: parsers, controller against a
mock bridge and mock REST server, HTTP/stream API, shared helpers); typecheck and lint pass.

| Scenario | How | Result |
| --- | --- | --- |
| Flag off | API test | `/api/v1/opencpn/*` 404, no Nav tab, no bridge traffic — pass |
| Draw route on phone | E2E: New route → 3 taps on the chart → Undo → Finish | Undo confirmed ("2 left"); OpenCPN lists a new 2-point route — pass (twice, also after the button layout fix) |
| Start navigation (5.8) | E2E iPad: Start → confirm → instructions; then "Activate" in OpenCPN's own menu | James shows "Navigation active" only after OpenCPN reported it; BTW/DTW/XTE equal OpenCPN's "This Leg" panel — pass |
| Stop navigation | E2E: Stop → confirm → instructions; "Deactivate" in OpenCPN | State cleared on `OCPN_RTE_DEACTIVATED`; route still listed — pass |
| Route ends by arrival | Simulated vessel reached the last waypoint | `OCPN_RTE_ENDED`; strip back to "No active route" — pass |
| Weather wizard | E2E phone: plan → conditions → data checks → calculate (fallback) → review → save | Checks from real files; review 102.1 NM / 7 h 40 min; saved once, not active — pass. **Weather Routing plugin not installed**: boat, polar, configuration and exported route are plugin-format files written for the bench; GRIB2 generated synthetically |
| Missing GRIB / polar, GRIB not covering area or time, no wind, old forecast | Unit tests (`planChecks`) | `fail`/`warn` with the reason — pass (not shown on the bench UI) |
| Failed calculation | — | The plugin reports no failure to James; the review step only shows routes the plugin exported, so a failed run shows nothing new. **Not tested** with the real plugin |
| Two devices | E2E iPad + iPhone | Phone sees "iPad … is drawing a route", New route disabled; lock released on finish — pass |
| OpenCPN unavailable | E2E: OpenCPN killed | "OpenCPN not reachable" within seconds; values shown as stale, nothing invented — pass |
| OpenCPN restart | E2E: OpenCPN restarted | Bridge reconnects, restart recorded, no command sent — pass |
| noVNC disconnected | E2E: websockify killed and restarted | "Disconnected" status, navigation strip keeps working from the bridge, chart reconnects by itself — pass |
| James restart with an active route | Bench: James killed and started | Active route shown from OpenCPN; James log shows no command — pass |
| State changed outside James | All activation/deactivation above was done in OpenCPN | James followed — pass |
| Connection lost during activation | Unit tests (mock REST: reply lost, read-back) | `unknown` with current state, never `confirmed` without read-back — pass (mock only) |
| Orientation change | E2E: iPhone 390×844 → 844×390 + `orientationchange` | VNC stays connected, canvas rescales, strip intact — pass; chart small in phone landscape |
| Background / reopen | `pageshow`/`visibilitychange` handlers | **Not tested** (no Safari/iOS) |

Not validated for the experiment: iOS/iPadOS hardware and Safari, OpenCPN's
REST server (mock only), the real Weather Routing plugin calculation, the Raspberry Pi, real
GPS/NMEA 2000 data. Details and the capability matrix: [NAVIGATION-EXPERIMENT.md](NAVIGATION-EXPERIMENT.md).

## Navigation view on OpenCPN 5.14.2 (2026-12-16)

Bench: OpenCPN **5.14.2** built from source at commit `bd6986a` (the commit the Flathub
5.14.2 manifest builds), installed natively to `/opt` and run on the same Xvfb/TigerVNC/
websockify bench — **not** the Flatpak itself (Flathub is not reachable from the bench). Bridge
**0.2.0** built against that header. OpenCPN's first-run licence dialog was accepted once; it
then migrated the bench's routes into `navobj.db`. The only data connection is the NMEA
simulator, **input only** — no output, so an active route could not reach any autopilot.
Bench-only opt-ins for this run: the plugin's `navigation-commands` file and
`navigationCommands: "enabled"`. Default configuration keeps both off.

Automated: 225 tests in 20 files pass (7 new for the 5.14 bridge: route mode without keys,
discarded/empty routes, two opt-ins, no replacing of an active route, deactivating only the
seen route, lost reply read back, follow; plus the old bridge's fallbacks); typecheck and lint pass.

| Scenario | How | Result |
| --- | --- | --- |
| Plugin loads | OpenCPN log, `/v1/status` | "james_bridge_pi 0.2.0: listening", `api 1.21`, all features; activation opt-in reported `false` until the file exists — pass |
| Capabilities | `/api/v1/opencpn/state` | zoom/center/follow/create/finish/show via bridge; undo via key; activate/deactivate "fallback" until both opt-ins are set, then "bridge" — pass |
| Draw route on phone | E2E iPhone: New route → 3 taps → Undo → Finish | Route mode through `RouteCreatePI` (no Ctrl+R/Escape sent); undo confirmed ("2 left"); "OpenCPN lists the new route with 2 points" — pass |
| Start navigation | E2E iPad: Routes → route → Start → confirm | "Navigation active: OpenCPN reports the route active"; strip BTW 293°, DTW 3.25 NM, XTE 0.00 R equal OpenCPN's "This Leg" panel; no pending state left — pass |
| Stop navigation | E2E iPad: strip Stop → confirm | Confirmed; OpenCPN reports no active route; route still listed — pass |
| Follow mode | E2E iPad: Chart → Follow the vessel → tap again | `follow` true, then false, each read back from OpenCPN — pass |
| Weather wizard | E2E phone, with an unsaved plugin-format export | Checks, review (102.1 NM / 7 h 40 min), saved as a 4-point route, not active — pass. The already-imported export was shown as "Saved in OpenCPN" after 5.14's database migration — correct |
| Two devices | E2E iPad + iPhone | Lock shown on the phone, New route disabled; released 0.2 s after Finish — pass (test script fixed: it waited on two matching elements) |
| OpenCPN killed / restarted, VNC proxy restarted | E2E | "OpenCPN not reachable", restart recorded, no command sent, chart reconnects — pass |
| Orientation change | E2E iPhone portrait → landscape | VNC stays connected, strip intact — pass |
| Flatpak install path | `install.sh` with a stand-in `flatpak` command | Detects Flatpak, refuses to guess when apt and Flatpak OpenCPN both exist, stops with the SDK install command when the SDK is missing, builds via `flatpak run --devel`, installs to `~/.var/app/org.opencpn.OpenCPN/lib/opencpn/`, edits `opencpn.conf` only while OpenCPN is closed — pass (**script logic only**) |

Not validated on 5.14: the real Flatpak build and plugin load, the Raspberry Pi, iOS hardware,
the real Weather Routing plugin, an autopilot setup (deliberately absent).

## Resource usage (bench, x86_64)

| Situation | James CPU | James RSS |
| --- | --- | --- |
| Idle, Signal K + HA connected (Node 24) | 0.6 % of one core | 112 MiB |
| 3 live + 1 demo stream clients | 0.8 % | 112 MiB |
| Helm open in a browser (VNC chart + instruments) | 0.7 % | 112 MiB |
| Idle on Node 22 | — | 70 MiB |
| Bare Node.js process for comparison | — | 43 MiB (Node 24), 36 MiB (Node 22) |

- Stream traffic: ~5 KiB/s and ~4 messages/s per live client with Signal K's sample data
  (250 ms coalescing); demo feed ~8 KiB/s.
- VNC: James only forwards bytes; the cost is in TigerVNC encoding and the browser's decoding,
  the same as the existing noVNC page. Quality presets (Settings) trade sharpness for bandwidth.
- Browser: Helm page JS heap ~11 MiB. Download: 111 KiB gzip main bundle (104 KiB before the
  shadcn/ui move). The Radix code for slide-out panels (~31 KiB gzip, shared with the phone
  split picker) loads the first time a panel opens; the phone-only split picker adds ~17 KiB
  on phones; the noVNC chunk (56 KiB gzip) loads only when a chart opens. 12 KiB CSS, Inter
  subsets as needed. Served pre-compressed from the boat server.
- Release: 883 KiB tarball; `server.mjs` ~1 MB, no native modules, no `npm install` on the Pi.

The systemd unit caps James at `CPUQuota=60%`, `MemoryHigh=160M`, `MemoryMax=256M`, `Nice=5`.
Pi 5 (arm64) figures still need to be measured aboard.

## Reliability dashboard and notifications (v0.4, 2026-12-20)

Bench only (cloud container, x86_64): the Raspberry Pi is in an unattended reliability test and
was deliberately **not** touched — nothing was deployed, restarted or reconfigured there.

**Automated tests: 68 new** (marine suite 129 → 197; whole repository 293 passing):

- `notify-engine.test.ts` (23) — dedup and no flooding, acknowledge ≠ resolve, dismiss rules,
  unread counter, cooldown re-open, ALARM re-push spacing, severity upgrade, retry backoff and
  give-up with the original time kept, late "Detected …" text, permanent failures, expiry,
  recovery replacing pending pushes, repeats stopped by acknowledge, escalation, unconfigured
  channel skipped, policy and vessel-mode resolution, persistence across restart with a queued
  retry continuing, torn journal line, retention bounds, simulations isolated and labelled.
- `reliability.test.ts` (34) — health combination (no data never healthy), `systemctl show`
  parsing, meminfo/swap/btime, Pi throttling flags (and none on a non-Pi), process scan, default
  route, NVMe sysfs, MQTT CONNECT/CONNACK probe against a fake broker, debounce, history
  aggregation, gaps, persistence and bounds, availability, backup status file and folder,
  heartbeat off until configured, HMAC signature and "operational only when tested", process
  running but API down, adapter freshness, and the monitor against a fake host: unknown → healthy
  only with evidence, stale when checks stop, debounced service failure with first-seen time and
  recovery and restart event, internet loss/recovery with low-bandwidth probing, CPU temperature
  hysteresis, under-voltage and low disk, boot / restart / unclean-stop events, alarm restore
  after restart, expiry after a config change, one alarm per problem (tailscaled + VPN link), no
  state rewrite when nothing changed, anchor alarm from the live feed, demo feed ignored, GPS
  severity by mode, battery/charging inactive without data and never "confirmed shore loss".
- `notifications-api.test.ts` (11) — Home Assistant notifier against a mock HA (path, bearer
  token, payload, notify-only, unknown or malformed service refused, 401/400 final, 5xx and
  outage retried, token never in results or logs), session required on every new route,
  overview *unknown* before the first check, history ranges, test notification to HA →
  *submitted*, HA offline → *retrying* with next attempt (no false success), acknowledge/dismiss
  409, simulations not pushed unless asked and then `[SIMULATION]`, history survives a server
  restart, bell summary over the WebSocket.

**Visual check** (Playwright, Chromium; desktop 1440×1000, iPhone 14, iPad 7th gen; night
theme): Health page, Notification Center, bell panel, test panel, policies. No console errors.
Fixed during this check: horizontal overflow on iPhone, doubled "Simulation:" prefix, a service
and its link listed twice, an over-long systemctl error. Safari/iOS hardware not tested.

**Reliability monitor overhead** — two James instances side by side for 5 minutes after a 30 s
warm-up, same config, `sampleIntervalSec: 60`, one with `reliability.enabled: false`:

| | Monitoring on | Monitoring off | Difference |
| --- | --- | --- | --- |
| CPU (utime+stime over 300 s) | 0.10 s (0.033 %) | 0.01 s (0.003 %) | +0.03 % of one core |
| RSS | 73.6 MiB | 69.3 MiB | +4.3 MiB |
| One check (all services, connectivity, rules) | avg 16 ms, wall clock, mostly waiting for probes | — | |
| History in memory | 0.43 MB (12 series); 0.6 MB for 17 series | — | |
| Disk | ~200 writes/day, ≈ 5 MB/day (history 53 KB × 96, state 3 KB) + one journal line per notification change | — | |
| Network | one TCP handshake per 5 min (≈ 115 kB/day); heartbeat off | — | |

Pi 5 figures (arm64, real services) still need to be measured aboard once deployment is
approved; the systemd limits (`CPUQuota=60%`, `MemoryMax=256M`) are unchanged.

## Not validated (needs the boat)

- The real Pi: Node version, port 8090 availability, `systemctl` checks, `/sys` power and
  temperature readings, Tailscale detection, systemd hardening with the real kernel.
- The boat's real Signal K data and **Signal K with security enabled** (token request approval
  flow and WebSocket token use are covered by mock tests only).
- Real Home Assistant: token, `subscribe_entities` on the installed HA version, and the actual
  entity ids of `saloon_climate` (the example config's ids are an assumption).
- The real OpenPlotter desktop resolution and RealVNC/TigerVNC coexistence; `james-vnc` /
  `james-novnc` services; VNC performance over Tailscale from a tablet at sea.
- Tailscale Serve on `:8443` and the HTTPS behaviour (Secure cookie, mixed-content fallback).
- Victron BMV-712 and NMEA 2000 data (not connected yet).
- Safari / iPadOS in particular (tested with Chromium only).
- Reliability v0.4 on the Pi: real unit and process names (`discover-services`), `systemctl show`
  under the hardened unit, firmware throttling flags, NVMe sysfs, history and journal on the
  NVMe over days, Home Assistant push to the owner's phones, iOS critical alerts, overhead on
  arm64.
