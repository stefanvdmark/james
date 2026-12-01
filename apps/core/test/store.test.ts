import { describe, expect, it } from "vitest";
import { manualStore } from "./helpers.js";

const SK = { adapter: "signalk", ref: "electrical.batteries.house.capacity.stateOfCharge" };

describe("measurement quality", () => {
  it("distinguishes missing, zero, stale and unavailable", () => {
    const { store, advance, now } = manualStore({
      "energy.solar.power": { adapter: "signalk", staleAfterSec: 30 },
      "environment.fridge.temperature": { adapter: "homeassistant", staleAfterSec: 60 },
    });
    // Never received
    expect(store.measurement("energy.solar.power")).toMatchObject({ quality: "missing", reason: "never_received", value: null });
    // Not configured at all
    expect(store.measurement("water.fresh.level")).toMatchObject({ quality: "missing", reason: "not_configured" });

    // Zero is a valid, fresh value
    store.ingest({ id: "energy.solar.power", value: 0, observedAt: now(), source: { adapter: "signalk", ref: "solar" } });
    expect(store.measurement("energy.solar.power")).toMatchObject({ quality: "ok", value: 0 });
    expect(store.okNumber("energy.solar.power")).toBe(0);

    // Stale after the threshold (receipt-time based)
    advance(31_000);
    expect(store.measurement("energy.solar.power")).toMatchObject({ quality: "stale", reason: "not_updated", value: 0 });
    expect(store.okNumber("energy.solar.power")).toBeNull();

    // Source explicitly reports unavailable
    store.ingest({
      id: "environment.fridge.temperature",
      value: null,
      unavailable: true,
      observedAt: now(),
      source: { adapter: "homeassistant", ref: "sensor.fridge_temperature" },
    });
    expect(store.measurement("environment.fridge.temperature")).toMatchObject({ quality: "unavailable", reason: "source_reports_unavailable" });
  });

  it("does not make an old cached observation look fresh after reconnecting", () => {
    const { store, advance, now } = manualStore({ "energy.battery.house.soc": { adapter: "signalk", staleAfterSec: 60 } });
    const observed = now();
    store.ingest({ id: "energy.battery.house.soc", value: 0.8, observedAt: observed, source: SK });
    advance(5 * 60_000);
    expect(store.measurement("energy.battery.house.soc").quality).toBe("stale");

    // Reconnect: the server replays its cached full state with the original timestamp.
    expect(store.ingest({ id: "energy.battery.house.soc", value: 0.8, observedAt: observed, source: SK })).toBe("replay");
    expect(store.measurement("energy.battery.house.soc").quality).toBe("stale");

    // An old observation that James had never seen is also judged by its observation time.
    const { store: s2, advance: adv2, now: now2 } = manualStore({ "energy.battery.house.soc": { adapter: "signalk", staleAfterSec: 60 } });
    adv2(10 * 60_000);
    s2.ingest({ id: "energy.battery.house.soc", value: 0.7, observedAt: now2() - 5 * 60_000, source: SK });
    expect(s2.measurement("energy.battery.house.soc")).toMatchObject({ quality: "stale", value: 0.7 });

    // A genuinely new observation makes it fresh again.
    store.ingest({ id: "energy.battery.house.soc", value: 0.79, observedAt: now(), source: SK });
    expect(store.measurement("energy.battery.house.soc")).toMatchObject({ quality: "ok", value: 0.79 });
  });

  it("treats future source timestamps as clock skew and falls back to receipt time", () => {
    const { store, advance, now } = manualStore({ "energy.battery.house.soc": { adapter: "signalk", staleAfterSec: 60 } });
    store.ingest({ id: "energy.battery.house.soc", value: 0.5, observedAt: now() + 3600_000, source: SK });
    expect(store.measurement("energy.battery.house.soc").quality).toBe("ok");
    advance(61_000);
    expect(store.measurement("energy.battery.house.soc").quality).toBe("stale");
  });

  it("marks values from a disconnected source as stale and never green", () => {
    const { store, now } = manualStore({ "energy.battery.house.soc": { adapter: "signalk", staleAfterSec: 60 } });
    const conn = {
      id: "signalk",
      label: "Signal K",
      kind: "signalk" as const,
      status: "connected" as const,
      lastMessageAt: new Date(now()).toISOString(),
      lastError: null,
      reconnectAttempts: 0,
      nextRetryAt: null,
    };
    store.setConnection(conn);
    store.ingest({ id: "energy.battery.house.soc", value: 0.5, observedAt: now(), source: SK });
    expect(store.measurement("energy.battery.house.soc").quality).toBe("ok");
    store.setConnection({ ...conn, status: "disconnected", lastError: "socket closed" });
    expect(store.measurement("energy.battery.house.soc")).toMatchObject({ quality: "stale", reason: "source_disconnected" });
    const lost = store.recentEvents().find((e) => e.kind === "connection_lost");
    expect(lost?.title).toBe("Lost connection to Signal K");
    store.setConnection(conn);
    expect(store.recentEvents()[0]!.kind).toBe("connection_restored");
  });
});

