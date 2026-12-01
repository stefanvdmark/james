import { describe, expect, it } from "vitest";
import { DemoSessionManager, DemoCapacityError, DemoRateLimitError } from "../src/demo/sessions.js";
import { loadDemoFixtures } from "../src/adapters/simulator/scenarios.js";
import { buildSnapshot } from "../src/state/context.js";
import { FIXTURES, testConfig } from "./helpers.js";

const START = Date.parse("2026-07-01T10:00:00Z");

function manager(env: Record<string, string> = {}) {
  let now = START;
  let n = 0;
  const m = new DemoSessionManager({
    config: testConfig(env),
    fixtures: loadDemoFixtures(FIXTURES),
    clock: () => now,
    tokenGen: () => `tok${++n}`,
  });
  return { m, advance: (ms: number) => ((now += ms), m.tickAll()) };
}

describe("scenario engine", () => {
  it("is deterministic: same scenario and time give identical readings", () => {
    const a = manager();
    const b = manager();
    const sa = a.m.create("1.1.1.1");
    const sb = b.m.create("2.2.2.2");
    a.advance(90_000);
    b.advance(90_000);
    const ma = buildSnapshot(sa).measurements;
    const mb = buildSnapshot(sb).measurements;
    for (const id of Object.keys(ma)) expect(ma[id]!.value).toEqual(mb[id]!.value);
  });

  it("shore power lost: flows change coherently, event appended and overview updated", () => {
    const { m, advance } = manager();
    const s = m.create("1.1.1.1");
    let snap = buildSnapshot(s);
    expect(snap.measurements["energy.shore.connected"]!.value).toBe(true);
    expect(snap.derived.batteryState).toBe("charging");
    expect(snap.derived.overall).toBe("ok");

    s.engine.act("disconnect_shore");
    advance(3000);
    snap = buildSnapshot(s);
    const ms = snap.measurements;
    expect(ms["energy.shore.connected"]!.value).toBe(false);
    expect(ms["energy.shore.power"]!.value).toBe(0);
    expect(ms["energy.charger.power"]!.value).toBe(0);
    expect(ms["energy.battery.house.current"]!.value as number).toBeLessThan(0);
    // Energy balance: battery power ≈ solar − loads
    const solar = ms["energy.solar.power"]!.value as number;
    const loads = ms["energy.dc.loads.power"]!.value as number;
    expect(Math.abs((snap.derived.batteryPowerW.value ?? 0) - (solar - loads))).toBeLessThan(6);
    expect(snap.derived.batteryState).toBe("discharging");
    const evt = snap.events.find((e) => e.kind === "shore_power_lost");
    expect(evt).toBeDefined();
    expect(evt!.simulated).toBe(true);
    expect(evt!.readings.find((r) => r.id === "energy.battery.house.current")!.before as number).toBeGreaterThan(0);
    expect(snap.derived.overall).toBe("attention");
    expect(snap.derived.attention.map((a) => a.id)).toContain("shore-lost");

    // Estimate is unavailable until there is a steady discharge window, then states assumptions.
    expect(snap.derived.batteryTimeToReserve.available).toBe(false);
    s.engine.skip(660);
    snap = buildSnapshot(s);
    expect(snap.derived.batteryTimeToReserve.available).toBe(true);
    expect(snap.derived.batteryTimeToReserve.assumptions.length).toBeGreaterThan(2);
  });

  it("evening at anchor: active watch, explicit simulated alarm event", () => {
    const { m } = manager();
    const s = m.create("1.1.1.1", "evening-at-anchor");
    let snap = buildSnapshot(s);
    expect(snap.derived.anchorWatch).toBe("active");
    expect(snap.derived.waterUsedLastHour.available).toBe(true);
    expect(snap.derived.freshWaterDaysRemaining.available).toBe(false);
    expect(snap.derived.freshWaterDaysRemaining.reason).toMatch(/24 hours/);
    expect(snap.events.filter((e) => e.kind === "notification")).toHaveLength(0);

    s.engine.act("simulate_anchor_drag");
    s.engine.skip(60);
    snap = buildSnapshot(s);
    expect(snap.derived.anchorWatch).toBe("alarm");
    const alarm = snap.events.find((e) => e.kind === "notification" && e.severity === "alarm");
    expect(alarm?.title).toBe("Simulated anchor alarm");
    expect(alarm?.simulated).toBe(true);
    expect(snap.derived.overall).toBe("alarm");

    s.engine.act("reset_anchor");
    snap = buildSnapshot(s);
    expect(snap.derived.anchorWatch).toBe("active");
  });

  it("sensor connection lost: stale after the threshold while the app stays connected, then recovers", () => {
    const { m, advance } = manager({ JAMES_DEMO_STALE_AFTER_SEC: "45" });
    const s = m.create("1.1.1.1", "sensor-connection-lost");
    s.engine.act("disconnect_fridge_sensor");
    advance(30_000);
    let snap = buildSnapshot(s);
    expect(snap.measurements["environment.fridge.temperature"]!.quality).toBe("ok");
    advance(60_000);
    snap = buildSnapshot(s);
    expect(snap.measurements["environment.fridge.temperature"]).toMatchObject({ quality: "stale", reason: "not_updated" });
    expect(snap.connections[0]!.status).toBe("connected");
    expect(snap.measurements["energy.battery.house.soc"]!.quality).toBe("ok");
    expect(snap.events.some((e) => e.kind === "sensor_stale")).toBe(true);
    expect(snap.derived.attention.some((a) => a.id === "stale:environment.fridge.temperature")).toBe(true);

    s.engine.act("restore_fridge_sensor");
    snap = buildSnapshot(s);
    expect(snap.measurements["environment.fridge.temperature"]!.quality).toBe("ok");
    expect(snap.events[0]!.kind).toBe("sensor_recovered");
  });

  it("reset restores the baseline and clears scenario events and conversation", () => {
    const { m } = manager();
    const s = m.create("1.1.1.1");
    s.engine.act("disconnect_shore");
    s.engine.skip(60);
    s.conversation.push({ question: "q", answer: "a" });
    expect(buildSnapshot(s).events.length).toBeGreaterThan(0);
    m.reset(s);
    const snap = buildSnapshot(s);
    expect(snap.events).toHaveLength(0);
    expect(s.conversation).toHaveLength(0);
    expect(snap.measurements["energy.shore.connected"]!.value).toBe(true);
    expect(snap.scenario!.skippedSec).toBe(0);
  });

  it("rejects actions that are not part of the scenario", () => {
    const { m } = manager();
    const s = m.create("1.1.1.1");
    expect(() => s.engine.act("simulate_anchor_drag")).toThrow(/not part of this scenario/);
  });
});

