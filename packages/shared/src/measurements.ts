import { z } from "zod";

/**
 * Canonical measurement catalogue.
 *
 * Every value James holds is stored in one canonical unit (SI, following
 * Signal K conventions) and converted only for display. Adapters convert
 * source units (for example Home Assistant °C) into these units on ingest.
 */
export const MEASUREMENT_IDS = [
  "energy.battery.house.soc",
  "energy.battery.house.voltage",
  "energy.battery.house.current",
  "energy.shore.connected",
  "energy.shore.power",
  "energy.charger.power",
  "energy.solar.power",
  "energy.dc.loads.power",
  "water.fresh.level",
  "water.waste.level",
  "environment.fridge.temperature",
  "environment.cabin.temperature",
  "environment.wind.speedApparent",
  "environment.depth.belowTransducer",
  "navigation.anchor.maxRadius",
  "navigation.anchor.currentRadius",
] as const;

export const MeasurementIdSchema = z.enum(MEASUREMENT_IDS);
export type MeasurementId = z.infer<typeof MeasurementIdSchema>;

export const CanonicalUnitSchema = z.enum(["ratio", "V", "A", "W", "bool", "K", "m/s", "m"]);
export type CanonicalUnit = z.infer<typeof CanonicalUnitSchema>;

export const CategorySchema = z.enum(["energy", "water", "environment", "navigation"]);
export type Category = z.infer<typeof CategorySchema>;

export interface MeasurementDefinition {
  id: MeasurementId;
  label: string;
  /** Plain-language description used in the UI and in assistant context. */
  description: string;
  category: Category;
  unit: CanonicalUnit;
  /** Default freshness threshold in seconds (receipt-time based). Overridable by config. */
  staleAfterSec: number;
  /** Whether going stale should create an event (only for measurements people rely on). */
  alertOnStale: boolean;
  /** Default Signal K path, used by the onboard mapping example. */
  signalkPath?: string;
}

