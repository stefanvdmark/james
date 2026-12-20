# James Notification Engine

One place on the boat server where alarms and events are generated, deduplicated, stored and
delivered. Generation (rules, monitor) is separate from delivery (adapters). Everything works
offline: the Notification Center needs no internet; push channels are optional.

## Event model

Every alarm and event is a `JamesEvent` (`packages/marine/src/reliability.ts`):

| Field | Meaning |
| --- | --- |
| `id` | UUID |
| `vesselId` | `vessel.id` from the config, or the id generated once into `identity.json` |
| `createdAt` | when the condition was **first detected** (kept through retries and debounce) |
| `updatedAt`, `lastSeenAt`, `occurrences` | last change, last time the condition was still present, how often it was folded into this event |
| `source` | what produced it: `reliability.monitor`, `signalk.anchor`, `user.test`, `simulation`, … |
| `type` | machine type, e.g. `service.down`, `connectivity.internet_lost`, `anchor.alarm` |
| `category` | `system`, `service`, `connectivity`, `power`, `storage`, `backup`, `anchor`, `battery`, `navigation`, `sensor`, `heartbeat`, `test` |
| `severity` | `INFO`, `WARNING`, `ALARM`, `CRITICAL` |
| `title`, `message` | human text (no secrets) |
| `subject` | related device/service/link/metric: `{ kind, id, label }` |
| `link` | where to look in James (`/reliability#service-signalk`, `/anchor`) |
| `kind` | `alarm` (has a state: active → resolved) or `event` (instant: boot, restart, test) |
| `active`, `resolvedAt`, `resolution` | alarm state; resolution `cleared` (condition gone), `manual`, `expired` (no longer monitored after a configuration change) |
| `acknowledgedAt` | someone has seen it and is dealing with it. **Not** the same as resolved: an acknowledged alarm stays active until the condition clears |
| `readAt`, `dismissedAt` | Notification Center state; an active alarm cannot be dismissed |
| `notify` | passed the in-app threshold of its policy (otherwise timeline only) |
| `dedupKey` | stable key of the condition (`rel:service:signalk`, `rule:anchor`) |
| `correlationId` | groups events that belong together (an alarm, its repeats and recovery) |
| `simulated`, `test` | simulation or test event: always labelled, never counted as real |
| `escalatedAt` | when escalation channels were added |
| `deliveries[]` | one per channel × recipient × reason (raise, repeat, escalation, recovery, test): `status`, `attempts`, `createdAt`, `lastAttemptAt`, `nextAttemptAt`, `submittedAt`, `error`, `evidence` |

**Delivery status** is what was proven, never more: `queued` → `submitted` (the channel
accepted it, e.g. Home Assistant answered 2xx) or `delivered` (stored in the Notification
Center); `retrying`, `failed` (permanent error), `skipped` (channel not configured, or replaced
by a recovery), `expired` (too old to still be useful). `evidence` is `stored_locally`,
`accepted_by_channel` or `none`. James never claims that a phone displayed a notification:
the Home Assistant companion app does not report that back.

## Behaviour

- **Deduplication.** One active alarm per `dedupKey`. A condition that persists updates
  `lastSeenAt` and nothing else: no new event, no new push.
- **Debounce and hysteresis** happen before the engine (see RELIABILITY.md), so short blips do
  not create alarms and values at a threshold do not flap.
- **Severity upgrade** of an active alarm (WARNING → ALARM) pushes again and clears acknowledged
  and read; a downgrade updates silently.
- **Cooldown** (default 10 min). An alarm that returns within the cooldown after it resolved is
  re-opened as the same event without a new push. Exception: ALARM and CRITICAL push again if the
  last push was at least 60 s ago.
- **Instant events** of the same type within the cooldown are folded (`occurrences`).
- **Repeats** (optional, `repeatIntervalSec`, `maxRepeats`): an active, unacknowledged alarm is
  pushed again; acknowledging stops repeats.
- **Escalation** (optional): still active and unacknowledged after `escalation.afterSec` → also
  sent to `escalation.channels`, once.
