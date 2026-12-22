/**
 * James "My Boat": the owner's own description of the vessel.
 *
 * Three things are kept apart on purpose:
 *  1. templates (shared, no customer data)          → template.ts
 *  2. the installation (private, this file)         → devices, connections, places
 *  3. observations (Signal K / Home Assistant)      → never stored here; the UI
 *     shows them next to a device with their own timestamps.
 *
 * A device, where it is, and each connection are separate facts. Every fact has a
 * review state (what the owner said about it) and evidence (where it came from).
 * Imported or detected never means confirmed.
 */
import type { EquipmentKind } from "./equipment.js";

export const BOAT_SCHEMA = "james.boat" as const;
export const BOAT_SCHEMA_VERSION = 1 as const;

/** confirmed: the owner said so. suggested: a rule or an import proposes it.
 *  rejected: the owner said no (kept, so it is not proposed again).
 *  superseded: an old suggestion whose reasons no longer hold. */
export type ReviewState = "suggested" | "confirmed" | "rejected" | "superseded";

export type EvidenceSource = "owner" | "rule" | "import" | "text" | "demo";
export interface Evidence {
  source: EvidenceSource;
  /** Rule id, "signalk-wiring:<type>/<id>", or null for the owner's own statement. */
  ref: string | null;
  note: string | null;
  at: string;
}

/**
 * power    `from` supplies electrical power to `to`
 * charge   `from` charges `to` (panels → controller → battery, charger → battery)
 * internet `to` gets internet access from `from`
 * network  `to` shares data over the network `from` (NMEA 2000 backbone)
 * water    `to` takes water from `from`
 */
