/**
 * Reconciles records read from Signal K Wiring with the owner's map. Pure functions:
 * the server fetches and validates, this decides, and nothing is written back.
 */
import { EQUIPMENT, EQUIPMENT_BY_KIND, type EquipmentKind } from "./equipment.js";
import { alignPosition, alignRoute, matchZone, OpError, settle, uniqueName, type OpContext } from "./ops.js";
import type { Device, Evidence, ImportConflict, ImportedFields, Installation, Position, RecordedCable, RoutePoint, SourceRef } from "./model.js";

export interface WiringDevice {
  id: string;
  name: string;
  type: string | null;
  role: string | null;
  zone: string | null;
  makeModel: string | null;
  purpose: string | null;
  posX: number | null;
  posY: number | null;
  posZ: number | null;
  status: string | null;
}
export interface WiringRun {
  id: string;
  fromDeviceId: string;
  toDeviceId: string;
  cableLabel: string | null;
  protocol: string | null;
  route: RoutePoint[] | null;
  conductors: { conductor: string }[];
  status: string | null;
}
export interface WiringBackbone {
  id: string;
  name: string;
  taps: { deviceId: string }[];
  status: string | null;
}
export interface WiringSnapshot {
  fetchedAt: string;
  devices: WiringDevice[];
  /** null: could not be read, so nothing is concluded about cables. */
  runs: WiringRun[] | null;
  backbones: WiringBackbone[] | null;
  /** Records that did not pass validation and were left out. */
  skipped: number;
  warnings: string[];
}

export type ImportDecision = "add" | "skip" | `same:${string}`;
export interface ImportItem {
  sourceId: string;
  type: SourceRef["type"];
  name: string;
  kind: EquipmentKind;
  technical: boolean;
  model: string | null;
  place: string | null;
  status: "new" | "linked" | "duplicate?" | "ignored";
  /** Devices the owner already has that could be the same one. */
  candidates: { id: string; name: string }[];
}
export interface ImportPreview {
  fetchedAt: string;
  items: ImportItem[];
  cables: { total: number; unknownConductors: number; new: number } | null;
  missing: { id: string; name: string }[];
  conflicts: { deviceId: string; name: string; field: keyof ImportedFields; mine: string | null; theirs: string | null }[];
  skipped: number;
  warnings: string[];
}

const TECHNICAL_ROLES = new Set(["distribution", "enclosure", "ground"]);