- **Recovery messages** (default on): when an alarm resolves, a recovery push with the duration.
  Pushes still waiting for that alarm are marked `skipped` and replaced by the recovery, so a
  phone does not receive an outdated "down" after the "back up".
- **Retries** with exponential backoff: 30 s, 60 s, 120 s … at most 30 min apart, at most 6
  attempts. A message that arrives late says when the problem was detected
  ("Detected 2026-12-20 14:02 UTC"). After 6 h it expires instead of arriving long after the
  fact. Authentication errors and unknown services are not retried.
- **Flood protection** follows from the above: one active alarm per condition, cooldowns,
  bounded repeats and retries.
- **Persistence.** `events.jsonl` in the data directory: one JSON line per change, the last line
  per id wins, a torn last line (power loss) is ignored. Compacted when it grows; retention keeps
  at most `storage.maxEvents` (2000) inactive events, none older than `storage.maxAgeDays` (90),
  and active alarms up to twice that limit. Queued retries continue after a restart.
- **After a restart** active alarms are restored and re-checked on the first check; an alarm
  whose rule no longer exists (configuration changed) is resolved as `expired`.

## Sources

| Source | Event types | Enabled | Notes |
| --- | --- | --- | --- |
| Reliability monitor | `system.cpu_temperature`, `system.cpu_usage`, `system.memory`, `storage.low_space`, `storage.nvme_temperature`, `storage.nvme_state`, `power.undervoltage`, `power.undervoltage_since_boot`, `power.throttled` | yes | thresholds in `reliability.thresholds` |
| Services | `service.down` (severity from the service), `service.restarted` (INFO) | yes | recovery message on resolve |
| Connectivity | `connectivity.internet_lost`, configured uplinks lost | yes | integration links (Signal K, HA) do not raise their own alarm; the service check does, so there is one alarm per problem |
| Backup | `backup.failed`, `backup.overdue`, `backup.completed` | when `backup` is configured | read-only |
| Heartbeat | `heartbeat.failing` | when the heartbeat is configured | |
| Lifecycle | `system.boot`, `james.restart`, `james.crash` (unclean stop), `monitoring.started` | yes | timeline only by default |
| Signal K anchor alarm | `anchor.alarm` | `rules.anchor.enabled` (default on) | reads `notifications.navigation.anchor` from the **live** feed only: `alert`/`warn` → WARNING, `alarm` → ALARM, `emergency` → CRITICAL, `normal`/`nominal` → resolved. James never raises, silences or resets the plugin's alarm |
| GPS | `gps.missing` | default on | only while Signal K is connected (otherwise the service alarm covers it), after a start-up grace; severity per mode (Marina INFO, Anchorage ALARM, Sailing ALARM, Away WARNING) |
| House battery | `battery.low` | **off** until thresholds are set for the bank | `warnBelowV` / `alarmBelowV`, `clearAboveV` hysteresis, debounce 5 min |
| Charging | `charging.probably_lost` | **off** | inferred only from a sustained discharge current in a mode where charging is expected (default Marina). Titled "probably", says "not a confirmed shore power loss". Never from voltage alone |
| Shore power sensor | `shore.disconnected` | with `charging`, when a shore metric is mapped | reports what the sensor reports, nothing more |
| Stale sensors | `sensor.stale` | listed `rules.staleSensors.metrics` | skipped while the source itself is disconnected (one alarm per cause) |
| Tests, simulations | `test.notification`, `sim:*` | on demand | see below |

A rule produces nothing while its data is missing: no data is not "OK", and it is not an alarm
either (the missing source has its own service or stale-sensor alarm).

The demo feed is a separate data hub; rules read only the live hub, so demo data can never
raise a real alarm.

## Policies

