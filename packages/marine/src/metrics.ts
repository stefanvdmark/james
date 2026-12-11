import type { Quantity } from "./units.js";

/**
 * Metric catalogue: everything the marine interface can show.
 *
 * Navigation, wind, depth and anchor metrics use the Signal K path as their id
 * (Signal K is the primary source of maritime data). Smart-boat metrics use
 * James ids because their source is a deployment choice (Signal K for a Victron
 * battery monitor, Home Assistant for a Zigbee climate sensor). Which upstream
 * path or entity feeds a metric is decided only by the mapping file — never by
 * naming conventions in code.
 *
 * Measurements that look alike are kept apart on purpose: true vs magnetic,
 * apparent vs true wind, true wind over water vs over ground, depth below
 * transducer vs below keel vs below surface. James never substitutes one for
 * another and never derives navigation values (e.g. VMG) itself.
 */

export type MetricCategory = "navigation" | "wind" | "depth" | "anchor" | "energy" | "climate" | "water" | "environment";

export interface MetricDef {
  id: string;
  label: string;
  /** Short instrument label, e.g. "SOG". */
  short: string;
  quantity: Quantity;
  category: MetricCategory;
  /** Default freshness threshold (seconds, receipt-time based). Mapping may override. */
  staleAfterSec: number;
  description: string;
  /** For bearings: which north. */
  reference?: "true" | "magnetic";
  /** Default Signal K path used when the mapping does not say otherwise. */
  signalkPath?: string;
}

const nav = (
  id: string,
  label: string,
  short: string,
  quantity: Quantity,
  category: MetricCategory,
  staleAfterSec: number,
  description: string,
  reference?: "true" | "magnetic",
): MetricDef => ({ id, label, short, quantity, category, staleAfterSec, description, reference, signalkPath: id });

