# Reliability dashboard

The **Health** page (`/reliability`) answers one question: *is my boat server healthy, and is
there anything that needs my attention?* It is read-only. James checks; it never restarts a
service, changes the network, starts a backup or touches equipment.

See [NOTIFICATIONS.md](NOTIFICATIONS.md) for the event model, the Notification Center,
delivery to phones, simulations and the external heartbeat.

## What is shown

| Section | Content | Source (read-only) |
| --- | --- | --- |
| Overall | Healthy / Degraded / Unhealthy / Unknown / Stale, headline, attention list, last check, last time healthy, current policy (vessel mode), version | combined from everything below + active alarms |
| Quick figures | Pi uptime and boot time, James uptime, CPU temperature and use, memory and swap, worst disk, power supply, internet | `/proc`, `/sys`, `statfs`, firmware `get_throttled` |
| Services | Per service: status, what failed, uptime, systemd restarts, last restart, last check, failures in 24 h, response time; expand to see every check | `systemctl show` (one batched call), `/proc/<pid>`, HTTP/TCP/MQTT probes on loopback, adapter data freshness |
| Connectivity | Local network, internet, Tailscale, Signal K and Home Assistant links, configured uplinks; losses in 24 h. Cellular and Starlink appear as *future uplinks* until configured | default route, interface state, TCP handshake, adapter state |
| Backup | Last success, age, result, remote verification, overdue | a status file or a backup folder (see below) |
| External monitoring | Heartbeat state, receiver, last accepted beat, data estimate | James' own heartbeat sender |
| History | CPU use, CPU temperature, memory, swap, each disk, overall service availability, internet availability, and availability per service. 24 h, 7 days, 30 days. Table view for every chart | the monitor's own samples |
| Boat server | Host, last boot, memory, swap, disks, under-voltage and throttling (now / since boot), NVMe state and temperature, James process figures, vessel id | as above |
| Event timeline | Boots, James restarts and unclean stops, service failures, restarts and recoveries, internet loss/recovery, high temperature, under-voltage, low disk, backup results, stale sensors, alarms, tests | the event store |

### Health levels

| Level | Meaning |
| --- | --- |
| **Healthy** | Every check that has a data source passed. |
| **Degraded** | Works, with a warning: a threshold crossed, a slow response, a check that could not be read, or an INFO-severity service down. |
| **Unhealthy** | Something has failed, or a real ALARM/CRITICAL alarm is active. |
| **Unknown** | No evidence yet (first check running, sensor or command not available). Never shown as healthy. |
| **Stale** | The checks stopped running (the last one is older than 3 sample intervals). Old answers are not passed off as current. |

Rules: unhealthy beats everything; *unknown* and *stale* can never produce *healthy*; components
without any data source on this host (for example under-voltage flags on a non-Pi machine) are
listed as "not readable here" and left out of the verdict instead of being counted as fine.
Simulated and test alarms are shown with a SIMULATION label and never change the verdict.

### Running process versus working application

A service is *working* only when **all** its checks pass. A typical service has a process or
systemd check plus a functional check:

```json
{ "id": "signalk", "name": "Signal K", "severity": "ALARM",
  "checks": [
    { "type": "systemd", "unit": "signalk.service" },
    { "type": "http", "url": "http://127.0.0.1:3000/signalk" },
    { "type": "source", "source": "signalk", "maxSilenceSec": 120 }
  ] }
```

When the process runs but the API does not answer, the page says exactly that:
*"Process is running, but API: Not responding (…)"*.

| Check type | What it proves | Fields |
| --- | --- | --- |
| `systemd` | unit loaded, active state, start time, `NRestarts`, last result | `unit` |
| `process` | a process with this name runs (from `/proc/<pid>/comm`, 15 characters max) and since when | `name` |
| `http` | the application answers HTTP (status < 500, or `okStatus`) and how fast | `url`, `okStatus?` |
| `tcp` | the port accepts connections | `host`, `port` |
| `mqtt` | an MQTT broker answers CONNECT with CONNACK (a "not authorised" answer still proves it works; nothing is published or subscribed) | `host`, `port` |
| `source` | James' own Signal K / Home Assistant adapter is connected and received data within `maxSilenceSec` | `source`, `maxSilenceSec` |
| `self` | the James process and its event loop | — |

