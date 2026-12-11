/**
 * The common data model. Every value, whatever its origin, is normalised to a
 * DataPoint carrying source, source reference, value (canonical SI unit),
 * source timestamp, receipt timestamp and a quality status. Freshness is
 * derived from those timestamps against a per-metric threshold.
 */

export type SourceId = "signalk" | "homeassistant" | "demo";
export type Feed = "live" | "demo";

export type PointStatus = "ok" | "unavailable" | "invalid";

export type PointValue = number | boolean | string | { [k: string]: unknown } | null;

export interface DataPoint {
  id: string;
  value: PointValue;
  source: SourceId;
  /** Signal K path or Home Assistant entity id (or simulator channel). */
  ref: string;
  /** Finer provenance, e.g. Signal K `$source` ("nmea0183.GP") or HA attribute. */
  provenance?: string;
  /** Time the source says the value was observed (epoch ms), if provided. */
  sourceTime: number | null;
  /** Time James received this value (epoch ms). */
  receivedAt: number;
  /** Time freshness is measured from (epoch ms). See `acceptSample`. */
  basis: number;
  /** ok = valid value; unavailable = source reports no value; invalid = value or unit could not be interpreted. */
  status: PointStatus;
}

export interface Sample {
  id: string;
  value: PointValue;
  ref: string;
  provenance?: string;
  sourceTime: number | null;
  status: PointStatus;
}

/** Tolerated clock skew between source and James before a source timestamp is distrusted. */
export const FUTURE_TOLERANCE_MS = 5_000;

/**
 * Decide whether a sample is a new observation and when it was observed.
 *
 * - A sample whose source timestamp equals the previous one is a *replay*
 *   (e.g. Signal K re-sending its cached full state after a reconnect) and is
 *   ignored, so old data never looks fresh after a reconnect.
 * - The first sample James ever sees for a metric is aged from its source
 *   timestamp (when plausible), so a value cached upstream an hour ago starts
 *   out stale rather than live.
 * - Subsequent new observations are aged from receipt time, which protects
 *   against sources with a wrong clock that are nevertheless alive.
 * - Value changes always count as new observations even with an unchanged
 *   timestamp (sources without timestamps, or coarse timestamps).
 */
export function acceptSample(prev: DataPoint | undefined, s: Sample, source: SourceId, now: number): DataPoint | null {
  const plausible = s.sourceTime !== null && Number.isFinite(s.sourceTime) && s.sourceTime <= now + FUTURE_TOLERANCE_MS;
  if (prev && s.sourceTime !== null && prev.sourceTime === s.sourceTime && sameValue(prev.value, s.value) && prev.status === s.status) {
    return null; // replay of an observation we already hold
  }
  let basis: number;
  if (!prev) basis = plausible ? Math.min(now, s.sourceTime!) : now;
  else if (s.sourceTime !== null && prev.sourceTime !== null && plausible && s.sourceTime < prev.sourceTime) {
    // Older than what we hold: out-of-order or replayed history. Keep the newer value.
    return null;
  } else basis = now;
  return {
    id: s.id,
    value: s.value,
    source,
    ref: s.ref,
    provenance: s.provenance,
    sourceTime: plausible ? s.sourceTime : null,
    receivedAt: now,
    basis,
    status: s.status,
  };
}

