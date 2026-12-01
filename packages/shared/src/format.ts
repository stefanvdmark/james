import { MEASUREMENTS, type Measurement, type MeasurementId, type Quality, type QualityReason } from "./measurements.js";

export function kelvinToCelsius(k: number): number {
  return k - 273.15;
}

export function celsiusToKelvin(c: number): number {
  return c + 273.15;
}

/** Format a canonical value for display. Returns "—" for null. */
export function formatValue(id: MeasurementId, value: number | boolean | null): string {
  if (value === null) return "—";
  const def = MEASUREMENTS[id];
  if (typeof value === "boolean") {
    if (id === "energy.shore.connected") return value ? "Connected" : "Not connected";
    return value ? "Yes" : "No";
  }
  switch (def.unit) {
    case "ratio":
      return `${Math.round(value * 100)}%`;
    case "K":
      return `${kelvinToCelsius(value).toFixed(1)} °C`;
    case "V":
      return `${value.toFixed(2)} V`;
    case "A":
      return `${value > 0 ? "+" : ""}${value.toFixed(1)} A`;
    case "W":
      return `${Math.round(value)} W`;
    case "m/s":
      return `${(value * 1.943844).toFixed(1)} kn`;
    case "m":
      return `${value.toFixed(value < 10 ? 1 : 0)} m`;
    default:
      return String(value);
  }
}

export function formatMeasurement(m: Measurement | undefined): string {
  if (!m) return "—";
  if (m.quality === "missing" || m.quality === "unavailable") return "—";
  return formatValue(m.id, m.value);
}

export const QUALITY_LABEL: Record<Quality, string> = {
  ok: "Up to date",
  stale: "Not updating",
  unavailable: "Unavailable",
  missing: "No data",
};

export function qualityExplanation(quality: Quality, reason: QualityReason | null, staleAfterSec?: number): string {
  switch (quality) {
    case "ok":
      return "Receiving recent readings.";
    case "stale":
      if (reason === "source_disconnected") return "The connection to this data source is down. Showing the last value received.";
      return `No new reading for longer than ${formatDuration(staleAfterSec ?? 0)}. Showing the last value received.`;
    case "unavailable":
      return "The source reports that this sensor currently has no valid reading.";
    case "missing":
      return reason === "not_configured"
        ? "This measurement is not configured on this boat."
        : "James has not received a reading for this yet.";
  }
}

export function formatDuration(sec: number): string {
  if (sec < 90) return `${Math.round(sec)} s`;
  if (sec < 90 * 60) return `${Math.round(sec / 60)} min`;
  const h = sec / 3600;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)} h`;
  return `${Math.round(h / 24)} days`;
}

export function formatAgo(iso: string | null, nowMs: number): string {
  if (!iso) return "never";
  const sec = Math.max(0, (nowMs - Date.parse(iso)) / 1000);
  if (sec < 5) return "just now";
  return `${formatDuration(sec)} ago`;
}

export function formatClock(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