Policies are part of the version-controlled configuration (`notifications` in
`james.config.json`) and are shown read-only on **Notifications → Delivery**. They merge in this
order: built-in defaults → `defaults` → `categories.<category>` → `modes.<mode>.defaults` →
`modes.<mode>.categories.<category>`.

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | true | category on/off |
| `minSeverity` | WARNING | lowest severity shown in the Notification Center (lower: timeline only) |
| `pushMinSeverity` | = `minSeverity` | lowest severity sent to push channels |
| `channels` | `[]` | push channels besides in-app: `homeassistant` (later `mobile_push`, `email`, `sms`) |
| `recipients` | all | recipient ids of those channels |
| `cooldownSec` | 600 | see Behaviour |
| `repeatIntervalSec`, `maxRepeats` | 0, 3 | repeats of an active, unacknowledged alarm |
| `recovery` | true | send a recovery message |
| `escalation` | none | `{ afterSec, channels }` |

**Vessel modes** (the existing mode switch, nothing else changes when it is set):

| James mode | Policy profile | Example use |
| --- | --- | --- |
| `harbour` | Marina | push only ALARM and up |
| `at_anchor` | Anchorage | anchor alarm pushed and repeated |
| `underway` | Sailing | |
| `away` | Away | push WARNING and up, escalation |

The mode at the time an alarm is raised decides its policy. Modes only change who is told what;
they never switch power, the autopilot or any other equipment.

```json
"notifications": {
  "defaults": { "minSeverity": "WARNING", "channels": ["homeassistant"], "cooldownSec": 600 },
  "categories": {
    "anchor": { "pushMinSeverity": "ALARM", "cooldownSec": 60, "repeatIntervalSec": 120, "maxRepeats": 10 },
    "test": { "minSeverity": "INFO" }
  },
  "modes": {
    "harbour": { "defaults": { "pushMinSeverity": "ALARM" } },
    "away": { "defaults": { "pushMinSeverity": "WARNING", "escalation": { "afterSec": 1800, "channels": ["homeassistant"] } } }
  },
  "homeassistant": {
    "enabled": true,
    "recipients": [{ "id": "skipper", "label": "Skipper's phone", "service": "mobile_app_skipper_iphone" }],
    "iosCriticalForCritical": false
  }
}
```

The shipped example has `channels: []`: **nothing is pushed until you choose to**. Read the
migration section first.

## Channels

| Channel | Status | Notes |
| --- | --- | --- |
| In-app (Notification Center) | implemented | always on, offline, persistent |
| Home Assistant push | implemented, off by default | REST `POST /api/services/notify/<service>`; only services listed as recipients, names `^[a-z0-9_]+$`; no other HA service can be called by this code |
| James mobile push | planned | needs a James app plus an APNs/FCM relay |
| E-mail | planned | needs an SMTP relay or e-mail API and internet |
| SMS | planned | needs an SMS gateway or the cellular modem |

**Home Assistant push** uses the companion app's notify service (`notify.mobile_app_<device>`).
Payload: `title`, `message` (prefixed `[TEST]` or `[SIMULATION]` when applicable),
`data.tag = james-<dedupKey>` (a newer message for the same alarm replaces the older one on the
phone), `data.group = james`, Android `priority`/`channel`/`ttl`, iOS
`push.interruption-level` (`time-sensitive` for WARNING and up, `active` for INFO and recoveries,
`critical` with sound for CRITICAL only when `iosCriticalForCritical` is true; critical alerts
must also be allowed for the companion app on the phone).

Tokens stay on the server (`secrets.json`, mode 600) and never appear in API responses, logs or
the browser. Home Assistant has no per-service token scopes, so the token could in principle
call any service; James' code only calls `notify.<configured service>`. For a narrower blast
radius create a dedicated, non-admin HA user for James' notifications and store its token with
`set-ha-notify-token` (falls back to `homeassistantToken` when not set).

`submitted` means Home Assistant accepted the request. Whether the phone shows it depends on
the companion app, its push relay and the phone's connectivity, which James cannot see.

## Existing Home Assistant alarm automations — migration without duplicates

James **does not read, change or disable** Home Assistant automations. If HA already pushes,
for example, the anchor alarm or a battery warning, enabling the same category in James would
send each alarm twice. Rule: **one owner per alarm**.