export function sameValue(a: PointValue, b: PointValue): boolean {
  if (a === b) return true;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

export type ConnectionState = "not_configured" | "connecting" | "connected" | "disconnected" | "auth_failed" | "error";

export interface SourceStatus {
  id: SourceId;
  label: string;
  state: ConnectionState;
  /** Last time any message arrived from the source (epoch ms). */
  lastMessageAt: number | null;
  /** Human-readable, secret-free detail. */
  detail: string | null;
  /** Upstream server version where known (e.g. Signal K 2.38.0). */
  version?: string | null;
}

/**
 * What the interface shows for a metric.
 * live            fresh value from its configured source
 * stale           value exists but is older than the threshold, or its source is disconnected
 * unavailable     the source says it has no value (Signal K null, HA "unavailable"/"unknown")
 * invalid         a value arrived that could not be interpreted (wrong unit/type)
 * waiting         configured, connected, but nothing received yet
 * not_configured  no source is mapped for this metric
 */
export type Availability = "live" | "stale" | "unavailable" | "invalid" | "waiting" | "not_configured";

export interface Freshness {
  availability: Availability;
  /** Seconds since the value was observed (null if never). */
  ageSec: number | null;
  reason: string | null;
}

export function evaluateFreshness(args: {
  point: DataPoint | undefined;
  configured: boolean;
  sourceState: ConnectionState | undefined;
  staleAfterSec: number;
  now: number;
}): Freshness {
  const { point, configured, sourceState, staleAfterSec, now } = args;
  if (!configured) return { availability: "not_configured", ageSec: null, reason: "No source is configured for this value." };
  if (!point) {
    if (sourceState && sourceState !== "connected") return { availability: "stale", ageSec: null, reason: describeSource(sourceState) };
    return { availability: "waiting", ageSec: null, reason: "Waiting for the first value." };
  }
  const ageSec = Math.max(0, (now - point.basis) / 1000);
  if (sourceState && sourceState !== "connected") return { availability: "stale", ageSec, reason: describeSource(sourceState) };
  if (point.status === "unavailable") return { availability: "unavailable", ageSec, reason: "The source reports no valid value." };
  if (point.status === "invalid") return { availability: "invalid", ageSec, reason: "The value could not be interpreted (unexpected unit or type)." };
  if (ageSec > staleAfterSec) return { availability: "stale", ageSec, reason: `Not updated for more than ${staleAfterSec} s.` };
  return { availability: "live", ageSec, reason: null };
}

function describeSource(s: ConnectionState): string {
  switch (s) {
    case "auth_failed":
      return "The data source rejected James's credentials.";
    case "connecting":
      return "Connecting to the data source.";
    case "not_configured":
      return "The data source is not configured.";
    default:
      return "The data source is disconnected.";
  }
}

// ---------------------------------------------------------------------------
// Wire protocol (server → browser over /api/v1/stream)
// ---------------------------------------------------------------------------

/** Compact point encoding for the stream. */
export interface WirePoint {
  id: string;
  v: PointValue;
  src: SourceId;
  ref: string;
  prov?: string;
  st: number | null; // sourceTime
  rt: number; // receivedAt
  b: number; // basis
  s: PointStatus;
}

export interface Binding {
  source: SourceId;
  ref: string;
  staleAfterSec: number;
}

export type StreamMessage =
  | {
      type: "snapshot";
      feed: Feed;
      scenario?: string;
      serverTime: number;
      bindings: Record<string, Binding>;
      sources: SourceStatus[];
      points: WirePoint[];
    }
  | { type: "delta"; serverTime: number; points: WirePoint[]; sources?: SourceStatus[] }
  | { type: "heartbeat"; serverTime: number }
  | { type: "error"; message: string };

export function toWire(p: DataPoint): WirePoint {
  const w: WirePoint = { id: p.id, v: p.value, src: p.source, ref: p.ref, st: p.sourceTime, rt: p.receivedAt, b: p.basis, s: p.status };
  if (p.provenance) w.prov = p.provenance;
  return w;
}

export function fromWire(w: WirePoint): DataPoint {
  return { id: w.id, value: w.v, source: w.src, ref: w.ref, provenance: w.prov, sourceTime: w.st, receivedAt: w.rt, basis: w.b, status: w.s };
}

// ---------------------------------------------------------------------------
// Vessel operating mode
// ---------------------------------------------------------------------------

export const VESSEL_MODES = ["harbour", "away", "at_anchor", "underway"] as const;
export type VesselMode = (typeof VESSEL_MODES)[number];

export const VESSEL_MODE_LABEL: Record<VesselMode, string> = {
  harbour: "Harbour",
  away: "Away",
  at_anchor: "At Anchor",
  underway: "Underway",
};

export interface VesselModeState {
  mode: VesselMode;
  changedAt: string | null;
  /** Bounded history of changes, newest first. */
  history: { mode: VesselMode; from: VesselMode | null; at: string }[];
}

// ---------------------------------------------------------------------------
// Applications
// ---------------------------------------------------------------------------

export type AppCategory = "navigation" | "monitoring" | "smart-boat" | "system";
export type AppTier = "everyday" | "advanced";

export interface AppDefinition {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: AppCategory;
  tier: AppTier;
  /**
   * How to open it:
   *   url           – browser URL template; {hostname} and {protocol} are replaced in the browser
   *   desktop       – runs on the shared boat desktop; opened through the James remote desktop
   */
  launch: { type: "url"; url: string } | { type: "desktop"; note?: string };
  /** Whether James may show it inside its own page. */
  embed: "none" | "iframe" | "vnc";
  /** Whether a probe is configured (the URL itself stays on the server). */
  probed: boolean;
  /** Extra external link, e.g. the existing noVNC page via Tailscale. */
  alternateUrl?: string;
  alternateLabel?: string;
}

export type AppAvailability = "available" | "unavailable" | "unknown";

export interface AppStatus {
  id: string;
  availability: AppAvailability;
  checkedAt: string | null;
  detail: string | null;
}

/** Replace {hostname}/{protocol} in an app URL template with the browser's location. */
export function resolveAppUrl(template: string, loc: { hostname: string; protocol: string }): string {
  return template.replaceAll("{hostname}", loc.hostname).replaceAll("{protocol}", loc.protocol.replace(/:$/, ""));
}

// ---------------------------------------------------------------------------
// Capabilities (progressive disclosure)
// ---------------------------------------------------------------------------

export interface Capabilities {
  signalk: boolean;
  homeassistant: boolean;
  /** Remote desktop / chartplotter over noVNC. */
  vnc: boolean;
  freeboard: boolean;
  anchorAlarm: boolean;
  /** At least one energy metric is mapped. */
  energy: boolean;
  climate: boolean;
  water: boolean;
  demo: boolean;
  /** Equipment control. Always false in this version. */
  control: false;
}

// ---------------------------------------------------------------------------
// System health
// ---------------------------------------------------------------------------

export type HealthState = "ok" | "warning" | "critical" | "unknown";

export interface ServiceCheck {
  id: string;
  name: string;
  kind: "http" | "tcp" | "systemd" | "interface";
  state: "up" | "down" | "unknown";
  detail: string | null;
  latencyMs: number | null;
}

export interface SystemHealth {
  checkedAt: string;
  host: { hostname: string; platform: string; arch: string; model: string | null; uptimeSec: number };
  cpu: { cores: number; load1: number; load5: number; usagePct: number | null; temperatureC: number | null };
  memory: { totalBytes: number; availableBytes: number; usedPct: number };
  storage: { mount: string; label: string; totalBytes: number; freeBytes: number; usedPct: number }[];
  power: { underVoltageNow: boolean | null; underVoltageSinceBoot: boolean | null; throttledSinceBoot: boolean | null; source: string | null };
  james: { version: string; uptimeSec: number; rssBytes: number; heapUsedBytes: number; cpuPct: number | null; clients: number };
  services: ServiceCheck[];
  internet: { state: "up" | "down" | "unknown" | "disabled"; detail: string | null };
  remoteAccess: { tailscale: "up" | "down" | "unknown"; detail: string | null };
}
