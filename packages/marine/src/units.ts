/**
 * Unit conversion and formatting.
 *
 * James stores every value in SI units, exactly as Signal K delivers them
 * (m/s, radians, metres, kelvin, ratio 0..1, volts, amperes, watts, seconds).
 * Conversion to marine display units happens once, here, at render time.
 * Upstream display preferences (Signal K `meta.displayUnits`, Home Assistant
 * unit settings) are never applied on top of this: Signal K values are always
 * SI by specification, and Home Assistant values are converted on ingest from
 * the unit the entity itself reports (see `fromSourceUnit`).
 */

export const MS_PER_KNOT = 1852 / 3600; // 0.514444… m/s
export const KELVIN_OFFSET = 273.15;

export const msToKnots = (ms: number): number => ms / MS_PER_KNOT;
export const knotsToMs = (kn: number): number => kn * MS_PER_KNOT;
export const radToDeg = (rad: number): number => (rad * 180) / Math.PI;
export const degToRad = (deg: number): number => (deg * Math.PI) / 180;
export const kelvinToCelsius = (k: number): number => k - KELVIN_OFFSET;
export const celsiusToKelvin = (c: number): number => c + KELVIN_OFFSET;

/** Normalise degrees to [0, 360). */
export function normalize360(deg: number): number {
  const d = deg % 360;
  return d < 0 ? d + 360 : d === 0 ? 0 : d;
}

/** Normalise degrees to (-180, 180]. Negative = port, positive = starboard. */
export function normalize180(deg: number): number {
  const d = normalize360(deg);
  return d > 180 ? d - 360 : d;
}

/** Shortest signed difference to go from `from` to `to`, in degrees (-180, 180]. */
export function angleDelta(from: number, to: number): number {
  return normalize180(to - from);
}

export type Side = "port" | "starboard" | "ahead" | "astern";

/** Port/starboard side of a relative angle in radians (Signal K: negative = port). */
export function sideOf(relativeRad: number): Side {
  const d = normalize180(radToDeg(relativeRad));
  if (Math.abs(d) < 0.5) return "ahead";
  if (Math.abs(Math.abs(d) - 180) < 0.5) return "astern";
  return d < 0 ? "port" : "starboard";
}

/** Physical quantity of a measurement; determines canonical unit, display unit and formatting. */
export type Quantity =
  | "speed" // m/s → kn
  | "relativeAngle" // rad → ° port/starboard, (-180, 180]
  | "bearing" // rad → ° [0, 360)
  | "depth" // m
  | "distance" // m
  | "temperature" // K → °C
  | "ratio" // 0..1 → %
  | "voltage" // V
  | "current" // A
  | "power" // W
  | "duration" // s
  | "position" // { latitude, longitude } in degrees
  | "boolean"
  | "text"
  | "notification"; // Signal K notification object { state, message }

export const CANONICAL_UNIT: Record<Quantity, string> = {
  speed: "m/s",
  relativeAngle: "rad",
  bearing: "rad",
  depth: "m",
  distance: "m",
  temperature: "K",
  ratio: "ratio",
  voltage: "V",
  current: "A",
  power: "W",
  duration: "s",
  position: "deg",
  boolean: "bool",
  text: "",
  notification: "",
};

export const DISPLAY_UNIT: Record<Quantity, string> = {
  speed: "kn",
  relativeAngle: "°",
  bearing: "°",
  depth: "m",
  distance: "m",
  temperature: "°C",
  ratio: "%",
  voltage: "V",
  current: "A",
  power: "W",
  duration: "",
  position: "",
  boolean: "",
  text: "",
  notification: "",
};

/** Convert a canonical (SI) number to the display unit of its quantity. */
export function toDisplay(q: Quantity, si: number): number {
  switch (q) {
    case "speed":
      return msToKnots(si);
    case "relativeAngle":
      return normalize180(radToDeg(si));
    case "bearing":
      return normalize360(radToDeg(si));
    case "temperature":
      return kelvinToCelsius(si);
    case "ratio":
      return si * 100;
    default:
      return si;
  }
}

const DEFAULT_DECIMALS: Partial<Record<Quantity, number>> = {
  speed: 1,
  relativeAngle: 0,
  bearing: 0,
  temperature: 1,
  ratio: 0,
  voltage: 2,
  current: 1,
  power: 0,
  distance: 0,
};

export function defaultDecimals(q: Quantity, display: number): number {
  if (q === "depth") return Math.abs(display) < 10 ? 1 : 0;
  return DEFAULT_DECIMALS[q] ?? 1;
}

/** Format a number with fixed decimals; never prints "-0". */
export function fixed(n: number, decimals: number): string {
  const s = n.toFixed(decimals);
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
}

export interface Formatted {
  /** Main value text, e.g. "6.4" or "045". */
  text: string;
  unit: string;
  /** Prefix/suffix qualifier, e.g. "P"/"S" for relative angles, "T"/"M" for bearings. */
  qualifier?: string;
  side?: Side;
}

/**
 * Format a canonical value for display. Returns null for values that cannot be
 * shown (null, NaN, wrong type) — callers render "unavailable", never zero.
 */
