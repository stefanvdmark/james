# Experimental Navigation view — OpenCPN native touch interface

Status: **experiment**, off by default, bench-tested only (OpenCPN 5.8.4 in a cloud container;
not yet on the boat, not on iOS hardware). See "What was tested" at the end before relying on
anything here.

The Navigation view (`/navigation`) is a touch layer over OpenCPN. OpenCPN keeps doing what it
does: the chart, routes, navigation and (through its Weather Routing plugin) weather routing.
James shows OpenCPN's chart through the existing noVNC connection, reads OpenCPN's state, and
offers large touch controls for the things that are awkward on a phone or tablet. OpenCPN stays
the single source of truth: James has no route database of its own and shows nothing as done
until OpenCPN reports it.

![iPad: navigation active, confirmed from OpenCPN's state](screenshots/nav-ipad-active.png)

| Drawing a route on a phone | Weather route review |
| --- | --- |
| ![Phone: route drawing with zoom, undo and finish](screenshots/nav-phone-drawing.png) | ![Phone: review of an exported weather route](screenshots/nav-phone-weather-review.png) |

Bench screenshots (Chromium with iPad Pro 11 / iPhone 14 emulation, OpenCPN 5.8.4 on Xvfb).

## 1. What the investigation found

| Question | Finding (OpenCPN 5.8.4, plugin API 1.17; Weather Routing 1.15.x file formats) |
| --- | --- |
| Can James read routes, the active route and leg data? | Yes, from a plugin: `GetRouteGUIDArray`, `GetRoute_Plugin`, `GetActiveRouteGUID`, `GetActiveWaypointGUID`, `SetPositionFixEx`, `SetPluginMessage` events. No such HTTP API exists in OpenCPN itself. |
| Can a plugin activate or deactivate a route? | **No.** API 1.17 has no call for it. |
| Can OpenCPN's REST server activate a route? | Only from **5.10**: `/api/activate-route` (with `/api/get-version`). It answers `NoError` without checking that the GUID exists, so the result must be read back. There is **no deactivate** endpoint in any version. The server listens on all interfaces with a self-signed certificate; pairing uses a 4-digit PIN shown in OpenCPN. |
| Can routes be drawn by touch? | Yes, with OpenCPN's own route tool: **Ctrl+R** starts, taps add points, **Ctrl+Z** removes the last point, **Escape** finishes. OpenCPN keeps the route if it has ≥ 2 points. All keys need the chart canvas to have keyboard focus; if focus moves away, OpenCPN finishes the route. There is no "cancel" — a finished route has to be deleted in the Route Manager. |
| Can a plugin move the chart? | Yes, `CanvasJumpToPosition` (zoom = jump to same centre with a new scale; center; fit a route). Follow mode is not exposed. |
| Can the Weather Routing plugin be driven remotely? | **No.** It has no messaging or remote API. Its inputs and outputs are files: `WeatherRoutingConfiguration.xml` (positions, configurations; written when its dialog closes), boat XML (`Polar FileName=`), polars, GRIB files in the GRIB plugin's directory, and routes exported to `PlannedRoutes/*.gpx` (with `opencpn:planned_departure`, per-point `etd` and `planned_speed`). |
| Is there a weather routing preset model? | No. "Comfort / Balanced / Performance" are James's names for groups of the plugin's **own** configuration fields (max wind, max swell, max upwind/downwind angles, avoid land, …). James shows the values to set in the plugin; it does not write the plugin's configuration. |

Consequences for the design:

* **Bridge plugin** (`integrations/opencpn/james_bridge_pi`, GPL-2.0-or-later): small OpenCPN
  plugin, loopback-only HTTP, bearer token, no `Origin` allowed. Read endpoints for routes,
  navigation, events, files, log; a few allowlisted actions (chart focus/zoom/center/jump, bring
  an allowlisted plugin window forward, import a route). It has **no** endpoint to activate or
  deactivate routes, change settings, send arbitrary keys, delete, run commands or reach an
  autopilot. The browser never talks to it: only the James server does, with the token from
  `secrets.json`.
* **Keyboard actions** go through the user's own noVNC connection (the same RFB session that
  shows the chart), never through a separate input path. James allows exactly three key
  combinations, only for the device that holds the route-drawing lock, and only after the bridge
  has confirmed the chart canvas has focus and no modal dialog is open. No screen coordinates
  are used anywhere.
* **Activation**: on 5.8 James shows how to activate in OpenCPN and then confirms it from
  OpenCPN's state; on ≥ 5.10 with REST paired **and** `navigationCommands: "enabled"`, James
  calls `/api/activate-route` and still only reports success after reading back the active
  route. Deactivation is always done in OpenCPN (no interface exists) and confirmed by
  read-back.

