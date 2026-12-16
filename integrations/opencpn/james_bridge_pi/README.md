# james_bridge_pi

A small OpenCPN plugin that lets the James server (on the same computer) read
OpenCPN's routes and navigation state and make a few narrow, verified chart
requests. It exists because OpenCPN has no other interface for this: its REST
server only accepts uploads and route activation, and keyboard automation alone
cannot confirm anything.

Version 0.2 requires **OpenCPN 5.14 or newer** (plugin API 1.21, `HostApi121`).
For OpenCPN 5.8–5.12 use version 0.1 from git history (commit `c39a59d`).

Experimental, for the James **Navigation** view only (`experiments.navigation`).
License: GPL-2.0-or-later (it compiles against OpenCPN's GPL plugin header).

## What it does

| Endpoint | Purpose |
|---|---|
| `GET /v1/ping`, `/v1/status` | Instance id, OpenCPN window title (version), whether the chart canvas has keyboard focus, open modal dialog, allowlisted windows (Weather Routing, GRIB, Route Manager) |
| `GET /v1/routes?points=0\|1` | OpenCPN's routes with points, active route and waypoint |
| `GET /v1/navigation` | Last position fix, active leg (BTW/DTW/XTE from OpenCPN), chart viewport |
| `GET /v1/events?after=&wait=` | Long-poll of OpenCPN route messages (`OCPN_RTE_ACTIVATED`, `…_DEACTIVATED`, `OCPN_WPT_ARRIVED`, …) |
| `GET /v1/files?kind=`, `/v1/file?kind=&name=` | Read-only listing/download of GRIB files and Weather Routing boats, polars, exported routes, configuration |
| `GET /v1/log` | Tail of `opencpn.log` (diagnostics) |
| `POST /v1/canvas/focus` | Give the chart canvas keyboard focus (refused while a modal dialog is open) |
| `POST /v1/canvas/zoom`, `/center-vessel`, `/jump` | Move the chart view (`CanvasJumpToPosition`) |
| `POST /v1/canvas/follow?enable=0\|1` | Follow mode on the focused chart (`PluginSetFollowMode`), answers with `PluginGetFollowMode` |
| `POST /v1/route-creation/start`, `/finish` | OpenCPN's route tool (`RouteCreatePI`); finish returns the new route's GUID and whether OpenCPN kept it (≥ 2 points). Refused while a modal dialog is open or a route is already being drawn |
| `POST /v1/navigation/activate?guid=`, `/deactivate?guid=` | `ActivateRoutePI`, **only** if the opt-in file `navigation-commands` contains `enabled` (else 403). Deactivate only acts on the route that is active. Answers with OpenCPN's state after the call (`IsRouteActive`, active route and waypoint) |
| `POST /v1/windows/show?name=` | Bring an already-open allowlisted plugin window forward |
| `POST /v1/routes/import` | Add a route (used to save an exported weather route; never activates it) |

It deliberately has **no** endpoint to change settings, send keys, delete
anything, run commands or talk to an autopilot. Route activation is off unless
the opt-in file exists (`echo enabled > <data>/navigation-commands`, read on every
request); James additionally needs `"navigationCommands": "enabled"` in its own
config. `GET /v1/status` reports `api`, `features` and whether the opt-in is set.

## Security

* `<data>` is the plugin's directory under OpenCPN's private data dir:
  `~/.var/app/org.opencpn.OpenCPN/config/opencpn/plugins/james_bridge` (Flatpak) or
  `~/.opencpn/plugins/james_bridge` (apt/PPA/source).
* Listens on `127.0.0.1` only (port 8091; `<data>/port` to change).
* Every request needs `Authorization: Bearer <token>`; the token is generated on first
  start in `<data>/token` (mode 600, directory 700).
* Requests with an `Origin` header are rejected, so a web page in a browser on the
  same machine cannot use it even with the token.
* At most 8 concurrent connections, 16 KB headers, 4 MB bodies, 10 s socket timeouts.
* All OpenCPN API calls run on OpenCPN's GUI thread (`CallAfter`), with a 3–5 s timeout.

## Build and install

Run as the user that runs OpenCPN (e.g. pi), not root. The script detects the
Flatpak or packaged OpenCPN; pass `--flatpak` or `--native` to choose.

Flatpak (Flathub `org.opencpn.OpenCPN`): the plugin is compiled inside the
OpenCPN Flatpak against its own wxWidgets, with the Freedesktop SDK that the app
names (`flatpak info -m org.opencpn.OpenCPN | grep ^sdk=`):

```sh
flatpak install flathub org.freedesktop.Sdk//25.08   # once, for OpenCPN 5.14.2-1
./install.sh --flatpak       # installs ~/.var/app/org.opencpn.OpenCPN/lib/opencpn/libjames_bridge_pi.so
```

Packaged / source-built OpenCPN 5.14+:

```sh
sudo apt install build-essential cmake libwxgtk3.2-dev
./install.sh --native        # installs ~/.local/lib/opencpn/libjames_bridge_pi.so
```

Then enable it in OpenCPN (Options → Plugins → James Bridge → Enable), or close
OpenCPN and run `./install.sh --enable`. Give the token to James — see
`docs/interface/NAVIGATION-EXPERIMENT.md`.

Remove: `./install.sh --uninstall` (add `--purge` to delete the token and opt-in).

Compatibility: built against `third_party/opencpn/ocpn_plugin.h` from OpenCPN
commit `bd6986a` (5.14.2, the commit the Flathub manifest builds) and tested
with OpenCPN 5.14.2 built natively from that commit. The Flatpak build path has
not yet been run against a real Flatpak installation.
