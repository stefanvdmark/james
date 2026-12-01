import { formatMeasurement, type LocalSummary, type MeasurementId } from "@james/shared";
import { computeDerived } from "../state/derived.js";
import type { VesselContext } from "../state/context.js";

const KEY_READINGS: MeasurementId[] = [
  "energy.battery.house.soc",
  "energy.battery.house.current",
  "energy.shore.connected",
  "energy.solar.power",
  "energy.dc.loads.power",
  "water.fresh.level",
  "environment.fridge.temperature",
  "navigation.anchor.currentRadius",
];

/**
 * Deterministic status summary built entirely by James from current readings.
 * Always available (no network, no AI) and always labelled as such.
 */
export function buildLocalSummary(ctx: VesselContext): LocalSummary {
  const store = ctx.store;
  const d = computeDerived(store);
  const headline =
    d.overall === "alarm"
      ? "An alarm is active and needs attention now."
      : d.overall === "attention"
        ? `${d.attention.length} ${d.attention.length === 1 ? "item needs" : "items need"} attention.`
        : d.overall === "ok"
          ? "Everything James can see looks normal."
          : "James has no current data from the boat yet.";
  const items = d.attention.map((a) => ({ severity: a.severity, title: a.title, detail: a.explanation }));
  if (d.batteryTimeToReserve.available && d.batteryTimeToReserve.value !== null) {
    items.push({
      severity: "info",
      title: `Battery reaches the reserve level in about ${d.batteryTimeToReserve.value} h`,
      detail: d.batteryTimeToReserve.assumptions.join(" "),
    });
  }
  return {
    mode: "local",
    title: "Local status summary",
    generatedAt: new Date(store.clock()).toISOString(),
    headline,
    items,
    readings: KEY_READINGS.filter((id) => store.isConfigured(id)).map((id) => {
      const m = store.measurement(id);
      return { label: labelFor(id), value: formatMeasurement(m), quality: m.quality };
    }),
  };
}

function labelFor(id: MeasurementId): string {
  return (
    {
      "energy.battery.house.soc": "Battery charge",
      "energy.battery.house.current": "Battery current",
      "energy.shore.connected": "Shore power",
      "energy.solar.power": "Solar",
      "energy.dc.loads.power": "Consumption",
      "water.fresh.level": "Fresh water",
      "environment.fridge.temperature": "Fridge",
      "navigation.anchor.currentRadius": "Distance from anchor",
    } as Record<string, string>
  )[id] ?? id;
}