`severity` is the severity of the failure event (`WARNING` by default). `INFO` marks a service
that may be stopped on purpose, such as OpenCPN on the desktop: it is recorded, never pushed by
default, and makes the overall verdict *degraded* at most. `monitor: false` keeps a service on
the Systems page but out of the dashboard. The legacy `kind/url/host/port/unit` form keeps
working.

**Containers.** Home Assistant, Zigbee2MQTT and Mosquitto in Docker are checked over HTTP, TCP
or MQTT on loopback. James does **not** use the Docker socket (that would be root-equivalent).

**Finding the real unit and process names.** Names differ per installation. On the Pi:

```bash
sudo -u james-interface node /opt/james-interface/current/server.mjs discover-services
```

It lists systemd services and processes that look like boat services (read-only:
`systemctl list-units`, `list-unit-files`, `/proc`). A unit that does not exist is reported as
*unknown* with "unit not found", never as healthy.

## Thresholds, debounce, hysteresis

Defaults (all in `reliability` in `james.config.json`):

| Metric | Warning | Unhealthy / ALARM |
| --- | --- | --- |
| CPU temperature | 75 °C | 82 °C |
| CPU use (sustained 10 min) | 90 % | 98 % |
| Memory | 90 % | 97 % |
| Swap | 80 % | 95 % |
| Disk | 85 % | 95 % |
| NVMe temperature | 70 °C | 80 °C |

- **Debounce** (`debounceSec`, 120 s): a condition must hold this long before an alarm is raised
  and stay clear as long before it is resolved. The alarm carries the time the problem was
  *first seen*, not the time the debounce ended. Under-voltage is raised at once and clears only
  after 5 minutes without it.
- **Hysteresis** (`thresholds.hysteresis`, 4 units): a temperature alarm raised at 75 °C clears
  below 71 °C, so a value hovering at the threshold does not flap.
- **No data changes nothing.** A missing reading never raises or clears an alarm.

## History and storage

| Tier | Step | Kept | Used for |
| --- | --- | --- | --- |
| fine | 5 min | 48 h | 24 h view |
| coarse | 1 h | 30 days | 7 and 30 day views |

Each bucket stores average, minimum, maximum and sample count. The rings live in typed arrays
in memory (≈ 36 KB per series; 0.6 MB for 17 series) and are written as one gzip file
(`/var/lib/james-interface/history.json.gz`, 53 KB with 17 series and 30 full days) every
15 minutes and at shutdown. Together with the state file this is about 200 small writes and
≈ 5 MB a day, independent of the sample interval. Gaps (James stopped, no sensor) stay gaps; they
are never drawn as zero. Changing a step size discards only that tier's old data on the next
start. All of this is configurable under `reliability.history`.

Other files in the data directory: `reliability-state.json` (boot/restart detection, last known
service and link states, ~3 KB; written when something changes, at most once a minute, and
every 15 minutes), `identity.json` (the generated
vessel id), `events.jsonl` (see NOTIFICATIONS.md).

## Connectivity and data use

| Link | How it is checked | Data |
| --- | --- | --- |
| Local network | default route interface up and has an IPv4 address | none |
| Internet | one TCP handshake to each configured target (default 1.1.1.1:443 and 9.9.9.9:443, first success wins) every 5 min; every 60 s while down | ≈ 0.4 kB per probe, ≈ 115 kB/day |
| Tailscale | `tailscale0` interface has a 100.x address | none |
| Signal K / Home Assistant | James' own adapter connection | none |
| Uplinks | interface state of a configured `cellular` / `starlink` / `wifi` / `ethernet` interface | none |

No HTTP request, DNS lookup or speed test is made for the internet check, which keeps it
cheap on a metered IoT SIM. Configure targets you trust; set `targets: []` to switch the
internet check off (the page then says "not checked" instead of guessing).

**Future uplinks.** `connectivity.uplinks` accepts `{ id, label, kind, interface }`. Until a
cellular router or Starlink is listed there, the page shows them as *future uplinks* and
assumes nothing about the hardware.

## Backup status (read-only)

James never starts, stops or changes a backup. It can read one of:

