/**
 * Widget registry and dashboard layouts.
 *
 * A layout is versioned, structured JSON (see `LAYOUT_SCHEMA_VERSION`). It lists
 * widget instances in display order. Each instance points at a widget type from
 * the registry below and at the metric(s) it shows; the metric → upstream
 * path/entity binding lives in the mapping, so the same layout works on any boat.
 */

export const LAYOUT_SCHEMA = "james.layout";
export const LAYOUT_SCHEMA_VERSION = 1;

export type WidgetType =
  | "numeric"
  | "wind"
  | "status"
  | "battery"
  | "temperature"
  | "humidity"
  | "appShortcut"
  | "chartplotter";

export type WidgetSize = "s" | "m" | "l" | "xl";

export interface WidgetInstance {
  /** Unique within the layout. */
  id: string;
  type: WidgetType;
  /** Shown on Helm/Overview when true; hidden instances keep their configuration. */
  enabled: boolean;
  size: WidgetSize;
  /** Primary metric (numeric, temperature, humidity, status). */
  metric?: string;
  /** Override the label from the metric catalogue. */
  label?: string;
  /** Override display decimals. */
  decimals?: number;
  /** Override the stale threshold (seconds) for this widget only (can only be stricter). */
  staleAfterSec?: number;
  /** Type-specific options. */
  options?: Record<string, string | number | boolean>;
}

export type SplitPreset = "80/20" | "70/30" | "60/40" | "chart" | "instruments";
export const SPLIT_PRESETS: SplitPreset[] = ["80/20", "70/30", "60/40", "chart", "instruments"];

export type ChartProviderId = "opencpn-vnc" | "freeboard-sk";

export type DashboardProfile = "sailing" | "navigation" | "harbour" | "at_anchor" | "energy" | "custom";

export interface Layout {
  schema: typeof LAYOUT_SCHEMA;
  version: typeof LAYOUT_SCHEMA_VERSION;
  id: string;
  name: string;
  kind: "helm" | "overview";
  /** Future: multiple named profiles per kind. v0.1 ships one per kind. */
  profile: DashboardProfile;
  helm?: { split: SplitPreset; chartProvider: ChartProviderId };
  widgets: WidgetInstance[];
  updatedAt?: string | null;
}

export interface WidgetTypeDef {
  type: WidgetType;
  displayName: string;
  description: string;
  /** Which data sources can feed it. */
  dataSources: ("signalk" | "homeassistant" | "system" | "registry")[];
  /** Metric quantities it accepts (numeric/status/etc.). Empty = no metric binding. */
  accepts: string[];
  defaultSize: WidgetSize;
  options: { key: string; label: string; kind: "boolean" | "number" | "select"; choices?: string[] }[];
}

export const WIDGET_TYPES: Record<WidgetType, WidgetTypeDef> = {
  numeric: {
    type: "numeric",
    displayName: "Numeric instrument",
    description: "One value in large type with unit, source and freshness.",
    dataSources: ["signalk", "homeassistant"],
    accepts: ["speed", "relativeAngle", "bearing", "depth", "distance", "temperature", "ratio", "voltage", "current", "power", "duration"],
    defaultSize: "m",
    options: [],
  },
  wind: {
    type: "wind",
    displayName: "Wind instrument",
    description: "Graphical apparent wind with optional true wind, port/starboard sectors and the boat's orientation.",
    dataSources: ["signalk"],
    accepts: [],
    defaultSize: "xl",
    options: [{ key: "showTrue", label: "Show true wind", kind: "boolean" }],
  },
  status: {
    type: "status",
    displayName: "Status indicator",
    description: "On/off or state indicator, e.g. shore power or the anchor alarm.",
    dataSources: ["signalk", "homeassistant", "system"],
    accepts: ["boolean", "text", "notification"],
    defaultSize: "s",
    options: [],
  },
  battery: {
    type: "battery",
    displayName: "Battery card",
    description: "State of charge, voltage, current and time remaining of the house bank.",
    dataSources: ["signalk", "homeassistant"],
    accepts: [],
    defaultSize: "l",
    options: [],
  },
  temperature: {
    type: "temperature",
    displayName: "Temperature card",
    description: "A temperature sensor.",
    dataSources: ["homeassistant", "signalk"],
    accepts: ["temperature"],
    defaultSize: "s",
    options: [],
  },
  humidity: {
    type: "humidity",
    displayName: "Humidity card",
    description: "A relative humidity sensor.",
    dataSources: ["homeassistant", "signalk"],
    accepts: ["ratio"],
    defaultSize: "s",
    options: [],
  },
  appShortcut: {
    type: "appShortcut",
    displayName: "Application shortcut",
    description: "Opens an application from the registry.",
    dataSources: ["registry"],
    accepts: [],
    defaultSize: "s",
    options: [{ key: "appId", label: "Application", kind: "select" }],
  },
  chartplotter: {
    type: "chartplotter",
    displayName: "Embedded chartplotter",
    description: "The chartplotter provider (OpenCPN over noVNC, or Freeboard-SK).",
    dataSources: ["registry"],
    accepts: [],
    defaultSize: "xl",
    options: [{ key: "provider", label: "Provider", kind: "select", choices: ["opencpn-vnc", "freeboard-sk"] }],
  },
};

