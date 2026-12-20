/**
 * Runtime validation (zod) for configuration files, mappings and layouts.
 * Imported by the server only, so the browser bundle stays small.
 */
import { z } from "zod";
import { LAYOUT_SCHEMA, LAYOUT_SCHEMA_VERSION, SPLIT_PRESETS } from "./widgets.js";
import { METRIC_BY_ID, type MetricDef } from "./metrics.js";
import { VESSEL_MODES, type Binding } from "./model.js";
import { EVENT_CATEGORIES, SEVERITIES } from "./reliability.js";

const metricId = z.string().regex(/^[A-Za-z][A-Za-z0-9_.]{1,120}$/);
const staleAfter = z.number().int().min(1).max(7 * 86_400);

export const SignalKBindingSchema = z.object({
  path: z.string().regex(/^[A-Za-z][A-Za-z0-9_.]{1,200}$/),
  /** Only accept values from this Signal K $source (e.g. "nmea0183.GP"). */
  source: z.string().max(200).optional(),
  staleAfterSec: staleAfter.optional(),
});

export const HomeAssistantBindingSchema = z.object({
  entityId: z.string().regex(/^[a-z_]+\.[a-z0-9_]+$/).max(200),
  attribute: z.string().max(100).optional(),
  /** Unit of an attribute value (states use the entity's own unit_of_measurement). */
  unit: z.string().max(10).optional(),
  staleAfterSec: staleAfter.optional(),
});

const QuantitySchema = z.enum([
  "speed",
  "relativeAngle",
  "bearing",
  "depth",
  "distance",
  "temperature",
  "ratio",
  "voltage",
  "current",
  "power",
  "duration",
  "position",
  "boolean",
  "text",
  "notification",
]);

export const ExtraMetricSchema = z.object({
  id: metricId,
  label: z.string().min(1).max(60),
  short: z.string().min(1).max(12),
  quantity: QuantitySchema,
  category: z.enum(["navigation", "wind", "depth", "anchor", "energy", "climate", "water", "environment"]),
  staleAfterSec: staleAfter,
  description: z.string().max(300).default(""),
});

export const MappingSchema = z.object({
  signalk: z
    .object({
      /** Map every catalogue metric that has a standard Signal K path to that path. */
      useStandardPaths: z.boolean().default(true),
      /** Explicit bindings; override standard paths. */
      metrics: z.record(metricId, SignalKBindingSchema).default({}),
      /** Metrics to leave unmapped even though a standard path exists. */
      exclude: z.array(metricId).max(200).default([]),
    })
    .default({ useStandardPaths: true, metrics: {}, exclude: [] }),
  homeassistant: z
    .object({
      metrics: z.record(metricId, HomeAssistantBindingSchema).default({}),
    })
    .default({ metrics: {} }),
  /** Additional sensors (e.g. more Zigbee climate sensors) beyond the catalogue. */
  extraMetrics: z.array(ExtraMetricSchema).max(100).default([]),
});
export type Mapping = z.infer<typeof MappingSchema>;
export type SignalKBinding = z.infer<typeof SignalKBindingSchema>;
export type HomeAssistantBinding = z.infer<typeof HomeAssistantBindingSchema>;

export interface ResolvedMapping {
  signalk: Map<string, SignalKBinding>;
  homeassistant: Map<string, HomeAssistantBinding>;
  metrics: Map<string, MetricDef>;
  bindings: Record<string, Binding>;
}

export class MappingError extends Error {}