1. **A status file** written by your backup job (recommended), e.g. at the end of the script:

   ```bash
   # in a directory the backup job owns; the file must be readable by the james-interface user
   cat > /var/lib/boat-backup/status.json.tmp <<EOF
   {"lastAttemptAt":"$(date -u +%FT%TZ)","lastSuccessAt":"$(date -u +%FT%TZ)","result":"success",
    "remoteVerifiedAt":"$(date -u +%FT%TZ)","message":"rsync to NAS ok"}
   EOF
   chmod 644 /var/lib/boat-backup/status.json.tmp
   mv /var/lib/boat-backup/status.json.tmp /var/lib/boat-backup/status.json
   ```

   Fields: `lastAttemptAt`, `lastSuccessAt`, `result` (`success` / `failure` / `running`),
   `remoteVerifiedAt` (when the copy off the boat was last verified), `message`. All optional.

2. **A backup folder**: `directory` plus an optional `pattern` (regular expression); the newest
   matching file's time counts as the last success.

```json
"backup": { "enabled": true, "statusFile": "/var/lib/boat-backup/status.json", "maxAgeHours": 26 }
```

A backup older than `maxAgeHours` is *overdue* (degraded); older than twice that, or a failed
last run, is *unhealthy*. The service unit has `ProtectSystem=strict` (everything outside
`/var/lib/james-interface` is read-only, which is all James needs here) and `ProtectHome=yes`
(`/home` and `/root` are hidden). For a status file or backup folder under `/home`, add a drop-in
(`sudo systemctl edit james-interface`):

```ini
[Service]
BindReadOnlyPaths=/srv/backups
```

## Configuration reference (new sections)

All new sections have defaults, so existing `james.config.json` files keep working unchanged.
A complete example is in `deploy/interface/james.config.example.json`.

| Section | Key fields |
| --- | --- |
| `vessel.id` | optional fixed vessel id; otherwise generated once into `identity.json` |
| `system.services[]` | `id`, `name`, `checks[]`, `severity`, `monitor`, `link` (see above) |
| `reliability` | `enabled`, `sampleIntervalSec` (15–3600, default 60), `debounceSec`, `thresholds`, `history`, `nvmeController` |
| `connectivity` | `lan.enabled`, `internet: { targets, intervalSec, downIntervalSec, timeoutMs }`, `uplinks[]` |
| `backup` | `enabled`, `statusFile` or `directory` + `pattern`, `maxAgeHours` |
| `heartbeat` | see NOTIFICATIONS.md |
| `rules` | `anchor`, `gps`, `battery`, `charging`, `staleSensors` (see NOTIFICATIONS.md) |
| `notifications` | see NOTIFICATIONS.md |

`check-config` prints a summary of all of these (never a secret).

## API

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/v1/reliability` | `ReliabilityOverview`: `overall {level, headline, attention[]}`, `lastCheckAt`, `lastHealthyAt`, `system`, `services[]`, `connectivity[]`, `backup`, `heartbeat`, `notifications {unread, activeAlarms}`, `mode`, `vesselId`, `version` |
| GET | `/api/v1/reliability/history?range=24h\|7d\|30d` | `{ range, stepSec, from, to, series: [{ id, label, unit, t[], avg[], min[], max[] }] }`; `null` = no data |
| GET | `/api/v1/reliability/overhead` | the monitor's own cost: check durations, probes, history memory and file size, writes |

Types are in `packages/marine/src/reliability.ts`. `/api/v1/system` keeps its shape and now
reuses the monitor's results instead of probing separately.

## Measured overhead

See TEST-REPORT.md ("Reliability monitor overhead").

## Known limitations

- **NVMe SMART and error log** need root (`nvme smart-log`); James shows model, state and
  temperature from sysfs and says that SMART is not read. A root-owned timer that writes a small
  JSON status file (like the backup status) is the suggested follow-up.
- **Under-voltage and throttling** come from the Raspberry Pi firmware file; on other hardware
  they are "not readable here".
- **CPU use** needs two samples, so it shows "—" for the first minute.
- **Restart detection** needs systemd (`NRestarts`, start time) or a `process` check; a service
  checked only over HTTP shows failures and recoveries but not restarts.
- **Second instance.** Two James processes on one data directory would share the event journal;
  systemd prevents this for the installed service.
- The dashboard samples at 60 s by default: a service that dies and is restarted by systemd
  within one interval shows up as a restart, not as a failure.
