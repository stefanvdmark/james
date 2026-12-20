# Deployment — James marine interface on the OpenPlotter Raspberry Pi

This installs James next to the existing services. It does **not** modify Signal K, OpenCPN,
OpenPlotter, RealVNC, TigerVNC, noVNC/websockify, `james-vnc.service`, `james-novnc.service`,
Tailscale, Home Assistant, Mosquitto, Zigbee2MQTT, Docker, boot or GPIO configuration, and it
never reboots the Pi. Everything it adds is listed in [What gets installed](#what-gets-installed)
and is removed by `uninstall.sh`.

The steps are ordered so that nothing is exposed until it has been tested: install → configure
→ test in the foreground through an SSH tunnel → enable the service → optionally publish on a
separate Tailscale HTTPS port.

## 0. Before you start (on the Pi)

```bash
node -v                      # the Node.js Signal K uses; James needs >= 18.17
ss -ltnp | grep ':8090 '     # nothing should be listening on 8090
tailscale serve status       # note the current mapping; James will not change it
```

If 8090 is taken, pick another port in step 2 (`server.port`) — the installer warns and will not
start the service on a busy port.

## 1. Build the release and copy it to the Pi

On a development machine (Node 24, pnpm 10):

```bash
pnpm install && pnpm package:marine     # → dist/interface/james-interface-0.4.0.tar.gz (~1.1 MB)
scp dist/interface/james-interface-0.4.0.tar.gz <user>@100.87.195.45:
```

On the Pi:

```bash
tar -xzf james-interface-0.4.0.tar.gz && cd james-interface-0.4.0
sudo ./install.sh            # installs files only; does not start anything
```

The installer creates the system user `james-interface` (no login, no home), copies the
release to `/opt/james-interface/releases/0.4.0` with `/opt/james-interface/current` pointing
at it, creates `/etc/james-interface` (config, env file, an empty `secrets.json` with mode 600)
and `/var/lib/james-interface` (state), and installs — but does not enable —
`james-interface.service`.

## 2. Configure

All commands below use this prefix (copy it once per shell):

```bash
J='sudo -u james-interface JAMES_CONFIG=/etc/james-interface/james.config.json JAMES_SECRETS=/etc/james-interface/secrets.json node /opt/james-interface/current/server.mjs'
```

1. **Vessel name and ports** — `sudo nano /etc/james-interface/james.config.json`: set
   `vessel.name`. Keep `server.host` at `127.0.0.1` for now.
2. **Sign-in password** (for the James interface itself):
   ```bash
   $J set-password
   ```
3. **Home Assistant** — create a long-lived access token in Home Assistant (your profile →
   Security → Long-lived access tokens; preferably for a separate non-admin user called e.g.
   "James"), then:
   ```bash
   $J set-ha-token
   $J discover-ha            # lists sensor entities with units (read-only get_states)
   ```
   Check that the entity IDs in `mapping.homeassistant.metrics` match the saloon sensor.
   The example config assumes Zigbee2MQTT's default naming
   `sensor.saloon_climate_temperature` / `sensor.saloon_climate_humidity`; **this has not been
   verified on the boat** — use the names `discover-ha` prints. James converts from the
   entity's own unit (°C/°F/K, %), so no unit setting is needed.
   Note: Home Assistant has no read-only tokens. James only ever sends `auth`,
   `subscribe_entities`, `get_states` and `ping` (enforced in code and tested), and the token
   never leaves the secrets file.
4. **Signal K token** (only if Signal K security is enabled; with security off no token is
   needed):
   ```bash
   $J request-signalk-token
   ```
   Approve the request in the Signal K admin UI → Security → Access Requests with **Read
   Only** permission. The command waits for approval and stores the token in `secrets.json`.
5. **Validate**:
   ```bash
   $J check-config           # prints a summary; never prints secrets
   ```

The rest of the defaults match the boat: Signal K `http://127.0.0.1:3000`, Home Assistant
`http://127.0.0.1:8123`, remote desktop via the existing websockify at
`ws://127.0.0.1:6080/websockify` (which serves TigerVNC on 127.0.0.1:5901), service checks for
Signal K, HA, Zigbee2MQTT, Mosquitto, TigerVNC, websockify, RealVNC, `james-novnc.service`,
`tailscaled.service` and `docker.service`. See [MAPPING.md](MAPPING.md) to map more sensors
(e.g. the BMV-712 once it publishes to Signal K).

## 3. Test in the foreground (nothing exposed yet)

```bash
sudo -u james-interface bash -c 'set -a; . /etc/james-interface/james-interface.env; exec node /opt/james-interface/current/server.mjs'
```

You should see `James marine interface started`, `Signal K stream connected` and
`Home Assistant connected` log lines (JSON, no secrets). Leave it running.

From your laptop, open an SSH tunnel through Tailscale and browse to it:

```bash
ssh -N -L 8090:127.0.0.1:8090 <user>@100.87.195.45
# then open http://localhost:8090
```

Check:

- sign in with the password from step 2;
- **Overview**: Signal K and Home Assistant show *Connected*; position/SOG/COG show *LIVE*
  only while GPS data is flowing; saloon temperature/humidity appear;
- **Helm**: enter the **VNC password of the boat desktop** (the same one the existing noVNC
  page asks for). The OpenCPN desktop appears view-only; the hand button enables interaction
  (it controls the shared desktop — the same screen other users see);
- **Anchor**: the status line matches Hoeken's Anchor Alarm (e.g. "No anchor set" when no
  anchor has been dropped since the plugin started);