/** Resolve a mapping into one authoritative binding per metric. */
export function resolveMapping(raw: unknown): ResolvedMapping {
  const parsed = MappingSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new MappingError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const m = parsed.data;
  const metrics = new Map(METRIC_BY_ID);
  for (const x of m.extraMetrics) {
    if (metrics.has(x.id)) throw new MappingError(`extraMetrics: ${x.id} already exists in the catalogue.`);
    metrics.set(x.id, x);
  }
  for (const id of [...Object.keys(m.signalk.metrics), ...Object.keys(m.homeassistant.metrics)]) {
    if (!metrics.has(id)) throw new MappingError(`Unknown metric "${id}". Add it under extraMetrics first.`);
  }
  for (const id of Object.keys(m.homeassistant.metrics)) {
    if (id in m.signalk.metrics) {
      throw new MappingError(`Metric ${id} is mapped to both Signal K and Home Assistant. Choose one authoritative source.`);
    }
  }
  const signalk = new Map<string, SignalKBinding>();
  const excluded = new Set(m.signalk.exclude);
  if (m.signalk.useStandardPaths) {
    for (const def of metrics.values()) {
      if (def.signalkPath && !excluded.has(def.id) && !(def.id in m.homeassistant.metrics)) signalk.set(def.id, { path: def.signalkPath });
    }
  }
  for (const [id, b] of Object.entries(m.signalk.metrics)) if (!excluded.has(id)) signalk.set(id, b);
  const homeassistant = new Map(Object.entries(m.homeassistant.metrics));
  const bindings: Record<string, Binding> = {};
  for (const [id, b] of signalk) bindings[id] = { source: "signalk", ref: b.path, staleAfterSec: b.staleAfterSec ?? metrics.get(id)!.staleAfterSec };
  for (const [id, b] of homeassistant) {
    bindings[id] = { source: "homeassistant", ref: b.attribute ? `${b.entityId}#${b.attribute}` : b.entityId, staleAfterSec: b.staleAfterSec ?? metrics.get(id)!.staleAfterSec };
  }
  return { signalk, homeassistant, metrics, bindings };
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

export const WidgetInstanceSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
  type: z.enum(["numeric", "wind", "status", "battery", "temperature", "humidity", "appShortcut", "chartplotter"]),
  enabled: z.boolean(),
  size: z.enum(["s", "m", "l", "xl"]),
  metric: metricId.optional(),
  label: z.string().max(40).optional(),
  decimals: z.number().int().min(0).max(4).optional(),
  staleAfterSec: staleAfter.optional(),
  options: z.record(z.string().max(40), z.union([z.string().max(100), z.number(), z.boolean()])).optional(),
});

export const LayoutSchema = z
  .object({
    schema: z.literal(LAYOUT_SCHEMA),
    version: z.literal(LAYOUT_SCHEMA_VERSION),
    id: z.enum(["helm", "overview"]),
    name: z.string().min(1).max(60),
    kind: z.enum(["helm", "overview"]),
    profile: z.enum(["sailing", "navigation", "harbour", "at_anchor", "energy", "custom"]),
    helm: z
      .object({
        split: z.enum(SPLIT_PRESETS as [string, ...string[]]),
        chartProvider: z.enum(["opencpn-vnc", "freeboard-sk"]),
      })
      .optional(),
    widgets: z.array(WidgetInstanceSchema).max(60),
    updatedAt: z.string().nullable().optional(),
  })
  .refine((l) => l.id === l.kind, { message: "id must equal kind" })
  .refine((l) => new Set(l.widgets.map((w) => w.id)).size === l.widgets.length, { message: "widget ids must be unique" });

export const VesselModeSchema = z.enum(VESSEL_MODES);

// ---------------------------------------------------------------------------
// Deployment configuration (james.config.json) and secrets (secrets.json)
// ---------------------------------------------------------------------------

