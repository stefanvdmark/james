import { describe, expect, it } from "vitest";
import { applyOps, fixtureStrokes, fromScene, fromView, markerFor, rigLines, sideOutline, stationAt, templateImpact, topOutline, toScene, toView, zoneAtTop, zoneCentre, type Op } from "../src/boat/index.js";
import { TemplateSchema } from "../src/boat/schema.js";
import { bavaria, build, catalogue, ctx, templates, useBavaria } from "./boat-helpers.js";

const withDevice = (...ops: Op[]) => build(useBavaria, { op: "addDevice", id: "d", kind: "starlink" }, ...ops);
const pos = (i: ReturnType<typeof build>) => i.devices[0]!.position;

describe("vessel coordinates", () => {
  it("round-trips drawing units and metres in both views", () => {
    for (const t of templates) for (const v of [t.views.top, t.views.side]) for (const [a, b] of [[0, 0], [3.21, -1.4], [11, 1.7]] as const) {
      const p = toView(v, a, b);
      const m = fromView(v, p.u, p.v);
      expect(m.u).toBeCloseTo(a, 9);
      expect(m.v).toBeCloseTo(b, 9);
    }
  });
  it("draws the bow on the right, port up in the top view and up as up in the side view", () => {
    const { top, side } = bavaria.views;
    expect(toView(top, 11, 0).u).toBeGreaterThan(toView(top, 1, 0).u);
    expect(toView(top, 5, 1).v).toBeLessThan(toView(top, 5, -1).v);
    expect(toView(side, 5, 1).v).toBeLessThan(toView(side, 5, -1).v);
    // Same x, same horizontal place in both views.
    expect(toView(top, 6, 0).u).toBe(toView(side, 6, 0).u);
  });
  it("turns into the 3D scene without mirroring the boat", () => {
    const f = toScene({ x: 1, y: 0, z: 0 });
    const p = toScene({ x: 0, y: 1, z: 0 });
    const u = toScene({ x: 0, y: 0, z: 1 });
    const det = f[0] * (p[1] * u[2] - p[2] * u[1]) - f[1] * (p[0] * u[2] - p[2] * u[0]) + f[2] * (p[0] * u[1] - p[1] * u[0]);
    expect(det).toBe(1);
    expect(u).toEqual([0, 1, 0]);
    expect(fromScene(toScene({ x: 2, y: -1.2, z: 0.4 }))).toEqual({ x: 2, y: -1.2, z: 0.4 });
  });
  it("preserves the unseen axis and keeps missing values null", () => {
    let i = withDevice({ op: "setPosition", id: "d", x: 4, y: 1 });
    expect(pos(i)).toMatchObject({ x: 4, y: 1, z: null });
    i = applyOps(i, [{ op: "setPosition", id: "d", x: 5, z: 0.7 }], ctx());
    expect(pos(i)).toMatchObject({ x: 5, y: 1, z: 0.7 });
    i = applyOps(i, [{ op: "setPosition", id: "d", x: 6, y: -1 }], ctx());
    expect(pos(i)).toMatchObject({ x: 6, y: -1, z: 0.7 });
    const side = withDevice({ op: "setPosition", id: "d", x: 5, z: 0.2 });
    expect(pos(side)!.y).toBeNull();
  });
  it("never stores the zone centre as a measurement", () => {
    const i = withDevice({ op: "setLocation", id: "d", zoneId: "galley" });
    expect(pos(i)).toBeNull();
    const m = markerFor(bavaria, i.devices[0]!)!;
    expect(m).toMatchObject({ ...zoneCentre(bavaria.zones.find((z) => z.id === "galley")!), tentative: { x: true, y: true, z: true } });
    const placed = applyOps(i, [{ op: "setPosition", id: "d", x: 6, y: 1.2 }], ctx());
    expect(markerFor(bavaria, placed.devices[0]!)!.tentative).toEqual({ x: false, y: false, z: true });
    expect(pos(placed)!.z).toBeNull();
  });
  it("moving a diagram box does not move the device", () => {
    const i = withDevice({ op: "setPosition", id: "d", x: 4, y: 1 }, { op: "setDiagram", positions: { d: { x: 500, y: 20 } } });
    expect(pos(i)).toMatchObject({ x: 4, y: 1, z: null });
  });
});

