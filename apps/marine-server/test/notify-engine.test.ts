import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ChannelInfo, VesselMode } from "@james/marine";
import { NotificationsSchema } from "@james/marine/schema";
import { EventStore } from "../src/notify/store.js";
import { NotificationEngine, resolvePolicy, type RaiseInput } from "../src/notify/engine.js";
import { InAppChannel, type DeliveryAdapter, type DeliveryOutcome, type PushMessage } from "../src/notify/adapters.js";
import { simulate } from "../src/notify/simulate.js";

const T0 = Date.parse("2026-12-20T10:00:00Z");

/** A push channel whose answers the test controls. */
class FakeChannel implements DeliveryAdapter {
  readonly kind = "homeassistant" as const;
  readonly label = "Fake push";
  readonly implemented = true;
  sent: { msg: PushMessage; recipient: string | null }[] = [];
  next: DeliveryOutcome[] = [];
  enabled = true;
  configured() {
    return this.enabled;
  }
  recipients() {
    return [{ id: "skipper", label: "Skipper" }];
  }
  info(): ChannelInfo {
    return { id: this.kind, label: this.label, implemented: true, configured: this.enabled, detail: null, recipients: this.recipients() };
  }
  async deliver(msg: PushMessage, recipient: string | null): Promise<DeliveryOutcome> {
    this.sent.push({ msg, recipient });
    return this.next.shift() ?? { ok: true, evidence: "accepted_by_channel" };
  }
}

function setup(opts: { notifications?: unknown; dir?: string; mode?: VesselMode } = {}) {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "james-events-"));
  const clock = { now: T0 };
  const config = NotificationsSchema.parse(opts.notifications ?? { defaults: { channels: ["homeassistant"] } });
  const store = new EventStore(dir, { ...config.storage, clock: () => clock.now });
  const push = new FakeChannel();
  let mode: VesselMode = opts.mode ?? "harbour";
  const engine = new NotificationEngine({ store, vesselId: "vessel-test", config, adapters: [new InAppChannel(), push], mode: () => mode, clock: () => clock.now });
  return { dir, clock, store, push, engine, setMode: (m: VesselMode) => (mode = m) };
}

const alarm = (over: Partial<RaiseInput> = {}): RaiseInput => ({
  dedupKey: "rel:service:signalk",
  type: "service.down",
  category: "service",
  severity: "WARNING",
  title: "Signal K is not working",
  message: "Signal K: API not responding.",
  source: "test",
  ...over,
});