## 2. Capability matrix

"Native James" = James does it with its own touch UI. "Fallback" = James shows exactly what to
do in OpenCPN (in the same chart view) and confirms the result from OpenCPN's state.
Tested: **U** = unit/integration tests against a mock bridge or mock REST server, **B** =
bench end-to-end (Playwright, Chromium, iPhone/iPad device emulation, real OpenCPN 5.8.4 with
the bridge), **—** = not tested.

| Feature | Implementation mechanism | Implemented | Tested | Native James vs OpenCPN fallback | Known limitations | Recommended next step |
| --- | --- | --- | --- | --- | --- | --- |
| Chart view | Existing noVNC/RFB through James's VNC proxy, one connection per view, `scaleViewport` on, `resizeSession` off, `clipViewport` off | yes | B | native (OpenCPN pixels) | Shows the whole shared desktop scaled; small on a portrait phone; shared X11 input | Dedicated OpenCPN-only display (ROADMAP "Window-level chart") |
| VNC lifecycle | Cleanup on unmount, backoff reconnect, `pageshow`/`online`/`orientationchange` recovery, status chip | yes | B (proxy killed and restarted, rotation) | native | Safari background/foreground not tested on hardware | Test on iPhone/iPad aboard |
| Zoom ± / center on vessel | Bridge `CanvasJumpToPosition`, confirmed by viewport read-back | yes | U, B | native | Reported as "requested" if the viewport does not change in time | — |
| Show route / jump to waypoint | Bridge, fit bbox, read-back | yes | U, B | native | — | — |
| Follow vessel | — | no | — | fallback (OpenCPN's button) | Not exposed by plugin API 1.17 | Revisit with newer API |
| Route list and details | Bridge `/v1/routes` | yes | U, B | native | Unnamed routes shown as "Unnamed route" | — |
| Create route (Ctrl+R, tap, Escape) | Allowlisted keys through the user's RFB session; focus verified by bridge; per-device lock (15 min idle expiry) | yes | U, B (iPhone emulation: 3 taps → undo → finish → 2-point route in OpenCPN) | native controls, points tapped on OpenCPN's chart | Taps land on the scaled desktop, so precision depends on zoom; nothing else on the desktop may take focus while drawing | Larger chart area on phones; try on a real touchscreen |
| Undo last point (Ctrl+Z) | Allowlisted key; confirmed by a lower point count | yes | U, B | native | Only during drawing | — |
| Finish route (Escape) | Allowlisted key; outcome read back: saved / no route (< 2 points) / unknown | yes | U, B | native | Cannot directly confirm that OpenCPN left route mode, only that the route list settled | — |
| Cancel route | — | no (by design) | — | fallback: delete in Route Manager | OpenCPN has no cancel | — |
| Start navigation (5.8) | Confirmation dialog → instructions → confirmed when OpenCPN reports the route active | yes | U, B | fallback | Requires a tap in OpenCPN's context menu | — |
| Start navigation (≥ 5.10) | OpenCPN REST `/api/activate-route` (PIN pairing, pinned TLS fingerprint), off unless `navigationCommands: "enabled"`, confirmed by read-back, else "unknown" | yes | U only (mock REST) | native | **Not tested against a real 5.10+**; REST server listens on all interfaces | Bench with OpenCPN 5.10/5.12 in an isolated environment without autopilot path |
| Stop navigation | Instructions → confirmed by read-back (route stays saved) | yes | U, B | fallback | No interface exists in any OpenCPN version | Ask OpenCPN upstream for a deactivate API |
| Navigation status | Bridge leg data (BTW, DTW, XTE as OpenCPN computes them), remaining distance and "ETA at SOG" computed by James from OpenCPN's route and fix | yes | U, B (values matched OpenCPN's "This Leg" panel) | native | Cannot tell a simulated NMEA source from a real one; ETA only above 0.5 kn | Show OpenCPN's own source name if exposed |
| Stale / unavailable values | Server-clock age; stale after 10 s; `—` for missing | yes | U, B (OpenCPN killed: "not reachable"; stale fix shown) | native | — | — |
| Weather: plan (Level B) | James wizard; places from the fix, the plugin's positions and route ends | yes | U, B | native | James does not write the plugin's configuration | — |
| Weather: conditions presets | Comfort / Balanced / Performance mapped to the plugin's own field names; shown as values to set | yes | U | native display, values entered in the plugin | Not applied automatically | Write the configuration only if the plugin gains a reload/remote API |
| Weather: data check | GRIB header inventory (GRIB1/2, gzip; time range, area, parameters, age), boat/polar files, position | yes | U, B (synthetic GRIB2) | native | bz2 GRIBs reported but not inspected; data values never decoded | — |
| Weather: calculate | Bridge brings the plugin window forward; user presses Compute | partly | B (window refusal path) | fallback | Plugin must be opened once in OpenCPN; no progress or result signal | Upstream: messaging API in weather_routing_pi |
| Weather: review | Parse exported GPX (distance, duration, average/fastest leg, warnings) | yes | U, B (plugin-format file) | native | Needs Export Route in the plugin first | — |
| Weather: save | Bridge `routes/import`; never activates; refuses duplicates | yes | U, B | native | — | — |
| REST pairing UI | PIN request/confirm, forget key | yes | U | native | 5.10+ only | Bench with 5.10+ |
| Multi-device | Server-side state shared by all clients; drawing lock with take-over banner | yes | U, B (iPad + iPhone) | native | Shared X11 input means both see the same desktop | — |
| Recovery | OpenCPN restart detection (instance id), James restart, reconnects: never sends navigation commands on its own | yes | U, B | native | — | — |
| Wake lock | Screen Wake Lock API while navigation is active | yes | — (no hardware) | native | iOS support varies by version | Test on iPhone |
| Autopilot | — | **no, by design** | — | — | James never sends autopilot, heading, rudder or steering commands | — |

