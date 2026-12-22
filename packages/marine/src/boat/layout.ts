/** Deterministic starting positions for the detailed diagram: supplies on the left, users on the right. */
import type { EquipmentKind } from "./equipment.js";
import { isActive, type ConnectionKind, type Installation } from "./model.js";

const COLUMN: Record<EquipmentKind, number> = {
  solar_panels: 0, shore_charger: 0, water_tank: 0,
  solar_controller: 1,
  house_battery: 2, starter_battery: 2,
  inverter: 3, distribution_panel: 3, nmea_backbone: 3,
  starlink: 4, water_pump: 4, fridge: 4, chartplotter: 4, instruments: 4, ais: 4, other: 4,
  router: 5, cameras: 5,
};
export const NODE_WIDTH = 176;
export const NODE_HEIGHT = 64;
const GAP_X = 84;
const GAP_Y = 30;

export function layoutDiagram(inst: Installation, withTechnical: boolean): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {};
  const rows = new Map<number, number>();
  const shown = inst.devices.filter((d) => withTechnical || !d.technical);
  // Fuses and switches go below the rest, so they never push recognisable equipment around.
  for (const d of [...shown.filter((x) => !x.technical), ...shown.filter((x) => x.technical)]) {
    const col = d.technical ? 3 : COLUMN[d.kind];
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    out[d.id] = d.diagram ?? { x: col * (NODE_WIDTH + GAP_X), y: row * (NODE_HEIGHT + GAP_Y) + (col % 2) * 24 };
  }
  return out;
}

/** Simple overview: one group per kind of relationship. */
export function groupConnections(inst: Installation): { kind: ConnectionKind; connections: Installation["connections"] }[] {
  const tech = new Set(inst.devices.filter((d) => d.technical).map((d) => d.id));
  const order = { confirmed: 0, suggested: 1, rejected: 2, superseded: 3 };
  return (["charge", "power", "internet", "network", "water"] as const)
    .map((kind) => ({ kind, connections: inst.connections.filter((c) => c.kind === kind && isActive(c) && !tech.has(c.to) && !(c.from && tech.has(c.from))).sort((a, b) => order[a.review] - order[b.review]) }))
    .filter((g) => g.connections.length);
}
