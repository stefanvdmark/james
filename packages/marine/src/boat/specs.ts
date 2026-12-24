/**
 * Main dimensions of a model, whatever the source, and a first drawing made from them.
 * A specification says nothing about the layout, so the draft has general zones, no
 * furniture, and always needs a person's review before it can ship.
 */
import { normaliseModel, type BoatTemplate, type Rig } from "./template.js";

export const SPECS_SCHEMA = "james.boat-specs" as const;
export interface BoatSpecs {
  schema: typeof SPECS_SCHEMA;
  make: string | null;
  model: string;
  variant: string | null;
  years: { from: number; to: number | null } | null;
  units: "m" | "ft";
  loa: number;
  lwl: number | null;
  beam: number;
  draft: number | null;
  /** Usual rig measures: I and J of the fore triangle, P and E of the mainsail. */
  rig: { i: number; j: number; p: number; e: number } | null;
  source: { name: string; url: string; obtained: "typed-by-hand" | "licensed"; at: string };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Scale the general outline to the published dimensions. */
export function draftTemplate(s: BoatSpecs, base: BoatTemplate): BoatTemplate {
  const unit = s.units === "ft" ? 0.3048 : 1;
  const length = s.loa * unit;
  const beam = s.beam * unit;
  const draft = s.draft === null ? null : s.draft * unit;
  if (beam >= length || (s.lwl !== null && s.lwl > s.loa)) throw new Error("These dimensions do not fit together. Check length, waterline and beam.");
  const kx = length / base.dimensions.length;
  const ky = beam / base.dimensions.beam;
  const kz = Math.sqrt(kx);
  const stations = base.hull.stations.map((q) => ({ x: r2(q.x * kx), halfBeam: r2(q.halfBeam * ky), bottom: r2(q.bottom * kz), sheer: r2(q.sheer * kz) }));
  const mastX = s.rig ? r2(length * 0.98 - s.rig.j * unit) : base.hull.mastX === null ? null : r2(base.hull.mastX * kx);
  const roof = base.hull.coachroof;
  let rig: Rig | null = null;
  if (s.rig && mastX !== null) {
    const deck = r2(stations.reduce((a, q) => (q.x <= mastX ? q.sheer : a), stations[0]!.sheer) + (roof ? roof.height * kz : 0));
    const boom = r2(deck + 0.9);
    rig = {
      mastTop: r2(Math.max(boom + s.rig.p * unit, deck + s.rig.i * unit) + 0.4),
      boom: { z: boom, endX: r2(mastX - s.rig.e * unit) },
      forestay: { top: [mastX, r2(deck + s.rig.i * unit)], foot: [r2(length * 0.98), r2(stations[stations.length - 1]!.sheer + 0.1)] },
      backstay: [0.2, r2(stations[0]!.sheer + 0.1)],
      genoaClewX: r2(mastX - s.rig.j * unit * 0.25),
    };
  }
  const view = (v: BoatTemplate["views"]["top"], width: number, height: number, originV: number) => ({ ...v, width: Math.round(width), height: Math.round(height), originV: Math.round(originV) });
  const { top, side } = base.views;
  const depth = draft ?? (base.dimensions.draft ?? 1.8) * kz;
  const topHeight = beam * top.unitsPerMetre + (base.views.top.height - base.dimensions.beam * top.unitsPerMetre);
  return {
    ...base,
    id: normaliseModel([s.model, s.variant].filter(Boolean).join(" ")).replace(/ /g, "-").slice(0, 80),
    version: 1,
    make: s.make,
    family: null,
    model: s.model,
    generation: null,
    variant: s.variant,
    aliases: [],
    years: s.years,
    generic: false,
    accuracy: "approximate",
    accuracyNote: "Drawn by James from the main dimensions. The hull shape is general and the rooms are not those of this model.",
    dimensions: { length: r2(length), beam: r2(beam), draft: draft === null ? null : r2(draft) },
    hull: {
      stations,
      keel: base.hull.keel ? { x0: r2(base.hull.keel.x0 * kx), x1: r2(base.hull.keel.x1 * kx), depth: r2(-depth) } : null,
      mastX,
      coachroof: roof ? { x0: r2(roof.x0 * kx), x1: r2(roof.x1 * kx), halfWidth: r2(roof.halfWidth * ky), height: r2(roof.height * kz) } : null,
    },
    zones: base.zones.map((z) => {
      // The mast zone goes where the rig says the mast is.
      const dx = z.id === "mast" && mastX !== null && base.hull.mastX !== null ? mastX - base.hull.mastX * kx : 0;
      return { ...z, box: { x0: r2(z.box.x0 * kx + dx), x1: r2(z.box.x1 * kx + dx), y0: r2(z.box.y0 * ky), y1: r2(z.box.y1 * ky), z0: r2(z.box.z0 * kz), z1: r2(z.box.z1 * kz) } };
    }),
    fixtures: [],
    rig,
    profile: null,
    views: {
      top: view(top, length * top.unitsPerMetre + top.originU * 2, topHeight, topHeight / 2),
      side: view(side, length * side.unitsPerMetre + side.originU * 2, side.originV + (depth + 0.3) * side.unitsPerMetre, side.originV),
    },
    assets: [],
    provenance: { author: "James (Rumbline)", method: "Generated from main dimensions by scaling the general outline.", sources: [{ url: s.source.url, used: `main dimensions, ${s.source.obtained === "licensed" ? "used under a licence" : "typed over by a person"} (${s.source.name}, ${s.source.at})` }] },
    review: { status: "needs-review", by: null, at: null, note: "Generated draft. Check the dimensions, and add the real rooms and furniture before approving." },
  };
}
