# Roadmap — James marine interface

v0.1 is a read-only, single-boat interface for evaluation aboard. The order below follows what
the boat needs next; nothing here is promised by date.

## Next (v0.2) — validate aboard and fill the gaps

1. **Validate on the Pi**: run the install and the checks in DEPLOYMENT.md, confirm the
   saloon sensor entity ids, measure CPU/memory on the Pi 5 next to OpenCPN, test Tailscale
   Serve on :8443 from the helm tablet and a phone, confirm TigerVNC scaling of the real
   desktop resolution.
2. **Victron BMV-712**: once it publishes to Signal K, map its battery id, add a history
   sparkline for voltage/SOC (in-memory ring buffer, no database).
3. **NMEA 2000 instruments**: per-metric `$source` selection in the Settings UI when several
   devices publish one path; heading/depth offsets are left to Signal K.
4. **Persistent sessions** (survive restarts) and a "sign out other devices" button.
5. **Freeboard over HTTPS**: optional same-origin path for Freeboard-SK through James so it can
   be embedded when James is served via Tailscale HTTPS (currently opens in a new tab).
6. **Alarm feed**: show active Signal K notifications (not only the anchor) with severity,
   read-only.

## Experiment — Navigation view (OpenCPN touch layer)

Built and bench-tested behind `experiments.navigation` (off by default); see
[NAVIGATION-EXPERIMENT.md](NAVIGATION-EXPERIMENT.md) for the capability matrix. Before it can
leave experiment status:

1. **Validate aboard** on the Pi 5 with the real Flatpak OpenCPN 5.14.2, GPS and touch
   devices: build `james_bridge_pi` with `./install.sh --flatpak` (never run against a real
   Flatpak yet) and enable it, run route drawing, start/stop (natively confirmed), weather
   wizard with the real Weather Routing and GRIB plugins; measure CPU next to OpenCPN.
2. **iPhone/iPad hardware**: Safari touch input on the chart, background/foreground recovery,
   wake lock, orientation, safe areas. Only Chromium emulation has been tested.
3. **Phone chart area**: the shared 1280×800-class desktop is small on a phone; consider a
   compact status strip in landscape and the window-level chart below.
4. **Stream size**: send routes only when they change (now ~7 KB/s per client).
5. **Route activation aboard**: start/stop through the 5.14 bridge works on the bench (no
   autopilot path). Before enabling the two opt-ins on the boat, check what OpenCPN sends on
   its outputs when a route is active (APB/RMB to an autopilot?) and keep it that way
   deliberately. The REST path (5.10+) remains mock-tested only and is not needed on 5.14.
6. **Upstream asks**: a plugin call for "undo last route point" (James still sends Ctrl+Z, which
   is OpenCPN's general undo); a remote interface for the Weather Routing plugin (compute,
   progress, result) — until then calculation stays in the plugin's own window.

## Production readiness — James Factory & Provisioning (P0 for commercial launch)

Treat the current reference Pi as an engineering prototype, not a production image to clone
blindly. The deliverable is a reproducible, versioned factory image and an idempotent provisioning
process that can commission device #2, #3 and #100 without repeating manual terminal steps.
Start capturing the current working configuration now, in parallel with field deployment; complete
and validate the factory process before shipping customer units.

### Milestones

1. **Configuration as code / reference inventory** — document and encode the OS and firmware
   versions, boot/NVMe layout, packages, OpenPlotter/MacArthur overlays and power settings,
   Signal K and plugins, OpenCPN, Docker/Compose and pinned container images, Home Assistant,
   Mosquitto, Zigbee2MQTT, TigerVNC/noVNC, James and service/autostart configuration. Capture
   dependencies, ordering and known workarounds. Keep hardware profiles and vessel settings
   separate. Export sanitized templates, never live customer data, credentials or identities.
2. **Idempotent bootstrap and factory image** — build from a clean supported base using
   version-controlled scripts/roles, pinned inputs and a documented ARM64 hardware profile.
   Automate package installation, directory ownership, service enablement, firewall/default
   exposure, configuration validation and release installation. Support the current SD boot +
   NVMe root layout or a validated alternative; do not assume one disk layout fits every unit.
   Produce a versioned image, manifest, checksums and a flashing procedure; keep an auditable
   source-of-truth rather than relying on a hand-maintained golden image.
3. **Per-device first boot / commissioning** — generate unique device ID/hostname, machine ID,
   SSH host keys, local secrets/passwords, MQTT credentials and any Zigbee network identity
   required by the deployment. Ensure no inherited Tailscale state or enrollment keys, API
   tokens, VNC passwords, personal Wi-Fi credentials, demo GPS data, vessel records or live
   Zigbee pairings. Provision integration credentials locally through supported APIs or explicit
   approval flows; no shared default passwords or embedded privileged tokens. Separate factory
   checks from customer enrollment; use one-time, scoped remote-access enrollment if offered.
