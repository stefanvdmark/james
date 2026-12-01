import fs from "node:fs";
import { z } from "zod";
import { MEASUREMENTS, MeasurementIdSchema, celsiusToKelvin, type MeasurementId } from "@james/shared";
import type { MeasurementConfig } from "../state/store.js";

export const TransformSchema = z.enum([
  "number",
  "ratio",
  "percentToRatio",
  "celsiusToKelvin",
  "fahrenheitToKelvin",
  "kilowattsToWatts",
  "knotsToMs",
  "boolean",
]);
export type Transform = z.infer<typeof TransformSchema>;

const SignalKMeasurementSchema = z.object({
  path: z.string().regex(/^[A-Za-z0-9_.]+$/).max(200),
  transform: TransformSchema.default("number"),
  staleAfterSec: z.number().int().min(5).max(86_400).optional(),
});

const HaMeasurementSchema = z.object({
  entityId: z.string().regex(/^[a-z_]+\.[a-z0-9_]+$/).max(200),
  /** Optional attribute to read instead of the state. */
  attribute: z.string().max(100).optional(),
  transform: TransformSchema.default("number"),
  staleAfterSec: z.number().int().min(5).max(86_400).optional(),
});

export type SignalKMeasurement = z.infer<typeof SignalKMeasurementSchema>;
export type HaMeasurement = z.infer<typeof HaMeasurementSchema>;

export const MappingSchema = z.object({
  signalk: z
    .object({
      measurements: z.partialRecord(MeasurementIdSchema, SignalKMeasurementSchema).default({}),
      notifications: z.array(z.string().regex(/^notifications(\.[A-Za-z0-9_]+)+$/)).max(50).default(["notifications.navigation.anchor"]),
    })
    .default({ measurements: {}, notifications: ["notifications.navigation.anchor"] }),
  homeassistant: z
    .object({
      measurements: z.partialRecord(MeasurementIdSchema, HaMeasurementSchema).default({}),
      /**
       * Entities that mirror data James already takes from another source (for example a
       * Signal K value republished into Home Assistant). They are documented here and ignored,
       * so the same change never produces two events.
       */
      mirrors: z.array(z.string().max(200)).max(200).default([]),
    })
    .default({ measurements: {}, mirrors: [] }),
});
export type Mapping = z.infer<typeof MappingSchema>;

export class MappingError extends Error {}

export function parseMapping(raw: unknown): Mapping {
  const parsed = MappingSchema.safeParse(raw);
  if (!parsed.success) {
    throw new MappingError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const m = parsed.data;
  // One authoritative source per measurement.
  for (const id of Object.keys(m.homeassistant.measurements)) {
    if (id in m.signalk.measurements) {
      throw new MappingError(
        `Measurement ${id} is mapped to both Signal K and Home Assistant. Choose one authoritative source and list the other entity under homeassistant.mirrors.`,
      );
    }
  }
  const mirrored = new Set(m.homeassistant.mirrors);
  for (const [id, h] of Object.entries(m.homeassistant.measurements) as [string, HaMeasurement][]) {
    if (mirrored.has(h.entityId)) throw new MappingError(`Entity ${h.entityId} (${id}) is listed both as a source and as a mirror.`);
  }
  return m;
}

export function loadMapping(file: string): Mapping {
  return parseMapping(JSON.parse(fs.readFileSync(file, "utf8")));
}

export function measurementConfigFromMapping(m: Mapping): Partial<Record<MeasurementId, MeasurementConfig>> {
  const cfg: Partial<Record<MeasurementId, MeasurementConfig>> = {};
  for (const [id, s] of Object.entries(m.signalk.measurements) as [MeasurementId, SignalKMeasurement][]) {
    cfg[id] = { adapter: "signalk", staleAfterSec: s.staleAfterSec ?? MEASUREMENTS[id].staleAfterSec };
  }
  for (const [id, h] of Object.entries(m.homeassistant.measurements) as [MeasurementId, HaMeasurement][]) {
    cfg[id] = { adapter: "homeassistant", staleAfterSec: h.staleAfterSec ?? MEASUREMENTS[id].staleAfterSec };
  }
  return cfg;
}

/**
 * Convert a raw source value to the canonical unit.
 * Returns undefined when the value cannot be interpreted (treated as unavailable).
 */
export function applyTransform(t: Transform, raw: unknown): number | boolean | undefined {
  if (t === "boolean") {
    if (typeof raw === "boolean") return raw;
    if (raw === 1 || raw === "1" || raw === "on" || raw === "true" || raw === "connected") return true;
    if (raw === 0 || raw === "0" || raw === "off" || raw === "false" || raw === "disconnected") return false;
    return undefined;
  }
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return undefined;
  switch (t) {
    case "number":
    case "ratio":
      return n;
    case "percentToRatio":
      return n / 100;
    case "celsiusToKelvin":
      return celsiusToKelvin(n);
    case "fahrenheitToKelvin":
      return ((n - 32) * 5) / 9 + 273.15;
    case "kilowattsToWatts":
      return n * 1000;
    case "knotsToMs":
      return n / 1.943844;
  }
}
