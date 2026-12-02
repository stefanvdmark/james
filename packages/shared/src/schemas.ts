import { z } from "zod";
import { MeasurementIdSchema, MeasurementSchema, QualitySchema, SourceRefSchema } from "./measurements.js";

// ---------------------------------------------------------------------------
// Vessel profile
// ---------------------------------------------------------------------------

export const EquipmentSchema = z.object({
  id: z.string().max(60),
  name: z.string().max(120),
  category: z.enum(["energy", "water", "environment", "navigation", "computing"]),
  detail: z.string().max(300),
});

export const VesselProfileSchema = z.object({
  id: z.string().max(60),
  name: z.string().max(80),
  type: z.string().max(120),
  lengthM: z.number().positive().max(100),
  fictional: z.boolean(),
  description: z.string().max(600),
  battery: z.object({
    chemistry: z.string().max(60),
    nominalVoltage: z.number().positive(),
    capacityAh: z.number().positive(),
    /** Lowest state of charge (ratio) the owner wants to use before recharging. */
    reserveSoc: z.number().min(0).max(1),
  }),
  water: z.object({
    freshCapacityL: z.number().positive(),
    wasteCapacityL: z.number().positive(),
  }),
  solar: z.object({ ratedW: z.number().nonnegative() }),
  charger: z.object({ ratedA: z.number().nonnegative() }),
  equipment: z.array(EquipmentSchema).max(40),
});
export type VesselProfile = z.infer<typeof VesselProfileSchema>;

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export const SeveritySchema = z.enum(["info", "notice", "warning", "alarm"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const EventKindSchema = z.enum([
  "shore_power_lost",
  "shore_power_restored",
  "battery_low",
  "battery_recovered",
  "water_low",
  "fridge_warm",
  "fridge_ok",
  "sensor_stale",
  "sensor_recovered",
  "sensor_unavailable",
  "connection_lost",
  "connection_restored",
  "notification",
  "scenario",
]);
export type EventKind = z.infer<typeof EventKindSchema>;

export const VesselEventSchema = z.object({
  id: z.string().max(40),
  ts: z.string(),
  kind: EventKindSchema,
  severity: SeveritySchema,
  title: z.string().max(160),
  detail: z.string().max(600),
  source: SourceRefSchema,
  measurementIds: z.array(MeasurementIdSchema),
  /** Readings captured at the moment the event was created, for later explanation. */
  readings: z.array(
    z.object({
      id: MeasurementIdSchema,
      value: z.union([z.number(), z.boolean(), z.null()]),
      /** Fresh value just before the change that caused the event, when known. */
      before: z.union([z.number(), z.boolean(), z.null()]).optional(),
      quality: QualitySchema,
    }),
  ),
  simulated: z.boolean(),
});
export type VesselEvent = z.infer<typeof VesselEventSchema>;

// ---------------------------------------------------------------------------
// Connection health
// ---------------------------------------------------------------------------

export const ConnectionStatusSchema = z.enum(["connecting", "connected", "disconnected", "error", "disabled"]);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

export const ConnectionHealthSchema = z.object({
  id: z.string().max(40),
  label: z.string().max(80),
  kind: z.enum(["simulator", "signalk", "homeassistant", "assistant"]),
  status: ConnectionStatusSchema,
  /** Receipt time of the last message from this source (liveness). */
  lastMessageAt: z.string().nullable(),
  lastError: z.string().max(300).nullable(),
  reconnectAttempts: z.number().int().nonnegative(),
  nextRetryAt: z.string().nullable(),
  /** Technical detail for the optional technical view (URL without credentials, etc.). */
  technical: z.record(z.string(), z.string()).optional(),
});
export type ConnectionHealth = z.infer<typeof ConnectionHealthSchema>;

// ---------------------------------------------------------------------------
// Derived facts (computed in application code, never by the model)
// ---------------------------------------------------------------------------

export const FactSchema = z.object({
  value: z.number().nullable(),
  quality: QualitySchema,
  inputs: z.array(MeasurementIdSchema),
});
export type Fact = z.infer<typeof FactSchema>;

export const EstimateSchema = z.object({
  available: z.boolean(),
  value: z.number().nullable(),
  unit: z.string().max(20),
  /** Why the estimate is unavailable, or a short note when available. */
  reason: z.string().max(300).nullable(),
  assumptions: z.array(z.string().max(300)),
  inputs: z.array(MeasurementIdSchema),
});
export type Estimate = z.infer<typeof EstimateSchema>;

export const AttentionItemSchema = z.object({
  id: z.string().max(60),
  severity: SeveritySchema,
  title: z.string().max(160),
  explanation: z.string().max(600),
  measurementIds: z.array(MeasurementIdSchema),
  eventIds: z.array(z.string()),
});
export type AttentionItem = z.infer<typeof AttentionItemSchema>;

export const DerivedFactsSchema = z.object({
  overall: z.enum(["ok", "attention", "alarm", "unknown"]),
  attention: z.array(AttentionItemSchema),
  batteryPowerW: FactSchema,
  batteryState: z.enum(["charging", "discharging", "idle", "unknown"]),
  anchorWatch: z.enum(["active", "alarm", "off", "unknown"]),
  batteryTimeToReserve: EstimateSchema,
  freshWaterLitres: FactSchema,
  waterUsedLastHour: EstimateSchema,
  freshWaterDaysRemaining: EstimateSchema,
});
export type DerivedFacts = z.infer<typeof DerivedFactsSchema>;

// ---------------------------------------------------------------------------
// Scenario (demo only)
// ---------------------------------------------------------------------------

export const ScenarioIdSchema = z.enum(["shore-power-lost", "evening-at-anchor", "sensor-connection-lost"]);
export type ScenarioId = z.infer<typeof ScenarioIdSchema>;

export const ScenarioActionIdSchema = z.enum([
  "disconnect_shore",
  "restore_shore",
  "simulate_anchor_drag",
  "reset_anchor",
  "disconnect_fridge_sensor",
  "restore_fridge_sensor",
]);
export type ScenarioActionId = z.infer<typeof ScenarioActionIdSchema>;

export const ScenarioStateSchema = z.object({
  id: ScenarioIdSchema,
  title: z.string(),
  summary: z.string(),
  setting: z.string(),
  guide: z.array(z.string()),
  suggestedQuestions: z.array(z.string()),
  actions: z.array(
    z.object({
      id: ScenarioActionIdSchema,
      label: z.string(),
      description: z.string(),
      enabled: z.boolean(),
    }),
  ),
  skippedSec: z.number(),
  startedAt: z.string(),
});
export type ScenarioState = z.infer<typeof ScenarioStateSchema>;

export const ScenarioSummarySchema = z.object({
  id: ScenarioIdSchema,
  title: z.string(),
  summary: z.string(),
});
export type ScenarioSummary = z.infer<typeof ScenarioSummarySchema>;

// ---------------------------------------------------------------------------
// Snapshot sent to the dashboard
// ---------------------------------------------------------------------------

export const ModeSchema = z.enum(["demo", "onboard"]);
export type Mode = z.infer<typeof ModeSchema>;

export const StateSnapshotSchema = z.object({
  mode: ModeSchema,
  simulated: z.boolean(),
  generatedAt: z.string(),
  profile: VesselProfileSchema,
  measurements: z.record(z.string(), MeasurementSchema),
  derived: DerivedFactsSchema,
  events: z.array(VesselEventSchema),
  connections: z.array(ConnectionHealthSchema),
  scenario: ScenarioStateSchema.nullable(),
});
export type StateSnapshot = z.infer<typeof StateSnapshotSchema>;

export const HistoryPointSchema = z.tuple([z.number(), z.number().nullable()]);
export const HistoryResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  sampleSec: z.number(),
  series: z.record(z.string(), z.array(HistoryPointSchema)),
});
export type HistoryResponse = z.infer<typeof HistoryResponseSchema>;