const httpUrl = z.string().url().refine((u) => /^https?:\/\//.test(u), "must be http(s)");
const loopbackHttpUrl = z
  .string()
  .url()
  .refine((u) => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(u), "must be http://127.0.0.1:<port> (loopback only)");
const wsUrl = z.string().url().refine((u) => /^wss?:\/\//.test(u) || /^tcp:\/\//.test(u), "must be ws(s):// or tcp://");

export const AppConfigSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(40),
  description: z.string().max(200),
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/),
  category: z.enum(["navigation", "monitoring", "smart-boat", "system"]),
  tier: z.enum(["everyday", "advanced"]),
  launch: z.discriminatedUnion("type", [
    z.object({ type: z.literal("url"), url: z.string().max(400).regex(/^(https?:\/\/|\{protocol\}:\/\/)/) }),
    z.object({ type: z.literal("desktop"), note: z.string().max(200).optional() }),
  ]),
  embed: z.enum(["none", "iframe", "vnc"]).default("none"),
  /** Server-side reachability probe (never sent to the browser). */
  probe: z
    .object({ type: z.enum(["http", "tcp"]), url: z.string().max(400).optional(), host: z.string().max(200).optional(), port: z.number().int().min(1).max(65535).optional() })
    .optional(),
  alternateUrl: z.string().url().optional(),
  alternateLabel: z.string().max(40).optional(),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

const unitName = z.string().regex(/^[A-Za-z0-9@._-]{1,100}\.service$/);
const hostName = z.string().regex(/^[A-Za-z0-9.:_-]{1,200}$/);
const severity = z.enum(SEVERITIES);

/**
 * One read-only check of a monitored service. A service passes only when every
 * check passes, so a running process with a dead API is reported as unhealthy.
 *   systemd  `systemctl show` for this unit (state, start time, automatic restarts)
 *   process  a process with this name exists (/proc/<pid>/comm, max 15 characters)
 *   http     the URL answers below HTTP 500 within the timeout (or one of okStatus)
 *   tcp      the port accepts a connection
 *   mqtt     an MQTT broker answers CONNECT with CONNACK (any return code proves it works)
 *   source   a James upstream adapter (Signal K / Home Assistant) is connected and data arrived recently
 *   self     the James interface itself (event loop, last check cycle)
 */
export const CheckSpecSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("systemd"), unit: unitName }),
  z.object({ type: z.literal("process"), name: z.string().regex(/^[A-Za-z0-9._+-]{1,15}$/) }),
  z.object({ type: z.literal("http"), url: z.string().url().refine((u) => /^https?:\/\//.test(u), "must be http(s)"), okStatus: z.array(z.number().int().min(100).max(599)).max(10).optional() }),
  z.object({ type: z.literal("tcp"), host: hostName, port: z.number().int().min(1).max(65535) }),
  z.object({ type: z.literal("mqtt"), host: hostName, port: z.number().int().min(1).max(65535).default(1883) }),
  z.object({ type: z.literal("source"), source: z.enum(["signalk", "homeassistant"]), maxSilenceSec: z.number().int().min(5).max(86_400).default(120) }),
  z.object({ type: z.literal("self") }),
]);
export type CheckSpec = z.infer<typeof CheckSpecSchema>;

export const ServiceProbeSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/),
    name: z.string().min(1).max(60),
    /** Legacy single-check form (kept for existing configuration files). */
    kind: z.enum(["http", "tcp", "systemd"]).optional(),
    url: httpUrl.optional(),
    host: z.string().max(200).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    /** systemd system unit (allowlisted by this config file only). */
    unit: unitName.optional(),
    /** Read-only checks; all must pass. Overrides the legacy kind/url/unit form when present. */
    checks: z.array(CheckSpecSchema).min(1).max(6).optional(),
    /** Include in the Reliability dashboard and service events. */
    monitor: z.boolean().default(true),
    /**
     * Severity of a failure event. INFO marks a service that may be stopped on purpose
     * (a desktop app): it is recorded, never pushed by default, and counts as "degraded" at most.
     */
    severity: severity.default("WARNING"),
    /** UI route ("/apps", "/helm") or app id to open from the dashboard. */
    link: z.string().max(200).optional(),
  })
  .refine((s) => s.checks || s.kind, { message: "give either checks or kind" });
export type ServiceProbe = z.infer<typeof ServiceProbeSchema>;

const threshold = (warn: number, crit: number) => z.object({ warn: z.number().default(warn), crit: z.number().default(crit) }).prefault({});