describe("notification engine", () => {
  it("creates one event per condition and does not flood on repeats", async () => {
    const { engine, push, store } = setup();
    for (let i = 0; i < 20; i++) engine.raise(alarm());
    await engine.tick();
    expect(store.size).toBe(1);
    expect(push.sent).toHaveLength(1);
    const e = store.all()[0]!;
    expect(e.active).toBe(true);
    expect(e.vesselId).toBe("vessel-test");
    expect(e.deliveries.map((d) => [d.channel, d.status])).toEqual([
      ["in_app", "delivered"],
      ["homeassistant", "submitted"],
    ]);
    // "submitted" means accepted by the channel, never claimed as delivered to a phone.
    expect(e.deliveries[1]!.evidence).toBe("accepted_by_channel");
  });

  it("keeps acknowledged and resolved apart", async () => {
    const { engine } = setup();
    const e = engine.raise(alarm());
    engine.acknowledge(e.id);
    let cur = engine.get(e.id)!;
    expect(cur.acknowledgedAt).not.toBeNull();
    expect(cur.active).toBe(true);
    expect(cur.resolvedAt).toBeNull();
    expect(engine.summary().activeAlarms).toBe(1);
    engine.resolve(e.dedupKey);
    cur = engine.get(e.id)!;
    expect(cur.active).toBe(false);
    expect(cur.resolvedAt).not.toBeNull();
    expect(engine.summary().activeAlarms).toBe(0);
  });

  it("refuses to dismiss an active alarm but dismisses it once resolved", () => {
    const { engine } = setup();
    const e = engine.raise(alarm());
    expect(engine.dismiss(e.id)).toEqual({ ok: false, reason: "active" });
    engine.resolve(e.dedupKey);
    expect(engine.dismiss(e.id).ok).toBe(true);
    expect(engine.list({ scope: "notifications" })).toHaveLength(0);
    expect(engine.list({ scope: "timeline" })).toHaveLength(1);
  });

  it("counts unread notifications and clears them on read/ack/read-all", () => {
    const { engine } = setup();
    const a = engine.raise(alarm());
    engine.raise(alarm({ dedupKey: "rel:link:internet", category: "connectivity", title: "Internet lost" }));
    engine.record(alarm({ dedupKey: "rel:boot", kind: undefined, severity: "INFO", category: "system", title: "Boot" } as Partial<RaiseInput>));
    expect(engine.summary().unread).toBe(2); // INFO is below the default in-app minimum
    engine.acknowledge(a.id);
    expect(engine.summary().unread).toBe(1);
    engine.markAllRead();
    expect(engine.summary().unread).toBe(0);
  });

  it("re-opens a recurring alarm within the cooldown without a second push", async () => {
    const { engine, push, clock, store } = setup();
    engine.raise(alarm());
    await engine.tick();
    clock.now += 60_000;
    engine.resolve("rel:service:signalk");
    await engine.tick();
    expect(push.sent.map((s) => s.msg.recovery)).toEqual([false, true]);
    clock.now += 120_000; // within the default 600 s cooldown
    engine.raise(alarm());
    await engine.tick();
    expect(store.size).toBe(1);
    const e = store.all()[0]!;
    expect(e.active).toBe(true);
    expect(e.occurrences).toBe(2);
    expect(push.sent).toHaveLength(2);
    expect(e.deliveries.at(-1)!.status).toBe("skipped");
    // After the cooldown a new event and push are created.
    engine.resolve("rel:service:signalk");
    clock.now += 700_000;
    engine.raise(alarm());
    await engine.tick();
    expect(store.size).toBe(2);
  });

  it("still pushes a re-opened ALARM (at most once a minute)", async () => {
    const { engine, push, clock } = setup();
    engine.raise(alarm({ dedupKey: "rule:anchor.alarm", category: "anchor", severity: "ALARM" }));
    await engine.tick();
    clock.now += 70_000;
    engine.resolve("rule:anchor.alarm");
    clock.now += 10_000;
    engine.raise(alarm({ dedupKey: "rule:anchor.alarm", category: "anchor", severity: "ALARM" }));
    await engine.tick();
    expect(push.sent.filter((s) => !s.msg.recovery)).toHaveLength(2);
  });

  it("pushes again when severity rises, not when it falls", async () => {
    const { engine, push } = setup();
    engine.raise(alarm({ dedupKey: "rel:cpu.temp", category: "system", severity: "WARNING" }));
    await engine.tick();
    engine.raise(alarm({ dedupKey: "rel:cpu.temp", category: "system", severity: "ALARM" }));
    await engine.tick();
    engine.raise(alarm({ dedupKey: "rel:cpu.temp", category: "system", severity: "WARNING" }));
    await engine.tick();
    expect(push.sent.map((s) => s.msg.severity)).toEqual(["WARNING", "ALARM"]);
  });

  it("retries temporary failures with backoff, keeps the original time and gives up after maxAttempts", async () => {
    const { engine, push, clock } = setup({ notifications: { defaults: { channels: ["homeassistant"] }, retry: { maxAttempts: 3, baseDelaySec: 30, maxAgeSec: 86_400 } } });
    push.next = [
      { ok: false, retryable: true, error: "Home Assistant not reachable: Timed out" },
      { ok: false, retryable: true, error: "Home Assistant not reachable: Timed out" },
      { ok: false, retryable: true, error: "Home Assistant not reachable: Timed out" },
    ];
    const e = engine.raise(alarm());
    await engine.tick();
    let d = engine.get(e.id)!.deliveries.find((x) => x.channel === "homeassistant")!;
    expect(d.status).toBe("retrying");
    expect(Date.parse(d.nextAttemptAt!) - clock.now).toBe(30_000);
    clock.now += 30_000;
    await engine.tick();
    d = engine.get(e.id)!.deliveries.find((x) => x.channel === "homeassistant")!;
    expect(Date.parse(d.nextAttemptAt!) - clock.now).toBe(60_000);
    clock.now += 60_000;
    await engine.tick();
    d = engine.get(e.id)!.deliveries.find((x) => x.channel === "homeassistant")!;
    expect(d.status).toBe("failed");
    expect(d.attempts).toBe(3);
    expect(d.error).toMatch(/Gave up after 3 attempts/);
    expect(engine.get(e.id)!.createdAt).toBe(new Date(T0).toISOString());
  });

  it("says when it happened if a push is delivered late", async () => {
    const { engine, push, clock } = setup();
    push.next = [{ ok: false, retryable: true, error: "offline" }];
    engine.raise(alarm({ severity: "ALARM" }));
    await engine.tick();
    clock.now += 10 * 60_000;
    await engine.tick();
    expect(push.sent[1]!.msg.message).toMatch(/Detected 2026-12-20 10:00 UTC/);
  });

  it("does not retry permanent failures", async () => {
    const { engine, push } = setup();
    push.next = [{ ok: false, retryable: false, error: "Home Assistant rejected the access token." }];
    const e = engine.raise(alarm());
    await engine.tick();
    const d = engine.get(e.id)!.deliveries.find((x) => x.channel === "homeassistant")!;
    expect(d.status).toBe("failed");
    expect(d.nextAttemptAt).toBeNull();
  });

  it("expires deliveries for events older than maxAgeSec", async () => {
    const { engine, push, clock } = setup({ notifications: { defaults: { channels: ["homeassistant"] }, retry: { maxAgeSec: 600, maxAttempts: 10 } } });
    push.next = [{ ok: false, retryable: true, error: "offline" }];
    const e = engine.raise(alarm());
    await engine.tick();
    clock.now += 3600_000;
    await engine.tick();
    expect(engine.get(e.id)!.deliveries.find((x) => x.channel === "homeassistant")!.status).toBe("expired");
  });

  it("replaces an undelivered alarm push by one recovery message when it clears", async () => {
    const { engine, push, clock } = setup();
    push.next = [{ ok: false, retryable: true, error: "offline" }];
    const e = engine.raise(alarm({ dedupKey: "rel:link:internet", category: "connectivity", title: "Internet connection lost" }));
    await engine.tick();
    clock.now += 20 * 60_000;
    engine.resolve("rel:link:internet", { message: "Internet connection restored." });
    await engine.tick();
    const ds = engine.get(e.id)!.deliveries.filter((d) => d.channel === "homeassistant");
    expect(ds.map((d) => [d.reason, d.status])).toEqual([
      ["raise", "skipped"],
      ["recovery", "submitted"],
    ]);
    expect(push.sent.at(-1)!.msg.title).toMatch(/^Resolved: Internet connection lost/);
    expect(push.sent.at(-1)!.msg.message).toMatch(/after 20 min\. First detected 2026-12-20 10:00 UTC/);
  });

  it("repeats unacknowledged alarms up to maxRepeats and stops after acknowledgement", async () => {
    const { engine, push, clock } = setup({ notifications: { defaults: { channels: ["homeassistant"], repeatIntervalSec: 300, maxRepeats: 2 } } });
    const e = engine.raise(alarm({ severity: "ALARM" }));
    await engine.tick();
    for (let i = 0; i < 5; i++) {
      clock.now += 300_000;
      await engine.tick();
    }
    expect(push.sent.map((s) => s.msg.message.includes("Reminder"))).toEqual([false, true, true]);
    const e2 = engine.raise(alarm({ dedupKey: "x", severity: "ALARM" }));
    await engine.tick();
    engine.acknowledge(e2.id);
    clock.now += 600_000;
    await engine.tick();
    expect(push.sent.filter((s) => s.msg.eventId === e2.id)).toHaveLength(1);
    expect(e.id).not.toBe(e2.id);
  });

  it("escalates once when an alarm stays unacknowledged", async () => {
    const { engine, push, clock } = setup({ notifications: { defaults: { channels: [], escalation: { afterSec: 600, channels: ["homeassistant"] } } } });
    engine.raise(alarm({ severity: "ALARM" }));
    await engine.tick();
    expect(push.sent).toHaveLength(0);
    clock.now += 600_000;
    await engine.tick();
    clock.now += 600_000;
    await engine.tick();
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]!.msg.message).toMatch(/Escalated/);
  });

  it("skips push channels that are not configured, and says why", async () => {
    const { engine, push } = setup();
    push.enabled = false;
    const e = engine.raise(alarm());
    await engine.tick();
    const d = engine.get(e.id)!.deliveries.find((x) => x.channel === "homeassistant")!;
    expect(d.status).toBe("skipped");
    expect(d.error).toMatch(/not configured/);
    expect(push.sent).toHaveLength(0);
  });

  it("applies category and vessel-mode policies", () => {
    const cfg = NotificationsSchema.parse({
      defaults: { minSeverity: "WARNING", channels: ["homeassistant"] },
      categories: { navigation: { minSeverity: "ALARM" }, backup: { channels: [] } },
      modes: { underway: { categories: { navigation: { minSeverity: "WARNING", repeatIntervalSec: 120 } } }, away: { defaults: { pushMinSeverity: "ALARM" } } },
    });
    expect(resolvePolicy(cfg, "navigation", "harbour").minSeverity).toBe("ALARM");
    expect(resolvePolicy(cfg, "navigation", "underway")).toMatchObject({ minSeverity: "WARNING", repeatIntervalSec: 120, channels: ["homeassistant"] });
    expect(resolvePolicy(cfg, "backup", "harbour").channels).toEqual([]);
    expect(resolvePolicy(cfg, "service", "away")).toMatchObject({ minSeverity: "WARNING", pushMinSeverity: "ALARM" });
  });

  it("uses the current vessel mode when an event is raised", async () => {
    const { engine, push, setMode } = setup({ notifications: { defaults: { channels: ["homeassistant"] }, modes: { harbour: { categories: { navigation: { enabled: false } } } } } });
    engine.raise(alarm({ dedupKey: "rule:gps.missing", category: "navigation" }));
    await engine.tick();
    expect(push.sent).toHaveLength(0);
    setMode("underway");
    engine.raise(alarm({ dedupKey: "rule:gps.missing2", category: "navigation" }));
    await engine.tick();
    expect(push.sent).toHaveLength(1);
  });

  it("persists events across restarts, including queued deliveries", async () => {
    const a = setup();
    a.push.next = [{ ok: false, retryable: true, error: "offline" }];
    const e = a.engine.raise(alarm());
    await a.engine.tick();
    a.engine.acknowledge(e.id);
    const b = setup({ dir: a.dir });
    const again = b.engine.get(e.id)!;
    expect(again.title).toBe("Signal K is not working");
    expect(again.acknowledgedAt).not.toBeNull();
    expect(again.active).toBe(true);
    expect(again.deliveries.find((d) => d.channel === "homeassistant")!.status).toBe("retrying");
    // The retry continues in the new process.
    b.clock.now += 60_000;
    await b.engine.tick();
    expect(b.push.sent).toHaveLength(1);
    expect(b.engine.get(e.id)!.deliveries.find((d) => d.channel === "homeassistant")!.status).toBe("submitted");
  });

  it("survives a torn last line in the journal", () => {
    const a = setup();
    a.engine.raise(alarm());
    fs.appendFileSync(a.store.file, '{"e":{"id":"broken');
    const b = setup({ dir: a.dir });
    expect(b.store.size).toBe(1);
  });

  it("bounds the history by count and age, keeping active alarms", () => {
    const { engine, store, clock } = setup({ notifications: { storage: { maxEvents: 100, maxAgeDays: 1 } } });
    const active = engine.raise(alarm({ dedupKey: "keep-me" }));
    for (let i = 0; i < 300; i++) {
      engine.record(alarm({ dedupKey: `boot-${i}`, severity: "INFO", category: "system" }));
      clock.now += 1000;
    }
    store.compact();
    expect(store.size).toBeLessThanOrEqual(101);
    expect(store.get(active.id)).toBeDefined();
    clock.now += 2 * 86_400_000;
    store.compact();
    expect(store.size).toBe(1);
    // The journal file is rewritten, not grown without bound.
    expect(fs.readFileSync(store.file, "utf8").trim().split("\n")).toHaveLength(1);
  });
});

