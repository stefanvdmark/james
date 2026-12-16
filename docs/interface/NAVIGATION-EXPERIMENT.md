# Experimental Navigation view — OpenCPN native touch interface

Status: **experiment**, off by default, bench-tested only (OpenCPN **5.14.2** built from source
in a cloud container, the same source commit as the Flathub 5.14.2 package; not yet on the boat,
not in the Flatpak itself, not on iOS hardware). See "What was tested" at the end before relying
on anything here.

Target: **OpenCPN 5.14** (Flathub `org.opencpn.OpenCPN` 5.14.2-1 aboard). The bridge plugin
0.2 needs 5.14 or newer (plugin API 1.21). The first version of this experiment was built on
5.8.4; its bridge 0.1 is in git history (commit `c39a59d`) and the James server still works with
it, falling back to instructions where 5.8 has no interface.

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

Bench screenshots (Chromium with iPad Pro 11 / iPhone 14 emulation, OpenCPN on Xvfb). The phone
screenshots are from the 5.8.4 bench; the iPad one is from 5.14.2.

## 1. What the investigation found

| Question | Finding (OpenCPN 5.14.2, plugin API 1.22 header from the Flathub source commit `bd6986a`; 5.8.4 / API 1.17 for comparison; Weather Routing 1.15.x file formats) |
| --- | --- |
| Can James read routes, the active route and leg data? | Yes, from a plugin: `GetRouteGUIDArray`, `GetRoute_Plugin`, `GetActiveRouteGUID`, `GetActiveWaypointGUID`, `SetPositionFixEx`, `SetPluginMessage` events (all versions). No such HTTP API exists in OpenCPN itself. 5.14 keeps routes in `navobj.db` (SQLite) and migrates `navobj.xml` on first start; the plugin API hides that. |
| Can a plugin activate or deactivate a route? | **5.14: yes**, `HostApi121::ActivateRoutePI(guid, activate)` and `IsRouteActive` (activating first deactivates any current route; James refuses that case itself). 5.8: no. |
| Can OpenCPN's REST server activate a route? | From **5.10**: `/api/activate-route` (with `/api/get-version`). It answers `NoError` without checking that the GUID exists, so the result must be read back. There is **no deactivate** endpoint, also not in 5.12 or 5.14. The server listens on all interfaces with a self-signed certificate; pairing uses a 4-digit PIN shown in OpenCPN. With the 5.14 bridge, James does not need it. |
| Can routes be drawn by touch? | **5.14**: `HostApi121::RouteCreatePI(canvas, start)` puts the chart in route mode and `RouteCreatePI(canvas, false)` finishes it and returns the route's GUID; taps on OpenCPN's chart add points. No keyboard focus is needed for start and finish. Undo stays **Ctrl+Z** (OpenCPN's generic undo; James sends it only while a route has at least one point). OpenCPN keeps the route if it has ≥ 2 points; if the chart loses keyboard focus OpenCPN still finishes the route (`m_FinishRouteOnKillFocus`). There is no "cancel" — a finished route has to be deleted in the Route Manager. 5.8: Ctrl+R / Escape keys only. |
| Can a plugin move the chart? | Yes, `CanvasJumpToPosition` (zoom = jump to same centre with a new scale; center; fit a route). **Follow mode** from 5.12 (API 1.20): `PluginSetFollowMode` / `PluginGetFollowMode`. |
| Can the Weather Routing plugin be driven remotely? | **No.** It has no messaging or remote API. Its inputs and outputs are files: `WeatherRoutingConfiguration.xml` (positions, configurations; written when its dialog closes), boat XML (`Polar FileName=`), polars, GRIB files in the GRIB plugin's directory, and routes exported to `PlannedRoutes/*.gpx` (with `opencpn:planned_departure`, per-point `etd` and `planned_speed`). |
| Is there a weather routing preset model? | No. "Comfort / Balanced / Performance" are James's names for groups of the plugin's **own** configuration fields (max wind, max swell, max upwind/downwind angles, avoid land, …). James shows the values to set in the plugin; it does not write the plugin's configuration. |

Consequences for the design:

* **Bridge plugin** (`integrations/opencpn/james_bridge_pi`, 0.2, GPL-2.0-or-later): small
  OpenCPN plugin, loopback-only HTTP, bearer token, no `Origin` allowed. Read endpoints for
  routes, navigation, events, files, log; a few allowlisted actions (chart focus/zoom/center/
  jump/follow, route mode start/finish, bring an allowlisted plugin window forward, import a
  route) and — only with its own opt-in file — activate/deactivate a route. It has **no**
  endpoint to change settings, send keys, delete, run commands or reach an autopilot. The
  browser never talks to it: only the James server does, with the token from `secrets.json`.
* **Keyboard actions** go through the user's own noVNC connection (the same RFB session that
  shows the chart), never through a separate input path. With the 5.14 bridge only **Ctrl+Z**
  (undo last point) is still a key; with an old bridge also Ctrl+R and Escape. Keys are only
  allowed for the device that holds the route-drawing lock, and only after the bridge has
  confirmed the chart canvas has focus and no modal dialog is open. No screen coordinates are
  used anywhere.