export const ReliabilitySchema = z
  .object({
    enabled: z.boolean().default(true),
    /** How often system metrics and services are checked. */
    sampleIntervalSec: z.number().int().min(15).max(900).default(60),
    thresholds: z
      .object({
        cpuTempC: threshold(75, 82),
        cpuUsagePct: threshold(90, 98),
        memoryPct: threshold(90, 97),
        swapPct: threshold(80, 95),
        diskPct: threshold(85, 95),
        nvmeTempC: threshold(70, 80),
        /** A raised threshold alarm clears only this far below the threshold (prevents flapping). */
        hysteresis: z.number().min(0).max(20).default(4),
      })
      .prefault({}),
    /** Debounce: a condition must persist this long before an event is raised. */
    debounceSec: z.number().int().min(0).max(3600).default(120),
    history: z
      .object({
        fineStepSec: z.number().int().min(60).max(3600).default(300),
        fineRetentionHours: z.number().int().min(24).max(168).default(48),
        coarseStepSec: z.number().int().min(600).max(86_400).default(3600),
        coarseRetentionDays: z.number().int().min(7).max(400).default(30),
        /** History is written to disk this often (and at shutdown), not on every sample. */
        persistIntervalSec: z.number().int().min(60).max(86_400).default(900),
      })
      .prefault({}),
    /** NVMe controller in /sys/class/nvme to report (auto-detected when omitted). */
    nvmeController: z.string().regex(/^nvme\d{1,2}$/).optional(),
  })
  .prefault({});

export const ConnectivitySchema = z
  .object({
    lan: z.object({ enabled: z.boolean().default(true) }).prefault({}),
    /**
     * Internet reachability: one TCP handshake (about 0.4 KB) to the first target,
     * the next target only if it fails. Empty targets = use system.internetProbe, or disabled.
     */
    internet: z
      .object({
        targets: z.array(z.object({ host: hostName, port: z.number().int().min(1).max(65535) })).max(4).default([]),
        intervalSec: z.number().int().min(30).max(3600).default(300),
        /** Faster rechecks while down, to see recovery sooner. */
        downIntervalSec: z.number().int().min(15).max(3600).default(60),
        timeoutMs: z.number().int().min(500).max(15_000).default(4000),
      })
      .prefault({}),
    /** Additional uplinks (Starlink, cellular, Wi-Fi). Nothing is assumed to be installed. */
    uplinks: z
      .array(
        z.object({
          id: z.string().regex(/^[a-z0-9-]{1,40}$/),
          label: z.string().min(1).max(60),
          kind: z.enum(["cellular", "starlink", "wifi", "ethernet"]),
          /** Network interface whose operstate is read from /sys/class/net. */
          interface: z.string().regex(/^[A-Za-z0-9._-]{1,15}$/).optional(),
        }),
      )
      .max(8)
      .default([]),
  })
  .prefault({});

export const BackupSchema = z
  .object({
    enabled: z.boolean().default(false),
    /**
     * JSON written by the existing backup job when it finishes, e.g.
     * {"lastAttemptAt":"…","lastSuccessAt":"…","result":"success","remoteVerifiedAt":"…","message":"…"}.
     * James only reads it.
     */
    statusFile: z.string().max(400).optional(),
    /** Alternatively: the newest file in this directory (matching `pattern`) counts as the last successful backup. */
    directory: z.string().max(400).optional(),
    pattern: z.string().max(200).optional(),
    /** Warn when the last successful backup is older than this. */
    maxAgeHours: z.number().min(1).max(24 * 60).default(26),
  })
  .prefault({});