## 3. Safety model

* Feature flag `experiments.navigation` (default **false**): with it off, no Navigation tab,
  no `/api/v1/opencpn/*` routes (404), no bridge polling. The existing Helm, Remote Desktop
  and Advanced Desktop views are unchanged either way.
* `opencpn.navigationCommands` (default **"disabled"**): even with REST paired, James does not
  activate routes unless this is set to `"enabled"`. Test it only on a system **without a
  connected autopilot command path**.
* Every navigation-changing action needs an explicit confirmation on the device. The server
  deduplicates requests, allows one activation at a time, and never repeats a command after a
  reconnect, page reload or James restart. A disconnected browser never stops a route.
* Results are only "confirmed" after reading OpenCPN's state back. A lost reply is reported as
  "unknown", with the current OpenCPN state shown.
* James never starts a weather route, never writes OpenCPN's or the plugins' settings, and
  never changes OpenCPN's touchscreen, resolution or scaling settings. The VNC desktop is not
  resized (`resizeSession` off).
* No generic key or shell endpoint: three allowlisted keys, only for the lock holder, only with
  the chart focused and no dialog open.
* The bridge is loopback-only with a token and refuses browser origins; do not expose port
  8091 or forward it.

## 4. Configuration

`/etc/james-interface/james.config.json` (defaults shown in
`deploy/interface/james.config.example.json`):

```json
"experiments": { "navigation": true },
"opencpn": {
  "bridge": { "enabled": true, "url": "http://127.0.0.1:8091" },
  "rest": { "enabled": false, "url": "https://127.0.0.1:8443", "source": "james" },
  "navigationCommands": "disabled"
}
```

* `bridge.url` must be loopback `http`. `rest.url` must be `https` (OpenCPN ≥ 5.10 only;
  leave `rest.enabled` false on 5.8).
* The bridge token goes into `secrets.json` (never into the config):

```bash
sudo cat /home/pi/.opencpn/plugins/james_bridge/token | $J set-opencpn-token
sudo systemctl restart james-interface
$J check-config        # shows the navigation settings, never the token
```

## 5. Install on the Pi (bridge plugin)

Reproducible inputs: OpenCPN 5.8.4 headers vendored in
`integrations/opencpn/james_bridge_pi/third_party/opencpn/ocpn_plugin.h` (tag
`Release_5.8.4`); build needs `build-essential cmake libwxgtk3.2-dev` (the wx version must match
the one OpenCPN was built with; on bookworm both use wxWidgets 3.2). The release tarball
carries the source in `opencpn-bridge/`.

```bash
sudo apt install build-essential cmake libwxgtk3.2-dev
cd opencpn-bridge && ./install.sh          # as the user that runs OpenCPN (pi), not root
# enable: OpenCPN → Options → Plugins → James Bridge → Enable
#   or close OpenCPN and run ./install.sh --enable (keeps a backup of opencpn.conf)
```

The script refuses a Flatpak-only OpenCPN (not supported), writes build output to
`build/build.log`, installs `libjames_bridge_pi.so` into `~/.local/lib/opencpn/`, and does not
touch any other OpenCPN setting. On first start the plugin creates
`~/.opencpn/plugins/james_bridge/token` (mode 600).