* **Activation** (best mechanism first): the 5.14 bridge's `ActivateRoutePI`, only with **two
  opt-ins** (James `navigationCommands: "enabled"` *and* the plugin file
  `navigation-commands` containing `enabled`); else OpenCPN's REST `/api/activate-route`
  (5.10+, paired, `navigationCommands: "enabled"`); else instructions to do it in OpenCPN.
  James never replaces an active route (stop it first), only stops the route the user saw as
  active, and only reports success after reading OpenCPN's state back. Stopping keeps the
  route. Without the opt-ins, stopping is done in OpenCPN and confirmed by read-back.

## 2. Capability matrix

"Native James" = James does it with its own touch UI. "Fallback" = James shows exactly what to
do in OpenCPN (in the same chart view) and confirms the result from OpenCPN's state.
Tested: **U** = unit/integration tests against a mock bridge or mock REST server, **B** =
bench end-to-end (Playwright, Chromium, iPhone/iPad device emulation, real OpenCPN **5.14.2**
with bridge 0.2, natively built — not the Flatpak), **B5.8** = bench on OpenCPN 5.8.4 with
bridge 0.1 only (first phase), **—** = not tested.

| Feature | Implementation mechanism | Implemented | Tested | Native James vs OpenCPN fallback | Known limitations | Recommended next step |
| --- | --- | --- | --- | --- | --- | --- |
| Chart view | Existing noVNC/RFB through James's VNC proxy, one connection per view, `scaleViewport` on, `resizeSession` off, `clipViewport` off | yes | B | native (OpenCPN pixels) | Shows the whole shared desktop scaled; small on a portrait phone; shared X11 input | Dedicated OpenCPN-only display (ROADMAP "Window-level chart") |
| VNC lifecycle | Cleanup on unmount, backoff reconnect, `pageshow`/`online`/`orientationchange` recovery, status chip | yes | B (proxy killed and restarted, rotation) | native | Safari background/foreground not tested on hardware | Test on iPhone/iPad aboard |
| Zoom ± / center on vessel | Bridge `CanvasJumpToPosition`, confirmed by viewport read-back | yes | U, B | native | Reported as "requested" if the viewport does not change in time | — |
| Show route / jump to waypoint | Bridge, fit bbox, read-back | yes | U, B | native | — | — |
| Follow vessel | Bridge `PluginSetFollowMode`, confirmed by `PluginGetFollowMode` (5.12+) | yes | U, B (on and off, read back) | native | Focused canvas only; on an old bridge: OpenCPN's own button | — |
| Route list and details | Bridge `/v1/routes` | yes | U, B | native | Unnamed routes shown as "Unnamed route" | — |
| Create route | 5.14 bridge: `RouteCreatePI(start)`, no keys; old bridge: Ctrl+R key. Per-device lock (15 min idle expiry); points are taps on OpenCPN's chart, counted from OpenCPN's route list | yes | U, B (iPhone emulation: start → 3 taps → undo → finish → 2-point route in OpenCPN) | native controls, points tapped on OpenCPN's chart | Taps land on the scaled desktop, so precision depends on zoom; if the chart loses focus OpenCPN finishes the route | Larger chart area on phones; try on a real touchscreen |
| Undo last point (Ctrl+Z) | Allowlisted key through the user's RFB session, focus verified by bridge; confirmed by a lower point count | yes | U, B | native | Ctrl+Z is OpenCPN's general undo: James only sends it while the new route has ≥ 1 point | Ask upstream for a plugin call |
| Finish route | 5.14 bridge: `RouteCreatePI(finish)` returns the GUID, then route read-back: saved / discarded (< 2 points) / no route / unknown. Old bridge: Escape key | yes | U, B | native | — | — |
| Cancel route | — | no (by design) | — | fallback: delete in Route Manager | OpenCPN has no cancel | — |
| Start navigation (5.14 bridge) | Confirmation dialog → bridge `ActivateRoutePI` → confirmed only when OpenCPN reports the route active; lost reply → read-back → confirmed or "unknown". Off unless **both** opt-ins are set; refused while another route is active | yes | U, B (iPad: confirmed; status strip matched OpenCPN's "This Leg" panel) | native | Tested only on a bench without an autopilot path | Test aboard with the autopilot disconnected from OpenCPN's outputs |
| Start navigation (fallback) | Confirmation dialog → instructions → confirmed when OpenCPN reports the route active | yes | U, B5.8 | fallback | Requires a tap in OpenCPN's context menu | — |
| Start navigation (REST, 5.10+) | OpenCPN REST `/api/activate-route` (PIN pairing, pinned TLS fingerprint), off unless `navigationCommands: "enabled"`, confirmed by read-back, else "unknown". Used only when the bridge cannot activate | yes | U only (mock REST) | native | **Not tested against a real OpenCPN REST server**; it listens on all interfaces | Prefer the bridge on 5.14; keep REST off |
| Stop navigation | 5.14 bridge `ActivateRoutePI(guid, false)` for the route the user saw active (same two opt-ins), confirmed by read-back; else instructions + read-back. Route stays saved | yes | U, B (iPad: confirmed, route kept) | native with opt-ins, else fallback | — | — |
| Navigation status | Bridge leg data (BTW, DTW, XTE as OpenCPN computes them), remaining distance and "ETA at SOG" computed by James from OpenCPN's route and fix | yes | U, B (values matched OpenCPN's "This Leg" panel) | native | Cannot tell a simulated NMEA source from a real one; ETA only above 0.5 kn | Show OpenCPN's own source name if exposed |
| Stale / unavailable values | Server-clock age; stale after 10 s; `—` for missing | yes | U, B (OpenCPN killed: "not reachable"; stale fix shown) | native | — | — |
| Weather: plan (Level B) | James wizard; places from the fix, the plugin's positions and route ends | yes | U, B | native | James does not write the plugin's configuration | — |
| Weather: conditions presets | Comfort / Balanced / Performance mapped to the plugin's own field names; shown as values to set | yes | U | native display, values entered in the plugin | Not applied automatically | Write the configuration only if the plugin gains a reload/remote API |
| Weather: data check | GRIB header inventory (GRIB1/2, gzip; time range, area, parameters, age), boat/polar files, position | yes | U, B (synthetic GRIB2) | native | bz2 GRIBs reported but not inspected; data values never decoded | — |
| Weather: calculate | Bridge brings the plugin window forward; user presses Compute | partly | B (window refusal path; plugin not installed on the bench) | fallback | Plugin must be opened once in OpenCPN; no progress or result signal | Upstream: messaging API in weather_routing_pi |
| Weather: review | Parse exported GPX (distance, duration, average/fastest leg, warnings) | yes | U, B (plugin-format file) | native | Needs Export Route in the plugin first | — |
| Weather: save | Bridge `routes/import`; never activates; refuses duplicates | yes | U, B (4-point route added to OpenCPN 5.14.2, not active) | native | — | — |
| REST pairing UI | PIN request/confirm, forget key | yes | U | native | 5.10+ only; not needed with the 5.14 bridge | — |
| Multi-device | Server-side state shared by all clients; drawing lock with take-over banner | yes | U, B (iPad + iPhone) | native | Shared X11 input means both see the same desktop | — |
| Recovery | OpenCPN restart detection (instance id), James restart, reconnects: never sends navigation commands on its own | yes | U, B (OpenCPN 5.14.2 killed and restarted; VNC proxy restarted) | native | — | — |
| Flatpak OpenCPN | `install.sh --flatpak` builds the bridge inside the OpenCPN Flatpak (`flatpak run --devel`, its wxWidgets 3.2.9, Freedesktop SDK 25.08) and installs it to `~/.var/app/org.opencpn.OpenCPN/lib/opencpn/` | yes | script logic only, with a stand-in `flatpak` command | — | **The real Flatpak build and load are untested** (the bench cannot reach Flathub) | Run `./install.sh --flatpak` on the Pi and report the result |
| Wake lock | Screen Wake Lock API while navigation is active | yes | — (no hardware) | native | iOS support varies by version | Test on iPhone |
| Autopilot | — | **no, by design** | — | — | James never sends autopilot, heading, rudder or steering commands | — |