export const CONNECTION_KINDS = ["power", "charge", "internet", "network", "water"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

export interface Connection {
  id: string;
  kind: ConnectionKind;
  /** null: the owner confirmed that a supply exists, but not which one ("its own supply"). */
  from: string | null;
  to: string;
  detail: string | null;
  review: ReviewState;
  evidence: Evidence[];
}

export interface LocationFact {
  /** Stable zone id of the template, or null when only a free-text place is known. */
  zoneId: string | null;
  /** The owner's or the source's own words, e.g. "under the chart table". */
  text: string | null;
  review: "suggested" | "confirmed";
  evidence: Evidence[];
  /** The zone does not exist in the chosen template; the owner should look at it. */
  unresolved?: boolean;
}

/**
 * Metres in the vessel frame: x forward from the transom, y positive to port from
 * the centreline, z up from the design waterline. Unknown axes stay null.
 * frame "unknown": an imported position whose sign/baseline has not been aligned yet.
 */
export interface Position {
  x: number | null;
  y: number | null;
  z: number | null;
  frame: "vessel" | "unknown";
  evidence: Evidence[];
  /** Coordinates exactly as imported, kept after alignment. */
  raw?: { x: number | null; y: number | null; z: number | null };
  /** Set when the template changed after the marker was placed. */
  needsReview?: boolean;
}

/** Values as last seen at the source, to tell an owner's edit from a source change. */
export interface ImportedFields {
  name: string;
  model: string | null;
  place: string | null;
}

export interface SourceRef {
  system: "signalk-wiring";
  type: "device" | "backbone";
  id: string;
  fields: ImportedFields;
  lastSeenAt: string;
  /** First successful refresh in which the source no longer listed it. Never deletes the device. */
  missingSince: string | null;
}

export interface Device {
  id: string;
  kind: EquipmentKind;
  name: string;
  quantity: number;
  model: string | null;
  notes: string | null;
  review: "suggested" | "confirmed";
  evidence: Evidence[];
  source: SourceRef | null;
  /** Fuses, switches and bus bars from an import: shown only in the detailed view. */
  technical: boolean;
  location: LocationFact | null;
  position: Position | null;
  /** Position of the box in the diagram (pixels). Unrelated to the place on board. */
  diagram: { x: number; y: number } | null;
}

export interface RoutePoint {
  x: number;
  y: number;
  z: number | null;
}

/** A physical cable recorded in Signal K Wiring. James never creates one itself. */
export interface RecordedCable {
  id: string;
  sourceId: string;
  from: string;
  to: string;
  label: string | null;
  protocol: string | null;
  /** null: the source does not say what the cable carries. James keeps that unknown. */
  conductors: string[] | null;
  route: RoutePoint[];
  /** The route exactly as imported. */
  rawRoute: RoutePoint[];
  frame: "vessel" | "unknown";
  lastSeenAt: string;
  missingSince: string | null;
}

/** zAboveWaterline: height of the imported z=0 above the design waterline; null = not known, so z stays null. */
export interface Alignment {
  yPositive: "port" | "starboard";
  zAboveWaterline: number | null;
}

export interface ImportConflict {
  id: string;
  deviceId: string;
  field: keyof ImportedFields;
  mine: string | null;
  theirs: string | null;
  at: string;
}

export const WIZARD_STEPS = ["boat", "equipment", "draft", "question", "done"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export interface Installation {
  schema: typeof BOAT_SCHEMA;
  version: typeof BOAT_SCHEMA_VERSION;
  /** Random id. A vessel is never identified by its display name. */
  id: string;
  dataset: "owner" | "demo";
  revision: number;
  createdAt: string;
  updatedAt: string;
  vessel: { name: string; modelText: string | null; year: number | null };
  /** Pinned template version; never replaced without the owner's choice. */
  template: { id: string; version: number; certainty: "confirmed" | "unsure" } | null;
  devices: Device[];
  connections: Connection[];
  cables: RecordedCable[];
  conflicts: ImportConflict[];
  /** How imported coordinates map to the vessel frame, once the owner has said so. */
  alignment: Alignment | null;
  notes: { id: string; text: string; at: string }[];
  /** Source records the owner removed; an import does not bring them back. */
  ignoredSources: string[];
  /** Missing models the owner asked for. Model and variant only, stays on board. */
  modelRequests: { id: string; model: string; variant: string | null; at: string }[];
  wizard: { step: WizardStep; startedAt: string | null; finishedAt: string | null; dismissed: boolean };
  /** Skipped questions: question id → signature of its options when it was skipped. */
  deferred: Record<string, string>;
  lastImportAt: string | null;
}

/** One entry of the change history: before/after per record, so it can be undone. */
export interface ChangeEntry {
  id: string;
  at: string;
  revision: number;
  summary: string;
  client: string | null;
  diffs: { path: string; before: unknown; after: unknown }[];
  undone: boolean;
}

export const connectionKey = (c: Pick<Connection, "kind" | "from" | "to">): string => `${c.kind}|${c.from ?? "?"}|${c.to}`;
export const isActive = (c: Pick<Connection, "review">): boolean => c.review === "confirmed" || c.review === "suggested";

export function emptyInstallation(o: { id: string; name: string; dataset: "owner" | "demo"; now: string }): Installation {
  return {
    schema: BOAT_SCHEMA,
    version: BOAT_SCHEMA_VERSION,
    id: o.id,
    dataset: o.dataset,
    revision: 0,
    createdAt: o.now,
    updatedAt: o.now,
    vessel: { name: o.name, modelText: null, year: null },
    template: null,
    devices: [],
    connections: [],
    cables: [],
    conflicts: [],
    alignment: null,
    notes: [],
    ignoredSources: [],
    modelRequests: [],
    wizard: { step: "boat", startedAt: null, finishedAt: null, dismissed: false },
    deferred: {},
    lastImportAt: null,
  };
}

export const CONNECTION_VERB: Record<ConnectionKind, { verb: string; past: string; group: string }> = {
  power: { verb: "gets power from", past: "power", group: "Power" },
  charge: { verb: "is charged by", past: "charging", group: "Charging" },
  internet: { verb: "gets internet from", past: "internet", group: "Internet" },
  network: { verb: "shares data over", past: "shared data", group: "Navigation data" },
  water: { verb: "takes water from", past: "water", group: "Water" },
};

const plural = (d: Device | undefined): boolean => Boolean(d && (d.quantity > 1 || /s$/i.test(d.name.trim()) && !/(ss|us|is|ais)$/i.test(d.name.trim())));

/** "Starlink gets power from Inverter" in everyday words. */
export function describeConnection(inst: Pick<Installation, "devices">, c: Pick<Connection, "kind" | "from" | "to" | "detail">): string {
  const to = inst.devices.find((d) => d.id === c.to);
  const from = c.from ? inst.devices.find((d) => d.id === c.from) : undefined;
  const many = plural(to);
  const v = CONNECTION_VERB[c.kind].verb;
  const verb = many ? v.replace(/^gets/, "get").replace(/^is /, "are ").replace(/^shares/, "share").replace(/^takes/, "take") : v;
  if (!c.from) {
    const have = many ? "have" : "has";
    return `${to?.name ?? "?"} ${have} ${c.detail ? c.detail.charAt(0).toLowerCase() + c.detail.slice(1) : `another ${CONNECTION_VERB[c.kind].past} supply`}`;
  }
  // The controller is fed by the panels rather than "charged" by them.
  if (c.kind === "charge" && to && (to.kind === "solar_controller" || to.kind === "shore_charger")) {
    return `${to.name} ${many ? "take" : "takes"} energy from ${from?.name ?? "?"}`;
  }
  return `${to?.name ?? "?"} ${verb} ${from?.name ?? "?"}`;
}