- **Settings → Demo mode** shows violet DEMO data; switch it off again.

Stop the foreground process with Ctrl-C.

## 4. Enable the service

```bash
cd ~/james-interface-0.4.0 && sudo ./install.sh --enable
systemctl status james-interface
journalctl -u james-interface -f          # logs
curl -s http://127.0.0.1:8090/api/v1/health
```

The unit runs as `james-interface` with `Nice=5`, `CPUQuota=60%`, `MemoryMax=256M`, read-only
system access and write access to `/var/lib/james-interface` only. It restarts on failure.
After changing the config or secrets: `sudo systemctl restart james-interface`.
Sessions are kept in memory: after a restart you sign in again.

## 5. Access options

### a) SSH tunnel (no changes on the Pi)

As in step 3. Good for evaluation and for occasional remote use.

### b) Tailscale Serve on a separate HTTPS port (recommended for tablets/phones)

The existing root mapping (`https://openplotter.tail35e7af.ts.net/` → noVNC) stays as it is.
Add James on its own port, tailnet-only (Serve, **not** Funnel):

```bash
tailscale serve status                                   # before
sudo tailscale serve --bg --https=8443 http://127.0.0.1:8090
tailscale serve status                                   # root mapping unchanged, :8443 added
```

Then in `/etc/james-interface/james.config.json`:

```json
"server": { "host": "127.0.0.1", "port": 8090,
            "allowedOrigins": ["https://openplotter.tail35e7af.ts.net:8443"],
            "trustProxy": true }
```

and `sudo systemctl restart james-interface`. Open
`https://openplotter.tail35e7af.ts.net:8443` from any device on the tailnet. `allowedOrigins`
makes the cross-origin check accept the Tailscale name regardless of how the proxy forwards the
Host header; `trustProxy` lets James see the HTTPS scheme so the session cookie gets `Secure`.
(Only enable `trustProxy` while James listens on 127.0.0.1.)

Over HTTPS, browsers block `http://` iframes (mixed content): Freeboard-SK and the Anchor Alarm
webapp then open in a new tab instead of inside James, and the Freeboard chart option in Helm is
unavailable. The OpenCPN chart and all instruments work, because they go through James itself.

To remove: `sudo tailscale serve --https=8443 off`.

### c) Boat LAN (optional)

Set `"host": "0.0.0.0"` (password sign-in is required for any non-loopback address — James
refuses to start otherwise) and restart. Open `http://<pi-lan-address>:8090`. This is plain
HTTP: the James password crosses the boat Wi-Fi unencrypted, so only do this on a private boat
network (never marina Wi-Fi), or prefer Tailscale on board too. The remote desktop still asks
for the VNC password; James never exposes websockify or VNC directly.

