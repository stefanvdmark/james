# james_bridge_pi

A small OpenCPN plugin that lets the James server (on the same computer) read
OpenCPN's routes and navigation state and make a few narrow, verified chart
requests. It exists because OpenCPN 5.8 has no other interface for this: its
REST server only accepts uploads, and keyboard automation alone cannot confirm
anything.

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
| `POST /v1/windows/show?name=` | Bring an already-open allowlisted plugin window forward |
| `POST /v1/routes/import` | Add a route (used to save an exported weather route; never activates it) |

It deliberately has **no** endpoint to activate or deactivate routes, change
settings, send keys, delete anything, run commands or talk to an autopilot.

## Security

* Listens on `127.0.0.1` only (port 8091; `~/.opencpn/plugins/james_bridge/port` to change).
* Every request needs `Authorization: Bearer <token>`; the token is generated on first
  start in `~/.opencpn/plugins/james_bridge/token` (mode 600, directory 700).
* Requests with an `Origin` header are rejected, so a web page in a browser on the
  same machine cannot use it even with the token.
* At most 8 concurrent connections, 16 KB headers, 4 MB bodies, 10 s socket timeouts.
* All OpenCPN API calls run on OpenCPN's GUI thread (`CallAfter`), with a 3–5 s timeout.

## Build and install (Raspberry Pi OS / Debian bookworm)

```sh
sudo apt install build-essential cmake libwxgtk3.2-dev
./install.sh            # as the user that runs OpenCPN, e.g. pi
```

Then enable it in OpenCPN (Options → Plugins → James Bridge → Enable), or close
OpenCPN and run `./install.sh --enable`. Give the token to James — see
`docs/interface/NAVIGATION-EXPERIMENT.md`.

Remove: `./install.sh --uninstall` (add `--purge` to delete the token).

Compatibility: built and tested against OpenCPN 5.8.4 (plugin API 1.17,
`third_party/opencpn/ocpn_plugin.h` from tag `Release_5.8.4`). It should load in
later 5.x releases (the API is backwards compatible) but that is untested.
The Flatpak OpenCPN is not supported.
