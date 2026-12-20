/**
 * Reliability monitoring and notification model, shared by the server and the UI.
 *
 * Two rules run through everything here:
 *   1. Nothing is "healthy" without evidence. Missing data is `unknown`; data
 *      older than its check interval allows is `stale`.
 *   2. Acknowledged is not resolved. An alarm is resolved only when its
 *      condition clears (or an operator explicitly closes it); acknowledging
 *      only says "a person has seen it".
 */

// ---------------------------------------------------------------------------
// Health levels
// ---------------------------------------------------------------------------

export const HEALTH_LEVELS = ["healthy", "degraded", "unhealthy", "unknown", "stale"] as const;
export type HealthLevel = (typeof HEALTH_LEVELS)[number];

export const HEALTH_LABEL: Record<HealthLevel, string> = {
  healthy: "Healthy",
  degraded: "Degraded",
  unhealthy: "Unhealthy",
  unknown: "Unknown",
  stale: "Stale",
};

/**
 * Combine component levels into one. Any unhealthy component makes the whole
 * unhealthy; unknown/stale components prevent a "healthy" verdict (they make
 * it degraded when other components are fine), so a blind spot is never
 * reported as healthy.
 */
export function combineHealth(levels: HealthLevel[]): HealthLevel {
  if (!levels.length) return "unknown";
  if (levels.includes("unhealthy")) return "unhealthy";
  const known = levels.filter((l) => l === "healthy" || l === "degraded");
  if (!known.length) return levels.includes("stale") ? "stale" : "unknown";
  if (levels.includes("degraded") || levels.includes("unknown") || levels.includes("stale")) return "degraded";
  return "healthy";
}

/** Level for a value against warn/critical thresholds (higher is worse). `null` means no data. */
export function thresholdLevel(value: number | null | undefined, warn: number, crit: number): HealthLevel {
  if (value === null || value === undefined || !Number.isFinite(value)) return "unknown";
  if (value >= crit) return "unhealthy";
  if (value >= warn) return "degraded";
  return "healthy";
}

// ---------------------------------------------------------------------------
// Reliability overview (GET /api/v1/reliability)
// ---------------------------------------------------------------------------

export interface CheckResult {
  /** process | api | data | port | mqtt | interface | adapter */
  kind: string;
  label: string;
  level: HealthLevel;
  detail: string | null;
  latencyMs: number | null;
}

export interface ServiceStatus {
  id: string;
  name: string;
  level: HealthLevel;
  /** One plain sentence: what is wrong, or that it works. */
  summary: string;
  checks: CheckResult[];
  /** When the process/unit last became active (ISO), if a process check can tell. */
  startedAt: string | null;
  uptimeSec: number | null;
  /** systemd NRestarts (automatic restarts by systemd), if known. */
  restarts: number | null;
  lastRestartAt: string | null;
  lastCheckAt: string | null;
  lastHealthyAt: string | null;
  /** Response time of the functional (API) check. */
  responseMs: number | null;
  /** Transitions to unhealthy in the last 24 h. */
  failures24h: number;
  lastFailureAt: string | null;
  /** UI route or app id for "open". */
  link: string | null;
  severity: Severity;
}

export type LinkKind = "lan" | "internet" | "vpn" | "integration" | "cellular" | "starlink" | "wifi" | "ethernet";
export type UplinkState = "up" | "down" | "unknown" | "disabled" | "not_configured";

export interface ConnectivityLink {
  id: string;
  label: string;
  kind: LinkKind;
  state: UplinkState;
  level: HealthLevel;
  detail: string | null;
  latencyMs: number | null;
  /** Time of the last state change (ISO). */
  since: string | null;
  lastCheckAt: string | null;
  lastUpAt: string | null;
  /** Number of losses (up → down) in the last 24 h. */
  losses24h: number;
  /** Planned, not yet present (e.g. cellular before the modem is installed). */
  planned?: boolean;
}

export interface StorageStatus {
  mount: string;
  label: string;
  totalBytes: number;
  freeBytes: number;
  usedPct: number;
  level: HealthLevel;
}

