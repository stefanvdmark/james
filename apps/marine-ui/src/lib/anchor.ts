import { useMetric } from "./hooks";

export interface AnchorSummary {
  /** true = anchor watch on, false = off, null = unknown (no data / not configured). */
  watching: boolean | null;
  alarmState: string | null;
  message: string | null;
  gpsStale: boolean;
  gpsMissing: boolean;
  /** What James can honestly say about monitoring. */
  headline: string;
  tone: "ok" | "warn" | "crit" | "neutral";
}

/**
 * Summarise the anchor alarm plugin's published state. James does not run an
 * anchor alarm; it never claims the anchor is monitored when the plugin's watch
 * is off or the GPS data is stale.
 */
export function useAnchorSummary(): AnchorSummary {
  const state = useMetric("navigation.anchor.state");
  const note = useMetric("notifications.navigation.anchor");
  const pos = useMetric("navigation.position");
  const s = state.availability === "live" && typeof state.point?.value === "string" ? state.point.value : null;
  const n = note.availability === "live" ? (note.point?.value as { state?: string; message?: string } | null) : null;
  const watching = s === "on" ? true : s === "off" ? false : null;
  const gpsStale = pos.availability === "stale";
  const gpsMissing = pos.availability !== "live" && !gpsStale;
  const alarmState = n?.state ?? null;
  const alarming = alarmState !== null && !["normal", "nominal"].includes(alarmState);
  let headline: string;
  let tone: AnchorSummary["tone"];
  if (alarming) {
    headline = `Anchor alarm: ${n?.message || alarmState}`;
    tone = alarmState === "warn" ? "warn" : "crit";
  } else if (watching === null) {
    headline = state.availability === "not_configured" ? "Anchor alarm not configured" : "Anchor alarm status unknown";
    tone = "neutral";
  } else if (!watching) {
    headline = "Anchor watch is off — nothing is monitoring the anchor";
    tone = "neutral";
  } else if (gpsStale || gpsMissing) {
    headline = "Anchor watch is on, but GPS data is not current";
    tone = "warn";
  } else {
    headline = "Anchor watch active in Signal K";
    tone = "ok";
  }
  return { watching, alarmState, message: n?.message ?? null, gpsStale, gpsMissing, headline, tone };
}