const num = (id: string, metric: string, enabled = true, size: WidgetSize = "m"): WidgetInstance => ({ id, type: "numeric", metric, enabled, size });

export const DEFAULT_HELM_LAYOUT: Layout = {
  schema: LAYOUT_SCHEMA,
  version: LAYOUT_SCHEMA_VERSION,
  id: "helm",
  name: "Helm — Sailing",
  kind: "helm",
  profile: "sailing",
  helm: { split: "70/30", chartProvider: "opencpn-vnc" },
  widgets: [
    { id: "wind", type: "wind", enabled: true, size: "xl", options: { showTrue: true } },
    num("sog", "navigation.speedOverGround"),
    num("stw", "navigation.speedThroughWater"),
    num("cog", "navigation.courseOverGroundTrue"),
    num("hdg", "navigation.headingTrue"),
    num("depth", "environment.depth.belowKeel"),
    num("dbt", "environment.depth.belowTransducer"),
    num("aws", "environment.wind.speedApparent", false),
    num("awa", "environment.wind.angleApparent", false),
    num("tws", "environment.wind.speedTrue"),
    num("twa", "environment.wind.angleTrueWater"),
    num("vmg", "performance.velocityMadeGood", false),
    num("hdgm", "navigation.headingMagnetic", false),
  ],
};

export type OverviewCard = "vessel" | "energy" | "climate" | "anchor" | "connectivity" | "system" | "quickActions";

/** Overview cards are composite widgets; each is a widget instance with type "status" and a card option. */
export const DEFAULT_OVERVIEW_LAYOUT: Layout = {
  schema: LAYOUT_SCHEMA,
  version: LAYOUT_SCHEMA_VERSION,
  id: "overview",
  name: "Overview",
  kind: "overview",
  profile: "custom",
  widgets: (["vessel", "quickActions", "energy", "climate", "anchor", "connectivity", "system"] as OverviewCard[]).map((card) => ({
    id: card,
    type: "status",
    enabled: true,
    size: card === "vessel" ? "l" : "m",
    options: { card },
  })),
};

export const DEFAULT_LAYOUTS: Record<"helm" | "overview", Layout> = {
  helm: DEFAULT_HELM_LAYOUT,
  overview: DEFAULT_OVERVIEW_LAYOUT,
};

export function splitFractions(split: SplitPreset): { chart: number; instruments: number } {
  switch (split) {
    case "80/20":
      return { chart: 0.8, instruments: 0.2 };
    case "70/30":
      return { chart: 0.7, instruments: 0.3 };
    case "60/40":
      return { chart: 0.6, instruments: 0.4 };
    case "chart":
      return { chart: 1, instruments: 0 };
    case "instruments":
      return { chart: 0, instruments: 1 };
  }
}

/** Move a widget up/down in a layout; returns a new layout (immutable). */
export function moveWidget(layout: Layout, id: string, delta: -1 | 1): Layout {
  const i = layout.widgets.findIndex((w) => w.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= layout.widgets.length) return layout;
  const widgets = [...layout.widgets];
  [widgets[i], widgets[j]] = [widgets[j]!, widgets[i]!];
  return { ...layout, widgets };
}

export function toggleWidget(layout: Layout, id: string, enabled: boolean): Layout {
  return { ...layout, widgets: layout.widgets.map((w) => (w.id === id ? { ...w, enabled } : w)) };
}