### Helm display / kiosk

On a **separate** helm tablet or screen, open `/helm?kiosk=1` (immersive Helm Mode, no
navigation chrome). Do not run the kiosk on the Pi's own desktop with the OpenCPN chart: it
would show the desktop inside itself.

## Optional: experimental Navigation view

Off by default and not needed for anything above. It adds a touch layer over OpenCPN (routes,
start/stop confirmation, weather-routing assistant) and needs the `james_bridge_pi` OpenCPN
plugin, shipped as source in `opencpn-bridge/`. Install, token, configuration and rollback are
in [NAVIGATION-EXPERIMENT.md](NAVIGATION-EXPERIMENT.md) §4–6. In short:

```bash
# Flatpak OpenCPN 5.14 (Flathub): build tools once, then build inside the OpenCPN Flatpak
sudo -u pi flatpak install --user flathub org.freedesktop.Sdk//25.08   # or system-wide, as OpenCPN is installed
(cd opencpn-bridge && sudo -u pi ./install.sh --flatpak)  # then enable it in OpenCPN → Options → Plugins
sudo cat /home/pi/.var/app/org.opencpn.OpenCPN/config/opencpn/plugins/james_bridge/token | $J set-opencpn-token
# (apt OpenCPN 5.14+: apt install build-essential cmake libwxgtk3.2-dev; ./install.sh --native;
#  token in /home/pi/.opencpn/plugins/james_bridge/token)
# james.config.json: "experiments": {"navigation": true}, "opencpn": {"bridge": {"enabled": true, …}}
sudo systemctl restart james-interface
```

The bridge needs OpenCPN 5.14 or newer. The Flatpak build path is untested on real hardware;
see NAVIGATION-EXPERIMENT.md §9.

Rollback: set `experiments.navigation` back to `false` and restart James; remove the plugin
with `sudo -u pi ./install.sh --uninstall` in `opencpn-bridge/` and restart OpenCPN. Keep
`opencpn.navigationCommands` at `"disabled"` (and do not create the plugin's
`navigation-commands` file) on the boat until route activation has been checked against the
autopilot setup.

## Reliability dashboard and notifications (0.4)

Installing this release adds the **Health** page, the bell and the Notification Center. Nothing
else has to change: all new configuration sections have defaults, the existing
`james.config.json` keeps parsing, and the installer never overwrites it. With an unchanged
config you get system, connectivity and history monitoring of the services already listed,
in-app notifications only, no backup status, no heartbeat and no push.

To use the new features, first keep a copy of the working configuration (needed for rollback):

```bash
sudo cp -p /etc/james-interface/james.config.json /etc/james-interface/james.config.json.pre-0.4
```

Then compare your config with the new `config/james.config.example.json`:

1. `sudo -u james-interface node /opt/james-interface/current/server.mjs discover-services` and
   rewrite `system.services` with `checks` (see RELIABILITY.md). Keep unit and process names
   exactly as listed on this Pi.
2. Optional: `connectivity` (internet targets), `backup` (status file), `rules` (battery
   thresholds for your bank).
3. Optional: Home Assistant push — read the migration section in NOTIFICATIONS.md **before**
   adding channels, so alarms already pushed by HA automations are not sent twice.
4. Optional: external heartbeat — only with a receiver you control
   (`set-heartbeat-token --generate`, then `heartbeat.url` and `enabled`).
5. `check-config`, then `sudo systemctl restart james-interface`.

New files in `/var/lib/james-interface`: `events.jsonl` (notification history, bounded),
`history.json.gz` (metric history, ~tens of KB), `reliability-state.json`, `identity.json`.
The unit file is unchanged: no new privileges, paths or capabilities are needed.

**Manual acceptance checklist** (on the boat, after an approved deployment):