## 3. Safety model

* Feature flag `experiments.navigation` (default **false**): with it off, no Navigation tab,
  no `/api/v1/opencpn/*` routes (404), no bridge polling. The existing Helm, Remote Desktop
  and Advanced Desktop views are unchanged either way.
* Starting/stopping navigation from James needs **two opt-ins**: `opencpn.navigationCommands`
  (default **"disabled"**) set to `"enabled"` in James's config, **and** a file
  `navigation-commands` containing `enabled` in the plugin's data directory (see §5). Either
  one off → James shows how to do it in OpenCPN and only confirms the result. The plugin reads
  its file on every request, so deleting it turns activation off at once. Enable it only on a
  system **where an active OpenCPN route cannot steer the boat** (no autopilot connected to
  OpenCPN's NMEA outputs), or after checking that path deliberately. James itself never sends
  autopilot, heading or rudder commands.
* James never replaces an active route (the user stops it first), only stops the route the user
  saw as active, and never deletes a route.
* Every navigation-changing action needs an explicit confirmation on the device. The server
  deduplicates requests, allows one activation at a time, and never repeats a command after a
  reconnect, page reload or James restart. A disconnected browser never stops a route.
* Results are only "confirmed" after reading OpenCPN's state back. A lost reply is reported as
  "unknown", with the current OpenCPN state shown.
* James never starts a weather route, never writes OpenCPN's or the plugins' settings, and
  never changes OpenCPN's touchscreen, resolution or scaling settings. The VNC desktop is not
  resized (`resizeSession` off).
* No generic key or shell endpoint: allowlisted keys only (with the 5.14 bridge just Ctrl+Z),
  only for the lock holder, only with the chart focused and no dialog open.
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
* The bridge token goes into `secrets.json` (never into the config). Its path depends on how
  OpenCPN is installed (`<data>` below):
  * Flatpak: `~/.var/app/org.opencpn.OpenCPN/config/opencpn/plugins/james_bridge`
  * apt/PPA/source: `~/.opencpn/plugins/james_bridge`

```bash
sudo cat /home/pi/.var/app/org.opencpn.OpenCPN/config/opencpn/plugins/james_bridge/token | $J set-opencpn-token
# (apt OpenCPN: /home/pi/.opencpn/plugins/james_bridge/token)
sudo systemctl restart james-interface
$J check-config        # shows the navigation settings, never the token
```

## 5. Install on the Pi (bridge plugin)

Reproducible inputs: OpenCPN 5.14.2's plugin header vendored in
`integrations/opencpn/james_bridge_pi/third_party/opencpn/ocpn_plugin.h` (commit `bd6986a`, the
one the Flathub 5.14.2 manifest builds). The plugin must be compiled against the same
wxWidgets as OpenCPN (3.2). The release tarball carries the source in `opencpn-bridge/`.
`install.sh` detects which OpenCPN is installed (or use `--flatpak` / `--native`); run it as the
user that runs OpenCPN (pi), not root. It never installs, upgrades or replaces OpenCPN.

**Flatpak OpenCPN (Flathub `org.opencpn.OpenCPN`, the setup aboard):**

```bash
flatpak info -m org.opencpn.OpenCPN | grep ^sdk=      # e.g. org.freedesktop.Sdk/aarch64/25.08
flatpak install flathub org.freedesktop.Sdk//25.08     # build tools, once (~ several hundred MB)
cd opencpn-bridge && ./install.sh --flatpak
```

The build runs inside the OpenCPN Flatpak (`flatpak run --devel`), against the app's own
wxWidgets headers (the Flathub manifest keeps them for plugin builds). Output goes to
`~/.cache/james_bridge_pi/build-flatpak` (log next to it); the library is installed to
`~/.var/app/org.opencpn.OpenCPN/lib/opencpn/libjames_bridge_pi.so`, a directory OpenCPN's
Flatpak build scans for plugins. The Flatpak shares the host network (`--share=network`), so the
James server reaches the bridge on `127.0.0.1:8091` as usual. **Untested on a real Flatpak** —
see §9.

**apt / PPA / source-built OpenCPN 5.14+:**

```bash
sudo apt install build-essential cmake libwxgtk3.2-dev
cd opencpn-bridge && ./install.sh --native     # installs to ~/.local/lib/opencpn/
```

Then, for both: enable it in OpenCPN → Options → Plugins → James Bridge → Enable (or close
OpenCPN and run `./install.sh --enable`, which keeps a backup of `opencpn.conf`). On first start
the plugin creates `<data>/token` (mode 600; `<data>` as in §4). The script does not touch any
other OpenCPN setting.

Check: `curl -s -H "Authorization: Bearer $(cat <data>/token)" http://127.0.0.1:8091/v1/status`
— `"api":"1.21"` and the `features` object show what this OpenCPN allows.

Route activation from James (optional, see §3): `echo enabled > <data>/navigation-commands` and
`"navigationCommands": "enabled"` in James's config. `rm <data>/navigation-commands` turns it off
again immediately.

Weather Routing: install the Weather Routing and GRIB plugins through OpenCPN's plugin manager
as usual (James does not install, upgrade or replace them). Open the Weather Routing window
once from OpenCPN's toolbar after each OpenCPN start so James can bring it forward later.

## 6. Rollback

1. Turn the experiment off: set `"experiments": { "navigation": false }` and
   `sudo systemctl restart james-interface`. Everything else in James keeps working.
2. Remove the plugin: `./install.sh --uninstall` (with `--flatpak` or `--native` if both
   OpenCPNs are installed) as the OpenCPN user (add `--purge` to also delete the token
   directory and opt-in file), then restart OpenCPN.
   For OpenCPN 5.8–5.12, bridge 0.1 (no route mode, follow or activation calls) is in git
   history at commit `c39a59d`; the James server works with either bridge.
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
| Bridge | 360 KB `.so` (0.2, x86_64); ≤ 8 connection threads; events ring of 200; calls on OpenCPN's GUI thread |
| Navigation UI chunk | 51 KB (15 KB gzip), lazy-loaded only on `/navigation` |
| GRIB inventory | reads files ≤ 32 MB, headers only, cached by size/mtime |

Measured on the 5.8.4 bench; not re-measured on 5.14.2. Pi 5 numbers still need to be measured aboard. The 7 KB/s per client should be reduced (send
routes only when they change) before using the view over a metered link.

## 8. Dependencies

* James server and UI: **no new npm dependencies** (uses the existing `ws`, `zod`, React,
  `@novnc/novnc`).
* Bridge runtime: OpenCPN **5.14 or newer** (API 1.21) with wxWidgets 3.2. Build: Flatpak —
  the Freedesktop SDK matching OpenCPN's runtime (25.08 for 5.14.2-1); apt — `build-essential`,
  `cmake`, `libwxgtk3.2-dev`. Licence GPL-2.0-or-later (it links OpenCPN's plugin API).
* Optional: Weather Routing and GRIB plugins for weather; OpenCPN's REST server is no longer
  needed with the 5.14 bridge.

## 9. What was tested — and what was not

* **Automated (`pnpm test`, 225 tests)**: parsers (GRIB1/GRIB2/gzip headers, Weather Routing
  GPX, boat and configuration XML, time-zone calibration), controller against a mock bridge HTTP
  server in both its 5.8 and 5.14 shapes (state, unreachable, restart detection, drawing lock,
  focus/modal refusal, key allowlist, dedupe, route mode start/finish without keys, discarded
  and empty routes, activation needing both opt-ins, never replacing an active route,
  deactivating only the seen route, lost replies read back as confirmed or unknown, follow
  mode, the old bridge's fallbacks, REST confirmed vs unknown vs lost reply, viewport
  read-back, weather save once, path traversal, plan checks), HTTP API (flag off → 404, auth
  and origin checks, schema validation, stream push), shared helpers.
* **Bench end-to-end on OpenCPN 5.14.2** (built from the Flathub manifest's source commit, run
  natively on Xvfb 1280×800 with TigerVNC/websockify and an NMEA simulator on an *input-only*
  connection; bridge 0.2; Playwright Chromium with iPhone 14 / iPad Pro 11 emulation):
  * route drawing on iPhone: plugin route mode, 3 taps, undo, finish → 2-point route saved
    (no Ctrl+R/Escape sent);
  * start and stop navigation on iPad through `ActivateRoutePI` with both opt-ins: confirmed,
    the status strip matched OpenCPN's "This Leg" panel (BTW 293°, DTW 3.25 NM, XTE 0.00 R),
    stopped with the route still listed;
  * follow mode on and off, each confirmed by read-back;
  * weather wizard through checks, review and save (4-point route added, not active);
  * two devices (lock shown on the second device, released 0.2 s after finish); OpenCPN killed and
    restarted; VNC proxy killed and restarted; orientation change.
* **Bench on OpenCPN 5.8.4** (first phase, bridge 0.1): the same flows with keys and
  instructions, plus James restarted with a route active.
* **Flatpak**: only `install.sh`'s own logic was exercised, with a stand-in `flatpak` command
  (mode detection, refusing to guess when both OpenCPNs exist, SDK check, build command line,
  install path under `~/.var/app`, conf editing only while OpenCPN is closed, uninstall).
  **Not tested**: compiling inside the real OpenCPN Flatpak and OpenCPN loading the plugin
  there — the bench cannot reach Flathub.
* **Simulated, not real**: the Weather Routing plugin was **not installed** on the bench; its
  files (boat, polar, configuration, exported route) were written in the plugin's format and a
  synthetic GRIB2 file was generated. The plugin's own calculation was not run.
* **Not tested**: any iOS/iPadOS hardware or Safari (Chromium emulation only — touch events,
  Safari background suspension and wake lock are unverified); OpenCPN's REST server (mock only);
  a Raspberry Pi; a real GPS/NMEA 2000 source; any autopilot (none was connected, by design —
  route activation was only exercised on a bench with no output connection).
