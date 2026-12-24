import { describe, expect, it } from "vitest";
import { applyImport, applyOps, classify, previewImport, type Installation, type WiringDevice, type WiringRun, type WiringSnapshot } from "../src/boat/index.js";
import { WiringDeviceSchema } from "../src/boat/schema.js";
import { build, ctx, empty, find, useBavaria } from "./boat-helpers.js";

const dev = (id: string, name: string, over: Partial<WiringDevice> = {}): WiringDevice => ({ id, name, type: null, role: "consumer", zone: null, makeModel: null, purpose: null, posX: null, posY: null, posZ: null, status: "active", ...over });
const run = (id: string, a: string, b: string, conductors: string[] = ["positive", "negative"], over: Partial<WiringRun> = {}): WiringRun => ({ id, fromDeviceId: a, toDeviceId: b, cableLabel: null, protocol: null, route: null, conductors: conductors.map((conductor) => ({ conductor })), status: "active", ...over });
const snap = (over: Partial<WiringSnapshot> = {}): WiringSnapshot => ({
  fetchedAt: "2026-12-22T11:00:00.000Z",
  devices: [dev("b", "House bank", { role: "storage", purpose: "house", posX: 5, posY: 0.5, posZ: 0.1 }), dev("f", "Fuse 10A", { role: "distribution", type: "Fuse" }), dev("s", "Starlink", { zone: "Lazarette" }), dev("g", "Fridge", { zone: "Galley", makeModel: "Isotherm" })],
  runs: [run("w1", "b", "f"), run("w2", "f", "s"), run("w3", "b", "g", [])],
  backbones: [],
  skipped: 0,
  warnings: [],
  ...over,
});
const bySrc = (i: Installation, id: string) => i.devices.find((d) => d.source?.id === id)!;
const imp = (i: Installation, s = snap(), d = {}) => applyImport(i, s, d, ctx());