export interface NvmeStatus {
  present: boolean;
  device: string | null;
  model: string | null;
  firmware: string | null;
  temperatureC: number | null;
  /** Controller state from sysfs ("live" when healthy). */
  state: string | null;
  /** SMART data needs root (NVMe admin commands); James deliberately has none. */
  smart: "not_accessible" | null;
  level: HealthLevel;
  detail: string | null;
}

export interface PowerStatus {
  underVoltageNow: boolean | null;
  underVoltageSinceBoot: boolean | null;
  throttledNow: boolean | null;
  throttledSinceBoot: boolean | null;
  frequencyCappedNow: boolean | null;
  softTempLimitNow: boolean | null;
  source: string | null;
  level: HealthLevel;
}

export interface SystemStatus {
  level: HealthLevel;
  hostname: string;
  model: string | null;
  bootAt: string | null;
  hostUptimeSec: number | null;
  jamesStartedAt: string;
  jamesUptimeSec: number;
  cpu: { usagePct: number | null; temperatureC: number | null; load1: number | null; cores: number; level: HealthLevel; tempLevel: HealthLevel };
  memory: { totalBytes: number | null; availableBytes: number | null; usedPct: number | null; level: HealthLevel };
  swap: { totalBytes: number | null; usedBytes: number | null; usedPct: number | null; level: HealthLevel };
  storage: StorageStatus[];
  power: PowerStatus;
  nvme: NvmeStatus;
  james: { rssBytes: number; heapUsedBytes: number; cpuPct: number | null; eventLoopLagMs: number | null };
}

export type BackupResult = "success" | "failure" | "running" | "unknown";

export interface BackupStatus {
  configured: boolean;
  level: HealthLevel;
  /** Where the status came from: "status-file", "directory" or null. */
  source: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastResult: BackupResult;
  ageSec: number | null;
  remoteVerifiedAt: string | null;
  overdue: boolean;
  maxAgeHours: number;
  detail: string | null;
}

export type HeartbeatState = "not_configured" | "disabled" | "pending" | "sending" | "failing" | "operational";

export interface HeartbeatStatus {
  state: HeartbeatState;
  /** Endpoint host only (never the full URL with credentials). */
  endpointHost: string | null;
  intervalSec: number | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  /** Set by the operator after the receiver's missed-heartbeat alert was tested end to end. */
  receiverTested: boolean;
  bytesPerDayEstimate: number | null;
}

export interface AttentionItem {
  id: string;
  severity: Severity;
  title: string;
  detail: string | null;
  link: string | null;
  eventId: string | null;
  /** A simulated or test event: shown, labelled, never counted as a real problem. */
  simulated?: boolean;
}

export interface ReliabilityOverview {
  generatedAt: string;
  vesselId: string;
  version: string;
  overall: { level: HealthLevel; headline: string; attention: AttentionItem[] };
  /** Time the last full check cycle finished. */
  lastCheckAt: string | null;
  /** Time the last check cycle finished with every component known and healthy. */
  lastHealthyAt: string | null;
  sampleIntervalSec: number;
  system: SystemStatus | null;
  services: ServiceStatus[];
  connectivity: ConnectivityLink[];
  backup: BackupStatus;
  heartbeat: HeartbeatStatus;
  notifications: { unread: number; activeAlarms: number };
  mode: string;
}

// ---------------------------------------------------------------------------
// History (GET /api/v1/reliability/history)
// ---------------------------------------------------------------------------

export const HISTORY_RANGES = ["24h", "7d", "30d"] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

export interface HistorySeries {
  id: string;
  label: string;
  unit: "%" | "°C" | "ratio";
  /** Bucket start times (epoch ms) and aggregates; null = no data in that bucket (never filled in). */
  t: number[];
  avg: (number | null)[];
  min: (number | null)[];
  max: (number | null)[];
}

export interface HistoryResponse {
  range: HistoryRange;
  stepSec: number;
  from: number;
  to: number;
  series: HistorySeries[];
}

// ---------------------------------------------------------------------------
// Events and notifications
// ---------------------------------------------------------------------------

