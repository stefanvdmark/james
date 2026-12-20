# James marine interface — HTTP and WebSocket API (v1)

Base: the James origin, e.g. `http://127.0.0.1:8090`. All responses are JSON with
`Cache-Control: no-store`. Errors: `{ "error": "<code>", "message": "<text>" }`.

**Authentication.** With `auth.mode: "password"` every route except `health`, `session`,
`session/login` and `session/logout` requires the `james_session` cookie.
**Origin.** Every non-GET request and every WebSocket upgrade must carry an `Origin` header
equal to the host the browser used, or listed in `server.allowedOrigins` (403 otherwise).
Request bodies must be `application/json` (415 otherwise), at most 64 KiB.

The API is read-only towards the boat: no route sends anything to Signal K, Home Assistant or
the VNC server except subscriptions and the VNC byte stream the user's browser produces. The
exceptions are the experimental Navigation view (`/api/v1/opencpn/*`, below), which exists
only when `experiments.navigation` is true, and notification delivery, which calls only the
Home Assistant `notify.<service>` services listed in `notifications.homeassistant.recipients`.

## Session

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/v1/health` | — | `{ status: "ok", version }` (no auth) |
| GET | `/api/v1/session` | — | `{ authRequired, authenticated }` |
| POST | `/api/v1/session/login` | `{ password }` | 200 + `Set-Cookie: james_session=…; HttpOnly; SameSite=Strict[; Secure]`; 401 wrong password; 429 after 10 attempts in 15 min |
| POST | `/api/v1/session/logout` | — | clears the cookie, revokes the session |

## Application

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/v1/bootstrap` | `{ version, vessel, auth: {mode}, capabilities, apps, metrics, bindings, mode, layouts: {helm, overview}, vnc: {enabled, label}, demo: {enabled, scenarios}, serverTime }` |
| GET | `/api/v1/system` | `SystemHealth` (host, CPU usage/load/temperature, memory, storage, Pi power/under-voltage, James process, service checks, internet, Tailscale). Cached 5 s |
| GET | `/api/v1/apps/status` | `{ apps: [{ id, availability: available\|unavailable\|unknown, checkedAt, detail }] }` — server-side probes, cached 20 s |
| GET | `/api/v1/mode` | `{ mode, changedAt, history: [{ mode, from, at }] }` |
| PUT | `/api/v1/mode` | body `{ mode: "harbour"\|"away"\|"at_anchor"\|"underway" }` → new state. Records the mode only; switches nothing on board |
| GET | `/api/v1/layouts/{helm\|overview}` | the stored layout (`james.layout` v1) or the default |
| PUT | `/api/v1/layouts/{helm\|overview}` | body = layout; validated (schema, version, kind, unique widget ids, known types); 400 if invalid |
| DELETE | `/api/v1/layouts/{helm\|overview}` | reset to the default; returns it |
| GET | `/api/v1/homeassistant/entities` | `{ entities: [{ entityId, name, deviceClass, unit, state, lastUpdated }] }` — sensor discovery via one `get_states`; 409 when HA is not configured |

`capabilities.control` is always `false` in this version.

## Reliability and notifications

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/v1/reliability` | `ReliabilityOverview` (overall health, attention list, system, services, connectivity, backup, heartbeat) |
| GET | `/api/v1/reliability/history?range=24h\|7d\|30d` | history series (avg/min/max per bucket, `null` = no data) |
| GET | `/api/v1/reliability/overhead` | the monitor's own resource use |
| GET | `/api/v1/notifications` · `/api/v1/events` | `{ events, summary }`; filters `state`, `severity`, `category`, `dismissed`, `simulated`, `limit`, `before` |
| POST | `/api/v1/notifications/{id}/ack\|read\|dismiss` · `/api/v1/notifications/read-all` | updated event and summary; 409 when dismissing an active alarm |
| GET | `/api/v1/notifications/channels` | channels, effective policies per category and mode, retry settings |
| POST | `/api/v1/notifications/test` | body `{ severity, channel, recipient?, message? }` → `{ event, deliveries }` |
| POST | `/api/v1/notifications/simulate` | body `{ kind, deliver? }` → simulated events (labelled; touch nothing) |

Details, the event model and payloads: [RELIABILITY.md](RELIABILITY.md) and
[NOTIFICATIONS.md](NOTIFICATIONS.md).

## Data stream — `GET /api/v1/stream` (WebSocket)

Query: `feed=live` (default) or `feed=demo&scenario=sailing|anchored`. Server → browser only;
messages from the browser are ignored. Max 32 concurrent streams.

```jsonc
// first message
{ "type": "snapshot", "feed": "live", "serverTime": 1765472400000,
  "bindings": { "navigation.speedOverGround": { "source": "signalk", "ref": "navigation.speedOverGround", "staleAfterSec": 10 } },
  "sources": [ { "id": "signalk", "label": "Signal K", "state": "connected", "lastMessageAt": 1765472399800, "detail": null, "version": "2.38.0" },
               { "id": "homeassistant", "label": "Home Assistant", "state": "connected", "lastMessageAt": 1765472390000, "detail": null, "version": "2026.12.1" } ],
  "points": [ { "id": "navigation.speedOverGround", "v": 3.21, "src": "signalk", "ref": "navigation.speedOverGround",
                "prov": "nmea0183.GP", "st": 1765472399000, "rt": 1765472399010, "b": 1765472399010, "s": "ok" } ] }
