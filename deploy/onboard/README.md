# Onboard deployment (read-only v0.1)

Reference system: Raspberry Pi 5 (4 GB), Debian 12 arm64 / OpenPlotter, Signal K, Home Assistant
Container, Mosquitto, Zigbee2MQTT; OpenCPN as a separate application. James runs as one extra
container next to these and **does not modify them**: it only reads.

## 1. Prepare configuration

```bash
mkdir -p /opt/james/config
```

```bash
cp deploy/onboard/vessel.example.json /opt/james/config/vessel.json
```

```bash
cp deploy/onboard/mapping.example.json /opt/james/config/mapping.json
```

- `vessel.json`: your boat's name, battery capacity and reserve level, tank sizes. Used for estimates
  and assistant context.
- `mapping.json`: which Signal K path or Home Assistant entity is the **single authoritative source**
  for each James measurement, unit transform and freshness threshold (`staleAfterSec`). List Home
  Assistant entities that merely mirror Signal K values under `homeassistant.mirrors`. Validate:

```bash
docker run --rm -v /opt/james/config:/config:ro ghcr.io/stefanvdmark/james:v0.1.0 node dist/cli.mjs check-mapping /config/mapping.json
```

Zigbee sensors usually report only on change; set their `staleAfterSec` to cover the sensor's
maximum reporting interval (example: 3600 s) so a quiet but healthy sensor is not marked stale.

## 2. Credentials (kept on the backend only)

- Onboard password hash:

```bash
docker run --rm -it ghcr.io/stefanvdmark/james:v0.1.0 node dist/cli.mjs hash-password
```

- Signal K: if security is enabled, create a read-only device/user token in the Signal K admin UI
  and set `JAMES_SIGNALK_TOKEN`.
- Home Assistant: create a dedicated non-admin user, create a long-lived access token
  (Profile → Security) and set `JAMES_HA_TOKEN`.

## 3. Run

```bash
cp deploy/onboard/onboard.env.example deploy/onboard/onboard.env
```

Set `JAMES_TAG`, `JAMES_ONBOARD_PASSWORD_HASH`, tokens and `JAMES_CONFIG_DIR=/opt/james/config`, then:

```bash
docker compose -f deploy/onboard/compose.yaml --env-file deploy/onboard/onboard.env up -d
```

Open `http://<pi-address>:8090` on the boat network and sign in.

Networking: the container reaches services on the Pi through `host.docker.internal`
(`host-gateway`). Signal K on OpenPlotter normally listens on port 3000 and Home Assistant
Container (host network) on 8123. Port 8090 is used by default because Zigbee2MQTT's frontend often
uses 8080. Do **not** expose the port to the internet; remote access is out of scope for v0.1.

## Behaviour

- Read-only: no Signal K PUTs, no Home Assistant service calls, no autopilot or switching.
- Anchor alarms come from the existing Signal K anchor alarm plugin (`notifications.navigation.anchor`);
  James shows them as events and has no anchor algorithm of its own.
- No internet needed for dashboards, health, events and the local status summary. The AI assistant
  (off by default here) needs internet; phone push and remote access are not part of v0.1.
- No silent simulation: if a source is not configured or down, readings show as missing / not
  updating, and System health says why.
- Optional `JAMES_OPENCPN_URL` adds a link to an existing OpenCPN remote-desktop endpoint (hidden when empty).

## Verification status

The adapters were tested against **mock** Signal K and Home Assistant servers (see
`apps/core/test/adapters.test.ts`, `http.test.ts`) and the container was started offline with an
unreachable Signal K. They have **not yet been run against the real Pi**. Suggested first check on
board: deploy, open System health, confirm each mapped reading shows "Up to date" with the expected
source path/entity in the technical view, then unplug shore power or stop a sensor and watch events.