export const SEVERITIES = ["INFO", "WARNING", "ALARM", "CRITICAL"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const severityRank = (s: Severity): number => SEVERITIES.indexOf(s);
export const atLeast = (s: Severity, min: Severity): boolean => severityRank(s) >= severityRank(min);

export const EVENT_CATEGORIES = [
  "system",
  "service",
  "connectivity",
  "power",
  "storage",
  "backup",
  "anchor",
  "battery",
  "navigation",
  "sensor",
  "heartbeat",
  "test",
] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export const CATEGORY_LABEL: Record<EventCategory, string> = {
  system: "System",
  service: "Services",
  connectivity: "Connectivity",
  power: "Power supply",
  storage: "Storage",
  backup: "Backup",
  anchor: "Anchor",
  battery: "Battery",
  navigation: "Navigation data",
  sensor: "Sensors",
  heartbeat: "External monitoring",
  test: "Tests",
};

/** Delivery channel ids. Only in_app and homeassistant are implemented in this release. */
export const CHANNEL_KINDS = ["in_app", "homeassistant", "mobile_push", "email", "sms"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export type DeliveryReason = "raise" | "repeat" | "escalation" | "recovery" | "test";

/**
 * queued     waiting for its first attempt
 * retrying   an attempt failed temporarily; another one is scheduled
 * submitted  the channel accepted it (e.g. Home Assistant answered 2xx). Not proof that a phone showed it.
 * delivered  the channel confirmed delivery (in-app: stored and shown in James)
 * failed     permanently failed (rejected, or retries exhausted)
 * skipped    not sent on purpose (policy, cooldown, channel disabled, simulation)
 * expired    retries stopped because the event became too old
 */
export type DeliveryStatus = "queued" | "retrying" | "submitted" | "delivered" | "failed" | "skipped" | "expired";

export interface Delivery {
  id: string;
  channel: ChannelKind;
  recipient: string | null;
  reason: DeliveryReason;
  status: DeliveryStatus;
  attempts: number;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  submittedAt: string | null;
  /** Secret-free error or skip reason. */
  error: string | null;
  /** What the channel actually proved. */
  evidence: "stored_locally" | "accepted_by_channel" | "none";
}

export interface EventSubject {
  kind: "service" | "link" | "metric" | "system" | "device" | "backup" | "heartbeat";
  id: string;
  label?: string;
}

export interface JamesEvent {
  id: string;
  vesselId: string;
  /** First detection. Never changed by retries or repeats. */
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  occurrences: number;
  source: string;
  type: string;
  category: EventCategory;
  severity: Severity;
  title: string;
  message: string;
  subject: EventSubject | null;
  link: string | null;
  context: Record<string, string | number | boolean | null>;
  /** alarm = a condition with active/resolved lifecycle; event = a moment (boot, restart, backup done). */
  kind: "alarm" | "event";
  active: boolean;
  resolvedAt: string | null;
  resolution: "cleared" | "manual" | "expired" | null;
  acknowledgedAt: string | null;
  readAt: string | null;
  dismissedAt: string | null;
  /** Whether the event belongs in the Notification Center (in-app policy matched). */
  notify: boolean;
  dedupKey: string;
  correlationId: string;
  simulated: boolean;
  test: boolean;
  escalatedAt: string | null;
  deliveries: Delivery[];
}

export interface NotificationSummary {
  unread: number;
  activeAlarms: number;
  highestActive: Severity | null;
  latest: JamesEvent[];
}

/** Stream message carrying notification changes (server → browser). */
export interface NotificationStreamMessage {
  type: "notifications";
  summary: NotificationSummary;
}

export interface ChannelInfo {
  id: ChannelKind;
  label: string;
  implemented: boolean;
  configured: boolean;
  detail: string | null;
  recipients: { id: string; label: string }[];
}

export interface NotificationTestResult {
  event: JamesEvent;
  deliveries: Delivery[];
}

export const SIMULATIONS = ["service_failure", "internet_interruption", "anchor_alarm", "low_battery", "system_recovery"] as const;
export type SimulationKind = (typeof SIMULATIONS)[number];

export const SIMULATION_LABEL: Record<SimulationKind, string> = {
  service_failure: "Service failure",
  internet_interruption: "Internet interruption",
  anchor_alarm: "Anchor alarm",
  low_battery: "Low battery warning",
  system_recovery: "System recovery (resolve simulations)",
};

/** Notification-policy profile names as the vessel modes the interface already records. */
export const MODE_POLICY_LABEL: Record<string, string> = {
  harbour: "Marina",
  at_anchor: "Anchorage",
  underway: "Sailing",
  away: "Away",
};
