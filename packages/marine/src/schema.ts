/**
 * Runtime validation (zod) for configuration files, mappings and layouts.
 * Imported by the server only, so the browser bundle stays small.
 */
import { z } from "zod";
import { LAYOUT_SCHEMA, LAYOUT_SCHEMA_VERSION, SPLIT_PRESETS } from "./widgets.js";
import { METRIC_BY_ID, type MetricDef } from "./metrics.js";
import { VESSEL_MODES, type Binding } from "./model.js";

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

export const ServiceProbeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(60),
  kind: z.enum(["http", "tcp", "systemd"]),
  url: httpUrl.optional(),
  host: z.string().max(200).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  /** systemd system unit (allowlisted by this config file only). */
  unit: z
    .string()
    .regex(/^[A-Za-z0-9@._-]{1,100}\.service$/)
    .optional(),
});

export const ConfigSchema = z.object({
  vessel: z.object({ name: z.string().min(1).max(60), type: z.string().max(60).default("Sailing yacht") }).default({ name: "My boat", type: "Sailing yacht" }),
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
  /** Experimental features. Off unless explicitly enabled in the configuration file. */
  experiments: z
    .object({
      /** Experimental touch Navigation view (OpenCPN routes, route creation, weather routing). */
      navigation: z.boolean().default(false),
      /** Experimental "My Boat" map of equipment, connections and places. */
      boatModel: z.boolean().default(false),
    })
    .default({ navigation: false, boatModel: false }),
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
});
export type Secrets = z.infer<typeof SecretsSchema>;
