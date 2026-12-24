/**
 * Interior symbols and rig, computed from a template's own metres. Views only place
 * the resulting lines; no picture is stored or shipped.
 */
import { stationAt, type BoatTemplate, type Facing, type Fixture, type FixtureKind } from "./template.js";

export type Pt = [number, number];
export interface Stroke {
  pts: Pt[];
  closed: boolean;
  /** What the shape is made of; "none" is a line only. */
  tone: "floor" | "soft" | "furniture" | "wet" | "none";
  weight: "fine" | "normal" | "heavy";
  dashed?: boolean;
}

/** Top of each kind above the cabin floor, metres, for the 3D view. null: not a solid. */
export const FIXTURE_HEIGHT: Record<FixtureKind, number | null> = {
  floor: null, bulkhead: 1.5, door: null, line: null, berth: 0.6, settee: 0.45, seat: 0.45, table: 0.7, desk: 0.75, counter: 0.9, sink: 0.92, hob: 0.92, fridge: 0.92,
  locker: 0.9, hanging: 1.4, toilet: 0.42, basin: 0.85, shower: null, steps: 1.0,
};
export const CABIN_FLOOR = -0.3;

const bounds = (p: Pt[]) => ({ x0: Math.min(...p.map((q) => q[0])), x1: Math.max(...p.map((q) => q[0])), y0: Math.min(...p.map((q) => q[1])), y1: Math.max(...p.map((q) => q[1])) });
const ellipse = (x: number, y: number, rx: number, ry: number, n = 28): Pt[] => Array.from({ length: n }, (_, i) => [x + rx * Math.cos((2 * Math.PI * i) / n), y + ry * Math.sin((2 * Math.PI * i) / n)]);

/** Keep a shape inside the hull side, following its curve. */
export function insideHull(t: Pick<BoatTemplate, "hull">, pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    const n = Math.max(1, Math.ceil(Math.abs(b[0] - a[0]) / 0.25));
    for (let k = 0; k < n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n;
      const y = a[1] + ((b[1] - a[1]) * k) / n;
      const w = Math.max(0, stationAt(t, x).halfBeam - 0.05);
      out.push([x, Math.max(-w, Math.min(w, y))]);
    }
  });
  return out;
}

