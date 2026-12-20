import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { combineHealth, type SourceStatus } from "@james/marine";
import { ConfigSchema, resolveMapping, type Config } from "@james/marine/schema";
import * as collect from "../src/reliability/collect.js";
import { Conditions } from "../src/reliability/conditions.js";
import { HistoryStore } from "../src/reliability/history.js";
import { readBackupStatus } from "../src/reliability/backup.js";
import { Heartbeat } from "../src/reliability/heartbeat.js";
import { observeService } from "../src/reliability/checks.js";
import { ReliabilityMonitor, type Readers } from "../src/reliability/monitor.js";
import { DataHub } from "../src/hub.js";
import { EventStore } from "../src/notify/store.js";
import { NotificationEngine } from "../src/notify/engine.js";
import { InAppChannel } from "../src/notify/adapters.js";
import { listen, close } from "./helpers.js";

const T0 = Date.parse("2026-12-20T10:00:00Z");
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("health levels", () => {
  it("never reports healthy without evidence", () => {
    expect(combineHealth([])).toBe("unknown");
    expect(combineHealth(["unknown"])).toBe("unknown");
    expect(combineHealth(["stale", "unknown"])).toBe("stale");
    expect(combineHealth(["healthy", "unknown"])).toBe("degraded");
    expect(combineHealth(["healthy", "stale"])).toBe("degraded");
    expect(combineHealth(["healthy", "unhealthy", "unknown"])).toBe("unhealthy");
    expect(combineHealth(["healthy", "healthy"])).toBe("healthy");
  });
});

describe("host collectors (read-only)", () => {
  it("parses systemctl show output for several units", () => {
    const out = [
      "Id=signalk.service\nLoadState=loaded\nActiveState=active\nSubState=running\nActiveEnterTimestampMonotonic=12000000\nNRestarts=2\nResult=success",
      "Id=gone.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nActiveEnterTimestampMonotonic=0\nNRestarts=\nResult=success",
      "Id=bad.service\nLoadState=loaded\nActiveState=failed\nSubState=failed\nActiveEnterTimestampMonotonic=0\nNRestarts=5\nResult=exit-code",
    ].join("\n\n");
    const m = collect.parseSystemctlShow(out, ["signalk.service", "gone.service", "bad.service"], T0);
    expect(m.get("signalk.service")).toMatchObject({ activeState: "active", subState: "running", nRestarts: 2, activeSince: T0 + 12_000 });
    expect(m.get("gone.service")).toMatchObject({ loadState: "not-found", nRestarts: null, activeSince: null });
    expect(m.get("bad.service")).toMatchObject({ activeState: "failed", result: "exit-code" });
  });

  it("reads memory, swap, boot time and throttling flags from proc/sys files", () => {
    const d = tmp("james-proc-");
    fs.writeFileSync(path.join(d, "meminfo"), "MemTotal:        4000000 kB\nMemFree:  100 kB\nMemAvailable:    1000000 kB\nSwapTotal:   200000 kB\nSwapFree:    150000 kB\n");
    fs.writeFileSync(path.join(d, "stat"), "cpu  100 0 100 800 0 0 0 0 0 0\nbtime 1766224800\n");
    expect(collect.memInfo(path.join(d, "meminfo"))).toEqual({ totalBytes: 4000000 * 1024, availableBytes: 1000000 * 1024, swapTotalBytes: 200000 * 1024, swapFreeBytes: 150000 * 1024 });
    expect(collect.bootTime(path.join(d, "stat"))).toBe(1766224800 * 1000);
    const sys = tmp("james-sys-");
    fs.mkdirSync(path.join(sys, "devices/platform/soc/soc:firmware"), { recursive: true });
    fs.writeFileSync(path.join(sys, "devices/platform/soc/soc:firmware/get_throttled"), "0x50005\n");
    expect(collect.powerFlags(sys)).toMatchObject({ underVoltageNow: true, throttledNow: true, frequencyCappedNow: false, underVoltageSinceBoot: true, throttledSinceBoot: true });
    // Not a Pi: everything unknown, nothing claimed.
    expect(collect.powerFlags(tmp("james-empty-"))).toMatchObject({ underVoltageNow: null, source: null });
  });

  it("finds processes by name and their start time", () => {
    const proc = tmp("james-fakeproc-");
    const mk = (pid: number, comm: string, start: number) => {
      fs.mkdirSync(path.join(proc, String(pid)));
      fs.writeFileSync(path.join(proc, String(pid), "comm"), comm + "\n");
      const fields = Array(30).fill("0");
      fields[18] = String(start); // field 22 overall (pid, comm, state come first)
      fs.writeFileSync(path.join(proc, String(pid), "stat"), `${pid} (${comm}) S ${fields.join(" ")}`);
    };
    mk(100, "opencpn", 5000);
    mk(200, "opencpn", 9000);
    mk(300, "bash", 1);
    const found = collect.findProcesses(new Set(["opencpn", "zigbee2mqtt"]), T0, proc);
    expect(found.get("opencpn")).toEqual({ pid: 100, startedAt: T0 + 50_000 });
    expect(found.has("zigbee2mqtt")).toBe(false);
  });

  it("finds the default route and NVMe facts without root", () => {
    const d = tmp("james-route-");
    fs.writeFileSync(path.join(d, "route"), "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\nwlan0\t0000A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\neth0\t00000000\t0100A8C0\t0003\t0\t0\t100\t00000000\n");
    expect(collect.defaultRouteInterface(path.join(d, "route"))).toBe("eth0");
    const nv = tmp("james-nvme-");
    fs.mkdirSync(path.join(nv, "nvme0/hwmon3"), { recursive: true });
    fs.writeFileSync(path.join(nv, "nvme0/model"), "Fake NVMe 256GB\n");
    fs.writeFileSync(path.join(nv, "nvme0/state"), "live\n");
    fs.writeFileSync(path.join(nv, "nvme0/hwmon3/temp1_input"), "41850\n");
    expect(collect.nvmeInfo(undefined, nv)).toMatchObject({ present: true, device: "nvme0", model: "Fake NVMe 256GB", state: "live", temperatureC: 41.85, smart: "not_accessible" });
    expect(collect.nvmeInfo(undefined, tmp("james-nonvme-")).present).toBe(false);
  });

  it("checks an MQTT broker with CONNECT/CONNACK (refusal still proves it works)", async () => {
    const broker = net.createServer((s) => s.once("data", (d) => (d[0] === 0x10 ? s.write(Buffer.from([0x20, 0x02, 0x00, 0x05])) : s.destroy())));
    const port = await new Promise<number>((r) => broker.listen(0, "127.0.0.1", () => r((broker.address() as net.AddressInfo).port)));
    cleanups.push(() => void broker.close());
    const ok = await collect.probeMqtt("127.0.0.1", port);
    expect(ok.ok).toBe(true);
    expect(ok.detail).toMatch(/authentication required/);
    const silent = net.createServer(() => {});
    const p2 = await new Promise<number>((r) => silent.listen(0, "127.0.0.1", () => r((silent.address() as net.AddressInfo).port)));
    cleanups.push(() => void silent.close());
    const no = await collect.probeMqtt("127.0.0.1", p2, 300);
    expect(no).toMatchObject({ ok: false, detail: "Port open, but the broker did not answer" });
  });
});