export function formatValue(
  q: Quantity,
  value: unknown,
  opts: { decimals?: number; reference?: "true" | "magnetic" } = {},
): Formatted | null {
  if (value === null || value === undefined) return null;
  switch (q) {
    case "boolean":
      return typeof value === "boolean" ? { text: value ? "Yes" : "No", unit: "" } : null;
    case "text":
      return typeof value === "string" ? { text: value, unit: "" } : null;
    case "notification": {
      const n = value as { state?: unknown; message?: unknown };
      return typeof n === "object" && typeof n.state === "string" ? { text: n.state, unit: "" } : null;
    }
    case "position": {
      const p = value as { latitude?: unknown; longitude?: unknown };
      if (typeof p !== "object" || typeof p.latitude !== "number" || typeof p.longitude !== "number") return null;
      if (!isValidPosition(p.latitude, p.longitude)) return null;
      return { text: `${formatLatitude(p.latitude)}  ${formatLongitude(p.longitude)}`, unit: "" };
    }
    case "duration":
      return typeof value === "number" && Number.isFinite(value) && value >= 0 ? { text: formatDuration(value), unit: "" } : null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const display = toDisplay(q, value);
  const decimals = opts.decimals ?? defaultDecimals(q, display);
  if (q === "relativeAngle") {
    const side = sideOf(value);
    const mag = Math.abs(display);
    return {
      text: fixed(mag, decimals),
      unit: "°",
      qualifier: side === "port" ? "P" : side === "starboard" ? "S" : undefined,
      side,
    };
  }
  if (q === "bearing") {
    // Round first, then wrap, so 359.6° shows as 000° rather than 360°.
    const rounded = normalize360(Number(display.toFixed(decimals)));
    const whole = Math.floor(rounded);
    const frac = decimals > 0 ? fixed(rounded - whole, decimals).slice(1) : "";
    return {
      text: String(whole).padStart(3, "0") + frac,
      unit: "°",
      qualifier: opts.reference === "magnetic" ? "M" : opts.reference === "true" ? "T" : undefined,
    };
  }
  return { text: fixed(display, decimals), unit: DISPLAY_UNIT[q] };
}

export function isValidPosition(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function dm(deg: number, padDeg: number): string {
  const abs = Math.abs(deg);
  let d = Math.floor(abs);
  let m = (abs - d) * 60;
  if (Number(m.toFixed(3)) >= 60) {
    d += 1;
    m = 0;
  }
  return `${String(d).padStart(padDeg, "0")}°${m.toFixed(3).padStart(6, "0")}′`;
}

/** 52°06.123′N */
export const formatLatitude = (lat: number): string => `${dm(lat, 2)}${lat < 0 ? "S" : "N"}`;
/** 004°09.000′E */
export const formatLongitude = (lon: number): string => `${dm(lon, 3)}${lon < 0 ? "W" : "E"}`;

/** 2 h 05 min, 45 min, 30 s */
export function formatDuration(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} s`;
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 48) return `${Math.round(h / 24)} days`;
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

/** "just now", "12 s ago", "4 min ago", "3 h ago" */
export function formatAge(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "never";
  if (sec < 2) return "just now";
  if (sec < 60) return `${Math.round(sec)} s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86_400 * 2) return `${Math.round(sec / 3600)} h ago`;
  return `${Math.round(sec / 86_400)} days ago`;
}

/**
 * Convert a Home Assistant state in the entity's own reported unit to the
 * canonical unit of `q`. Returns undefined when the unit is missing or does
 * not belong to the quantity (shown as "invalid" — James never guesses).
 */
export function fromSourceUnit(q: Quantity, value: number, unit: string | null | undefined): number | undefined {
  const u = (unit ?? "").trim();
  switch (q) {
    case "temperature":
      if (u === "°C" || u === "C") return celsiusToKelvin(value);
      if (u === "°F" || u === "F") return ((value - 32) * 5) / 9 + KELVIN_OFFSET;
      if (u === "K") return value;
      return undefined;
    case "ratio":
      if (u === "%") return value / 100;
      if (u === "" || u === "ratio") return value >= 0 && value <= 1 ? value : undefined;
      return undefined;
    case "voltage":
      if (u === "V") return value;
      if (u === "mV") return value / 1000;
      return undefined;
    case "current":
      if (u === "A") return value;
      if (u === "mA") return value / 1000;
      return undefined;
    case "power":
      if (u === "W") return value;
      if (u === "kW") return value * 1000;
      return undefined;
    case "speed":
      if (u === "m/s") return value;
      if (u === "kn" || u === "kt") return knotsToMs(value);
      if (u === "km/h") return value / 3.6;
      return undefined;
    case "depth":
    case "distance":
      if (u === "m") return value;
      if (u === "ft") return value * 0.3048;
      return undefined;
    case "duration":
      if (u === "s") return value;
      if (u === "min") return value * 60;
      if (u === "h") return value * 3600;
      return undefined;
    case "bearing":
    case "relativeAngle":
      if (u === "°" || u === "deg") return degToRad(value);
      if (u === "rad") return value;
      return undefined;
    default:
      return undefined;
  }
}
