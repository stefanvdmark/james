import { describe, expect, it } from "vitest";
import { DemoSimulator } from "../src/demo.js";
import { METRIC_BY_ID } from "../src/metrics.js";
import { msToKnots, normalize180, radToDeg } from "../src/units.js";

const run = (scenario: "sailing" | "anchored", steps: number) => {
  const sim = new DemoSimulator(scenario, 0);
  for (let i = 0; i < steps; i++) sim.step(0.5);
  return sim;
};
const byId = (sim: DemoSimulator) => new Map(sim.samples(true).map((s) => [s.id, s]));

describe("demo simulator", () => {
  it("is deterministic", () => {
    expect(run("sailing", 500).samples(true)).toEqual(run("sailing", 500).samples(true));
  });

  it("only produces catalogue metrics, tagged as demo", () => {
    for (const s of run("sailing", 10).samples(true)) {
      expect(METRIC_BY_ID.has(s.id)).toBe(true);
      expect(s.ref.startsWith("demo:")).toBe(true);
      expect(s.provenance).toMatch(/demo/i);
    }
  });

  it("derives apparent wind from true wind and boat speed", () => {
    // Beam reach: apparent wind moves forward and strengthens.
    const a = DemoSimulator.apparent(90, 12, 6);
    expect(a.awaDeg).toBeGreaterThan(0);
    expect(a.awaDeg).toBeLessThan(90);
    expect(a.awsKn).toBeGreaterThan(12);
    // Head to wind: apparent = true + boat speed, on the bow.
    expect(DemoSimulator.apparent(0, 10, 5)).toMatchObject({ awaDeg: 0, awsKn: 15 });
    // Port side stays port.
    expect(DemoSimulator.apparent(-60, 12, 6).awaDeg).toBeLessThan(0);
  });

  it("has no boat speed in irons and realistic speeds on a reach", () => {
    expect(DemoSimulator.polarKn(0, 15)).toBe(0);
    const reach = DemoSimulator.polarKn(90, 14);
    expect(reach).toBeGreaterThan(5);
    expect(reach).toBeLessThanOrEqual(7.8);
  });

  it("produces plausible sailing values that change gradually", () => {
    const sim = run("sailing", 600);
    const a = byId(sim);
    sim.step(0.5);
    const b = byId(sim);
    const sog = msToKnots(a.get("navigation.speedOverGround")!.value as number);
    expect(sog).toBeGreaterThan(3);
    expect(sog).toBeLessThan(9);
    const twa = normalize180(radToDeg(a.get("environment.wind.angleTrueWater")!.value as number));
    expect(Math.abs(twa)).toBeGreaterThan(35);
    const h1 = radToDeg(a.get("navigation.headingTrue")!.value as number);
    const h2 = radToDeg(b.get("navigation.headingTrue")!.value as number);
    expect(Math.abs(normalize180(h2 - h1))).toBeLessThan(5);
    expect(a.get("navigation.anchor.state")!.value).toBe("off");
    expect(a.get("navigation.anchor.currentRadius")!.status).toBe("unavailable");
    const soc = a.get("energy.battery.house.stateOfCharge")!.value as number;
    expect(soc).toBeGreaterThan(0.05);
    expect(soc).toBeLessThanOrEqual(1);
    expect(a.get("environment.depth.belowKeel")!.value as number).toBeLessThan(a.get("environment.depth.belowTransducer")!.value as number);
  });

  it("keeps the anchored boat inside the alarm radius with the watch on", () => {
    const sim = run("anchored", 400);
    for (let i = 0; i < 200; i++) {
      sim.step(1);
      const m = byId(sim);
      expect(m.get("navigation.anchor.currentRadius")!.value as number).toBeLessThan(m.get("navigation.anchor.maxRadius")!.value as number);
    }
    expect(byId(sim).get("navigation.anchor.state")!.value).toBe("on");
  });

  it("reports channels at different rates like real instruments", () => {
    const sim = run("sailing", 1);
    sim.samples(true);
    sim.step(0.5);
    const ids = sim.samples().map((s) => s.id);
    expect(ids).toContain("environment.wind.speedApparent");
    expect(ids).not.toContain("climate.saloon.temperature");
  });
});