export const HeartbeatSchema = z
  .object({
    /** Off until an authorised receiver exists. Also needs heartbeatToken in secrets.json. */
    enabled: z.boolean().default(false),
    url: z.string().url().refine((u) => /^https:\/\//.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(u), "must be https (http only on loopback)").nullable().default(null),
    intervalSec: z.number().int().min(60).max(86_400).default(900),
    timeoutSec: z.number().int().min(2).max(60).default(15),
    /** Set to true only after the receiver's missed-heartbeat alert has been tested end to end. */
    receiverTested: z.boolean().default(false),
  })
  .prefault({});

export const RulesSchema = z
  .object({
    /** Signal K anchor alarm notification (Hoeken's Anchor Alarm). */
    anchor: z.object({ enabled: z.boolean().default(true) }).prefault({}),
    /** Missing or stale GPS position while Signal K is connected. Severity depends on the vessel mode. */
    gps: z
      .object({
        enabled: z.boolean().default(true),
        metric: z.string().default("navigation.position"),
        graceSec: z.number().int().min(0).max(3600).default(120),
        severity: z
          .object({ harbour: severity.default("INFO"), at_anchor: severity.default("ALARM"), underway: severity.default("ALARM"), away: severity.default("WARNING") })
          .prefault({}),
      })
      .prefault({}),
    /** Low house battery voltage. Off by default: thresholds depend on the battery bank. */
    battery: z
      .object({
        enabled: z.boolean().default(false),
        metric: z.string().default("energy.battery.house.voltage"),
        warnBelowV: z.number().min(1).max(60).default(12.0),
        alarmBelowV: z.number().min(1).max(60).default(11.6),
        clearAboveV: z.number().min(1).max(60).optional(),
        debounceSec: z.number().int().min(0).max(7200).default(300),
      })
      .prefault({}),
    /**
     * Probable loss of charging: the battery keeps discharging in a mode where it is
     * expected to be charged (default: harbour). Never reported as confirmed shore power loss;
     * a mapped shore power sensor is reported as such.
     */
    charging: z
      .object({
        enabled: z.boolean().default(false),
        currentMetric: z.string().default("energy.battery.house.current"),
        shoreMetric: z.string().default("energy.shore.connected"),
        modes: z.array(z.enum(VESSEL_MODES)).default(["harbour"]),
        /** Discharge current (A, positive number) that counts as "not charging". */
        dischargeAboveA: z.number().min(0).max(500).default(1),
        debounceSec: z.number().int().min(60).max(14_400).default(900),
      })
      .prefault({}),
    /** Sensors whose values must stay fresh. */
    staleSensors: z
      .object({
        enabled: z.boolean().default(true),
        metrics: z.array(z.string()).max(50).default([]),
        graceSec: z.number().int().min(0).max(86_400).default(300),
        severity: severity.default("WARNING"),
      })
      .prefault({}),
  })
  .prefault({});

const channelId = z.enum(["in_app", "homeassistant", "mobile_push", "email", "sms"]);

export const PolicySchema = z.object({
  enabled: z.boolean().optional(),
  /** Lowest severity shown in the Notification Center (everything is still recorded in the timeline). */
  minSeverity: severity.optional(),
  /** Lowest severity sent to push channels (default: minSeverity). */
  pushMinSeverity: severity.optional(),
  /** Push channels for this category, in addition to in-app (which records everything). */
  channels: z.array(channelId).max(5).optional(),
  /** Recipient ids of the channels (default: all configured recipients). */
  recipients: z.array(z.string().max(40)).max(10).optional(),
  /** After an alarm resolves, a re-occurrence within this time reopens it without a new push. */
  cooldownSec: z.number().int().min(0).max(86_400).optional(),
  /** Re-send while active and unacknowledged (0 = never). */
  repeatIntervalSec: z.number().int().min(0).max(86_400).optional(),
  maxRepeats: z.number().int().min(0).max(20).optional(),
  /** Send a recovery message when the alarm clears. */
  recovery: z.boolean().optional(),
  /** If still active and unacknowledged after afterSec, also send to these channels. */
  escalation: z.object({ afterSec: z.number().int().min(0).max(86_400), channels: z.array(channelId).max(5) }).optional(),
});
export type Policy = z.infer<typeof PolicySchema>;

const categoryPolicies = z.partialRecord(z.enum(EVENT_CATEGORIES), PolicySchema);

export const NotificationsSchema = z
  .object({
    enabled: z.boolean().default(true),
    /** Defaults for every category. */
    defaults: PolicySchema.prefault({}),
    categories: categoryPolicies.default({}),
    /**
     * Per vessel mode (harbour = marina, at_anchor = anchorage, underway = sailing, away):
     * overrides applied on top of defaults/categories while that mode is set.
     */
    modes: z.partialRecord(z.enum(VESSEL_MODES), z.object({ defaults: PolicySchema.optional(), categories: categoryPolicies.optional() })).default({}),
    /** Notifications through Home Assistant's notify service (e.g. the companion app). Token: homeassistantToken. */
    homeassistant: z
      .object({
        enabled: z.boolean().default(false),
        /** notify.<service> per recipient, e.g. mobile_app_skippers_iphone. */
        recipients: z
          .array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), label: z.string().min(1).max(60), service: z.string().regex(/^[a-z0-9_]{1,100}$/) }))
          .max(10)
          .default([]),
        timeoutSec: z.number().int().min(2).max(60).default(10),
        /** Mark CRITICAL notifications as iOS critical alerts (needs permission in the companion app). */
        iosCriticalForCritical: z.boolean().default(false),
      })
      .prefault({}),
    retry: z
      .object({
        maxAttempts: z.number().int().min(1).max(20).default(6),
        baseDelaySec: z.number().int().min(5).max(3600).default(30),
        maxDelaySec: z.number().int().min(30).max(86_400).default(1800),
        /** Stop retrying when the event is older than this; the original time is always shown. */
        maxAgeSec: z.number().int().min(300).max(7 * 86_400).default(6 * 3600),
      })
      .prefault({}),
    storage: z
      .object({
        maxEvents: z.number().int().min(100).max(20_000).default(2000),
        maxAgeDays: z.number().int().min(1).max(730).default(90),
      })
      .prefault({}),
  })
  .prefault({});