export const MEASUREMENTS: Record<MeasurementId, MeasurementDefinition> = {
  "energy.battery.house.soc": {
    id: "energy.battery.house.soc",
    label: "House battery charge",
    description: "State of charge of the house battery bank.",
    category: "energy",
    unit: "ratio",
    staleAfterSec: 60,
    alertOnStale: true,
    signalkPath: "electrical.batteries.house.capacity.stateOfCharge",
  },
  "energy.battery.house.voltage": {
    id: "energy.battery.house.voltage",
    label: "House battery voltage",
    description: "Voltage measured at the house battery bank.",
    category: "energy",
    unit: "V",
    staleAfterSec: 60,
    alertOnStale: false,
    signalkPath: "electrical.batteries.house.voltage",
  },
  "energy.battery.house.current": {
    id: "energy.battery.house.current",
    label: "House battery current",
    description: "Current into (+) or out of (−) the house battery bank.",
    category: "energy",
    unit: "A",
    staleAfterSec: 60,
    alertOnStale: false,
    signalkPath: "electrical.batteries.house.current",
  },
  "energy.shore.connected": {
    id: "energy.shore.connected",
    label: "Shore power",
    description: "Whether shore power is present at the inlet.",
    category: "energy",
    unit: "bool",
    staleAfterSec: 120,
    alertOnStale: false,
    signalkPath: "electrical.ac.shore.connected",
  },
  "energy.shore.power": {
    id: "energy.shore.power",
    label: "Shore power draw",
    description: "AC power drawn from the shore connection.",
    category: "energy",
    unit: "W",
    staleAfterSec: 60,
    alertOnStale: false,
    signalkPath: "electrical.ac.shore.power",
  },
  "energy.charger.power": {
    id: "energy.charger.power",
    label: "Battery charger output",
    description: "DC power delivered by the shore-powered battery charger.",
    category: "energy",
    unit: "W",
    staleAfterSec: 60,
    alertOnStale: false,
    signalkPath: "electrical.chargers.main.power",
  },
  "energy.solar.power": {
    id: "energy.solar.power",
    label: "Solar input",
    description: "Power delivered by the solar charge controller.",
    category: "energy",
    unit: "W",
    staleAfterSec: 60,
    alertOnStale: false,
    signalkPath: "electrical.solar.main.panelPower",
  },
  "energy.dc.loads.power": {
    id: "energy.dc.loads.power",
    label: "DC consumption",
    description: "Power used by DC consumers on board (fridge, instruments, lights, pumps).",
    category: "energy",
    unit: "W",
    staleAfterSec: 60,
    alertOnStale: false,
    signalkPath: "electrical.loads.dc.power",
  },
  "water.fresh.level": {
    id: "water.fresh.level",
    label: "Fresh water",
    description: "Fill level of the fresh water tank.",
    category: "water",
    unit: "ratio",
    staleAfterSec: 300,
    alertOnStale: true,
    signalkPath: "tanks.freshWater.0.currentLevel",
  },
  "water.waste.level": {
    id: "water.waste.level",
    label: "Holding tank",
    description: "Fill level of the black water holding tank.",
    category: "water",
    unit: "ratio",
    staleAfterSec: 300,
    alertOnStale: false,
    signalkPath: "tanks.blackWater.0.currentLevel",
  },
  "environment.fridge.temperature": {
    id: "environment.fridge.temperature",
    label: "Fridge temperature",
    description: "Temperature inside the fridge, from a wireless (Zigbee) sensor.",
    category: "environment",
    unit: "K",
    staleAfterSec: 900,
    alertOnStale: true,
  },
  "environment.cabin.temperature": {
    id: "environment.cabin.temperature",
    label: "Cabin temperature",
    description: "Temperature in the saloon, from a wireless (Zigbee) sensor.",
    category: "environment",
    unit: "K",
    staleAfterSec: 900,
    alertOnStale: false,
  },
  "environment.wind.speedApparent": {
    id: "environment.wind.speedApparent",
    label: "Apparent wind",
    description: "Apparent wind speed from the masthead instrument.",
    category: "environment",
    unit: "m/s",
    staleAfterSec: 30,
    alertOnStale: false,
    signalkPath: "environment.wind.speedApparent",
  },
  "environment.depth.belowTransducer": {
    id: "environment.depth.belowTransducer",
    label: "Depth",
    description: "Water depth below the transducer.",
    category: "environment",
    unit: "m",
    staleAfterSec: 30,
    alertOnStale: false,
    signalkPath: "environment.depth.belowTransducer",
  },
  "navigation.anchor.maxRadius": {
    id: "navigation.anchor.maxRadius",
    label: "Anchor watch radius",
    description: "Alarm radius configured in the anchor watch (Signal K anchor alarm plugin).",
    category: "navigation",
    unit: "m",
    staleAfterSec: 120,
    alertOnStale: false,
    signalkPath: "navigation.anchor.maxRadius",
  },
  "navigation.anchor.currentRadius": {
    id: "navigation.anchor.currentRadius",
    label: "Distance from anchor",
    description: "Current distance between the boat and the dropped anchor position.",
    category: "navigation",
    unit: "m",
    staleAfterSec: 30,
    alertOnStale: false,
    signalkPath: "navigation.anchor.currentRadius",
  },
};

export const QualitySchema = z.enum(["ok", "stale", "unavailable", "missing"]);
/**
 * ok          – a recent value from the authoritative source.
 * stale       – a value exists but has not been refreshed within the threshold
 *               (or the source connection is down). Shown greyed, never green.
 * unavailable – the source explicitly reports that it has no valid value.
 * missing     – James has never received a value for this measurement.
 *
 * Zero is a normal "ok" value and is never used to represent the above.
 */
export type Quality = z.infer<typeof QualitySchema>;

export const QualityReasonSchema = z.enum([
  "not_updated",
  "source_disconnected",
  "source_reports_unavailable",
  "never_received",
  "not_configured",
]);
export type QualityReason = z.infer<typeof QualityReasonSchema>;

export const SourceRefSchema = z.object({
  /** Adapter id: simulator | signalk | homeassistant */
  adapter: z.string().max(40),
  /** Source-specific reference: Signal K path, HA entity id, or simulator channel. */
  ref: z.string().max(200),
  /** Optional finer source label, e.g. Signal K $source. */
  label: z.string().max(200).optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const MeasurementValueSchema = z.union([z.number(), z.boolean(), z.null()]);

export const MeasurementSchema = z.object({
  id: MeasurementIdSchema,
  value: MeasurementValueSchema,
  unit: CanonicalUnitSchema,
  source: SourceRefSchema.nullable(),
  /** Time the source says the value was observed (ISO), when the source provides it. */
  observedAt: z.string().nullable(),
  /** Time James received the value (ISO). */
  receivedAt: z.string().nullable(),
  quality: QualitySchema,
  reason: QualityReasonSchema.nullable(),
  /** Seconds since the value was last confirmed fresh, if known. */
  ageSec: z.number().nullable(),
  staleAfterSec: z.number(),
});
export type Measurement = z.infer<typeof MeasurementSchema>;