describe("Signal K Wiring import", () => {
  it("recognises common equipment and keeps fuses technical", () => {
    const c = (d: Partial<WiringDevice>) => classify(dev("x", "", d));
    expect(c({ name: "Engine battery", role: "storage" }).kind).toBe("starter_battery");
    expect(c({ name: "Victron SmartSolar 100/50", role: "converter", type: "Solar charge controller" }).kind).toBe("solar_controller");
    expect(c({ name: "Main switch panel", role: "distribution" })).toEqual({ kind: "distribution_panel", technical: false });
    expect(c({ name: "Bilge pump" }).kind).toBe("other");
    expect(c({ name: "Bus bar", role: "distribution" }).technical).toBe(true);
  });
  it("is attributed, unconfirmed and idempotent", () => {
    const one = imp(empty());
    expect(bySrc(one, "s")).toMatchObject({ review: "suggested", source: { system: "signalk-wiring" }, location: { text: "Lazarette", review: "suggested" } });
    const two = imp(one);
    expect(two.devices).toEqual(one.devices);
    expect(two.cables).toEqual(one.cables);
    expect(two.connections).toEqual(one.connections);
  });
  it("follows a recorded supply through a fuse, and keeps a cable without conductors unknown", () => {
    const i = imp(empty());
    const b = bySrc(i, "b").id;
    expect(find(i, "power", b, bySrc(i, "s").id)).toMatchObject({ review: "suggested", evidence: [{ source: "import", ref: "import.cable-path" }] });
    expect(i.cables.find((c) => c.sourceId === "w3")!.conductors).toBeNull();
    expect(find(i, "power", b, bySrc(i, "g").id)).toBeUndefined();
  });
  it("asks about possible duplicates and can link them without losing the owner's words", () => {
    const own = build({ op: "addDevice", id: "mine", kind: "starlink", name: "Dish" });
    const p = previewImport(own, snap());
    expect(p.items.find((x) => x.sourceId === "s")).toMatchObject({ status: "duplicate?", candidates: [{ id: "mine" }] });
    // Without an answer nothing is counted twice.
    expect(imp(own).devices.filter((d) => d.kind === "starlink")).toHaveLength(1);
    const linked = imp(own, snap(), { "device/s": "same:mine" });
    expect(linked.devices.find((d) => d.id === "mine")).toMatchObject({ name: "Dish", review: "confirmed", source: { id: "s" } });
    expect(imp(linked).devices).toEqual(linked.devices);
  });
  it("keeps owner corrections and reports conflicts", () => {
    let i = imp(empty());
    i = applyOps(i, [{ op: "updateDevice", id: bySrc(i, "g").id, name: "Cool box" }], ctx());
    const s = snap();
    s.devices = s.devices.map((d) => (d.id === "g" ? { ...d, name: "Fridge 80 l", makeModel: "Vitrifrigo" } : d));
    expect(previewImport(i, s).conflicts).toMatchObject([{ field: "name", mine: "Cool box", theirs: "Fridge 80 l" }]);
    i = imp(i, s);
    expect(bySrc(i, "g")).toMatchObject({ name: "Cool box", model: "Vitrifrigo" });
    expect(i.conflicts).toHaveLength(1);
    expect(imp(i, s).conflicts).toHaveLength(1);
    const taken = applyOps(i, [{ op: "resolveConflict", id: i.conflicts[0]!.id, choice: "theirs" }], ctx());
    expect(bySrc(taken, "g").name).toBe("Fridge 80 l");
    expect(taken.conflicts).toEqual([]);
  });
  it("keeps a rejected suggestion rejected and a removed device removed", () => {
    let i = imp(empty());
    const c = i.connections.find((x) => x.review === "suggested")!;
    i = applyOps(i, [{ op: "review", id: c.id, review: "rejected" }, { op: "removeDevice", id: bySrc(i, "g").id }], ctx());
    i = imp(i);
    expect(i.connections.find((x) => x.id === c.id)!.review).toBe("rejected");
    expect(bySrc(i, "g")).toBeUndefined();
    expect(previewImport(i, snap()).items.find((x) => x.sourceId === "g")!.status).toBe("ignored");
  });
  it("marks a vanished record without deleting it; unread lists prove nothing", () => {
    const i = imp(empty());
    const gone = imp(i, snap({ devices: snap().devices.filter((d) => d.id !== "s"), runs: null, backbones: null }));
    expect(bySrc(gone, "s").source!.missingSince).toBe("2026-12-22T11:00:00.000Z");
    expect(gone.cables.every((c) => c.missingSince === null)).toBe(true);
  });
  it("keeps imported coordinates in an unknown frame until the owner aligns them", () => {
    let i = imp(build(useBavaria));
    expect(bySrc(i, "b").position).toMatchObject({ frame: "unknown", x: 5, y: 0.5, z: 0.1 });
    i = applyOps(i, [{ op: "alignImported", yPositive: "starboard", zAboveWaterline: null }], ctx());
    expect(bySrc(i, "b").position).toMatchObject({ frame: "vessel", x: 5, y: -0.5, z: null, raw: { x: 5, y: 0.5, z: 0.1 } });
    expect(bySrc(imp(i), "b").position).toMatchObject({ frame: "vessel", y: -0.5 });
  });
  it("adds backbone taps as shared data, not power", () => {
    const i = imp(empty(), snap({ devices: [dev("p", "Axiom", { type: "Chartplotter" })], runs: [], backbones: [{ id: "n", name: "NMEA 2000", taps: [{ deviceId: "p" }], status: null }] }));
    expect(find(i, "network", bySrc(i, "n").id, bySrc(i, "p").id)!.evidence[0]!.source).toBe("import");
    expect(i.connections.some((c) => c.kind === "power")).toBe(false);
  });
  it("accepts records with missing optional fields", () => {
    expect(WiringDeviceSchema.parse({ id: "a", name: "A", future: 1 })).toMatchObject({ posX: null, role: null });
  });
});