/** Kind an owner would recognise; "other" when the record is not clear about it. */
export function classify(d: Pick<WiringDevice, "name" | "type" | "role" | "purpose" | "makeModel">): { kind: EquipmentKind; technical: boolean } {
  const norm = (s: string | null) => ` ${(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  if (d.role === "storage" || /batter/.test(norm(d.type))) {
    if (d.role === "storage") {
      if (d.purpose === "starter" || /starter|engine|crank/.test(norm(d.name) + norm(d.type))) return { kind: "starter_battery", technical: false };
      if (d.purpose === "house" || !d.purpose) return { kind: "house_battery", technical: false };
      return { kind: "other", technical: false };
    }
  }
  if (d.role === "distribution" && /panel|board/.test(norm(d.type) + norm(d.name)) && !/solar/.test(norm(d.name))) return { kind: "distribution_panel", technical: false };
  if (d.role && TECHNICAL_ROLES.has(d.role)) return { kind: "other", technical: true };
  // The declared type says more than the name; the longest alias wins ("solar controller" over "solar").
  for (const text of [norm(d.type), norm(d.name), norm(d.makeModel)]) {
    if (/bilge/.test(text)) return { kind: "other", technical: false };
    let best: { kind: EquipmentKind; len: number } | null = null;
    for (const e of EQUIPMENT) for (const a of e.aliases) {
      const n = norm(a);
      if (text.includes(n) && (!best || n.length > best.len)) best = { kind: e.kind, len: n.length };
    }
    if (best) return { kind: best.kind, technical: false };
  }
  return { kind: "other", technical: false };
}

const active = (r: { status: string | null }) => r.status !== "removed";
const fieldsOf = (d: WiringDevice): ImportedFields => ({ name: d.name, model: d.makeModel, place: d.zone });
const sourceKey = (type: SourceRef["type"], id: string) => `${type}/${id}`;

interface Row {
  type: SourceRef["type"];
  id: string;
  fields: ImportedFields;
  kind: EquipmentKind;
  technical: boolean;
  pos: { x: number | null; y: number | null; z: number | null } | null;
}
function rows(s: WiringSnapshot): Row[] {
  return [
    ...s.devices.filter(active).map((d): Row => ({
      type: "device",
      id: d.id,
      fields: fieldsOf(d),
      ...classify(d),
      pos: d.posX === null && d.posY === null && d.posZ === null ? null : { x: d.posX, y: d.posY, z: d.posZ },
    })),
    ...(s.backbones ?? []).filter(active).map((b): Row => ({ type: "backbone", id: b.id, fields: { name: b.name, model: null, place: null }, kind: "nmea_backbone", technical: false, pos: null })),
  ];
}

const linkedTo = (inst: Installation, r: Row) => inst.devices.find((d) => d.source?.type === r.type && d.source.id === r.id);
const valueOf = (d: Device, f: keyof ImportedFields): string | null => (f === "name" ? d.name : f === "model" ? d.model : (d.location?.text ?? null));

/** Did the owner change this field after it was imported? */
function ownerEdited(d: Device, f: keyof ImportedFields): boolean {
  if (f === "place") return d.location?.review === "confirmed";
  // Imported names can carry a number to keep them unique ("Camera 2").
  const base = d.source!.fields[f];
  const v = valueOf(d, f);
  return v !== base && !(f === "name" && base !== null && v !== null && v.startsWith(`${base} `) && /^\d+$/.test(v.slice(base.length + 1)));
}

export function previewImport(inst: Installation, s: WiringSnapshot): ImportPreview {
  const all = rows(s);
  const items = all.map((r): ImportItem => {
    const linked = linkedTo(inst, r);
    const same = linked || r.technical ? [] : inst.devices.filter((d) => !d.source && !d.technical && (d.name.toLowerCase() === r.fields.name.toLowerCase() || (d.kind === r.kind && r.kind !== "other")));
    return {
      sourceId: r.id,
      type: r.type,
      name: r.fields.name,
      kind: r.kind,
      technical: r.technical,
      model: r.fields.model,
      place: r.fields.place,
      status: linked ? "linked" : inst.ignoredSources.includes(sourceKey(r.type, r.id)) ? "ignored" : same.length ? "duplicate?" : "new",
      candidates: same.map((d) => ({ id: d.id, name: d.name })),
    };
  });
  const known = new Set(inst.cables.map((c) => c.sourceId));
  const runs = s.runs?.filter(active) ?? null;
  return {
    fetchedAt: s.fetchedAt,
    items,
    cables: runs && { total: runs.length, unknownConductors: runs.filter((c) => !c.conductors.length).length, new: runs.filter((c) => !known.has(c.id)).length },
    missing: inst.devices.filter((d) => d.source && !(d.source.type === "backbone" && s.backbones === null) && !all.some((r) => r.type === d.source!.type && r.id === d.source!.id)).map((d) => ({ id: d.id, name: d.name })),
    conflicts: all.flatMap((r) => {
      const d = linkedTo(inst, r);
      return d ? conflictFields(d, r).map((f) => ({ deviceId: d.id, name: d.name, field: f, mine: valueOf(d, f), theirs: r.fields[f] })) : [];
    }),
    skipped: s.skipped,
    warnings: s.warnings,
  };
}

const FIELDS: (keyof ImportedFields)[] = ["name", "model", "place"];
const conflictFields = (d: Device, r: Row) => FIELDS.filter((f) => r.fields[f] !== d.source!.fields[f] && ownerEdited(d, f) && valueOf(d, f) !== r.fields[f]);

/**
 * Apply a snapshot. Running it twice changes nothing. Owner corrections are kept; a
 * source change to a field the owner edited is reported as a conflict instead.
 */
export function applyImport(inst: Installation, s: WiringSnapshot, decisions: Record<string, ImportDecision>, ctx: OpContext): Installation {
  const template = inst.template ? ctx.template(inst.template.id, inst.template.version) : null;
  const ev = (type: string, id: string, note: string): Evidence => ({ source: "import", ref: `signalk-wiring:${type}/${id}`, note, at: ctx.now });
  let next: Installation = { ...inst, lastImportAt: ctx.now };
  const conflicts: ImportConflict[] = [...inst.conflicts];

  const placeFact = (r: Row): Device["location"] =>
    r.fields.place ? { zoneId: matchZone(template, r.fields.place), text: r.fields.place, review: "suggested", evidence: [ev(r.type, r.id, "Place recorded in Signal K Wiring.")] } : null;
  const position = (r: Row, prev: Position | null): Position | null => {
    if (!r.pos) return prev;
    // A marker the owner placed stays; the imported numbers are kept beside it.
    if (prev && prev.evidence.some((e) => e.source !== "import")) return { ...prev, raw: r.pos };
    const evidence = prev && sameXyz(prev.raw ?? prev, r.pos) ? prev.evidence : [ev(r.type, r.id, "Position recorded in Signal K Wiring.")];
    return inst.alignment ? { ...alignPosition(r.pos, inst.alignment), frame: "vessel", raw: r.pos, evidence } : { ...r.pos, frame: "unknown", raw: r.pos, evidence };
  };
  const source = (r: Row): SourceRef => ({ system: "signalk-wiring", type: r.type, id: r.id, fields: r.fields, lastSeenAt: s.fetchedAt, missingSince: null });

  const all = rows(s);
  for (const r of all) {
    const linked = linkedTo(next, r);
    if (linked) {
      const clash = conflictFields(linked, r);
      let d: Device = { ...linked, source: source(r), position: position(r, linked.position) };
      for (const f of FIELDS) {
        if (r.fields[f] === linked.source!.fields[f] || ownerEdited(linked, f)) continue;
        if (f === "name") d = { ...d, name: uniqueName({ devices: next.devices.filter((x) => x.id !== d.id) }, r.fields.name) };
        else if (f === "model") d = { ...d, model: r.fields.model };
        else d = { ...d, location: placeFact(r) };
      }
      for (const f of clash) {
        const old = conflicts.findIndex((c) => c.deviceId === d.id && c.field === f);
        const c: ImportConflict = { id: `conflict-${d.id}-${f}`, deviceId: d.id, field: f, mine: valueOf(linked, f), theirs: r.fields[f], at: ctx.now };
        if (old >= 0) conflicts[old] = c;
        else conflicts.push(c);
      }
      next = { ...next, devices: next.devices.map((x) => (x.id === d.id ? d : x)) };
      continue;
    }
    if (next.ignoredSources.includes(sourceKey(r.type, r.id)) && !decisions[sourceKey(r.type, r.id)]) continue;
    const decision = decisions[sourceKey(r.type, r.id)] ?? (previewStatus(inst, r) === "duplicate?" ? "skip" : "add");
    if (decision === "skip") continue;
    if (decision.startsWith("same:")) {
      const id = decision.slice(5);
      const own = next.devices.find((d) => d.id === id);
      if (!own) throw new OpError("That item is no longer on the map.");
      if (own.source) throw new OpError(`${own.name} is already linked to another record.`);
      // Linking keeps the owner's values. What the source calls it is remembered as the baseline.
      const merged: Device = { ...own, source: source(r), model: own.model ?? r.fields.model, location: own.location?.review === "confirmed" ? own.location : (placeFact(r) ?? own.location), position: position(r, own.position), evidence: [...own.evidence, ev(r.type, r.id, "Also recorded in Signal K Wiring.")] };
      next = { ...next, devices: next.devices.map((d) => (d.id === id ? merged : d)) };
      continue;
    }
    const d: Device = {
      id: ctx.newId(),
      kind: r.kind,
      name: uniqueName(next, r.fields.name || EQUIPMENT_BY_KIND[r.kind].label),
      quantity: 1,
      model: r.fields.model,
      notes: null,
      review: "suggested",
      evidence: [ev(r.type, r.id, "Recorded in Signal K Wiring.")],
      source: source(r),
      technical: r.technical,
      location: placeFact(r),
      position: position(r, null),
      diagram: null,
    };
    next = { ...next, devices: [...next.devices, d], ignoredSources: next.ignoredSources.filter((k) => k !== sourceKey(r.type, r.id)) };
  }

  // Gone from the source: remember when, keep the device.
  next = {
    ...next,
    conflicts,
    devices: next.devices.map((d) => {
      if (!d.source || (d.source.type === "backbone" && s.backbones === null)) return d;
      const there = all.some((r) => r.type === d.source!.type && r.id === d.source!.id);
      return there || d.source.missingSince ? d : { ...d, source: { ...d.source, missingSince: s.fetchedAt } };
    }),
  };

  const bySource = new Map(next.devices.filter((d) => d.source).map((d) => [sourceKey(d.source!.type, d.source!.id), d.id]));
  const cables = new Map(next.cables.map((c) => [c.sourceId, c]));
  const put = (sourceId: string, from: string | undefined, to: string | undefined, rest: Pick<RecordedCable, "label" | "protocol" | "conductors">, route: RoutePoint[]) => {
    if (!from || !to || from === to) return;
    cables.set(sourceId, {
      id: cables.get(sourceId)?.id ?? `cable-${ctx.newId()}`,
      sourceId,
      from,
      to,
      ...rest,
      rawRoute: route,
      route: inst.alignment ? alignRoute(route, inst.alignment) : route,
      frame: inst.alignment ? "vessel" : "unknown",
      lastSeenAt: s.fetchedAt,
      missingSince: null,
    });
  };
  const seen = new Set<string>();
  if (s.runs) {
    for (const r of s.runs.filter(active)) {
      seen.add(r.id);
      // The plugin treats a cable without conductors as one positive wire. James does not: it stays unknown.
      put(r.id, bySource.get(sourceKey("device", r.fromDeviceId)), bySource.get(sourceKey("device", r.toDeviceId)), { label: r.cableLabel, protocol: r.protocol, conductors: r.conductors.length ? r.conductors.map((c) => c.conductor) : null }, r.route ?? []);
    }
  }
  if (s.backbones) {
    for (const b of s.backbones.filter(active)) {
      for (const t of b.taps) {
        const id = `${b.id}:${t.deviceId}`;
        seen.add(id);
        put(id, bySource.get(sourceKey("backbone", b.id)), bySource.get(sourceKey("device", t.deviceId)), { label: null, protocol: "nmea2000-tap", conductors: null }, []);
      }
    }
  }
  next = {
    ...next,
    cables: [...cables.values()].map((c) => {
      const readable = c.protocol === "nmea2000-tap" ? s.backbones !== null : s.runs !== null;
      return readable && !seen.has(c.sourceId) && !c.missingSince ? { ...c, missingSince: s.fetchedAt } : c;
    }),
  };
  return settle(next, ctx);
}

const previewStatus = (inst: Installation, r: Row) =>
  !r.technical && inst.devices.some((d) => !d.source && !d.technical && (d.name.toLowerCase() === r.fields.name.toLowerCase() || (d.kind === r.kind && r.kind !== "other"))) ? "duplicate?" : "new";
const sameXyz = (a: { x: number | null; y: number | null; z: number | null }, b: { x: number | null; y: number | null; z: number | null }) => a.x === b.x && a.y === b.y && a.z === b.z;