describe("conditions (debounce)", () => {
  it("raises only after the debounce, ignores blips and unknown data, clears after the clear delay", () => {
    const c = new Conditions();
    expect(c.update("k", true, 0, 120_000)).toBeNull();
    expect(c.update("k", false, 60_000, 120_000)).toBeNull(); // blip
    expect(c.update("k", true, 70_000, 120_000)).toBeNull();
    expect(c.update("k", true, 190_000, 120_000)).toEqual({ kind: "raise", since: 70_000 });
    expect(c.update("k", null, 200_000, 120_000)).toEqual({ kind: "hold", since: 70_000 });
    expect(c.update("k", false, 210_000, 120_000, 60_000)?.kind).toBe("hold");
    expect(c.update("k", false, 270_000, 120_000, 60_000)).toEqual({ kind: "clear" });
  });
});

describe("history store", () => {
  it("aggregates into buckets, keeps gaps, and survives a restart", () => {
    const dir = tmp("james-hist-");
    let now = T0;
    const opts = { fineStepSec: 300, fineRetentionHours: 48, coarseStepSec: 3600, coarseRetentionDays: 30, clock: () => now };
    const h = new HistoryStore(dir, opts);
    h.define("cpu.temp", "CPU temperature", "°C");
    h.add("cpu.temp", 50, now);
    h.add("cpu.temp", 60, now + 60_000);
    h.add("cpu.temp", null, now + 120_000); // no data is not zero
    now += 3 * 3600_000;
    h.add("cpu.temp", 70, now);
    const q = h.query("24h");
    expect(q.stepSec).toBe(300);
    const s = q.series.find((x) => x.id === "cpu.temp")!;
    expect(s.t).toHaveLength(288);
    const vals = s.avg.filter((v) => v !== null);
    expect(vals).toEqual([55, 70]);
    expect(s.min[s.avg.indexOf(55)]).toBe(50);
    expect(s.max[s.avg.indexOf(55)]).toBe(60);
    expect(s.avg.filter((v) => v === null).length).toBe(286);
    h.save();
    const h2 = new HistoryStore(dir, opts);
    h2.load();
    expect(h2.query("24h").series[0]!.avg.filter((v) => v !== null)).toEqual([55, 70]);
    expect(h2.query("7d").series[0]!.t).toHaveLength(168);
    expect(h2.query("30d").series[0]!.t).toHaveLength(720);
  });

  it("is bounded: old buckets fall out of the rings", () => {
    let now = T0;
    const h = new HistoryStore(tmp("james-hist2-"), { fineStepSec: 300, fineRetentionHours: 24, coarseStepSec: 3600, coarseRetentionDays: 7, clock: () => now });
    for (let i = 0; i < 24 * 12 * 3; i++) {
      h.add("x", i, now);
      now += 300_000;
    }
    expect(h.memoryBytes()).toBeLessThan(100_000);
    expect(h.query("24h").series[0]!.avg.filter((v) => v !== null).length).toBeLessThanOrEqual(288);
  });

  it("computes availability over a window", () => {
    let now = T0;
    const h = new HistoryStore(tmp("james-hist3-"), { fineStepSec: 300, fineRetentionHours: 48, coarseStepSec: 3600, coarseRetentionDays: 30, clock: () => now });
    for (let i = 0; i < 4; i++) {
      h.add("internet.up", i === 0 ? 0 : 1, now);
      now += 300_000;
    }
    expect(h.availability("internet.up", 24)).toBe(0.75);
    expect(h.availability("nothing", 24)).toBeNull();
  });
});