- [ ] Health page loads on desktop, iPhone and iPad; the verdict matches reality.
- [ ] Every service shows a real state; a unit name typo shows *unknown*, not healthy.
- [ ] Stop James for 5 minutes (`systemctl stop`), start it: the timeline shows the restart and
      the history shows a gap, not zeros.
- [ ] Internet: unplug the uplink for 5 minutes: *internet lost* after ~2 minutes, recovery
      after it returns, both in the timeline; no repeated pushes.
- [ ] Send a test notification in-app and (if configured) to each HA recipient; the phone shows
      `[TEST]`; the result says *submitted*.
- [ ] With Home Assistant stopped, a test to HA shows *retrying* with the next attempt time.
- [ ] Each simulation appears labelled SIMULATION and does not change the health verdict;
      *System recovery* resolves them. Nothing on board reacted.
- [ ] Reboot the Pi: boot event in the timeline, notification history still there.
- [ ] Bell counter updates without reloading; acknowledging an alarm keeps it active.
- [ ] `/api/v1/reliability/overhead` and `systemctl status james-interface` show memory well
      below the unit's 256 MB limit.
- [ ] Existing pages (Overview, Helm, Anchor, Systems, Apps, Remote desktop) work as before.

**Rollback**: `sudo ./uninstall.sh --previous` switches back to the previous release. The new
files in `/var/lib/james-interface` are ignored by older releases and can stay (or be removed:
`events.jsonl`, `history.json.gz`, `reliability-state.json`, `identity.json`). The previous
release ignores the new top-level sections, but it requires `kind` on every service: if you
rewrote `system.services` with `checks`, restore the copy before restarting:

```bash
sudo cp -p /etc/james-interface/james.config.json.pre-0.4 /etc/james-interface/james.config.json
sudo ./uninstall.sh --previous
```

If you enabled HA push for a category, re-enable the corresponding HA automation when rolling
back.

## Upgrade, rollback, removal

```bash
sudo ./install.sh                # from a newer release directory: config, secrets, state are kept
sudo ./uninstall.sh --previous   # switch back to the previous release and restart
sudo ./uninstall.sh              # stop and remove service and program files (keeps /etc, /var/lib)
sudo ./uninstall.sh --purge      # also remove config, secrets, state and the james-interface user
sudo tailscale serve --https=8443 off   # if you added the Serve mapping
```

## What gets installed

| Path | Owner / mode | Content |
| --- | --- | --- |
| `/opt/james-interface/releases/<version>/` | root, 755 | `server.mjs`, `public/` (built UI), docs |
| `/opt/james-interface/current` | symlink | active release |
| `/opt/james-interface/previous` | root | path of the previous release (after an upgrade) |
| `/etc/james-interface/james.config.json` | root:james-interface 640 | configuration (no secrets) |
| `/etc/james-interface/james-interface.env` | root:james-interface 640 | paths, log level |
| `/etc/james-interface/secrets.json` | james-interface 600 | password hash, HA token, Signal K token |
| `/var/lib/james-interface/` | james-interface 750 | `vessel-mode.json`, `layouts.json`, `events.jsonl`, `history.json.gz`, `reliability-state.json`, `identity.json` |
| `/etc/systemd/system/james-interface.service` | root 644 | the unit (enabled only with `--enable`) |
| user `james-interface` | system account | no login shell, no home directory |

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Signal K *auth failed* | Security is on: run `request-signalk-token` and approve read access |
| Signal K values *stale* while connected | The source stopped sending (GPS/instrument bus); Signal K admin → Data Browser |
| Home Assistant *not connected* | `set-ha-token`; HA reachable at `127.0.0.1:8123`; `journalctl -u james-interface` |
| Climate *invalid* | The entity reports an unexpected unit; `discover-ha` shows it |
| Chart: "closed the connection before sign-in" | After a wrong VNC password TigerVNC refuses new connections for a short while; James retries automatically |
| Chart never connects | `systemctl status james-novnc` (websockify on 6080) and `james-vnc` (user service) |
| 403 "Cross-origin request rejected" | Add the exact browser origin to `server.allowedOrigins` |
| Locked out | `$J set-password`, then `sudo systemctl restart james-interface` |