4. **Customer setup wizard** — local-first discovery/access, secure initial account setup,
   vessel name/profile, network and optional remote access, detection and confirmation of NMEA,
   Victron, GNSS, Zigbee and cellular hardware, sensor/entity mapping and calibration. Provide
   guided fallback for unsupported devices and manual permission steps. Hardware wiring, bus
   termination, sensor pairing, offsets and safety-critical calibration/acceptance remain
   vessel-specific; never enable physical control based solely on auto-discovery.
5. **Factory acceptance tests** — automated smoke checks and a recorded per-unit QC report:
   boot and restart, NVMe, temperature and memory/cgroups, service/API connectivity, unique
   identity/credentials, VNC/Helm, no upstream internet dependency for local access, correct
   MacArthur power/shutdown behavior and hardware-dependent tests. Validate on a second clean
   Pi with no manual fixes outside the documented process, then repeat across multiple units.
   Verify that two units can coexist on the same network without identity/credential collisions.
6. **Release/update/recovery lifecycle** — extend CI to publish immutable versioned artifacts
   and factory images with checksums/signatures, manifests and compatibility checks. Separate
   OS/base updates from James application updates; preserve vessel configuration/state across
   upgrades, support rollback, encrypted backups, restore to replacement hardware, and factory
   reset that removes customer data and credentials. Test interrupted updates and power loss;
   never automatically update or reboot during navigation. Keep a documented rescue path.
7. **Production operations** — serialized inventory with hardware revision, image/release version
   and QC result; secure provisioning workflow and support diagnostics with consent/redaction.
   Measure hands-on factory setup time and customer onboarding time. Targets (not validated):
   95–100% automated software installation, 5–10 minutes active factory configuration per unit,
   no customer terminal commands for supported configurations.

Also capture the first Pi field finding: James Helm/Remote Desktop stopped connecting while an
old standalone noVNC tab was open; closing that tab restored access. Root cause is unconfirmed.
Add concurrent-client and stale-session regression tests, clear connection errors, and explicit
view-only vs interactive behavior; shared X11 input is not independent across clients.


### Reference Pi — 2026-12-25: OpenCPN autostart (validated)

The unattended remote reboot test recovered James, Tailscale, Signal K, Home Assistant,
Zigbee2MQTT, Mosquitto and the desktop without manual intervention; no failed systemd units
were reported. OpenCPN alone did not start because its desktop autostart entry was missing.
The reference installation uses the per-user Flatpak `org.opencpn.OpenCPN`
(version `5.14.2-1+bd6986a` at the time of this test), not the legacy native launcher.

Include the following XDG autostart file in the factory image/provisioning scripts, owned by
the configured graphical desktop user (not root), at
`~/.config/autostart/opencpn.desktop`:

```ini
[Desktop Entry]
Type=Application
Name=OpenCPN
Exec=/usr/bin/flatpak run org.opencpn.OpenCPN
Terminal=false
StartupNotify=false
X-GNOME-Autostart-enabled=true
```

Ensure the same user has the Flatpak installed and that the configured headless graphical
session starts automatically via LightDM. Provision idempotently and avoid duplicate launchers.
After adding the entry, the owner confirmed a successful second remote reboot.

Factory acceptance: reboot without opening OpenCPN manually; verify `pgrep -af opencpn`,
the live chart in James and remote desktop accessibility. Record this as a separate check
from application/service startup. Repeat on a clean factory image and after a full cold boot;
the reference test establishes software-reboot recovery only, not cold-power recovery.

## Later

- **Profiles**: harbour / passage / night-watch layouts selected per device or by vessel mode
  (display only).
- **Log & trends**: depth, wind and battery history for the last 24 h.
- **Capability-based control** (explicitly out of scope for v0.1): a separate, opt-in module
  with per-device permissions, confirmation dialogs and audit log for lighting/switching via
  Home Assistant. Never autopilot, never the anchor alarm.
- **Window-level chart**: a dedicated VNC display or OpenCPN-only session per screen, so the
  Helm chart no longer shares the full desktop. Needs changes to the VNC setup on the Pi, so
  only with the owner's go-ahead.
- **Multi-language UI** (Dutch / English).

## Not planned for this product line

Multi-tenancy, billing, subscriptions, cloud accounts and AI features stay out of the boat
interface (the separate James core product covers the assistant).