export const METRICS: readonly MetricDef[] = [
  nav("navigation.position", "Position", "POS", "position", "navigation", 10, "GNSS position of the vessel."),
  nav("navigation.speedOverGround", "Speed over ground", "SOG", "speed", "navigation", 10, "Speed over ground from GNSS."),
  nav("navigation.speedThroughWater", "Speed through water", "STW", "speed", "navigation", 10, "Boat speed through the water from the log (paddlewheel)."),
  nav("navigation.courseOverGroundTrue", "Course over ground", "COG", "bearing", "navigation", 10, "Course over ground relative to true north.", "true"),
  nav("navigation.courseOverGroundMagnetic", "Course over ground (magnetic)", "COG M", "bearing", "navigation", 10, "Course over ground relative to magnetic north.", "magnetic"),
  nav("navigation.headingTrue", "Heading (true)", "HDG", "bearing", "navigation", 10, "Heading relative to true north.", "true"),
  nav("navigation.headingMagnetic", "Heading (magnetic)", "HDG M", "bearing", "navigation", 10, "Heading relative to magnetic north (compass).", "magnetic"),
  nav("performance.velocityMadeGood", "Velocity made good", "VMG", "speed", "navigation", 10, "VMG as reported by the instruments. James does not calculate VMG; it is shown only when a source publishes it."),
  nav("environment.wind.speedApparent", "Apparent wind speed", "AWS", "speed", "wind", 10, "Apparent wind speed from the masthead unit."),
  nav("environment.wind.angleApparent", "Apparent wind angle", "AWA", "relativeAngle", "wind", 10, "Apparent wind angle relative to the bow. Negative is port."),
  nav("environment.wind.speedTrue", "True wind speed", "TWS", "speed", "wind", 10, "True wind speed as published by the instruments or a Signal K calculation plugin."),
  nav("environment.wind.angleTrueWater", "True wind angle (water)", "TWA", "relativeAngle", "wind", 10, "True wind angle relative to the bow, referenced to the water."),
  nav("environment.wind.angleTrueGround", "True wind angle (ground)", "TWA G", "relativeAngle", "wind", 10, "True wind angle relative to the bow, referenced to the ground."),
  nav("environment.wind.directionTrue", "True wind direction", "TWD", "bearing", "wind", 10, "Direction the true wind comes from, relative to true north.", "true"),
  nav("environment.depth.belowTransducer", "Depth below transducer", "DBT", "depth", "depth", 10, "Depth measured from the transducer face."),
  nav("environment.depth.belowKeel", "Depth below keel", "DBK", "depth", "depth", 10, "Depth below the keel (transducer offset applied upstream)."),
  nav("environment.depth.belowSurface", "Depth below surface", "DBS", "depth", "depth", 10, "Depth from the water surface."),
  nav("environment.water.temperature", "Sea temperature", "SEA", "temperature", "environment", 120, "Water temperature."),
  nav("navigation.anchor.state", "Anchor watch", "ANCHOR", "text", "anchor", 600, "Anchor alarm watch state (on/off), published by the anchor alarm plugin."),
  nav("navigation.anchor.position", "Anchor position", "ANCHOR POS", "position", "anchor", 600, "Position where the anchor was dropped."),
  nav("navigation.anchor.currentRadius", "Distance from anchor", "DIST", "distance", "anchor", 30, "Current distance between the GPS antenna (or bow) and the anchor."),
  nav("navigation.anchor.maxRadius", "Alarm radius", "RADIUS", "distance", "anchor", 600, "Configured alarm radius (circle watch zones only)."),
  nav("navigation.anchor.bearingTrue", "Bearing to anchor", "BRG", "bearing", "anchor", 30, "True bearing from the vessel to the anchor.", "true"),
  nav("notifications.navigation.anchor", "Anchor alarm", "ALARM", "notification", "anchor", 86_400, "Anchor alarm notification state from the anchor alarm plugin."),
  {
    id: "energy.battery.house.voltage",
    label: "House battery voltage",
    short: "VOLT",
    quantity: "voltage",
    category: "energy",
    staleAfterSec: 60,
    description: "Voltage of the house battery bank.",
    signalkPath: "electrical.batteries.house.voltage",
  },
  {
    id: "energy.battery.house.current",
    label: "House battery current",
    short: "CURR",
    quantity: "current",
    category: "energy",
    staleAfterSec: 60,
    description: "Battery current. Positive is charging, negative is discharging.",
    signalkPath: "electrical.batteries.house.current",
  },
  {
    id: "energy.battery.house.stateOfCharge",
    label: "House battery state of charge",
    short: "SOC",
    quantity: "ratio",
    category: "energy",
    staleAfterSec: 120,
    description: "State of charge reported by the battery monitor.",
    signalkPath: "electrical.batteries.house.capacity.stateOfCharge",
  },
  {
    id: "energy.battery.house.timeRemaining",
    label: "Time remaining",
    short: "TTG",
    quantity: "duration",
    category: "energy",
    staleAfterSec: 120,
    description: "Estimated time remaining, as reported by the battery monitor. James does not estimate this itself.",
    signalkPath: "electrical.batteries.house.capacity.timeRemaining",
  },
  {
    id: "energy.solar.power",
    label: "Solar production",
    short: "SOLAR",
    quantity: "power",
    category: "energy",
    staleAfterSec: 120,
    description: "Power delivered by the solar charge controller.",
    signalkPath: "electrical.solar.main.panelPower",
  },
  {
    id: "energy.shore.connected",
    label: "Shore power",
    short: "SHORE",
    quantity: "boolean",
    category: "energy",
    staleAfterSec: 300,
    description: "Whether shore power is present. Only shown when a source has been mapped.",
  },
  {
    id: "climate.saloon.temperature",
    label: "Saloon temperature",
    short: "SALOON",
    quantity: "temperature",
    category: "climate",
    staleAfterSec: 3600,
    description: "Saloon air temperature (Zigbee sensor via Home Assistant).",
  },
  {
    id: "climate.saloon.humidity",
    label: "Saloon humidity",
    short: "RH",
    quantity: "ratio",
    category: "climate",
    staleAfterSec: 3600,
    description: "Saloon relative humidity (Zigbee sensor via Home Assistant).",
  },
  {
    id: "water.fresh.level",
    label: "Fresh water",
    short: "FRESH",
    quantity: "ratio",
    category: "water",
    staleAfterSec: 600,
    description: "Fresh water tank level.",
    signalkPath: "tanks.freshWater.0.currentLevel",
  },
  {
    id: "water.waste.level",
    label: "Holding tank",
    short: "WASTE",
    quantity: "ratio",
    category: "water",
    staleAfterSec: 600,
    description: "Black water holding tank level.",
    signalkPath: "tanks.blackWater.0.currentLevel",
  },
];

export const METRIC_BY_ID: ReadonlyMap<string, MetricDef> = new Map(METRICS.map((m) => [m.id, m]));

export function metric(id: string): MetricDef | undefined {
  return METRIC_BY_ID.get(id);
}

/** Metrics that may be extended at runtime by configuration (custom sensors). */
export function withExtraMetrics(extra: MetricDef[]): Map<string, MetricDef> {
  const all = new Map(METRIC_BY_ID);
  for (const m of extra) if (!all.has(m.id)) all.set(m.id, m);
  return all;
}