describe("backup status (read-only)", () => {
  const cfg = (over: Partial<Config["backup"]>) => ConfigSchema.parse({ backup: { enabled: true, ...over } }).backup;

  it("reads a status file and flags failures and overdue backups", () => {
    const d = tmp("james-backup-");
    const f = path.join(d, "status.json");
    fs.writeFileSync(f, JSON.stringify({ lastSuccessAt: new Date(T0 - 3600_000).toISOString(), lastAttemptAt: new Date(T0 - 3600_000).toISOString(), result: "success", remoteVerifiedAt: new Date(T0 - 3000_000).toISOString() }));
    expect(readBackupStatus(cfg({ statusFile: f }), T0)).toMatchObject({ level: "healthy", lastResult: "success", ageSec: 3600, overdue: false, remoteVerifiedAt: new Date(T0 - 3000_000).toISOString() });
    fs.writeFileSync(f, JSON.stringify({ lastSuccessAt: new Date(T0 - 30 * 3600_000).toISOString(), result: "success" }));
    expect(readBackupStatus(cfg({ statusFile: f }), T0)).toMatchObject({ level: "degraded", overdue: true });
    fs.writeFileSync(f, JSON.stringify({ lastSuccessAt: new Date(T0 - 3600_000).toISOString(), lastAttemptAt: new Date(T0).toISOString(), result: "failure", message: "rsync: connection refused" }));
    expect(readBackupStatus(cfg({ statusFile: f }), T0)).toMatchObject({ level: "unhealthy", lastResult: "failure", detail: "rsync: connection refused" });
    expect(readBackupStatus(cfg({ statusFile: path.join(d, "missing.json") }), T0)).toMatchObject({ level: "unknown", detail: expect.stringMatching(/not found/) });
  });

  it("uses the newest matching file of a backup directory", () => {
    const d = tmp("james-backupdir-");
    fs.writeFileSync(path.join(d, "james-2026-12-19.tar.gz"), "x");
    fs.utimesSync(path.join(d, "james-2026-12-19.tar.gz"), new Date(T0 - 7200_000), new Date(T0 - 7200_000));
    fs.writeFileSync(path.join(d, "notes.txt"), "x");
    const s = readBackupStatus(cfg({ directory: d, pattern: "\\.tar\\.gz$" }), T0);
    expect(s).toMatchObject({ level: "healthy", source: "directory", ageSec: 7200, detail: "Newest file: james-2026-12-19.tar.gz" });
  });

  it("is not configured by default and then claims nothing", () => {
    expect(readBackupStatus(ConfigSchema.parse({}).backup, T0)).toMatchObject({ configured: false, level: "unknown" });
  });
});

