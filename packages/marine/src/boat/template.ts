/**
 * Shared model templates: geometry and names only, never anything about a
 * customer's boat. The top view, side view and 3D cutaway all come from the same
 * hull stations and zone boxes, so they cannot disagree.
 */
export const TEMPLATE_SCHEMA = "james.boat-template" as const;

/** One cross-section, x metres forward of the transom. */
export interface HullStation {
  x: number;
  halfBeam: number;
  /** Bottom of the canoe body (without keel) and top of the hull side, metres from the waterline. */
  bottom: number;
  sheer: number;
}
export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}
export interface TemplateZone {
  /** Stable across versions and models ("galley" is always "galley"). */
  id: string;
  label: string;
  box: Box;
  aliases: string[];
  landmark?: string;
}
/** Maps drawing units of one view to metres: metres = (unit - origin) / unitsPerMetre * direction. */
export interface ViewCalibration {
  originU: number;
  originV: number;
  unitsPerMetre: number;
  /** +1 or -1: which way the metre axis runs along the drawing axis. */
  directionU: 1 | -1;
  directionV: 1 | -1;
}
export const FIXTURE_KINDS = ["floor", "bulkhead", "door", "line", "berth", "settee", "seat", "table", "desk", "counter", "sink", "hob", "fridge", "locker", "hanging", "toilet", "basin", "shower", "steps"] as const;
export type FixtureKind = (typeof FIXTURE_KINDS)[number];
export type Facing = "fore" | "aft" | "port" | "starboard";
/**
 * One piece of the interior, seen from above in vessel metres [x, y]. A bulkhead or line
 * is an open line; a door is [hinge, closed end, open end]; everything else is a closed shape.
 */
export interface Fixture {
  kind: FixtureKind;
  shape: [number, number][];
  /** The side you stand at, or the foot end of a berth. */
  facing?: Facing;
}
/** Sloop rig, [x, z] in vessel metres. */
export interface Rig {
  mastTop: number;
  boom: { z: number; endX: number };
  forestay: { top: [number, number]; foot: [number, number] };
  backstay: [number, number] | null;
  genoaClewX: number;
}
/** Extra lines of the side view: deck house outline and windows, [x, z] metres. */
export interface Profile {
  deckhouse: [number, number][];
  windows: { x: number; z: number; width: number; height: number }[];
}
export interface BoatTemplate {
  schema: typeof TEMPLATE_SCHEMA;
  id: string;
  version: number;
  make: string | null;
  family: string | null;
  model: string;
  generation: string | null;
  variant: string | null;
  aliases: string[];
  years: { from: number; to: number | null } | null;
  generic: boolean;
  /** Always shown with the drawing. */
  accuracy: "approximate" | "verified";
  accuracyNote: string;
  dimensions: { length: number; beam: number; draft: number | null };
  hull: { stations: HullStation[]; keel: { x0: number; x1: number; depth: number } | null; mastX: number | null; coachroof: { x0: number; x1: number; halfWidth: number; height: number } | null };
  zones: TemplateZone[];
  /** Interior, rig and profile are optional: without them the outline and the zones are shown. */
  fixtures?: Fixture[];
  rig?: Rig | null;
  profile?: Profile | null;
  views: { top: ViewCalibration & { width: number; height: number }; side: ViewCalibration & { width: number; height: number } };
  assets: { kind: string; ref: string; bundled: false; rights: string }[];
  provenance: { author: string; method: string; sources: { url: string; used: string }[] };
  review: { status: "approved" | "needs-review" | "rejected"; by: string | null; at: string | null; note: string | null };
}

export interface TemplateSummary {
  id: string;
  version: number;
  model: string;
  variant: string | null;
  generation: string | null;
  years: BoatTemplate["years"];
  generic: boolean;
}

export interface CatalogueMatch {
  template: TemplateSummary;
  /** exact: name matches one model. ambiguous: the owner has to look at the preview and decide. */
  certainty: "exact" | "ambiguous";
  reason: string | null;
}

export const normaliseModel = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
const tokenKey = (s: string): string => normaliseModel(s).split(" ").sort().join(" ");

/** Replaceable lookup; the shipped provider reads the local, versioned catalogue. */
export interface CatalogueProvider {
  search(query: string, year?: number | null): CatalogueMatch[];
  get(id: string, version?: number): BoatTemplate | null;
  generic(): BoatTemplate | null;
}

const summary = (t: BoatTemplate): TemplateSummary => ({ id: t.id, version: t.version, model: t.model, variant: t.variant, generation: t.generation, years: t.years, generic: t.generic });