Check: `curl -s -H "Authorization: Bearer $(cat ~/.opencpn/plugins/james_bridge/token)"
http://127.0.0.1:8091/v1/status`.

Weather Routing: install the Weather Routing and GRIB plugins through OpenCPN's plugin manager
as usual (James does not install, upgrade or replace them). Open the Weather Routing window
once from OpenCPN's toolbar after each OpenCPN start so James can bring it forward later.

## 6. Rollback

1. Turn the experiment off: set `"experiments": { "navigation": false }` and
   `sudo systemctl restart james-interface`. Everything else in James keeps working.
2. Remove the plugin: `./install.sh --uninstall` as the OpenCPN user (add `--purge` to also
   delete the token directory), then restart OpenCPN.
3. Optional: `$J` has no "unset" command; remove `opencpnBridgeToken` from
   `/etc/james-interface/secrets.json` with an editor if wanted.
4. OpenCPN REST pairing (5.10+ only): delete `/var/lib/james-interface/opencpn-rest.json`;
   remove the James key in OpenCPN's REST server settings if desired.

Nothing in OpenCPN's routes, settings or charts needs to be restored: James does not change them
(routes created or saved through the Navigation view are ordinary OpenCPN routes and stay).

## 7. Resource use (bench, x86_64, Node 24)

| Item | Measured |
| --- | --- |
| James CPU, experiment on, nobody connected | ~0.07 % of one core (bridge polled every 3–5 s) |
| James CPU, one Navigation client | ~0.3 % of one core (navigation polled 1/s while clients are connected) |
| Stream traffic per Navigation client | ~1 message/s, ~7 KB/s (full state incl. route points) |
| OpenCPN CPU with the bridge | no measurable change (OpenCPN itself ~10 % under Xvfb software rendering + VNC) |
| Bridge | 330 KB `.so`; ≤ 8 connection threads; events ring of 200; reads on OpenCPN's GUI thread |
| Navigation UI chunk | 51 KB (15 KB gzip), lazy-loaded only on `/navigation` |
| GRIB inventory | reads files ≤ 32 MB, headers only, cached by size/mtime |

Pi 5 numbers still need to be measured aboard. The 7 KB/s per client should be reduced (send
routes only when they change) before using the view over a metered link.

## 8. Dependencies

* James server and UI: **no new npm dependencies** (uses the existing `ws`, `zod`, React,
  `@novnc/novnc`).
* Bridge build: `build-essential`, `cmake`, `libwxgtk3.2-dev`; runtime: OpenCPN 5.8.x (API 1.17)
  with wxWidgets 3.2. Licence GPL-2.0-or-later (it links OpenCPN's plugin API).
* Optional: OpenCPN ≥ 5.10 for REST activation; Weather Routing and GRIB plugins for weather.

## 9. What was tested — and what was not

* **Automated (`pnpm test`)**: parsers (GRIB1/GRIB2/gzip headers, Weather Routing GPX, boat and
  configuration XML, time-zone calibration), controller against a mock bridge HTTP server
  (state, unreachable, restart detection, drawing lock, focus/modal refusal, key allowlist,
  dedupe, activation fallback, REST confirmed vs unknown vs lost reply, deactivate fallback,
  viewport read-back, weather save once, path traversal, plan checks), HTTP API (flag off → 404,
  auth and origin checks, schema validation, stream push), shared helpers.
* **Bench end-to-end** (real OpenCPN 5.8.4 + bridge on Xvfb 1280×800, TigerVNC/websockify,
  NMEA simulator; Playwright Chromium with iPhone 14 and iPad Pro 11 emulation): route drawing,
  undo, finish; start/stop with native activation in OpenCPN and James confirmation; status
  values against OpenCPN's own panel; weather wizard through review and save; two devices;
  OpenCPN killed and restarted; VNC proxy killed and restarted; James restarted with a route
  active (no commands sent, active route shown); orientation change.
* **Simulated, not real**: the Weather Routing plugin was **not installed** on the bench; its
  files (boat, polar, configuration, exported route) were written in the plugin's format and a
  synthetic GRIB2 file was generated. The plugin's own calculation was not run.
* **Not tested**: any iOS/iPadOS hardware or Safari (Chromium emulation only — touch events,
  Safari background suspension and wake lock are unverified); OpenCPN 5.10+/5.12 and its REST
  server (mock only); a Raspberry Pi; a real GPS/NMEA 2000 source; any autopilot (none was
  connected, by design).