describe("heartbeat", () => {
  const base = { vesselId: "james-test", version: "0.4.0", health: () => ({ level: "healthy" as const, activeAlarms: 0 }) };

  it("stays off and says so until an endpoint and a token exist", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (u: string) => {
      calls.push(u);
      return new Response("ok");
    }) as unknown as typeof fetch;
    const off = new Heartbeat({ ...base, config: ConfigSchema.parse({}).heartbeat, token: null, fetchImpl });
    expect(off.status().state).toBe("not_configured");
    expect(await off.beat()).toBe(false);
    const noToken = new Heartbeat({ ...base, config: ConfigSchema.parse({ heartbeat: { enabled: true, url: "https://hb.example.org/beat" } }).heartbeat, token: null, fetchImpl });
    expect(noToken.status().state).toBe("not_configured");
    const disabled = new Heartbeat({ ...base, config: ConfigSchema.parse({ heartbeat: { enabled: false, url: "https://hb.example.org/beat" } }).heartbeat, token: "a-long-enough-token-123", fetchImpl });
    expect(disabled.status().state).toBe("disabled");
    expect(await disabled.beat()).toBe(false);
    expect(calls).toEqual([]);
  });

  it("sends a small signed payload and becomes operational only when the receiver was tested", async () => {
    let got: { body: string; headers: http.IncomingHttpHeaders } | null = null;
    const srv = http.createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        got = { body: b, headers: req.headers };
        res.writeHead(204).end();
      });
    });
    const port = await listen(srv);
    cleanups.push(() => close(srv));
    const token = "a-long-enough-token-123";
    const mk = (receiverTested: boolean) => new Heartbeat({ ...base, config: ConfigSchema.parse({ heartbeat: { enabled: true, url: `http://127.0.0.1:${port}/beat`, receiverTested } }).heartbeat, token });
    const hb = mk(false);
    expect(hb.status().state).toBe("pending");
    expect(await hb.beat()).toBe(true);
    expect(hb.status().state).toBe("sending");
    const g = got!;
    expect(g.body.length).toBeLessThan(400);
    const payload = JSON.parse(g.body);
    expect(payload).toMatchObject({ v: 1, vessel: "james-test", version: "0.4.0", health: "healthy", alarms: 0 });
    expect(g.headers.authorization).toBe(`Bearer ${token}`);
    const expected = crypto.createHmac("sha256", token).update(`${g.headers["x-james-timestamp"]}.${g.body}`).digest("hex");
    expect(g.headers["x-james-signature"]).toBe(`sha256=${expected}`);
    const tested = mk(true);
    await tested.beat();
    expect(tested.status().state).toBe("operational");
  });

  it("reports failures without claiming operation", async () => {
    const hb = new Heartbeat({ ...base, config: ConfigSchema.parse({ heartbeat: { enabled: true, url: "http://127.0.0.1:1/beat", receiverTested: true, timeoutSec: 2 } }).heartbeat, token: "a-long-enough-token-123" });
    expect(await hb.beat()).toBe(false);
    expect(hb.status()).toMatchObject({ state: "failing", consecutiveFailures: 1 });
    expect(hb.status().lastError).toBeTruthy();
  });
});

