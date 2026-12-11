import { useMetric, useStream } from "./hooks";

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
  const demo = useStream().feed === "demo";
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
    // Hoeken's plugin publishes navigation.anchor.state only once an anchor is set or
    // raised (and re-sends it every 5 min while set). A running plugin (its "Started"
    // notification) without any state means no anchor has been set since it started.
    if (state.availability === "not_configured") headline = "Anchor alarm not configured";
    else if (state.availability === "stale") headline = "Anchor alarm status unknown — no recent update from the anchor alarm";
    else if (n && state.availability === "waiting") headline = "No anchor set — nothing is monitoring the anchor";
    else headline = "Anchor alarm status unknown";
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
  // Simulated data must never read as a real anchor watch.
  if (demo) headline = `Demo data — ${headline.replace(" in Signal K", "").replace(/^Anchor/, "simulated anchor")}`;
  return { watching, alarmState, message: n?.message ?? null, gpsStale, gpsMissing, headline, tone };
}
