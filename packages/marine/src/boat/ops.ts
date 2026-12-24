/** The only way to change an installation: typed operations, applied as one reversible change. */
import { EQUIPMENT_BY_KIND, type EquipmentKind } from "./equipment.js";
import {
  connectionKey,
  describeConnection,
  isActive,
  type Alignment,
  type ChangeEntry,
  type Connection,
  type ConnectionKind,
  type Device,
  type Evidence,
  type EvidenceSource,
  type Installation,
  type Position,
  type RoutePoint,
  type WizardStep,
} from "./model.js";
import { reconcile } from "./rules.js";
import type { BoatTemplate } from "./template.js";

export type Op =
  | { op: "setVessel"; name?: string; modelText?: string | null; year?: number | null }
  | { op: "chooseTemplate"; template: { id: string; version: number } | null; certainty?: "confirmed" | "unsure" }
  | { op: "setWizard"; step?: WizardStep; finished?: boolean; dismissed?: boolean }
  | { op: "addDevice"; id?: string; kind: EquipmentKind; name?: string; quantity?: number; model?: string | null }
  | { op: "updateDevice"; id: string; name?: string; quantity?: number; model?: string | null; notes?: string | null; kind?: EquipmentKind }
  | { op: "confirmDevice"; id: string }
  | { op: "removeDevice"; id: string }
  | { op: "setLocation"; id: string; zoneId: string | null; text?: string | null }
  | { op: "setPosition"; id: string; x?: number; y?: number; z?: number }
  | { op: "clearPosition"; id: string }
  | { op: "alignImported"; yPositive: "port" | "starboard"; zAboveWaterline: number | null }
  | { op: "connect"; kind: ConnectionKind; from: string | null; to: string; detail?: string | null; replace?: boolean }
  | { op: "review"; id: string; review: "confirmed" | "rejected" | "suggested" }
  | { op: "disconnect"; id: string }
  | { op: "deferQuestion"; id: string; signature: string }
  | { op: "clearDeferred" }
  | { op: "setDiagram"; positions: Record<string, { x: number; y: number }> }
  | { op: "resetDiagram" }
  | { op: "addNote"; text: string }
  | { op: "removeNote"; id: string }
  | { op: "requestModel"; model: string; variant?: string | null }
  | { op: "resolveConflict"; id: string; choice: "mine" | "theirs" };

export class OpError extends Error {}

export interface OpContext {
  now: string;
  newId: () => string;
  template: (id: string, version: number) => BoatTemplate | null;
  /** Who states the facts in these operations. */
  source?: EvidenceSource;
  note?: string | null;
}

const need = (inst: Installation, id: string): Device => {
  const d = inst.devices.find((x) => x.id === id);
  if (!d) throw new OpError("That item is no longer on the map.");
  return d;
};