/** Planks: lines along the boat, cut to the outline of the floor. */
function planks(shape: Pt[], pitch = 0.09): Stroke[] {
  const b = bounds(shape);
  const out: Stroke[] = [];
  for (let y = Math.ceil(b.y0 / pitch) * pitch + 0.001; y < b.y1; y += pitch) {
    const cuts: number[] = [];
    shape.forEach((p, i) => {
      const q = shape[(i + 1) % shape.length]!;
      if (p[1] > y !== q[1] > y) cuts.push(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
    });
    cuts.sort((m, n) => m - n);
    for (let i = 0; i + 1 < cuts.length; i += 2) out.push({ pts: [[cuts[i]!, y], [cuts[i + 1]!, y]], closed: false, tone: "none", weight: "fine" });
  }
  return out;
}

/** Local frame of a box: a runs across the front, b from the back (0) to the front (1). */
function frame(shape: Pt[], facing: Facing) {
  const b = bounds(shape);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const alongX = facing === "fore" || facing === "aft";
  const at = (a: number, d: number): Pt => {
    if (facing === "fore") return [b.x0 + d * w, b.y0 + a * h];
    if (facing === "aft") return [b.x1 - d * w, b.y0 + a * h];
    if (facing === "port") return [b.x0 + a * w, b.y0 + d * h];
    return [b.x0 + a * w, b.y1 - d * h];
  };
  return { at, across: alongX ? h : w, deep: alongX ? w : h };
}

export function fixtureStrokes(t: Pick<BoatTemplate, "hull">, f: Fixture): Stroke[] {
  const line = (pts: Pt[], o: Partial<Stroke> = {}): Stroke => ({ pts, closed: false, tone: "none", weight: "fine", ...o });
  if (f.kind === "bulkhead") return [line(f.shape, { weight: "heavy" })];
  if (f.kind === "line") return [line(f.shape)];
  if (f.kind === "door") {
    const [hinge, shut, open] = f.shape as [Pt, Pt, Pt];
    const r = Math.hypot(shut[0] - hinge[0], shut[1] - hinge[1]);
    const from = Math.atan2(shut[1] - hinge[1], shut[0] - hinge[0]);
    let turn = Math.atan2(open[1] - hinge[1], open[0] - hinge[0]) - from;
    if (turn > Math.PI) turn -= 2 * Math.PI;
    if (turn < -Math.PI) turn += 2 * Math.PI;
    const arc = Array.from({ length: 13 }, (_, i): Pt => [hinge[0] + r * Math.cos(from + (turn * i) / 12), hinge[1] + r * Math.sin(from + (turn * i) / 12)]);
    return [line(arc, { dashed: true }), line([hinge, arc[12]!], { weight: "normal" })];
  }
  const shape = insideHull(t, f.shape);
  const body = (tone: Stroke["tone"]): Stroke => ({ pts: shape, closed: true, tone, weight: "normal" });
  if (f.kind === "floor") return [{ ...body("floor"), weight: "fine" }, ...planks(shape)];
  const { at, across, deep } = frame(shape, f.facing ?? "aft");
  const box = (a0: number, b0: number, a1: number, b1: number, o: Partial<Stroke> = {}) => line([at(a0, b0), at(a1, b0), at(a1, b1), at(a0, b1)], { closed: true, ...o });
  const round = (a: number, b: number, r: number, o: Partial<Stroke> = {}, r2 = r) => {
    const p = at(a, b);
    return line(ellipse(p[0], p[1], f.facing === "fore" || f.facing === "aft" ? r : r2, f.facing === "fore" || f.facing === "aft" ? r2 : r), { closed: true, ...o });
  };
  switch (f.kind) {
    case "berth": {
      const n = Math.max(1, Math.round(across / 0.75));
      const out = [body("soft")];
      for (let i = 0; i < n; i++) {
        const c = (i + 0.5) / n;
        const pw = 0.22 / across;
        out.push(box(c - pw, 0.1 / deep, c + pw, 0.42 / deep, { tone: "furniture" }));
        out.push(line([at(i / n, 0.55 / deep), at(c, 0.95 / deep), at((i + 1) / n, 0.55 / deep)]));
      }
      return out;
    }
    case "seat":
      return [body("soft"), line([at(0.12, 0.92), at(0.12, 0.25), at(0.88, 0.25), at(0.88, 0.92)])];
    case "settee":
      return [body("soft")];
    case "table":
      return [body("furniture"), box(0.06, 0.09, 0.94, 0.91), line([at(0.3, 0.5), at(0.5, 0.42), at(0.7, 0.5), at(0.5, 0.58)], { closed: true })];
    case "sink":
      return [body("furniture"), box(0.08, 0.15, 0.47, 0.88, { tone: "wet" }), box(0.53, 0.15, 0.92, 0.88, { tone: "wet" }), round(0.28, 0.35, 0.025), round(0.72, 0.35, 0.025)];
    case "hob":
      return [body("furniture"), box(0.1, 0.2, 0.9, 0.92), round(0.3, 0.55, 0.075), round(0.7, 0.55, 0.075)];
    case "fridge":
      return [body("furniture"), box(0.15, 0.4, 0.85, 0.9), round(0.5, 0.62, 0.03)];
    case "hanging":
      return [body("furniture"), line([at(0.5, 0.08), at(0.5, 0.92)]), ...[0.25, 0.5, 0.75].map((b) => line([at(0.15, b - 0.05), at(0.5, b + 0.05), at(0.85, b - 0.05)]))];
    case "toilet":
      return [box(0.12, 0, 0.88, 0.28, { tone: "furniture", weight: "normal" }), round(0.5, 0.62, deep * 0.38, { tone: "wet", weight: "normal" }, across * 0.42)];
    case "basin":
      return [round(0.5, 0.5, deep * 0.5, { tone: "wet", weight: "normal" }, across * 0.5), round(0.5, 0.35, 0.025)];
    case "shower": {
      const p = at(0.5, 0.5);
      const r = Math.min(across, deep) / 2;
      return [round(0.5, 0.5, r, { tone: "wet", weight: "normal" }), ...Array.from({ length: 8 }, (_, i) => line([0.35, 0.75].map((k): Pt => [p[0] + r * k * Math.cos((i * Math.PI) / 4), p[1] + r * k * Math.sin((i * Math.PI) / 4)])))];
    }
    case "steps":
      return [body("furniture"), ...[0.62, 0.75, 0.88].map((b) => line([at(0, b), at(1, b)]))];
    default:
      return [body("furniture")];
  }
}

/** Mast, boom and stays as [x, z] lines, and the outline of the sails. */
export function rigLines(t: BoatTemplate): { spars: Pt[][]; stays: Pt[][]; sails: Pt[][] } | null {
  const r = t.rig;
  const x = t.hull.mastX;
  if (!r || x === null) return null;
  const deck = stationAt(t, x).sheer + (t.hull.coachroof?.height ?? 0);
  const headZ = r.mastTop - 0.4;
  const tack: Pt = [x - 0.15, r.boom.z + 0.15];
  const clew: Pt = [r.boom.endX + 0.2, r.boom.z + 0.15];
  // A little roach, so that the mainsail does not look like a flat triangle.
  const leech = [0.25, 0.5, 0.75].map((k): Pt => [clew[0] + (x - 0.4 - clew[0]) * k - 0.3 * Math.sin(Math.PI * k), clew[1] + (headZ - clew[1]) * k]);
  const [fx, fz] = r.forestay.foot;
  const [tx, tz] = r.forestay.top;
  return {
    spars: [[[x, deck], [x, r.mastTop]], [[x, r.boom.z], [r.boom.endX, r.boom.z]]],
    stays: [[[fx, fz], [tx, tz]], ...(r.backstay ? [[r.backstay, [x, r.mastTop - 0.1]] as Pt[]] : [])],
    sails: [[tack, clew, ...leech, [x - 0.4, headZ], [x - 0.15, headZ]], [[fx - 0.15, fz + 0.4], [tx + 0.05, tz - 0.4], [r.genoaClewX, fz + 0.6]]],
  };
}