export const ConfigSchema = z.object({
  vessel: z
    .object({
      name: z.string().min(1).max(60),
      type: z.string().max(60).default("Sailing yacht"),
      /** Stable vessel identity for events and the heartbeat. Generated once and kept in the data directory when omitted. */
      id: z.string().regex(/^[A-Za-z0-9._:-]{3,80}$/).optional(),
    })
    .default({ name: "My boat", type: "Sailing yacht" }),
  server: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().min(1).max(65535).default(8090),
      /** Extra browser origins allowed for WebSocket and state-changing requests (e.g. the Tailscale Serve HTTPS origin). */
      allowedOrigins: z.array(z.string().url()).max(20).default([]),
      /** Trust X-Forwarded-Proto/Host from a reverse proxy on loopback (Tailscale Serve, Caddy). */
      trustProxy: z.boolean().default(false),
    })
    .default({ host: "127.0.0.1", port: 8090, allowedOrigins: [], trustProxy: false }),
  auth: z
    .object({
      /** password = local password (scrypt hash in the secrets file); none = only allowed on loopback. */
      mode: z.enum(["password", "none"]).default("password"),
      sessionHours: z.number().int().min(1).max(24 * 90).default(24 * 30),
    })
    .default({ mode: "password", sessionHours: 720 }),
  signalk: z.object({ enabled: z.boolean().default(true), url: httpUrl.default("http://127.0.0.1:3000") }).default({ enabled: true, url: "http://127.0.0.1:3000" }),
  homeassistant: z
    .object({ enabled: z.boolean().default(true), url: httpUrl.default("http://127.0.0.1:8123") })
    .default({ enabled: true, url: "http://127.0.0.1:8123" }),
  vnc: z
    .object({
      enabled: z.boolean().default(true),
      /** Existing websockify endpoint (preferred) or a direct tcp://host:port VNC server. */
      upstream: wsUrl.default("ws://127.0.0.1:6080/websockify"),
      maxClients: z.number().int().min(1).max(16).default(4),
      label: z.string().max(60).default("Boat desktop"),
    })
    .default({ enabled: true, upstream: "ws://127.0.0.1:6080/websockify", maxClients: 4, label: "Boat desktop" }),
  mapping: z.unknown().optional(),
  apps: z.array(AppConfigSchema).max(40).default([]),
  system: z
    .object({
      storage: z.array(z.object({ mount: z.string().min(1).max(200), label: z.string().max(60) })).max(8).default([{ mount: "/", label: "Root filesystem" }]),
      services: z.array(ServiceProbeSchema).max(30).default([]),
      /** Outbound TCP check for internet reachability; null disables it. */
      internetProbe: z.object({ host: z.string().max(200), port: z.number().int().min(1).max(65535) }).nullable().default(null),
      /** Report whether a Tailscale (100.64.0.0/10) address is present on this host. */
      tailscaleInterface: z.boolean().default(true),
    })
    .default({ storage: [{ mount: "/", label: "Root filesystem" }], services: [], internetProbe: null, tailscaleInterface: true }),
  demo: z.object({ enabled: z.boolean().default(true) }).default({ enabled: true }),
  /** Reliability dashboard: sampling, thresholds, history retention. */
  reliability: ReliabilitySchema,
  connectivity: ConnectivitySchema,
  backup: BackupSchema,
  heartbeat: HeartbeatSchema,
  /** Event rules (sources of notifications). Rules without reliable data stay inactive. */
  rules: RulesSchema,
  notifications: NotificationsSchema,
  /** Experimental features. Off unless explicitly enabled in the configuration file. */
  experiments: z
    .object({
      /** Experimental touch Navigation view (OpenCPN routes, route creation, weather routing). */
      navigation: z.boolean().default(false),
    })
    .default({ navigation: false }),
  /** OpenCPN integration for the experimental Navigation view. */
  opencpn: z
    .object({
      /** james_bridge_pi plugin inside OpenCPN (loopback only; token in secrets.json). */
      bridge: z
        .object({ enabled: z.boolean().default(false), url: loopbackHttpUrl.default("http://127.0.0.1:8091") })
        .default({ enabled: false, url: "http://127.0.0.1:8091" }),
      /** OpenCPN's own REST server (OpenCPN 5.10 or newer only). Used for route activation. */
      rest: z
        .object({
          enabled: z.boolean().default(false),
          url: z.string().url().refine((u) => /^https:\/\//.test(u), "must be https").default("https://127.0.0.1:8443"),
          /** Client name shown in OpenCPN's pairing dialog. */
          source: z.string().regex(/^[A-Za-z0-9_-]{3,40}$/).default("james"),
        })
        .default({ enabled: false, url: "https://127.0.0.1:8443", source: "james" }),
      /**
       * Route activation from James. "disabled" (default) leaves activation to OpenCPN's own UI.
       * Enable only after checking OpenCPN's NMEA outputs: an active route makes OpenCPN send
       * RMB/APB/XTE, which an autopilot in track mode may follow.
       */
      navigationCommands: z.enum(["disabled", "enabled"]).default("disabled"),
    })
    .default({
      bridge: { enabled: false, url: "http://127.0.0.1:8091" },
      rest: { enabled: false, url: "https://127.0.0.1:8443", source: "james" },
      navigationCommands: "disabled",
    }),
});
export type Config = z.infer<typeof ConfigSchema>;

export const SecretsSchema = z.object({
  /** scrypt$N$r$p$salt$hash (see `james-interface hash-password`). */
  passwordHash: z.string().max(400).optional(),
  signalkToken: z.string().max(4000).optional(),
  homeassistantToken: z.string().max(4000).optional(),
  /** Token of the james_bridge_pi OpenCPN plugin (from ~/.var/app/org.opencpn.OpenCPN/config/opencpn/plugins/james_bridge/token for the Flatpak, ~/.opencpn/... otherwise). */
  opencpnBridgeToken: z.string().min(32).max(200).optional(),
  /** Shared secret for the external heartbeat receiver (Bearer token and HMAC key). */
  /**
   * Optional separate Home Assistant token used only for notify calls (a dedicated HA user,
   * revocable on its own). Falls back to homeassistantToken.
   */
  homeassistantNotifyToken: z.string().min(20).max(1000).optional(),
  heartbeatToken: z.string().min(16).max(400).optional(),
});
export type Secrets = z.infer<typeof SecretsSchema>;
