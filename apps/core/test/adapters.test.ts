import { afterEach, describe, expect, it } from "vitest";
import { SignalKAdapter } from "../src/adapters/signalk.js";
import { HomeAssistantAdapter } from "../src/adapters/homeassistant.js";
import { Backoff } from "../src/adapters/backoff.js";
import { measurementConfigFromMapping, parseMapping, MappingError } from "../src/adapters/mapping.js";
import { VesselStateStore } from "../src/state/store.js";
import { MockHomeAssistant, MockSignalK, setNode } from "./mocks.js";
import { profile, waitFor } from "./helpers.js";

const fastBackoff = () => new Backoff(40, 150, () => 0.5);

function storeFor(mapping: ReturnType<typeof parseMapping>) {
  return new VesselStateStore({
    profile,
    simulated: false,
    clock: Date.now,
    measurements: measurementConfigFromMapping(mapping),
    eventLimit: 100,
    history: { sampleSec: 30, retentionMin: 60 },
  });
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

describe("mapping", () => {
  it("rejects a measurement mapped to two sources", () => {
    expect(() =>
      parseMapping({
        signalk: { measurements: { "energy.battery.house.soc": { path: "electrical.batteries.house.capacity.stateOfCharge" } } },
        homeassistant: { measurements: { "energy.battery.house.soc": { entityId: "sensor.house_soc" } } },
      }),
    ).toThrow(MappingError);
  });

  it("validates the shipped onboard example mapping", async () => {
    const { loadMapping } = await import("../src/adapters/mapping.js");
    const m = loadMapping(new URL("../../../deploy/onboard/mapping.example.json", import.meta.url).pathname);
    expect(Object.keys(m.signalk.measurements).length).toBeGreaterThan(5);
    expect(m.homeassistant.mirrors.length).toBeGreaterThan(0);
  });
});

describe("Signal K adapter (mock server)", () => {
  const mapping = parseMapping({
    signalk: {
      measurements: {
        "energy.battery.house.soc": { path: "electrical.batteries.house.capacity.stateOfCharge", staleAfterSec: 5 },
        "energy.battery.house.voltage": { path: "electrical.batteries.house.voltage" },
        "energy.shore.connected": { path: "electrical.ac.shore.connected", transform: "boolean" },
      },
      notifications: ["notifications.navigation.anchor"],
    },
  });

  async function setup(token: string | null, serverToken: string | null = token) {
    const sk = new MockSignalK(serverToken);
    const url = await sk.start();
    const store = storeFor(mapping);
    const adapter = new SignalKAdapter({ url, token, mapping: mapping.signalk, sink: store, backoff: fastBackoff() });
    cleanup.push(async () => {
      await adapter.stop();
      await sk.stop();
    });
    return { sk, store, adapter };
  }

  it("loads initial state with authentication, subscribes and applies deltas", async () => {
    const { sk, store, adapter } = await setup("secret-token");
    const ts = new Date().toISOString();
    setNode(sk.model, "electrical.batteries.house.capacity.stateOfCharge", { value: 0.82, timestamp: ts, $source: "bmv.1" });
    setNode(sk.model, "electrical.batteries.house.voltage", { value: 13.31, timestamp: ts });
    setNode(sk.model, "electrical.ac.shore.connected", { value: 1, timestamp: ts });
    adapter.start();
    await waitFor(() => adapter.health().status === "connected");
    expect(sk.authHeaders.every((h) => h === "Bearer secret-token")).toBe(true);
    expect(store.measurement("energy.battery.house.soc")).toMatchObject({ value: 0.82, quality: "ok" });
    expect(store.measurement("energy.battery.house.soc").source).toMatchObject({ adapter: "signalk", label: "bmv.1" });
    expect(store.measurement("energy.shore.connected").value).toBe(true);

    await waitFor(() => sk.subscriptions.length > 0);
    const sub = sk.subscriptions[0] as { subscribe: { path: string }[] };
    expect(sub.subscribe.map((s) => s.path)).toEqual(
      expect.arrayContaining(["electrical.batteries.house.capacity.stateOfCharge", "notifications.navigation.anchor"]),
    );

    sk.delta("electrical.batteries.house.capacity.stateOfCharge", 0.81);
    await waitFor(() => store.measurement("energy.battery.house.soc").value === 0.81);

    // Anchor plugin notification → one alarm event
    sk.delta("notifications.navigation.anchor", { state: "alarm", method: ["sound"], message: "Anchor drag detected" });
    sk.delta("notifications.navigation.anchor", { state: "alarm", method: ["sound"], message: "Anchor drag detected" });
    await waitFor(() => store.recentEvents().some((e) => e.kind === "notification"));
    expect(store.recentEvents().filter((e) => e.kind === "notification")).toHaveLength(1);
    expect(store.activeAlerts()[0]).toMatchObject({ severity: "alarm", simulated: false });
  });

  it("reports an authentication failure without crashing", async () => {
    const { store, adapter } = await setup("wrong", "right");
    adapter.start();
    await waitFor(() => adapter.health().status === "error");
    expect(adapter.health().lastError).toMatch(/authentication failed/);
    expect(store.measurement("energy.battery.house.soc").quality).toBe("missing");
  });

  it("marks data stale on disconnect, reconnects, resubscribes and keeps replayed old data stale", async () => {
    const { sk, store, adapter } = await setup(null);
    const oldTs = new Date().toISOString();
    setNode(sk.model, "electrical.batteries.house.capacity.stateOfCharge", { value: 0.5, timestamp: oldTs });
    adapter.start();
    await waitFor(() => adapter.health().status === "connected");
    expect(store.measurement("energy.battery.house.soc").quality).toBe("ok");

    const subsBefore = sk.subscriptions.length;
    const restBefore = sk.restCalls;
    sk.down = true;
    sk.dropClients();
    await waitFor(() => adapter.health().status !== "connected");
    expect(store.measurement("energy.battery.house.soc")).toMatchObject({ quality: "stale", reason: "source_disconnected" });
    expect(store.recentEvents().some((e) => e.kind === "connection_lost")).toBe(true);

    // The server stays down while the cached value ages beyond its 5 s threshold. When it comes
    // back, the REST full model replays the same old observation, which must not appear fresh.
    await new Promise((r) => setTimeout(r, 5300));
    expect(sk.restCalls).toBeGreaterThan(restBefore); // kept retrying with backoff
    sk.down = false;
    await waitFor(() => adapter.health().status === "connected" && sk.subscriptions.length > subsBefore);
    expect(store.measurement("energy.battery.house.soc")).toMatchObject({ quality: "stale", reason: "not_updated" });

    sk.delta("electrical.batteries.house.capacity.stateOfCharge", 0.49);
    await waitFor(() => store.measurement("energy.battery.house.soc").quality === "ok");
    expect(store.recentEvents().some((e) => e.kind === "connection_restored")).toBe(true);
  });
});

describe("Home Assistant adapter (mock server)", () => {
  const mapping = parseMapping({
    homeassistant: {
      measurements: {
        "environment.fridge.temperature": { entityId: "sensor.fridge_temperature", transform: "celsiusToKelvin" },
        "water.fresh.level": { entityId: "sensor.fresh_water", transform: "percentToRatio" },
      },
      mirrors: ["sensor.signalk_house_soc"],
    },
  });

  async function setup(token: string) {
    const ha = new MockHomeAssistant("good-token");
    const url = await ha.start();
    const now = new Date().toISOString();
    ha.states = [
      { entity_id: "sensor.fridge_temperature", state: "4.5", last_updated: now, last_reported: now },
      { entity_id: "sensor.fresh_water", state: "unavailable", last_updated: now },
      { entity_id: "sensor.signalk_house_soc", state: "10", last_updated: now },
    ];
    const store = storeFor(mapping);
    const adapter = new HomeAssistantAdapter({ url, token, mapping: mapping.homeassistant, sink: store, backoff: fastBackoff() });
    cleanup.push(async () => {
      await adapter.stop();
      await ha.stop();
    });
    return { ha, store, adapter };
  }

  it("authenticates, loads states, converts units and follows state changes", async () => {
    const { ha, store, adapter } = await setup("good-token");
    adapter.start();
    await waitFor(() => adapter.health().status === "connected");
    expect(ha.received.find((m) => m.type === "auth")).toMatchObject({ access_token: "good-token" });
    expect(store.measurement("environment.fridge.temperature").value).toBeCloseTo(277.65, 2);
    expect(store.measurement("water.fresh.level")).toMatchObject({ quality: "unavailable", value: null });
    // The mirrored entity is not mapped and never reaches the store.
    expect(store.measurement("energy.battery.house.soc").quality).toBe("missing");

    ha.change("sensor.fresh_water", "62");
    await waitFor(() => store.measurement("water.fresh.level").value === 0.62);
    ha.change("sensor.fridge_temperature", "unavailable");
    await waitFor(() => store.measurement("environment.fridge.temperature").quality === "unavailable");
    // Read-only: only auth, get_states, subscribe_events and ping were ever sent.
    expect(new Set(ha.received.map((m) => m.type))).toEqual(new Set(["auth", "get_states", "subscribe_events"]));
  });

  it("reports invalid tokens", async () => {
    const { adapter } = await setup("bad-token");
    adapter.start();
    await waitFor(() => adapter.health().status === "error");
    expect(adapter.health().lastError).toBe("authentication failed");
  });

  it("reconnects, re-authenticates and resubscribes after a dropped connection", async () => {
    const { ha, store, adapter } = await setup("good-token");
    adapter.start();
    await waitFor(() => adapter.health().status === "connected");
    ha.dropClients();
    await waitFor(() => adapter.health().status !== "connected");
    expect(store.measurement("environment.fridge.temperature").reason).toBe("source_disconnected");
    await waitFor(() => adapter.health().status === "connected" && ha.authAttempts >= 2);
    ha.change("sensor.fridge_temperature", "5.0");
    await waitFor(() => store.measurement("environment.fridge.temperature").value === 278.15);
    expect(store.measurement("environment.fridge.temperature").quality).toBe("ok");
  });
});
