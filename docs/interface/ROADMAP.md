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