describe("demo sessions", () => {
  it("isolates two simultaneous sessions", () => {
    const { m, advance } = manager();
    const a = m.create("1.1.1.1");
    const b = m.create("1.1.1.2");
    a.engine.act("disconnect_shore");
    advance(5000);
    expect(buildSnapshot(a).measurements["energy.shore.connected"]!.value).toBe(false);
    expect(buildSnapshot(b).measurements["energy.shore.connected"]!.value).toBe(true);
    expect(buildSnapshot(b).events).toHaveLength(0);
  });

  it("expires idle sessions and enforces the absolute lifetime", () => {
    const { m, advance } = manager({ JAMES_DEMO_IDLE_MINUTES: "5", JAMES_DEMO_MAX_AGE_HOURS: "1" });
    const s = m.create("1.1.1.1");
    advance(4 * 60_000);
    expect(m.get(s.key)).toBeDefined();
    advance(6 * 60_000);
    expect(m.get(s.key)).toBeUndefined();
    expect(m.size).toBe(0);

    const t = m.create("1.1.1.1");
    for (let i = 0; i < 16; i++) {
      advance(4 * 60_000);
      m.get(t.key);
    }
    expect(m.get(t.key)).toBeUndefined();
  });

  it("caps the number of sessions and new sessions per IP", () => {
    const { m } = manager({ JAMES_DEMO_MAX_SESSIONS: "2", JAMES_DEMO_SESSIONS_PER_IP_PER_HOUR: "100" });
    m.create("1.1.1.1");
    m.create("1.1.1.2");
    expect(() => m.create("1.1.1.3")).toThrow(DemoCapacityError);

    const { m: m2 } = manager({ JAMES_DEMO_SESSIONS_PER_IP_PER_HOUR: "2" });
    m2.create("9.9.9.9");
    m2.create("9.9.9.9");
    expect(() => m2.create("9.9.9.9")).toThrow(DemoRateLimitError);
  });
});