// ---------------------------------------------------------------------------
// WebSocket messages (server → client)
// ---------------------------------------------------------------------------

export type ServerMessage =
  | { type: "snapshot"; data: StateSnapshot }
  | { type: "heartbeat"; ts: string }
  | { type: "session_expired" };

// ---------------------------------------------------------------------------
// Public client configuration
// ---------------------------------------------------------------------------

export const PublicConfigSchema = z.object({
  mode: ModeSchema,
  version: z.string(),
  readOnly: z.literal(true),
  ai: z.object({
    available: z.boolean(),
    /** Plain-language reason when unavailable. */
    reason: z.string().nullable(),
    provider: z.string().nullable(),
  }),
  waitlistEnabled: z.boolean(),
  /** Operator details for the privacy notice; null until the operator configures them. */
  operator: z.object({ name: z.string().nullable(), contactEmail: z.string().nullable() }),
  openCpnUrl: z.string().nullable(),
  /** Waiting-list e-mail behaviour, for truthful form copy. Never includes provider settings. */
  newsletter: z.object({
    /** True when new signups are asked to confirm their address by e-mail (Brevo double opt-in). */
    confirmationEmail: z.boolean(),
  }),
  demo: z
    .object({
      scenarios: z.array(ScenarioSummarySchema),
      staleThresholdSec: z.number(),
    })
    .nullable(),
});
export type PublicConfig = z.infer<typeof PublicConfigSchema>;