// then, at most every 250 ms when something changed
{ "type": "delta", "serverTime": 1765472400250, "points": [ … ], "sources": [ … ] }
// every 10 s
{ "type": "heartbeat", "serverTime": 1765472410000 }
```

Point fields: `v` value in SI units (number, boolean, string, position `{latitude, longitude}`,
notification object, or `null`), `src` source, `ref` Signal K path or HA entity id, `prov`
upstream `$source`, `st` source timestamp (ms, `null` if unknown or implausible), `rt` receive
time, `b` freshness basis, `s` status `ok | unavailable | invalid`. The browser computes
availability (`live/stale/…`) from `b`, the metric's `staleAfterSec` and the source state.

Source states: `connecting`, `connected`, `disconnected`, `auth_failed`, `not_configured`.

## Remote desktop — `GET /api/v1/vnc` (WebSocket)

Subprotocol `binary`. Bridges RFB bytes to the configured upstream (websockify or VNC TCP).
The upstream cannot be chosen by the client (query parameters are ignored). 429 when
`vnc.maxClients` connections are open. VNC authentication happens end-to-end between noVNC
and the VNC server.

## Navigation experiment — `/api/v1/opencpn/*`

Only when `experiments.navigation` is `true`; otherwise every path answers 404. Same session
and origin rules as the rest of the API. Background: [NAVIGATION-EXPERIMENT.md](NAVIGATION-EXPERIMENT.md).

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/v1/opencpn/state` | — | `NavigationState`: `bridge` (link state, version, `features`: `routeCreation`, `navigation`, `navigationCommandsEnabled`, `follow` — `null` for an old bridge) / `rest` link states, `follow` (OpenCPN's follow mode, `null` if unknown), `opencpn` (version, instance, `restartedAt`), `fix` (with `fixTime`, `receivedAt`), `viewport`, `routes` (with points), `active` (route and waypoint GUIDs, only as OpenCPN reports them), `leg` (BTW, DTW, XTE from OpenCPN), `creation` (drawing lock holder), `pending` (awaited activation/deactivation), `capabilities`, recent `events`, `serverTime` |
| POST | `/api/v1/opencpn/command` | `{ op, requestId, clientId, clientLabel?, confirm?, args? }` | `NavCommandResult` `{ outcome, message, data? }`, outcome `confirmed` (read back from OpenCPN) · `requested` (sent, not yet visible) · `ready` (keys may be sent now) · `fallback` (do it in OpenCPN; James will confirm) · `failed` · `unknown` (no reply; check OpenCPN). 400 on a malformed command |
| GET | `/api/v1/opencpn/weather` | — | `WeatherOverview`: GRIB inventory, boats, polars, plugin positions/configurations, exported weather routes; 503 when the bridge is unreachable |
| POST | `/api/v1/opencpn/weather/check` | `{ from:{lat,lon,label?}, to, departure (ms), expectedSpeedKn, preset? }` | `{ checks: [{ id, label, state: ok\|warn\|fail\|unknown, detail }], overview }` |
| GET | `/api/v1/opencpn/log` | — | `{ lines }` — tail of `opencpn.log` |

Command ops: `chart.zoom {factor}`, `chart.centerVessel`, `chart.jumpTo {lat, lon}`,
`chart.follow {enable}` (5.14 bridge), `route.show {guid}`, `routeCreation.begin` (with the
5.14 bridge it puts OpenCPN in route mode and answers `requested`; with an old bridge it answers
`ready` for the Ctrl+R key), `routeCreation.finish` (5.14 bridge: ends route mode and reports
saved / discarded / no route), `routeCreation.takeOver`, `routeCreation.release`,
`input.prepare {key}` / `input.sent {key}` (key `route.start` · `route.finish` ·
`route.undoPoint`; only for the device holding the drawing lock; the keys themselves travel over
that device's own VNC connection; with the 5.14 bridge only `route.undoPoint` is used),
`nav.activate {guid}` and `nav.deactivate {guid?}` (both need `confirm: true`; activation is
refused while another route is active, deactivation only acts on the given/seen active route;
which mechanism is used is in `capabilities["nav.activate"]`), `window.show {name: weather_routing|grib|route_manager}`,
`weather.saveRoute {file}`, `rest.requestPin`, `rest.confirmPin {pin}`, `rest.forget`.
A repeated `requestId` from the same `clientId` returns the first result without running the
command again; activation, deactivation, saving and drawing start are single-flight.

The data stream (`/api/v1/stream`) additionally carries `{ "type": "opencpn", "state": … }`
when the experiment is on: once on connect and whenever the state changes (≈ 1/s while the
position updates).

## Static files

`/` and any non-API path serve the single-page app (`index.html`); `/assets/*` are immutable,
pre-compressed (gzip) files. Security headers on every response: CSP (`default-src 'self'`,
`frame-src` limited to configured iframe apps, `frame-ancestors 'self'`),
`X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.