describe("templates", () => {
  it("are valid, approved, approximate and closed at both ends", () => {
    for (const t of templates) {
      expect(TemplateSchema.safeParse(t).error).toBeUndefined();
      expect(t.accuracy).toBe("approximate");
      expect(t.assets.every((a) => a.bundled === false)).toBe(true);
      expect(topOutline(t)).toHaveLength(t.hull.stations.length * 2);
      expect(sideOutline(t)).toHaveLength(t.hull.stations.length * 2);
      for (const z of t.zones) expect(z.box.x1 > z.box.x0 && z.box.y1 > z.box.y0 && z.box.z1 > z.box.z0).toBe(true);
    }
    expect(bavaria.zones.map((z) => z.id)).toEqual(expect.arrayContaining(["forward-cabin", "saloon", "nav-table", "galley", "engine", "aft-cabin-port", "aft-cabin-starboard", "head-aft", "head-forward", "cockpit"]));
  });
  it("finds the zone under a tap, every zone being reachable", () => {
    for (const t of templates) for (const z of t.zones) {
      const pts = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((a) => [0.1, 0.3, 0.5, 0.7, 0.9].map((b) => zoneAtTop(t, z.box.x0 + a * (z.box.x1 - z.box.x0), z.box.y0 + b * (z.box.y1 - z.box.y0))?.id));
      expect(pts, `${t.id} ${z.id}`).toContain(z.id);
    }
    expect(zoneAtTop(bavaria, 20, 0)).toBeNull();
  });
  it("matches names cautiously", () => {
    expect(catalogue.search("bavaria 39 cruiser")[0]).toMatchObject({ certainty: "exact" });
    expect(catalogue.search("Bavaria Cruiser 39")[0]).toMatchObject({ certainty: "ambiguous", template: { id: bavaria.id } });
    expect(catalogue.search("Bavaria 39 Cruiser", 1999)[0]!.certainty).toBe("ambiguous");
    expect(catalogue.search("bav")[0]!.certainty).toBe("ambiguous");
    expect(catalogue.search("Contest 32")).toEqual([]);
    expect(catalogue.search("yacht")).toEqual([]);
  });
  it("switching keeps the installation and flags what needs a look", () => {
    const i = withDevice({ op: "addDevice", id: "e", kind: "router" }, { op: "setLocation", id: "d", zoneId: "head-aft" }, { op: "setPosition", id: "d", x: 4.5, y: 1 }, { op: "setLocation", id: "e", zoneId: "galley" });
    const generic = catalogue.generic()!;
    const impact = templateImpact(i, generic);
    expect(impact.unresolvedZones.map((d) => d.id)).toEqual(["d"]);
    const next = applyOps(i, [{ op: "chooseTemplate", template: { id: generic.id, version: generic.version } }], ctx());
    expect(next.devices).toHaveLength(2);
    expect(next.devices[0]).toMatchObject({ location: { zoneId: "head-aft", unresolved: true }, position: { x: 4.5, y: 1, needsReview: true } });
    expect(next.devices[1]!.location!.unresolved).toBeUndefined();
    const back = applyOps(next, [useBavaria], ctx());
    expect(back.devices[0]!.location!.unresolved).toBeUndefined();
  });
});

describe("interior and rig", () => {
  const centre = (k: string, near: "fore" | "aft" = "aft") => {
    const all = bavaria.fixtures!.filter((f) => f.kind === k).map((f) => [0, 1].map((i) => f.shape.reduce((n, p) => n + p[i]!, 0) / f.shape.length) as [number, number]).sort((a, b) => a[0] - b[0]);
    return near === "aft" ? all[0]! : all[all.length - 1]!;
  };
  it("puts the Bavaria's rooms on the sides the owner's drawings show", () => {
    expect(centre("hob")[1]).toBeGreaterThan(0);
    expect(centre("sink")[1]).toBeGreaterThan(0);
    expect(centre("toilet", "aft")[1]).toBeGreaterThan(0);
    expect(centre("toilet", "fore")[1]).toBeLessThan(0);
    expect(centre("desk")[1]).toBeLessThan(0);
    expect(centre("table")[1]).toBeLessThan(0);
  });
  it("keeps furniture inside the room it belongs to and inside the hull", () => {
    const zone = { hob: "galley", sink: "galley", fridge: "galley", desk: "nav-table", table: "saloon", settee: "saloon", steps: "engine" } as const;
    for (const [k, id] of Object.entries(zone)) expect(zoneAtTop(bavaria, ...centre(k))?.id, k).toBe(id);
    for (const f of bavaria.fixtures!) for (const s of fixtureStrokes(bavaria, f)) for (const [x, y] of s.pts) expect(Math.abs(y), `${f.kind} at ${x}`).toBeLessThanOrEqual(stationAt(bavaria, x).halfBeam + 0.02);
  });
  it("draws a rig only when the template has one", () => {
    const top = Math.max(...rigLines(bavaria)!.spars.flat().map((p) => p[1]));
    expect(top).toBe(bavaria.rig!.mastTop);
    expect(rigLines(catalogue.generic()!)).toBeNull();
  });
  it("rejects a door without a hinge, an end and a swing", () => {
    expect(TemplateSchema.safeParse({ ...bavaria, fixtures: [{ kind: "door", shape: [[1, 0], [1, 1]] }] }).success).toBe(false);
  });
});