1. **Inventory** (in Home Assistant, Settings → Automations): list the automations that call
   `notify.*` and note which alarms they cover (anchor, battery, bilge, shore power…).
2. **Start in-app only** (the default `channels: []`). James records and shows everything; HA
   keeps pushing as before. No duplicates.
3. **Per category, decide the owner.** To move a category to James:
   1. Add the recipient under `notifications.homeassistant.recipients` and set
      `notifications.homeassistant.enabled: true`.
   2. Run **Notifications → Test & simulate → Send test** to that recipient and confirm the phone
      shows it. Optionally run the matching simulation with "Also send to push channels".
   3. In Home Assistant, **you** disable (do not delete) the old automation for that alarm.
   4. Add `"channels": ["homeassistant"]` to that category (e.g. `categories.anchor`) and restart
      James. Keep the HA automation disabled for a week before deleting it.
4. **Rollback** of a category: remove `channels` from it in James and re-enable the HA
   automation.

Alarms that only HA knows (Zigbee sensors James does not map) can stay in HA indefinitely.

## Web push and native mobile push (investigation)

| Option | Works offline at the boat | Needs | Verdict |
| --- | --- | --- | --- |
| Home Assistant companion app (implemented) | in-app list yes; phone push needs internet on the boat and phone | HA companion app, HA's push relay (free, rate-limited per device) | best option today: already installed, critical alerts on iOS, no new accounts |
| Web Push from the James PWA | no (push always goes through the browser vendor's push service on the internet) | HTTPS with a trusted certificate (Tailscale Serve `*.ts.net` works), service worker, VAPID keys; on iPhone only for a web app added to the Home Screen (iOS 16.4 and later) | feasible follow-up; no critical alerts on iOS; the boat must reach the push service |
| Native James app (APNs/FCM) | no | Apple/Google developer accounts, an app, and a relay that holds the APNs/FCM keys (a cloud component) | larger project; the `mobile_push` adapter slot and event model are ready |
| SMS via the cellular modem | yes, without internet, if there is mobile coverage | modem access (needs device permissions the service does not have today) | worth doing once the cellular router is fitted |

On a boat with intermittent internet the in-app history is the reliable record. Push channels
are best effort and retried with their original time.

## Notification Center (UI)

- **Bell** in the status bar on every page: unread counter, coloured by the highest active
  severity; opens a panel with active alarms first, then the newest items.
- **Notifications** page: filters for state (active/all/resolved), severity and category, show
  dismissed; acknowledge, mark read, dismiss (active alarms cannot be dismissed), open the linked
  page, expand the delivery details of each item.
- The bell's counter is pushed over the existing data WebSocket (`{"type":"notifications",
  "summary":…}`), so it updates without polling and is the same in live and demo mode.

## Tests and simulations

**Test notification** (Notifications → Test & simulate): choose severity, channel, recipient and
message. It goes through the real pipeline (store, policy, adapter, retries) and the page shows
the result of each delivery. Tests are marked `[TEST]`, category `test`, and are always shown
in-app.

**Simulations**: service failure, internet interruption, anchor alarm, low battery and system
recovery (resolves all simulations). They create events with `simulated: true`, titles starting
"Simulated:" and messages starting "SIMULATION —", a striped SIMULATION label in the UI, and
they never change the health verdict. They touch nothing: no service is stopped, no network is
interrupted, no Signal K value is written and no equipment is controlled. By default they stay
in-app; "Also send to push channels" sends them like a real alarm with a `[SIMULATION]` prefix.

## External heartbeat

So that someone ashore notices when the boat server, its power or its internet is gone.
**Off by default**; nothing is sent until an endpoint and a token are configured.

```json
"heartbeat": { "enabled": true, "url": "https://monitor.example.org/james/beat", "intervalSec": 900, "timeoutSec": 15, "receiverTested": false }
```

```bash
sudo -u james-interface node /opt/james-interface/current/server.mjs set-heartbeat-token --generate
```

Each beat is one HTTPS `POST` (≈ 250 bytes of JSON; with TLS ≈ 6 KB, ≈ 550 KB/day at 15 min):

```json
{ "v": 1, "vessel": "james-…", "ts": "2026-12-20T14:00:00.000Z", "seq": 42, "version": "0.4.0",
  "health": "healthy", "alarms": 0, "uptime": 86400, "interval": 900 }