/** Indexed in-memory catalogue. Only approved templates are accepted. */
export function createLocalCatalogue(all: BoatTemplate[]): CatalogueProvider {
  const byId = new Map<string, BoatTemplate[]>();
  for (const t of all) {
    if (t.review.status !== "approved") continue;
    byId.set(t.id, [...(byId.get(t.id) ?? []), t].sort((a, b) => b.version - a.version));
  }
  const latest = [...byId.values()].map((v) => v[0]!);
  const exact = new Map<string, BoatTemplate[]>();
  const reordered = new Map<string, BoatTemplate[]>();
  const put = (m: Map<string, BoatTemplate[]>, k: string, t: BoatTemplate) => {
    const list = m.get(k) ?? [];
    if (!list.includes(t)) m.set(k, [...list, t]);
  };
  for (const t of latest) {
    if (t.generic) continue;
    put(exact, normaliseModel(t.model), t);
    for (const n of [t.model, ...t.aliases]) put(reordered, tokenKey(n), t);
  }
  return {
    search(query, year) {
      const q = normaliseModel(query);
      if (q.length < 2) return [];
      const yearNote = (t: BoatTemplate) =>
        year && t.years && (year < t.years.from || (t.years.to !== null && year > t.years.to)) ? `This drawing is for boats from ${t.years.from}${t.years.to ? ` to ${t.years.to}` : ""}.` : null;
      const out: CatalogueMatch[] = [];
      const seen = new Set<string>();
      const add = (t: BoatTemplate, certainty: "exact" | "ambiguous", reason: string | null) => {
        if (seen.has(t.id)) return;
        seen.add(t.id);
        const y = yearNote(t);
        out.push({ template: summary(t), certainty: y ? "ambiguous" : certainty, reason: y ?? reason });
      };
      const ex = exact.get(q) ?? [];
      for (const t of ex) add(t, ex.length === 1 ? "exact" : "ambiguous", ex.length === 1 ? null : "There is more than one layout of this model.");
      // Same words in another order can be another generation ("Bavaria Cruiser 39").
      for (const t of reordered.get(tokenKey(query)) ?? []) add(t, "ambiguous", "The name is slightly different. It can be another generation, so please check the drawing.");
      const words = q.split(" ");
      for (const t of latest) {
        if (t.generic) continue;
        const hay = [t.model, ...t.aliases].map(normaliseModel);
        if (hay.some((h) => words.every((w) => h.split(" ").some((x) => x.startsWith(w))))) add(t, "ambiguous", "Is this the one?");
      }
      return out;
    },
    get: (id, version) => (byId.get(id) ?? []).find((t) => version === undefined || t.version === version) ?? null,
    generic: () => latest.find((t) => t.generic) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Interpolated cross-section at x. */
export function stationAt(t: Pick<BoatTemplate, "hull">, x: number): HullStation {
  const s = t.hull.stations;
  if (x <= s[0]!.x) return s[0]!;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1]!;
    const b = s[i]!;
    if (x <= b.x) {
      const f = (x - a.x) / (b.x - a.x);
      const mix = (p: number, q: number) => p + (q - p) * f;
      return { x, halfBeam: mix(a.halfBeam, b.halfBeam), bottom: mix(a.bottom, b.bottom), sheer: mix(a.sheer, b.sheer) };
    }
  }
  return s[s.length - 1]!;
}

export const toView = (c: ViewCalibration, metresU: number, metresV: number): { u: number; v: number } => ({
  u: c.originU + metresU * c.directionU * c.unitsPerMetre,
  v: c.originV + metresV * c.directionV * c.unitsPerMetre,
});
export const fromView = (c: ViewCalibration, u: number, v: number): { u: number; v: number } => ({
  u: ((u - c.originU) / c.unitsPerMetre) * c.directionU,
  v: ((v - c.originV) / c.unitsPerMetre) * c.directionV,
});

/** Vessel metres → three.js scene (y up). A proper rotation, so port stays port. */
export const toScene = (p: { x: number; y: number; z: number }): [number, number, number] => [p.x, p.z, p.y === 0 ? 0 : -p.y];
export const fromScene = ([X, Y, Z]: [number, number, number]): { x: number; y: number; z: number } => ({ x: X, y: Z === 0 ? 0 : -Z, z: Y });

export const zoneCentre = (z: TemplateZone): { x: number; y: number; z: number } => ({ x: (z.box.x0 + z.box.x1) / 2, y: (z.box.y0 + z.box.y1) / 2, z: (z.box.z0 + z.box.z1) / 2 });

const inside = (v: number, a: number, b: number) => v >= Math.min(a, b) && v <= Math.max(a, b);
const area = (b: Box) => Math.abs((b.x1 - b.x0) * (b.y1 - b.y0));

/** Smallest zone under a tap in the top view; null outside every zone. */
export function zoneAtTop(t: Pick<BoatTemplate, "zones">, x: number, y: number): TemplateZone | null {
  return t.zones.filter((z) => inside(x, z.box.x0, z.box.x1) && inside(y, z.box.y0, z.box.y1)).sort((a, b) => area(a.box) - area(b.box))[0] ?? null;
}

/** Where to draw a device. `tentative` parts come from the zone centre and are never stored. */
export function markerFor(
  t: BoatTemplate,
  d: { position: { x: number | null; y: number | null; z: number | null; frame: string } | null; location: { zoneId: string | null } | null },
): { x: number; y: number; z: number; tentative: { x: boolean; y: boolean; z: boolean } } | null {
  const p = d.position && d.position.frame === "vessel" ? d.position : null;
  const zone = d.location?.zoneId ? t.zones.find((z) => z.id === d.location!.zoneId) : undefined;
  const c = zone ? zoneCentre(zone) : null;
  if (!c && (!p || p.x === null)) return null;
  const x = p?.x ?? c!.x;
  const st = stationAt(t, x);
  return {
    x,
    y: p?.y ?? c?.y ?? 0,
    z: p?.z ?? c?.z ?? (st.bottom + st.sheer) / 2,
    tentative: { x: p?.x == null, y: p?.y == null, z: p?.z == null },
  };
}

/** Outline of the hull seen from above, as [x, y] metres, starting at the port quarter. */
export function topOutline(t: BoatTemplate): [number, number][] {
  const s = t.hull.stations;
  return [...s.map((q): [number, number] => [q.x, q.halfBeam]), ...[...s].reverse().map((q): [number, number] => [q.x, -q.halfBeam])];
}
export function sideOutline(t: BoatTemplate): [number, number][] {
  const s = t.hull.stations;
  return [...s.map((q): [number, number] => [q.x, q.sheer]), ...[...s].reverse().map((q): [number, number] => [q.x, q.bottom])];
}