describe("simulations", () => {
  it("are labelled, isolated from real alarms and do not push unless asked", async () => {
    const { engine, push } = setup();
    engine.raise(alarm());
    const [sim] = simulate(engine, "service_failure", { deliver: false, serviceName: "Signal K" });
    await engine.tick();
    expect(sim!.simulated).toBe(true);
    expect(sim!.dedupKey).toMatch(/^sim:/);
    expect(sim!.title).toMatch(/^Simulated:/);
    expect(push.sent).toHaveLength(1); // only the real alarm
    expect(engine.activeAlarms()).toHaveLength(2);
    // Recovery resolves simulations only.
    simulate(engine, "system_recovery", { deliver: false });
    expect(engine.activeAlarms().map((e) => e.dedupKey)).toEqual(["rel:service:signalk"]);
  });

  it("push with a [SIMULATION] prefix when delivery is requested", async () => {
    const { engine, push } = setup();
    simulate(engine, "anchor_alarm", { deliver: true });
    await engine.tick();
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]!.msg.title).toMatch(/^\[SIMULATION\] ALARM: Simulated: Anchor alarm/);
    expect(push.sent[0]!.msg.message).toMatch(/nothing on board was affected/);
    expect(push.sent[0]!.msg.simulated).toBe(true);
  });

  it("cover every scenario", () => {
    const { engine } = setup();
    for (const k of ["service_failure", "internet_interruption", "anchor_alarm", "low_battery"] as const) expect(simulate(engine, k, { deliver: false })[0]!.simulated).toBe(true);
    expect(simulate(engine, "system_recovery", { deliver: false })).toHaveLength(4);
  });
});