// ---------------------------------------------------------------------------
// Assistant
// ---------------------------------------------------------------------------

export const AskRequestSchema = z.object({
  question: z.string().trim().min(1).max(500),
});
export type AskRequest = z.infer<typeof AskRequestSchema>;

export const CitationSchema = z.object({
  id: z.string().max(10),
  kind: z.enum(["measurement", "event", "fact", "document", "profile"]),
  label: z.string().max(200),
  detail: z.string().max(400),
});
export type Citation = z.infer<typeof CitationSchema>;

export const AssistantAnswerSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("ai"),
    text: z.string(),
    citations: z.array(CitationSchema),
    removedCitations: z.number().int().nonnegative(),
    provider: z.string(),
    model: z.string(),
    generatedAt: z.string(),
  }),
  z.object({
    mode: z.literal("unavailable"),
    reason: z.string(),
    code: z.enum([
      "disabled",
      "not_configured",
      "rate_limited",
      "daily_cap",
      "busy",
      "timeout",
      "provider_error",
      "declined",
    ]),
  }),
]);
export type AssistantAnswer = z.infer<typeof AssistantAnswerSchema>;

export const LocalSummarySchema = z.object({
  mode: z.literal("local"),
  title: z.string(),
  generatedAt: z.string(),
  headline: z.string(),
  items: z.array(
    z.object({
      severity: SeveritySchema,
      title: z.string(),
      detail: z.string(),
    }),
  ),
  readings: z.array(z.object({ label: z.string(), value: z.string(), quality: QualitySchema })),
});
export type LocalSummary = z.infer<typeof LocalSummarySchema>;

// ---------------------------------------------------------------------------
// Waiting list
// ---------------------------------------------------------------------------

/**
 * Bump when the consent wording or the privacy text shown with the form changes; stored
 * with every signup.
 *
 * History:
 * - 2026-12-01.v1 — form said "no marketing platforms"; addresses stay on our own server.
 * - 2026-12-02.v2 — form and privacy notice disclose that James e-mails are sent through
 *   the e-mail service Brevo (with a confirmation e-mail when double opt-in is enabled).
 */
export const WAITLIST_CONSENT_VERSION = "2026-12-02.v2";

/**
 * Consent versions whose form/privacy text told people their address may be passed to the
 * e-mail service. Only these are eligible for `newsletter-backfill` by default; v1 signups
 * were told the opposite and need a deliberate operator decision (see docs/brevo-setup.md).
 */
export const EMAIL_SERVICE_DISCLOSED_CONSENT_VERSIONS: readonly string[] = ["2026-12-02.v2"];

/** Shown under the waiting-list form (all modes). */
export const WAITLIST_PRIVACY_SHORT =
  "We store what you enter on our own server. Emails about James are sent through Brevo, our email service provider. No tracking, no advertising.";
export const WAITLIST_CONSENT_TEXT =
  "Yes, email me occasional updates about James, including when it becomes available. I can unsubscribe at any time.";
export const WAITLIST_PILOT_TEXT =
  "I'm interested in taking part in an early pilot on my own boat (optional — we may contact you about it).";

export const WaitlistRequestSchema = z.object({
  email: z.string().trim().min(3).max(254),
  consentUpdates: z.literal(true, { message: "Please confirm that we may email you updates." }),
  pilotInterest: z.boolean().default(false),
  name: z.string().trim().max(80).optional().default(""),
  boatType: z.string().trim().max(80).optional().default(""),
  equipment: z.string().trim().max(300).optional().default(""),
  source: z.string().trim().max(100).optional().default(""),
  consentVersion: z.string().max(40),
  /** Honeypot. Real visitors never see or fill it. */
  website: z.string().max(200).optional().default(""),
});
export type WaitlistRequest = z.input<typeof WaitlistRequestSchema>;

/** Deliberately loose but safe e-mail check; the address is never used automatically. */
export const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const e = normalizeEmail(raw);
  return e.length <= 254 && EMAIL_PATTERN.test(e) && !e.includes("..");
}