describe("authoritative sources", () => {
  it("ignores updates from a non-authoritative (mirrored) source", () => {
    const { store, now } = manualStore({ "energy.battery.house.soc": { adapter: "signalk", staleAfterSec: 60 } });
    store.ingest({ id: "energy.battery.house.soc", value: 0.8, observedAt: now(), source: SK });
    const outcome = store.ingest({
      id: "energy.battery.house.soc",
      value: 0.1,
      observedAt: now() + 1000,
      source: { adapter: "homeassistant", ref: "sensor.house_battery_soc" },
    });
    expect(outcome).toBe("not_authoritative");
    expect(store.measurement("energy.battery.house.soc").value).toBe(0.8);
    expect(store.ignoredMirrorUpdates).toBe(1);
    expect(store.recentEvents()).toHaveLength(0);
  });
});

describe("events", () => {
  it("creates one shore-power event per transition, with before/after readings", () => {
    const { store, advance, now } = manualStore({
      "energy.shore.connected": { adapter: "signalk", staleAfterSec: 60 },
      "energy.battery.house.current": { adapter: "signalk", staleAfterSec: 60 },
    });
    const src = { adapter: "signalk", ref: "x" };
    store.ingestBatch([
      { id: "energy.shore.connected", value: true, observedAt: now(), source: src },
      { id: "energy.battery.house.current", value: 20, observedAt: now(), source: src },
    ]);
    expect(store.recentEvents()).toHaveLength(0); // first observation is not a change
    advance(1000);
    store.ingestBatch([
      { id: "energy.shore.connected", value: false, observedAt: now(), source: src },
      { id: "energy.battery.house.current", value: -5, observedAt: now(), source: src },
    ]);
    advance(1000);
    store.ingest({ id: "energy.shore.connected", value: false, observedAt: now(), source: src });
    const events = store.recentEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "shore_power_lost", severity: "warning" });
    const current = events[0]!.readings.find((r) => r.id === "energy.battery.house.current");
    expect(current).toMatchObject({ before: 20, value: -5 });
  });

  it("deduplicates notifications replayed after reconnect", () => {
    const { store, now } = manualStore({});
    const n = {
      path: "notifications.navigation.anchor",
      state: "alarm" as const,
      message: "Anchor drag",
      observedAt: now(),
      source: { adapter: "signalk", ref: "notifications.navigation.anchor" },
    };
    store.notify(n);
    store.notify(n);
    store.notify({ ...n, state: "normal", message: "" });
    store.notify({ ...n, state: "normal", message: "" });
    const kinds = store.recentEvents().map((e) => e.title);
    expect(kinds).toEqual(["Anchor cleared", "Anchor alarm"]);
  });

  it("keeps the event history bounded", () => {
    const { store } = manualStore({});
    for (let i = 0; i < 80; i++) {
      store.addEvent({ kind: "scenario", severity: "info", title: `e${i}`, detail: "", source: { adapter: "x", ref: "y" }, measurementIds: [] });
    }
    expect(store.recentEvents(500)).toHaveLength(50);
    expect(store.recentEvents(1)[0]!.title).toBe("e79");
  });
});