export function uniqueName(inst: Pick<Installation, "devices">, base: string): string {
  const names = new Set(inst.devices.map((d) => d.name.toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!names.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

export function alignPosition(raw: { x: number | null; y: number | null; z: number | null }, a: Alignment): { x: number | null; y: number | null; z: number | null } {
  return {
    x: raw.x,
    y: raw.y === null ? null : raw.y === 0 ? 0 : a.yPositive === "port" ? raw.y : -raw.y,
    z: raw.z === null || a.zAboveWaterline === null ? null : raw.z + a.zAboveWaterline,
  };
}
export const alignRoute = (raw: RoutePoint[], a: Alignment): RoutePoint[] => raw.map((p) => alignPosition(p, a) as RoutePoint);

/** Zones that the new template lacks and markers that need a second look. Nothing is deleted. */
export function templateImpact(inst: Installation, next: BoatTemplate | null): { keep: number; unresolvedZones: Device[]; markersToReview: Device[] } {
  const zones = new Set(next?.zones.map((z) => z.id) ?? []);
  const unresolvedZones = inst.devices.filter((d) => d.location?.zoneId && d.location.review === "confirmed" && !zones.has(d.location.zoneId));
  const changed = !inst.template || !next || inst.template.id !== next.id || inst.template.version !== next.version;
  return { keep: inst.devices.length, unresolvedZones, markersToReview: changed ? inst.devices.filter((d) => d.position?.frame === "vessel") : [] };
}

function applyOne(inst: Installation, o: Op, ctx: OpContext): Installation {
  const ev = (): Evidence => ({ source: ctx.source ?? "owner", ref: null, note: ctx.note ?? null, at: ctx.now });
  const mapDevice = (id: string, f: (d: Device) => Device): Installation => {
    need(inst, id);
    return { ...inst, devices: inst.devices.map((d) => (d.id === id ? f(d) : d)) };
  };
  const tpl = () => (inst.template ? ctx.template(inst.template.id, inst.template.version) : null);

  switch (o.op) {
    case "setVessel":
      return { ...inst, vessel: { name: o.name ?? inst.vessel.name, modelText: o.modelText !== undefined ? o.modelText : inst.vessel.modelText, year: o.year !== undefined ? o.year : inst.vessel.year } };
    case "chooseTemplate": {
      const next = o.template ? ctx.template(o.template.id, o.template.version) : null;
      if (o.template && !next) throw new OpError("That boat drawing is not in the catalogue.");
      const impact = templateImpact(inst, next);
      const unresolved = new Set(impact.unresolvedZones.map((d) => d.id));
      const review = new Set(inst.template ? impact.markersToReview.map((d) => d.id) : []);
      const zones = new Set(next?.zones.map((z) => z.id) ?? []);
      return {
        ...inst,
        template: next ? { id: next.id, version: next.version, certainty: o.certainty ?? "confirmed" } : null,
        devices: inst.devices.map((d) => {
          let location = d.location;
          if (location?.zoneId) {
            // A tentative place from the old drawing is simply dropped; a confirmed one is kept and flagged.
            if (location.review === "suggested" && !zones.has(location.zoneId)) location = location.text ? { ...location, zoneId: null } : null;
            else location = unresolved.has(d.id) ? { ...location, unresolved: true } : { ...location, unresolved: undefined };
          }
          const position = d.position && review.has(d.id) ? { ...d.position, needsReview: true } : d.position;
          return { ...d, location, position };
        }),
      };
    }
    case "setWizard":
      return {
        ...inst,
        wizard: {
          step: o.step ?? inst.wizard.step,
          startedAt: inst.wizard.startedAt ?? (o.step ? ctx.now : null),
          finishedAt: o.finished === undefined ? inst.wizard.finishedAt : o.finished ? (inst.wizard.finishedAt ?? ctx.now) : null,
          dismissed: o.dismissed ?? inst.wizard.dismissed,
        },
      };
    case "addDevice": {
      const def = EQUIPMENT_BY_KIND[o.kind];
      const id = o.id ?? ctx.newId();
      if (inst.devices.some((d) => d.id === id)) throw new OpError("That item is already on the map.");
      const d: Device = {
        id,
        kind: o.kind,
        name: uniqueName(inst, o.name?.trim() || def.label),
        quantity: o.quantity ?? 1,
        model: o.model ?? null,
        notes: null,
        review: "confirmed",
        evidence: [ev()],
        source: null,
        technical: false,
        location: null,
        position: null,
        diagram: null,
      };
      return { ...inst, devices: [...inst.devices, d] };
    }
    case "updateDevice":
      return mapDevice(o.id, (d) => ({
        ...d,
        name: o.name?.trim() || d.name,
        quantity: o.quantity ?? d.quantity,
        model: o.model !== undefined ? o.model : d.model,
        notes: o.notes !== undefined ? o.notes : d.notes,
        kind: o.kind ?? d.kind,
        technical: o.kind ? false : d.technical,
      }));
    case "confirmDevice":
      return mapDevice(o.id, (d) => ({ ...d, review: "confirmed", evidence: d.review === "confirmed" ? d.evidence : [...d.evidence, ev()] }));
    case "removeDevice": {
      const d = need(inst, o.id);
      return {
        ...inst,
        devices: inst.devices.filter((x) => x.id !== o.id),
        connections: inst.connections.filter((c) => c.from !== o.id && c.to !== o.id),
        cables: inst.cables.filter((c) => c.from !== o.id && c.to !== o.id),
        conflicts: inst.conflicts.filter((c) => c.deviceId !== o.id),
        ignoredSources: d.source ? [...inst.ignoredSources, `${d.source.type}/${d.source.id}`] : inst.ignoredSources,
      };
    }
    case "setLocation": {
      if (o.zoneId && !tpl()?.zones.some((z) => z.id === o.zoneId)) throw new OpError("That place is not on this boat's plan.");
      if (!o.zoneId && !o.text) return mapDevice(o.id, (d) => ({ ...d, location: null }));
      return mapDevice(o.id, (d) => ({ ...d, location: { zoneId: o.zoneId, text: o.text ?? null, review: "confirmed", evidence: [ev()] } }));
    }
    case "setPosition":
      return mapDevice(o.id, (d) => {
        // Only the axes of the view that was edited change; the unseen axis keeps its value (or null).
        const prev = d.position?.frame === "vessel" ? d.position : null;
        const position: Position = {
          x: o.x ?? prev?.x ?? null,
          y: o.y ?? prev?.y ?? null,
          z: o.z ?? prev?.z ?? null,
          frame: "vessel",
          evidence: [ev()],
          ...(d.position?.raw || d.position?.frame === "unknown" ? { raw: d.position.raw ?? { x: d.position.x, y: d.position.y, z: d.position.z } } : {}),
        };
        return { ...d, position };
      });
    case "clearPosition":
      return mapDevice(o.id, (d) => ({ ...d, position: null }));
    case "alignImported": {
      const a: Alignment = { yPositive: o.yPositive, zAboveWaterline: o.zAboveWaterline };
      return {
        ...inst,
        alignment: a,
        devices: inst.devices.map((d) => {
          if (d.position?.frame !== "unknown") return d;
          const raw = d.position.raw ?? { x: d.position.x, y: d.position.y, z: d.position.z };
          return { ...d, position: { ...d.position, ...alignPosition(raw, a), raw, frame: "vessel" } };
        }),
        cables: inst.cables.map((c) => ({ ...c, route: alignRoute(c.rawRoute, a), frame: "vessel" })),
      };
    }
    case "connect": {
      need(inst, o.to);
      if (o.from) need(inst, o.from);
      if (o.from === o.to) throw new OpError("Pick two different items.");
      const key = connectionKey(o);
      let list = inst.connections;
      if (o.replace) {
        // Correcting: other answers to the same question stop being true. Suggested ones are remembered as rejected.
        list = list.flatMap((c): Connection[] => {
          if (c.kind !== o.kind || c.to !== o.to || connectionKey(c) === key || !isActive(c)) return [c];
          return [{ ...c, review: "rejected", evidence: [...c.evidence, ev()] }];
        });
      }
      const existing = list.find((c) => connectionKey(c) === key);
      const next: Connection = existing
        ? { ...existing, review: "confirmed", detail: o.detail !== undefined ? o.detail : existing.detail, evidence: [...existing.evidence, ev()].slice(-6) }
        : { id: ctx.newId(), kind: o.kind, from: o.from, to: o.to, detail: o.detail ?? null, review: "confirmed", evidence: [ev()] };
      return { ...inst, connections: existing ? list.map((c) => (c === existing ? next : c)) : [...list, next] };
    }
    case "review": {
      if (!inst.connections.some((c) => c.id === o.id)) throw new OpError("That connection is no longer on the map.");
      return { ...inst, connections: inst.connections.map((c) => (c.id === o.id ? { ...c, review: o.review, evidence: [...c.evidence, ev()].slice(-6) } : c)) };
    }
    case "disconnect": {
      const c = inst.connections.find((x) => x.id === o.id);
      if (!c) throw new OpError("That connection is no longer on the map.");
      const proposed = c.evidence.some((e) => e.source === "rule" || e.source === "import");
      // A connection James would propose again is remembered as rejected instead of deleted.
      if (proposed) return { ...inst, connections: inst.connections.map((x) => (x === c ? { ...x, review: "rejected", evidence: [...x.evidence, ev()].slice(-6) } : x)) };
      return { ...inst, connections: inst.connections.filter((x) => x !== c) };
    }
    case "deferQuestion":
      return { ...inst, deferred: { ...inst.deferred, [o.id]: o.signature } };
    case "clearDeferred":
      return { ...inst, deferred: {} };
    case "setDiagram":
      return { ...inst, devices: inst.devices.map((d) => (o.positions[d.id] ? { ...d, diagram: o.positions[d.id]! } : d)) };
    case "resetDiagram":
      return { ...inst, devices: inst.devices.map((d) => ({ ...d, diagram: null })) };
    case "addNote":
      return { ...inst, notes: [...inst.notes, { id: ctx.newId(), text: o.text, at: ctx.now }] };
    case "removeNote":
      return { ...inst, notes: inst.notes.filter((n) => n.id !== o.id) };
    case "requestModel": {
      const same = inst.modelRequests.some((r) => r.model.toLowerCase() === o.model.toLowerCase() && (r.variant ?? "") === (o.variant ?? ""));
      return same ? inst : { ...inst, modelRequests: [...inst.modelRequests, { id: ctx.newId(), model: o.model, variant: o.variant ?? null, at: ctx.now }] };
    }
    case "resolveConflict": {
      const c = inst.conflicts.find((x) => x.id === o.id);
      if (!c) throw new OpError("That difference has already been settled.");
      const conflicts = inst.conflicts.filter((x) => x.id !== o.id);
      if (o.choice === "mine") return { ...inst, conflicts };
      return {
        ...inst,
        conflicts,
        devices: inst.devices.map((d) => {
          if (d.id !== c.deviceId) return d;
          if (c.field === "name") return { ...d, name: c.theirs ?? d.name };
          if (c.field === "model") return { ...d, model: c.theirs };
          return { ...d, location: c.theirs ? { zoneId: matchZone(tpl(), c.theirs), text: c.theirs, review: "confirmed", evidence: [ev()] } : null };
        }),
      };
    }
  }
}

/** Zone id for a place name used by an owner or another system; null when it does not clearly match one zone. */
export function matchZone(t: BoatTemplate | null, place: string): string | null {
  if (!t) return null;
  const p = ` ${place.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  let best: { id: string; len: number } | null = null;
  let tie = false;
  for (const z of t.zones) {
    for (const a of [z.label, ...z.aliases]) {
      const n = a.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (!p.includes(` ${n} `)) continue;
      if (!best || n.length > best.len) {
        best = { id: z.id, len: n.length };
        tie = false;
      } else if (n.length === best.len && best.id !== z.id) tie = true;
    }
  }
  return best && !tie ? best.id : null;
}

/** Tentative places for equipment nobody has located yet. */
function suggestPlaces(inst: Installation, t: BoatTemplate | null, now: string): Installation {
  if (!t) return inst;
  return {
    ...inst,
    devices: inst.devices.map((d) => {
      const typical = EQUIPMENT_BY_KIND[d.kind].typicalZone;
      if (d.location || d.position || d.technical || !typical || !t.zones.some((z) => z.id === typical)) return d;
      return { ...d, location: { zoneId: typical, text: null, review: "suggested", evidence: [{ source: "rule", ref: "place.typical", note: "This is where it usually is. James has not been told.", at: now }] } };
    }),
  };
}

export function applyOps(inst: Installation, ops: Op[], ctx: OpContext): Installation {
  let next = inst;
  for (const o of ops) next = applyOne(next, o, ctx);
  return settle(next, ctx);
}

/** Re-run rules and tentative places after any change. */
export function settle(inst: Installation, ctx: Pick<OpContext, "now" | "template">): Installation {
  const t = inst.template ? ctx.template(inst.template.id, inst.template.version) : null;
  return suggestPlaces(reconcile(inst, ctx.now), t, ctx.now);
}

// ---------------------------------------------------------------------------
// Change history
// ---------------------------------------------------------------------------

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  // An absent key and an undefined one are the same after a round trip through JSON.
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  return [...keys].every((k) => deepEqual(x[k], y[k]));
}

const LISTS = ["devices", "connections", "cables", "notes", "conflicts", "modelRequests"] as const;
const FIELDS = ["vessel", "template", "alignment", "ignoredSources", "deferred"] as const;

export function diffInstallation(a: Installation, b: Installation): ChangeEntry["diffs"] {
  const out: ChangeEntry["diffs"] = [];
  for (const l of LISTS) {
    const before = new Map<string, unknown>(a[l].map((x) => [x.id, x]));
    const after = new Map<string, unknown>(b[l].map((x) => [x.id, x]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const p = before.get(id) ?? null;
      const n = after.get(id) ?? null;
      if (!deepEqual(p, n)) out.push({ path: `${l}/${id}`, before: p, after: n });
    }
  }
  for (const f of FIELDS) if (!deepEqual(a[f], b[f])) out.push({ path: f, before: a[f], after: b[f] });
  return out;
}

export class UndoConflict extends Error {}

/** Put back what one change altered. Refuses when the same record has been changed again since. */
export function undoChange(inst: Installation, entry: ChangeEntry, ctx: Pick<OpContext, "now" | "template">): Installation {
  let next: Installation = inst;
  for (const d of entry.diffs) {
    const slash = d.path.indexOf("/");
    if (slash < 0) {
      const f = d.path as (typeof FIELDS)[number];
      if (!deepEqual(inst[f], d.after) && f !== "deferred") throw new UndoConflict("This was changed again later. Undo the later change first.");
      next = { ...next, [f]: d.before };
      continue;
    }
    const list = d.path.slice(0, slash) as (typeof LISTS)[number];
    const id = d.path.slice(slash + 1);
    const current = (inst[list] as { id: string }[]).find((x) => x.id === id) ?? null;
    const ruleOwned = (c: unknown) => !c || (c as Connection).review === "suggested" || (c as Connection).review === "superseded";
    const derived = list === "connections" && ruleOwned(current) && ruleOwned(d.after);
    if (!derived && !deepEqual(current, d.after)) throw new UndoConflict("This was changed again later. Undo the later change first.");
    const rest = (next[list] as { id: string }[]).filter((x) => x.id !== id);
    const index = (next[list] as { id: string }[]).findIndex((x) => x.id === id);
    if (d.before) rest.splice(index < 0 ? rest.length : index, 0, d.before as { id: string });
    next = { ...next, [list]: rest };
  }
  return settle(next, ctx);
}

/** One line per operation, in the owner's words, for previews and the history. */
export function describeOp(inst: Installation, o: Op, t: BoatTemplate | null): string | null {
  const name = (id: string) => inst.devices.find((d) => d.id === id)?.name ?? "item";
  const place = (zoneId: string | null, text?: string | null) => {
    const z = t?.zones.find((x) => x.id === zoneId)?.label;
    return text ? (z ? `${text} (${z})` : text) : (z ?? "unknown");
  };
  switch (o.op) {
    case "addDevice":
      return `Add ${o.quantity && o.quantity > 1 ? `${o.quantity} × ` : ""}${o.name ?? EQUIPMENT_BY_KIND[o.kind].label}`;
    case "removeDevice":
      return `Remove ${name(o.id)}`;
    case "updateDevice":
      return `Change ${name(o.id)}`;
    case "confirmDevice":
      return `Confirm ${name(o.id)} is on board`;
    case "setLocation":
      return o.zoneId || o.text ? `${name(o.id)}: place is ${place(o.zoneId, o.text)}` : `${name(o.id)}: place unknown`;
    case "setPosition":
      return `Move the marker of ${name(o.id)}`;
    case "clearPosition":
      return `Remove the marker of ${name(o.id)}`;
    case "alignImported":
      return "Line up imported positions with the boat";
    case "connect":
      return describeConnection(inst, { ...o, detail: o.detail ?? null });
    case "review": {
      const c = inst.connections.find((x) => x.id === o.id);
      if (!c) return null;
      return `${o.review === "confirmed" ? "Confirmed" : o.review === "rejected" ? "Not true" : "Back to suggested"}: ${describeConnection(inst, c)}`;
    }
    case "disconnect": {
      const c = inst.connections.find((x) => x.id === o.id);
      return c ? `Remove: ${describeConnection(inst, c)}` : null;
    }
    case "chooseTemplate":
      return o.template ? "Choose the boat drawing" : "Continue without a boat drawing";
    case "setVessel":
      return "Change boat details";
    case "addNote":
      return `Save a note: “${o.text}”`;
    case "removeNote":
      return "Remove a note";
    case "deferQuestion":
      return "Skip a question";
    case "requestModel":
      return `Ask for a drawing of ${o.model}`;
    case "resolveConflict":
      return "Settle a difference with Signal K Wiring";
    case "setDiagram":
    case "resetDiagram":
      return "Rearrange the diagram";
    default:
      return null;
  }
}
