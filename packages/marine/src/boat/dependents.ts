/**
 * "What depends on this?" Walks the map from one device. It explains what might be
 * affected; it never says that something is off, because James does not measure that
 * and other supplies may exist.
 */
import { EQUIPMENT_BY_KIND } from "./equipment.js";
import { isActive, type Connection, type ConnectionKind, type Installation } from "./model.js";
import { powerGaps } from "./rules.js";

export interface Effect {
  deviceId: string;
  /** What it could lose. */
  loses: ConnectionKind;
  /** confirmed: every step was confirmed by the owner and no other supply is known. */
  certainty: "confirmed" | "possible";
  path: string[];
  /** Other known supplies of the same thing (connection ids). */
  alternatives: string[];
  text: string;
}
export interface DependencyReport {
  deviceId: string;
  effects: Effect[];
  /** Statements that limit the conclusion, e.g. separate power of the cameras. */
  keeps: { deviceId: string; text: string }[];
  /** Where James's knowledge stops. */
  unknown: { deviceId: string; text: string }[];
}

type Condition = "nopower" | "offline" | "dry";
const NEXT: Record<Condition, Partial<Record<ConnectionKind, Condition | "stop">>> = {
  // Losing a charging source does not empty a battery at once, so the walk stops there.
  nopower: { power: "nopower", internet: "offline", water: "dry", network: "stop", charge: "stop" },
  offline: { internet: "offline" },
  dry: { water: "dry" },
};

export function whatDependsOn(inst: Installation, deviceId: string): DependencyReport {
  const dev = new Map(inst.devices.map((d) => [d.id, d]));
  const active = inst.connections.filter(isActive);
  const start = dev.get(deviceId);
  if (!start) return { deviceId, effects: [], keeps: [], unknown: [] };

  const walk = (edges: Connection[]) => {
    const found = new Map<string, { path: Connection[]; weakened: boolean }>();
    const queue: { id: string; state: Condition; path: Connection[]; weakened: boolean }[] = [{ id: deviceId, state: "nopower", path: [], weakened: false }];
    const seen = new Set([`${deviceId}|nopower`]);
    while (queue.length) {
      const cur = queue.shift()!;
      for (const c of edges) {
        if (c.from !== cur.id || c.to === deviceId) continue;
        const next = NEXT[cur.state][c.kind];
        if (!next) continue;
        const path = [...cur.path, c];
        const key = `${c.to}|${c.kind}`;
        const weakened = cur.weakened || alternativesFor(c).some((a) => a.review === "confirmed");
        if (!found.has(key)) found.set(key, { path, weakened });
        if (next !== "stop" && !seen.has(`${c.to}|${next}`)) {
          seen.add(`${c.to}|${next}`);
          queue.push({ id: c.to, state: next, path, weakened });
        }
      }
    }
    return found;
  };
  const alternativesFor = (c: Connection) => active.filter((a) => a !== c && a.kind === c.kind && a.to === c.to && a.from !== c.from && a.from !== deviceId);

  const sure = walk(active.filter((c) => c.review === "confirmed"));
  const all = walk(active);
  const effects: Effect[] = [];
  for (const [key, hit] of all) {
    const s = sure.get(key);
    const use = s ?? hit;
    const last = use.path[use.path.length - 1]!;
    const d = dev.get(last.to)!;
    const alternatives = alternativesFor(last);
    const certainty = s && !s.weakened ? "confirmed" : "possible";
    effects.push({ deviceId: d.id, loses: last.kind, certainty, path: use.path.map((c) => c.id), alternatives: alternatives.map((a) => a.id), text: effectText(last, use.path, alternatives, Boolean(s)) });
  }

  function effectText(last: Connection, path: Connection[], alts: Connection[], confirmedPath: boolean): string {
    const d = dev.get(last.to)!;
    const via = path.length > 1 ? ` through ${path.slice(0, -1).map((c) => dev.get(c.to)!.name).join(", ")}` : "";
    const remote = d.kind === "cameras" && last.kind === "internet";
    const what: Record<ConnectionKind, string> = {
      power: `would lose this power supply${via}`,
      charge: `would no longer be charged by ${dev.get(last.from!)?.name ?? "this"}. A battery keeps working until it is empty`,
      internet: remote ? `may not be viewable remotely, because the internet connection${via} could be lost` : `could lose internet${via}`,
      network: `could stop sharing data over ${dev.get(last.from!)?.name ?? "the network"}`,
      water: `could run without water${via}`,
    };
    const alt = alts.length ? `. It has another ${last.kind === "charge" ? "charging source" : "supply"}${alts.some((a) => a.review === "confirmed") ? "" : " (not confirmed)"}, so it may keep working` : "";
    return `${d.name} ${what[last.kind]}${alt}.${confirmedPath ? "" : " This follows a suggestion you have not confirmed."}`;
  }

  const losesPower = new Set(effects.filter((e) => e.loses === "power").map((e) => e.deviceId));
  const keeps: DependencyReport["keeps"] = [];
  for (const e of effects) {
    if (e.loses === "power" || losesPower.has(e.deviceId) || keeps.some((k) => k.deviceId === e.deviceId)) continue;
    const supply = active.find((c) => c.kind === "power" && c.to === e.deviceId && c.review === "confirmed");
    if (supply) {
      const d = dev.get(e.deviceId)!;
      const plural = d.quantity > 1 || EQUIPMENT_BY_KIND[d.kind].counted;
      keeps.push({ deviceId: d.id, text: `${d.name} ${plural ? "have" : "has"} a separate power supply${supply.from ? ` (${dev.get(supply.from)!.name})` : ""}, so nothing here says ${plural ? "they lose" : "it loses"} power.` });
    }
  }
  const unknown: DependencyReport["unknown"] = powerGaps(inst)
    .filter((d) => d.id !== deviceId)
    .map((d) => ({ deviceId: d.id, text: `James does not know what powers ${d.name}. It could depend on this too.` }));
  const suppliesPower = active.some((c) => c.from === deviceId && (c.kind === "power" || c.kind === "charge"));
  if (suppliesPower) {
    for (const c of active) {
      if (c.kind === "power" && c.from === null && c.to !== deviceId) unknown.push({ deviceId: c.to, text: `${dev.get(c.to)!.name}: you said there is another supply, but not what feeds it.` });
    }
  }
  const rank = (e: Effect) => (e.certainty === "confirmed" ? 0 : 1);
  effects.sort((a, b) => rank(a) - rank(b) || a.path.length - b.path.length);
  return { deviceId, effects, keeps, unknown };
}