```

Headers: `Authorization: Bearer <token>`, `X-James-Timestamp: <unix seconds>`,
`X-James-Signature: sha256=<hex HMAC-SHA256(token, "<timestamp>.<body>")>`,
`X-James-Vessel: <vessel id>`. No position, no names, no sensor values.

**Receiver requirements**

1. HTTPS only (plain HTTP is accepted by James only for a loopback receiver during tests).
2. Check the bearer token or, better, the HMAC signature; reject timestamps more than 5 minutes
   off and `seq` values that go backwards for the same vessel (replay).
3. Answer 2xx quickly; anything else counts as a failed beat.
4. Store per vessel only the last-seen time, `seq`, version and health.
5. **Alert when no valid beat arrived for 2–3 intervals** (e.g. 45 min at 15 min): that is the
   whole point. Optionally alert when `health` is `unhealthy` or `alarms` > 0.
6. Do not trust any field for control purposes; the heartbeat is information only.

A ping service that alerts on silence (for example a self-hosted Healthchecks instance whose
ping URL accepts a POST body) satisfies points 3–5; then the URL is the secret and the token is
still required by James. The dashboard shows *Sending (receiver not tested)* until you have
verified that the receiver really alerts when beats stop, and then set
`heartbeat.receiverTested: true`. Only then it shows *Operational*.

## API

All routes need a session; POSTs need a same-origin `Origin` header (see API.md).

| Method | Path | Body / query | Response |
| --- | --- | --- | --- |
| GET | `/api/v1/notifications` | `state=active\|resolved`, `severity=WARNING,ALARM`, `category=anchor,…`, `dismissed=1`, `simulated=0`, `limit` (≤ 500), `before` (ISO time) | `{ events: JamesEvent[], summary }` — items that passed the in-app threshold |
| GET | `/api/v1/events` | same | `{ events, summary }` — full timeline, including timeline-only events |
| POST | `/api/v1/notifications/{id}/ack` | — | `{ event, summary }` |
| POST | `/api/v1/notifications/{id}/read` | — | `{ event, summary }` |
| POST | `/api/v1/notifications/{id}/dismiss` | — | `{ event, summary }`; 409 `active_alarm` for an active alarm |
| POST | `/api/v1/notifications/read-all` | — | `{ marked, summary }` |
| GET | `/api/v1/notifications/channels` | — | `{ channels: ChannelInfo[], mode, policies, modes, retry }` (recipient ids and labels only; no tokens, no service names) |
| POST | `/api/v1/notifications/test` | `{ severity, channel, recipient?, message? }` | `{ event, deliveries }` after the first attempt settled; 400 unknown recipient |
| POST | `/api/v1/notifications/simulate` | `{ kind: service_failure\|internet_interruption\|anchor_alarm\|low_battery\|system_recovery, deliver?: boolean }` | `{ events, summary }` |

`summary` = `{ unread, activeAlarms, highestActive, latest: JamesEvent[] }`. The WebSocket
stream sends `{ "type": "notifications", "summary": … }` on connect and after every change.

## Known limitations and follow-ups

- Policies are edited in the config file, not in the UI (deliberate for this release:
  reproducible, reviewable). A UI editor with validation is a follow-up.
- No per-user read state: read/acknowledged is shared by everyone using this James.
- Delivery to the phone cannot be confirmed (Home Assistant does not report it).
- `mobile_push`, `email`, `sms` adapters are placeholders that report "planned".
- James cannot list HA automations to warn about overlaps; a read-only overlap hint using the
  existing `get_states` (automation entities) is a possible follow-up.
- The heartbeat receiver is not part of this repository.