describe("service checks", () => {
  it("distinguishes a running process from a working application", async () => {
    const svc = ConfigSchema.parse({ system: { services: [{ id: "signalk", name: "Signal K", checks: [{ type: "process", name: "signalk-server" }, { type: "http", url: "http://127.0.0.1:1/signalk" }] }] } }).system.services[0]!;
    const ctx = { now: T0, units: new Map(), systemdError: null, processes: new Map([["signalk-server", { pid: 42, startedAt: T0 - 60_000 }]]), sources: new Map(), selfLoopLagMs: null };
    const o = await observeService(svc, ctx);
    expect(o.level).toBe("unhealthy");
    expect(o.summary).toMatch(/^Process is running, but API: Not responding/);
    expect(o.startedAt).toBe(T0 - 60_000);
  });

  it("uses adapter data freshness for Signal K, and reports unknown units as unknown", async () => {
    const svc = ConfigSchema.parse({ system: { services: [{ id: "signalk", name: "Signal K", checks: [{ type: "systemd", unit: "signalk.service" }, { type: "source", source: "signalk", maxSilenceSec: 60 }] }] } }).system.services[0]!;
    const units = new Map([["signalk.service", { unit: "signalk.service", loadState: "loaded", activeState: "active", subState: "running", activeSince: T0 - 3600_000, nRestarts: 1, result: "success" }]]);
    const src = (lastMessageAt: number | null, state: SourceStatus["state"] = "connected") => new Map([["signalk", { id: "signalk", label: "Signal K", state, lastMessageAt, detail: null } as SourceStatus]]);
    const ok = await observeService(svc, { now: T0, units, systemdError: null, processes: new Map(), sources: src(T0 - 5000) as never, selfLoopLagMs: null });
    expect(ok).toMatchObject({ level: "healthy", restarts: 1, startedAt: T0 - 3600_000 });
    const silent = await observeService(svc, { now: T0, units, systemdError: null, processes: new Map(), sources: src(T0 - 300_000) as never, selfLoopLagMs: null });
    expect(silent.level).toBe("degraded");
    expect(silent.summary).toMatch(/no data for 300 s/);
    const none = await observeService(svc, { now: T0, units: new Map(), systemdError: "spawn systemctl ENOENT", processes: new Map(), sources: src(T0 - 1000) as never, selfLoopLagMs: null });
    expect(none.level).toBe("degraded"); // unknown process state is not "healthy"
    expect(none.checks[0]!.level).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// Monitor end to end with fake host readers
// ---------------------------------------------------------------------------

function fakeHost() {
  const h = {
    temp: 50 as number | null,
    usage: 10 as number | null,
    memAvail: 2e9,
    power: { underVoltageNow: false, underVoltageSinceBoot: false, throttledNow: false, throttledSinceBoot: false, frequencyCappedNow: false, softTempLimitNow: false, source: "test" } as ReturnType<typeof collect.powerFlags>,
    disk: 40,
    boot: T0 - 86_400_000,
    units: new Map<string, collect.UnitState>(),
    internet: "up" as "up" | "down",
    tcpCalls: 0,
    route: "eth0" as string | null,
    tailscale: true,
  };
  const readers: Partial<Readers> = {
    cpuUsage: () => h.usage,
    cpuTemp: () => h.temp,
    mem: () => ({ totalBytes: 4e9, availableBytes: h.memAvail, swapTotalBytes: 0, swapFreeBytes: 0 }),
    boot: () => h.boot,
    power: () => h.power,
    storage: (m) => m.map((x) => ({ mount: x.mount, label: x.label, totalBytes: 100e9, freeBytes: (100 - h.disk) * 1e9, usedPct: h.disk })),
    nvme: () => ({ present: false, device: null, model: null, firmware: null, temperatureC: null, state: null, smart: null, detail: null }),
    processes: () => new Map(),
    systemd: async () => ({ states: h.units, error: null }),
    defaultRoute: () => h.route,
    ifaceState: () => "up",
    ifaceHasIPv4: () => true,
    tailscale: () => (h.tailscale ? { iface: "tailscale0", address: "100.87.1.2" } : null),
    tcp: async () => {
      h.tcpCalls++;
      return h.internet === "up" ? { state: "up", detail: null, latencyMs: 12 } : { state: "down", detail: "Timed out", latencyMs: null };
    },
    load1: () => 0.5,
  };
  return { h, readers };
}

function unit(active: string, since: number | null, restarts = 0): collect.UnitState {
  return { unit: "signalk.service", loadState: "loaded", activeState: active, subState: active === "active" ? "running" : "dead", activeSince: since, nRestarts: restarts, result: active === "failed" ? "exit-code" : "success" };
}

function monitorSetup(over: Record<string, unknown> = {}, dir = tmp("james-mon-")) {
  const clock = { now: T0 };
  const config = ConfigSchema.parse({
    signalk: { enabled: false },
    homeassistant: { enabled: false },
    system: { storage: [{ mount: "/", label: "NVMe (root)" }], services: [{ id: "signalk", name: "Signal K", severity: "ALARM", checks: [{ type: "systemd", unit: "signalk.service" }] }], tailscaleInterface: true },
    connectivity: { internet: { targets: [{ host: "1.1.1.1", port: 443 }], intervalSec: 300, downIntervalSec: 60 } },
    notifications: { defaults: { channels: [] } },
    ...over,
  });
  const mapping = resolveMapping(config.mapping ?? {});
  const hub = new DataHub("live", mapping.bindings, { clock: () => clock.now, flushMs: 0 });
  const store = new EventStore(dir, { ...config.notifications.storage, clock: () => clock.now });
  const engine = new NotificationEngine({ store, vesselId: "v", config: config.notifications, adapters: [new InAppChannel()], mode: () => "harbour", clock: () => clock.now });
  const heartbeat = new Heartbeat({ config: config.heartbeat, token: null, vesselId: "v", version: "t", health: () => ({ level: "healthy", activeAlarms: 0 }) });
  const { h, readers } = fakeHost();
  h.units.set("signalk.service", unit("active", T0 - 3600_000));
  const monitor = new ReliabilityMonitor({ config, mapping, dataDir: dir, hub, engine, heartbeat, mode: () => "harbour", version: "t", vesselId: "v", clock: () => clock.now, readers });
  return { clock, config, hub, engine, store, monitor, h, dir, mapping };
}

describe("reliability monitor", () => {
  it("reports unknown before the first check, then healthy only with evidence", async () => {
    const m = monitorSetup();
    m.monitor.start(false);
    expect(m.monitor.overview().overall.level).toBe("unknown");
    await m.monitor.tick();
    const o = m.monitor.overview();
    expect(o.system!.level).toBe("healthy");
    expect(o.services[0]).toMatchObject({ id: "signalk", level: "healthy", restarts: 0 });
    expect(o.connectivity.find((l) => l.id === "internet")).toMatchObject({ state: "up", level: "healthy" });
    expect(o.connectivity.find((l) => l.id === "planned-cellular")).toMatchObject({ planned: true, state: "not_configured" });
    expect(o.overall.level).toBe("healthy");
    expect(o.lastHealthyAt).not.toBeNull();
  });

  it("marks everything stale when checks stop running", async () => {
    const m = monitorSetup();
    m.monitor.start(false);
    await m.monitor.tick();
    m.clock.now += 10 * 60_000;
    const o = m.monitor.overview();
    expect(o.overall.level).toBe("stale");
    expect(o.services[0]!.level).toBe("stale");
    expect(o.overall.headline).toMatch(/out of date/);
  });

  it("detects a service failure after the debounce and its recovery", async () => {
    const m = monitorSetup();
    m.monitor.start(false);
    await m.monitor.tick();
    m.h.units.set("signalk.service", unit("failed", null));
    m.clock.now += 60_000;
    await m.monitor.tick();
    expect(m.monitor.overview().services[0]!.level).toBe("unhealthy");
    expect(m.engine.activeAlarms()).toHaveLength(0); // still inside the 120 s debounce
    m.clock.now += 60_000;
    await m.monitor.tick();
    m.clock.now += 60_000;
    await m.monitor.tick();
    const [a] = m.engine.activeAlarms();
    expect(a).toMatchObject({ type: "service.down", severity: "ALARM", title: "Signal K is not working" });
    expect(a!.createdAt).toBe(new Date(T0 + 60_000).toISOString()); // first observed, not when the debounce ended
    expect(m.monitor.overview().overall.level).toBe("unhealthy");
    expect(m.monitor.overview().services[0]!.failures24h).toBe(1);
    // Recovery: systemd restarted it.
    m.h.units.set("signalk.service", unit("active", m.clock.now, 1));
    m.clock.now += 60_000;
    await m.monitor.tick();
    m.clock.now += 60_000;
    await m.monitor.tick();
    expect(m.engine.activeAlarms()).toHaveLength(0);
    const types = m.engine.list({ scope: "timeline" }).map((e) => e.type);
    expect(types).toContain("service.restarted");
    expect(m.monitor.overview().services[0]!.lastRestartAt).not.toBeNull();
  });

  it("records internet loss and recovery with low-bandwidth checks", async () => {
    const m = monitorSetup();
    m.monitor.start(false);
    await m.monitor.tick();
    expect(m.h.tcpCalls).toBe(1);
    m.clock.now += 60_000;
    await m.monitor.tick();
    expect(m.h.tcpCalls).toBe(1); // next check only after intervalSec (300 s)
    m.h.internet = "down";
    m.clock.now += 300_000;
    await m.monitor.tick();
    m.clock.now += 60_000;
    await m.monitor.tick(); // rechecked faster while down
    expect(m.h.tcpCalls).toBe(3);
    expect(m.engine.activeAlarms().map((e) => e.type)).toEqual(["connectivity.internet_lost"]);
    m.h.internet = "up";
    m.clock.now += 60_000;
    await m.monitor.tick();
    m.clock.now += 60_000;
    await m.monitor.tick();
    expect(m.engine.activeAlarms()).toHaveLength(0);
    expect(m.monitor.overview().connectivity.find((l) => l.id === "internet")!.losses24h).toBe(1);
    expect(m.monitor.overhead().internetBytesEstimate).toBe(m.h.tcpCalls * 400);
  });

  it("raises one alarm, not two, when tailscaled is down and the VPN link is down with it", async () => {
    const m = monitorSetup({
      reliability: { debounceSec: 0 },
      system: { storage: [{ mount: "/", label: "root" }], tailscaleInterface: true, services: [{ id: "tailscale", name: "Tailscale", checks: [{ type: "systemd", unit: "tailscaled.service" }] }] },
    });
    m.h.units.set("tailscaled.service", { ...unit("failed", null), unit: "tailscaled.service" });
    m.h.tailscale = false;
    m.monitor.start(false);
    await m.monitor.tick();
    expect(m.engine.activeAlarms().map((e) => e.type)).toEqual(["service.down"]);
    // Daemon back but still not connected: now the link alarm is the remaining problem.
    m.h.units.set("tailscaled.service", { ...unit("active", m.clock.now), unit: "tailscaled.service" });
    m.clock.now += 1000;
    await m.monitor.tick();
    expect(m.engine.activeAlarms().map((e) => e.type)).toEqual(["connectivity.tailscale_lost"]);
  });

  it("applies hysteresis to the CPU temperature alarm", async () => {
    const m = monitorSetup({ reliability: { debounceSec: 0 } });
    m.monitor.start(false);
    m.h.temp = 76;
    await m.monitor.tick();
    expect(m.engine.activeAlarms()[0]).toMatchObject({ type: "system.cpu_temperature", severity: "WARNING" });
    m.h.temp = 83;
    m.clock.now += 60_000;
    await m.monitor.tick();
    expect(m.engine.activeAlarms()[0]!.severity).toBe("ALARM");
    m.h.temp = 73; // below 75 but within the 4 °C hysteresis
    m.clock.now += 60_000;
    await m.monitor.tick();
    expect(m.engine.activeAlarms()).toHaveLength(1);
    m.h.temp = 70;
    m.clock.now += 60_000;
    await m.monitor.tick();
    expect(m.engine.activeAlarms()).toHaveLength(0);
  });

  it("raises under-voltage at once and low disk space with severity", async () => {
    const m = monitorSetup({ reliability: { debounceSec: 0 } });
    m.monitor.start(false);
    m.h.power = { ...m.h.power, underVoltageNow: true, underVoltageSinceBoot: true };
    m.h.disk = 96;
    await m.monitor.tick();
    const types = m.engine.activeAlarms().map((e) => [e.type, e.severity]);
    expect(types).toContainEqual(["power.undervoltage", "ALARM"]);
    expect(types).toContainEqual(["storage.low_space", "ALARM"]);
    expect(m.monitor.overview().system!.power.level).toBe("unhealthy");
  });

  it("records boot, restart and unclean-shutdown events across restarts", async () => {
    const a = monitorSetup();
    a.monitor.start(false);
    await a.monitor.tick();
    await a.monitor.stop(); // clean
    const b = monitorSetup({}, a.dir);
    b.monitor.start(false);
    expect(b.engine.list({ scope: "timeline" }).map((e) => e.type)).toContain("james.restart");
    // No stop() → unclean; then the host reboots.
    const c = monitorSetup({}, a.dir);
    c.h.boot = T0 + 1000;
    c.monitor.start(false);
    const boot = c.engine.list({ scope: "timeline" }).find((e) => e.type === "system.boot")!;
    expect(boot.message).toMatch(/did not shut down cleanly/);
  });

  it("restores alarms after a restart and clears them when the condition is gone", async () => {
    const a = monitorSetup({ reliability: { debounceSec: 0 } });
    a.monitor.start(false);
    a.h.units.set("signalk.service", unit("failed", null));
    await a.monitor.tick();
    expect(a.engine.activeAlarms()).toHaveLength(1);
    const b = monitorSetup({ reliability: { debounceSec: 0 } }, a.dir);
    b.monitor.start(false);
    expect(b.engine.activeAlarms()).toHaveLength(1);
    await b.monitor.tick(); // healthy again
    b.clock.now += 1;
    await b.monitor.tick();
    expect(b.engine.activeAlarms()).toHaveLength(0);
  });

  it("expires alarms whose rule no longer exists after a configuration change", async () => {
    const a = monitorSetup({ reliability: { debounceSec: 0 } });
    a.monitor.start(false);
    a.h.units.set("signalk.service", unit("failed", null));
    await a.monitor.tick();
    const b = monitorSetup({ reliability: { debounceSec: 0 }, system: { storage: [{ mount: "/", label: "root" }], services: [] } }, a.dir);
    b.monitor.start(false);
    await b.monitor.tick();
    expect(b.engine.activeAlarms()).toHaveLength(0);
    expect(b.engine.list({ scope: "timeline" }).find((e) => e.type === "service.down")!.resolution).toBe("expired");
  });

  it("does not rewrite its state file on every check when nothing changed", async () => {
    const m = monitorSetup();
    m.monitor.start(false);
    await m.monitor.tick();
    m.clock.now += 60_000;
    await m.monitor.tick(); // first-check changes are flushed at most once a minute
    const after1 = m.monitor.overhead().stateWrites;
    for (let i = 0; i < 10; i++) {
      m.clock.now += 60_000;
      await m.monitor.tick();
    }
    expect(m.monitor.overhead().stateWrites - after1).toBe(0);
  });

  it("keeps history only for real measurements", async () => {
    const m = monitorSetup();
    m.monitor.start(false);
    m.h.temp = null;
    await m.monitor.tick();
    const q = m.monitor.historyQuery("24h");
    expect(q.series.find((s) => s.id === "cpu.temp")).toBeUndefined();
    expect(q.series.find((s) => s.id === "services.up")!.avg.filter((v) => v !== null)).toEqual([1]);
    expect(q.series.find((s) => s.id === "internet.up")!.avg.filter((v) => v !== null)).toEqual([1]);
  });
});

describe("vessel data rules", () => {
  const anchorSetup = () => {
    const m = monitorSetup({ signalk: { enabled: true }, rules: { gps: { graceSec: 0 } }, system: { storage: [{ mount: "/", label: "root" }], services: [] } });
    m.hub.setSource({ id: "signalk", label: "Signal K", state: "connected", lastMessageAt: T0, detail: null });
    return m;
  };

  it("turns a Signal K anchor alarm into an ALARM event and clears it on normal", async () => {
    const m = anchorSetup();
    m.monitor.start(false);
    m.hub.ingest("signalk", [{ id: "navigation.position", value: { latitude: 52, longitude: 4 }, ref: "navigation.position", sourceTime: T0, status: "ok" }]);
    m.hub.ingest("signalk", [{ id: "notifications.navigation.anchor", value: { state: "alarm", message: "Anchor dragging" }, ref: "notifications.navigation.anchor", sourceTime: T0, status: "ok" }]);
    await m.monitor.tick();
    expect(m.engine.activeAlarms()[0]).toMatchObject({ type: "anchor.alarm", severity: "ALARM", category: "anchor", simulated: false });
    m.clock.now += 1000;
    m.hub.ingest("signalk", [{ id: "notifications.navigation.anchor", value: { state: "normal", message: "" }, ref: "notifications.navigation.anchor", sourceTime: m.clock.now, status: "ok" }]);
    m.hub.ingest("signalk", [{ id: "navigation.position", value: { latitude: 52, longitude: 4.0001 }, ref: "navigation.position", sourceTime: m.clock.now, status: "ok" }]);
    await m.monitor.tick();
    expect(m.engine.activeAlarms()).toHaveLength(0);
  });

  it("never reacts to the demo feed", async () => {
    const m = anchorSetup();
    m.monitor.start(false);
    const demoHub = new DataHub("demo", m.hub.bindings, { flushMs: 0 });
    demoHub.ingest("signalk", [{ id: "notifications.navigation.anchor", value: { state: "emergency" }, ref: "x", sourceTime: T0, status: "ok" }]);
    m.hub.ingest("signalk", [{ id: "navigation.position", value: { latitude: 52, longitude: 4 }, ref: "navigation.position", sourceTime: T0, status: "ok" }]);
    await m.monitor.tick();
    expect(m.engine.activeAlarms().filter((e) => e.category === "anchor")).toHaveLength(0);
  });

  it("raises missing GPS with the severity of the vessel mode, only while Signal K is connected", async () => {
    const m = anchorSetup();
    m.monitor.start(false);
    m.clock.now += 1000;
    await m.monitor.tick();
    expect(m.engine.activeAlarms()[0]).toMatchObject({ type: "gps.missing", severity: "INFO" }); // harbour
    m.engine.resolve("rule:gps.missing");
    m.hub.setSource({ id: "signalk", label: "Signal K", state: "disconnected", lastMessageAt: T0, detail: "down" });
    const n = m.engine.list({ scope: "timeline" }).length;
    m.clock.now += 1000;
    await m.monitor.tick();
    expect(m.engine.list({ scope: "timeline" }).length).toBe(n);
  });

  it("leaves battery and charging rules inactive without live data, and never claims confirmed shore power loss", async () => {
    const m = monitorSetup({
      signalk: { enabled: true },
      rules: { battery: { enabled: true, debounceSec: 0 }, charging: { enabled: true, debounceSec: 60 }, gps: { enabled: false } },
      mapping: { signalk: { useStandardPaths: true, metrics: { "energy.battery.house.voltage": { path: "electrical.batteries.house.voltage" }, "energy.battery.house.current": { path: "electrical.batteries.house.current" } }, exclude: ["energy.shore.connected"] } },
      system: { storage: [{ mount: "/", label: "root" }], services: [] },
    });
    m.hub.setSource({ id: "signalk", label: "Signal K", state: "connected", lastMessageAt: T0, detail: null });
    m.monitor.start(false);
    await m.monitor.tick();
    expect(m.engine.activeAlarms()).toHaveLength(0);
    m.hub.ingest("signalk", [
      { id: "energy.battery.house.voltage", value: 11.5, ref: "v", sourceTime: m.clock.now, status: "ok" },
      { id: "energy.battery.house.current", value: -6, ref: "c", sourceTime: m.clock.now, status: "ok" },
    ]);
    await m.monitor.tick();
    expect(m.engine.activeAlarms().map((e) => [e.type, e.severity])).toEqual([["battery.low", "ALARM"]]);
    m.clock.now += 61_000;
    m.hub.ingest("signalk", [
      { id: "energy.battery.house.voltage", value: 11.4, ref: "v", sourceTime: m.clock.now, status: "ok" },
      { id: "energy.battery.house.current", value: -6.5, ref: "c", sourceTime: m.clock.now, status: "ok" },
    ]);
    await m.monitor.tick();
    const charging = m.engine.activeAlarms().find((e) => e.type === "charging.probably_lost")!;
    expect(charging.title).toMatch(/probably/);
    expect(charging.message).toMatch(/not a confirmed shore power loss/);
    expect(charging.context.confirmed).toBe(false);
  });
});
