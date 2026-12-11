import { isValidPosition, type PointStatus, type PointValue, type Quantity } from "@james/marine";

/**
 * Validate a Signal K value (already SI by specification) for a quantity.
 * null means "no value" (unavailable). Anything of the wrong shape is invalid.
 */
export function interpretSignalK(q: Quantity, raw: unknown): { value: PointValue; status: PointStatus } {
  if (raw === null || raw === undefined) return { value: null, status: "unavailable" };
  switch (q) {
    case "position": {
      const p = raw as { latitude?: unknown; longitude?: unknown };
      if (typeof p === "object" && typeof p.latitude === "number" && typeof p.longitude === "number" && isValidPosition(p.latitude, p.longitude)) {
        return { value: { latitude: p.latitude, longitude: p.longitude }, status: "ok" };
      }
      return { value: null, status: "invalid" };
    }
    case "notification": {
      const n = raw as { state?: unknown; message?: unknown };
      if (typeof n === "object" && typeof n.state === "string") {
        return { value: { state: n.state, message: typeof n.message === "string" ? n.message.slice(0, 200) : "" }, status: "ok" };
      }
      return { value: null, status: "invalid" };
    }
    case "text":
      return typeof raw === "string" ? { value: raw.slice(0, 200), status: "ok" } : { value: null, status: "invalid" };
    case "boolean":
      if (typeof raw === "boolean") return { value: raw, status: "ok" };
      if (raw === 0 || raw === 1) return { value: raw === 1, status: "ok" };
      return { value: null, status: "invalid" };
    default:
      return typeof raw === "number" && Number.isFinite(raw) ? { value: raw, status: "ok" } : { value: null, status: "invalid" };
  }
}

export function parseTime(ts: unknown): number | null {
  if (typeof ts !== "string") return null;
  const t = Date.parse(ts);
  return Number.isFinite(t) ? t : null;
}
