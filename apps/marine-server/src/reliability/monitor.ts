import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  atLeast,
  combineHealth,
  severityRank,
  thresholdLevel,
  type AttentionItem,
  type BackupStatus,
  type ConnectivityLink,
  type HealthLevel,
  type HistoryRange,
  type HistoryResponse,
  type ReliabilityOverview,
  type ServiceStatus,
  type SourceId,
  type SystemStatus,
  type UplinkState,
  type VesselMode,
} from "@james/marine";
import type { Config, ResolvedMapping, ServiceProbe } from "@james/marine/schema";
import type { DataHub } from "../hub.js";
import { writeJsonAtomic } from "../persist.js";
import { probeTcp } from "../probes.js";
import { silentLogger, type Logger } from "../adapters/common.js";
import { fmtDuration, type NotificationEngine, type RaiseInput } from "../notify/engine.js";
import { readBackupStatus } from "./backup.js";
import { observeService, toChecks, type ServiceObservation } from "./checks.js";
import * as collect from "./collect.js";
import { Conditions } from "./conditions.js";
import type { Heartbeat } from "./heartbeat.js";
import { HistoryStore } from "./history.js";
import { evaluateDataRules } from "./rules.js";

/** Host readers, injectable so tests can simulate a failing host without touching one. */
export interface Readers {
  cpuUsage: () => number | null;
  cpuTemp: () => number | null;
  mem: () => collect.MemInfo;
  boot: () => number | null;
  power: () => ReturnType<typeof collect.powerFlags>;
  storage: (mounts: { mount: string; label: string }[]) => ReturnType<typeof collect.storage>;
  nvme: (controller?: string) => ReturnType<typeof collect.nvmeInfo>;
  processes: (names: Set<string>, boot: number | null) => Map<string, collect.ProcessInfo>;
  systemd: (units: string[], boot: number | null) => Promise<{ states: Map<string, collect.UnitState>; error: string | null }>;
  defaultRoute: () => string | null;
  ifaceState: (name: string) => string | null;
  ifaceHasIPv4: (name: string) => boolean;
  tailscale: () => { iface: string; address: string } | null;
  tcp: (host: string, port: number, timeoutMs: number) => Promise<{ state: "up" | "down" | "unknown"; detail: string | null; latencyMs: number | null }>;
  load1: () => number | null;
}

export function defaultReaders(): Readers {
  const cpu = new collect.CpuMeter();
  return {
    cpuUsage: () => cpu.sample(),
    cpuTemp: () => collect.cpuTemperatureC(),
    mem: () => collect.memInfo(),
    boot: () => collect.bootTime(),
    power: () => collect.powerFlags(),
    storage: (m) => collect.storage(m),
    nvme: (c) => collect.nvmeInfo(c),
    processes: (n, b) => collect.findProcesses(n, b),
    systemd: (u, b) => collect.systemdShow(u, b),
    defaultRoute: () => collect.defaultRouteInterface(),
    ifaceState: (n) => collect.interfaceState(n),
    ifaceHasIPv4: (n) => collect.interfaceHasIPv4(n),
    tailscale: () => collect.tailscaleAddress(),
    tcp: (h, p, t) => probeTcp(h, p, t),
    load1: () => os.loadavg()[0] ?? null,
  };
}

export interface MonitorOptions {
  config: Config;
  mapping: ResolvedMapping;
  dataDir: string;
  hub: DataHub;
  engine: NotificationEngine;
  heartbeat: Heartbeat;
  mode: () => VesselMode;
  version: string;
  vesselId: string;
  clock?: () => number;
  log?: Logger;
  readers?: Partial<Readers>;
}

interface ServiceState {
  startedAt: number | null;
  restarts: number | null;
  lastHealthyAt: number | null;
  lastRestartAt: number | null;
  failures: number[];
  level: HealthLevel | null;
}

interface LinkState {
  state: UplinkState;
  since: number | null;
  lastUpAt: number | null;
  losses: number[];
}

interface PersistedState {
  version: 1;
  bootAt: number | null;
  startedAt: number;
  cleanShutdown: boolean;
  lastTickAt: number | null;
  services: Record<string, ServiceState>;
  links: Record<string, LinkState>;
  backupLastSuccessAt: string | null;
  underVoltageBootNotified: number | null;
}

export interface MonitorStats {
  ticks: number;
  lastTickMs: number | null;
  avgTickMs: number | null;
  internetProbes: number;
  internetBytesEstimate: number;
  historyFileBytes: number;
  historyWrites: number;
  historyMemoryBytes: number;
  stateWrites: number;
}

const DAY = 86_400_000;
/** Rough bytes of one TCP connect + close (SYN, SYN-ACK, ACK, FIN/ACK both ways, IPv4). */
const TCP_PROBE_BYTES = 400;

/**
 * The reliability monitor: samples the host, services and connectivity on a
 * fixed interval, keeps history, turns transitions into events and rules into
 * alarms, and serves the dashboard overview. Read-only towards the system.
 */
export class ReliabilityMonitor {
  readonly history: HistoryStore;
  private readonly r: Readers;
  private readonly clock: () => number;
  private readonly log: Logger;
  private readonly conditions = new Conditions();
  private readonly stateFile: string;
  private state: PersistedState;
  private timer: NodeJS.Timeout | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;
  private readonly loopLag = new collect.LoopLag();
  private ticking: Promise<void> | null = null;
  private lastOverview: ReliabilityOverview | null = null;
  private lastTickAt: number | null = null;
  private lastHealthyAt: number | null = null;
  private internet: { at: number; state: UplinkState; detail: string | null; latencyMs: number | null } | null = null;
  private stateDirty = false;
  private lastStateWrite = 0;
  private firstTickDone = false;
  private readonly startedAt: number;
  private tickDurations: number[] = [];
  readonly stats: MonitorStats = { ticks: 0, lastTickMs: null, avgTickMs: null, internetProbes: 0, internetBytesEstimate: 0, historyFileBytes: 0, historyWrites: 0, historyMemoryBytes: 0, stateWrites: 0 };

  constructor(private readonly o: MonitorOptions) {
    this.r = { ...defaultReaders(), ...o.readers };
    this.clock = o.clock ?? Date.now;
    this.log = o.log ?? silentLogger;
    this.startedAt = this.clock();
    const h = o.config.reliability.history;
    this.history = new HistoryStore(o.dataDir, { ...h, clock: this.clock, log: this.log });
    this.stateFile = path.join(o.dataDir, "reliability-state.json");
    this.state = { version: 1, bootAt: null, startedAt: this.startedAt, cleanShutdown: false, lastTickAt: null, services: {}, links: {}, backupLastSuccessAt: null, underVoltageBootNotified: null };
  }

  private get cfg(): Config {
    return this.o.config;
  }

  private services(): ServiceProbe[] {
    return this.cfg.system.services.filter((s) => s.monitor !== false);
  }

  private internetTargets(): { host: string; port: number }[] {
    const t = this.cfg.connectivity.internet.targets;
    if (t.length) return t;
    return this.cfg.system.internetProbe ? [this.cfg.system.internetProbe] : [];
  }

  // --- lifecycle ------------------------------------------------------------

  /** Load state, record boot/restart events and (with `timers`) start the check cycle. */
  start(timers = true): void {
    const now = this.clock();
    let prev: PersistedState | null = null;
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as PersistedState;
      if (raw && raw.version === 1) prev = raw;
    } catch {
      prev = null;
    }
    const bootAt = this.r.boot();
    if (prev) {
      this.state.services = prev.services ?? {};
      this.state.links = prev.links ?? {};
      this.state.backupLastSuccessAt = prev.backupLastSuccessAt ?? null;
      this.state.underVoltageBootNotified = prev.underVoltageBootNotified ?? null;
    }
    this.state.bootAt = bootAt;
    this.recordStartEvents(prev, bootAt, now);

    // Alarms that survived a restart: their conditions start out raised, so they clear normally.
    for (const e of this.o.engine.activeAlarms()) {
      if (e.dedupKey.startsWith("rel:") || e.dedupKey.startsWith("rule:")) this.conditions.restore(e.dedupKey, Date.parse(e.createdAt));
    }
    this.defineSeries();
    this.history.load();
    this.writeState(true);

    if (!this.cfg.reliability.enabled || !timers) return;
    this.loopLag.start();
    const every = this.cfg.reliability.sampleIntervalSec * 1000;
    this.firstTimer = setTimeout(() => void this.tick(), 3000);
    this.firstTimer.unref?.();
    this.timer = setInterval(() => void this.tick(), every);
    this.timer.unref?.();
    this.persistTimer = setInterval(() => this.persist(), this.cfg.reliability.history.persistIntervalSec * 1000);
    this.persistTimer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.timer) clearInterval(this.timer);
    if (this.persistTimer) clearInterval(this.persistTimer);
    this.loopLag.stop();
    await this.ticking?.catch(() => {});
    this.history.save();
    this.state.cleanShutdown = true;
    this.writeState(true);
  }

  private persist(): void {
    this.history.save();
    this.writeState(true);
  }

  private writeState(force = false): void {
    if (!force && (!this.stateDirty || this.clock() - this.lastStateWrite < 60_000)) return;
    this.state.lastTickAt = this.lastTickAt;
    try {
      writeJsonAtomic(this.stateFile, this.state);
      this.stats.stateWrites++;
      this.stateDirty = false;
      this.lastStateWrite = this.clock();
    } catch (err) {
      this.log.warn({ area: "reliability", error: (err as Error).message }, "Could not save reliability state");
    }
  }

  private recordStartEvents(prev: PersistedState | null, bootAt: number | null, now: number): void {
    const base = { source: "reliability.monitor", category: "system" as const, subject: { kind: "system" as const, id: "host", label: os.hostname() }, link: "/reliability" };
    const lastSeen = prev?.lastTickAt ? new Date(prev.lastTickAt).toISOString() : null;
    if (prev && bootAt !== null && prev.bootAt !== null && Math.abs(bootAt - prev.bootAt) > 60_000) {
      const gap = prev.lastTickAt ? Math.round((bootAt - prev.lastTickAt) / 1000) : null;
      this.o.engine.record({
        ...base,
        dedupKey: `rel:system.boot:${bootAt}`,
        type: "system.boot",
        severity: "INFO",
        title: "Boat server started",
        message: `The Raspberry Pi booted at ${new Date(bootAt).toISOString().slice(0, 16).replace("T", " ")} UTC.${lastSeen ? ` James was last running at ${lastSeen.slice(0, 16).replace("T", " ")} UTC${gap !== null && gap > 0 ? ` (${fmtDuration(gap)} earlier)` : ""}.` : ""}${prev.cleanShutdown ? "" : " The previous run did not shut down cleanly (power loss or crash?)."}`,
        context: { bootAt: new Date(bootAt).toISOString(), lastSeenAt: lastSeen, cleanShutdown: prev.cleanShutdown },
        at: bootAt,
      });
    } else if (prev) {
      this.o.engine.record({
        ...base,
        dedupKey: `rel:james.restart:${now}`,
        type: prev.cleanShutdown ? "james.restart" : "james.crash",
        severity: prev.cleanShutdown ? "INFO" : "WARNING",
        title: prev.cleanShutdown ? "James interface restarted" : "James interface stopped unexpectedly",
        message: prev.cleanShutdown
          ? "The James interface was restarted (the boat server kept running)."
          : `The James interface stopped without shutting down cleanly and was started again${lastSeen ? `; last check before that at ${lastSeen.slice(0, 16).replace("T", " ")} UTC` : ""}.`,
        context: { lastSeenAt: lastSeen },
        subject: { kind: "service", id: "james", label: "James Interface" },
      });
    } else {
      this.o.engine.record({ ...base, dedupKey: "rel:monitoring.started", type: "monitoring.started", severity: "INFO", title: "Reliability monitoring started", message: "James started recording health history and reliability events on this boat server.", context: {} });
    }
  }

  private defineSeries(): void {
    const h = this.history;
    h.define("cpu.usage", "CPU usage", "%");
    h.define("cpu.temp", "CPU temperature", "°C");
    h.define("memory.used", "Memory used", "%");
    h.define("swap.used", "Swap used", "%");
    h.define("internet.up", "Internet available", "ratio");
    h.define("services.up", "Services available", "ratio");
    for (const m of this.cfg.system.storage) h.define(`disk:${m.mount}`, `${m.label} used`, "%");
    for (const s of this.services()) h.define(`service:${s.id}`, `${s.name} available`, "ratio");
  }

  // --- sampling -------------------------------------------------------------

  /** One full check cycle. Exposed for tests; runs one at a time. */
  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = this.doTick()
      .catch((err) => this.log.warn({ area: "reliability", error: (err as Error).message }, "Reliability check failed"))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async doTick(): Promise<void> {
    const t0 = Date.now();
    const now = this.clock();
    const cfg = this.cfg;
    const th = cfg.reliability.thresholds;
    const bootAt = this.r.boot();

    // System
    const usage = this.r.cpuUsage();
    const temp = this.r.cpuTemp();
    const mem = this.r.mem();
    const power = this.r.power();
    const disks = this.r.storage(cfg.system.storage);
    const nvme = this.r.nvme(cfg.reliability.nvmeController);
    const memPct = mem.totalBytes && mem.availableBytes !== null ? ((mem.totalBytes - mem.availableBytes) / mem.totalBytes) * 100 : null;
    const swapUsed = mem.swapTotalBytes !== null && mem.swapFreeBytes !== null ? mem.swapTotalBytes - mem.swapFreeBytes : null;
    const swapPct = mem.swapTotalBytes ? (swapUsed! / mem.swapTotalBytes) * 100 : null;
    const tempLevel = thresholdLevel(temp, th.cpuTempC.warn, th.cpuTempC.crit);
    const usageLevel = usage === null ? "unknown" : usage >= th.cpuUsagePct.warn ? "degraded" : "healthy";
    const memLevel = thresholdLevel(memPct, th.memoryPct.warn, th.memoryPct.crit);
    const swapLevel: HealthLevel = !mem.swapTotalBytes ? "healthy" : thresholdLevel(swapPct, th.swapPct.warn, th.swapPct.crit);
    const storage = cfg.system.storage.map((m) => {
      const d = disks.find((x) => x.mount === m.mount);
      return d ? { ...d, level: thresholdLevel(d.usedPct, th.diskPct.warn, th.diskPct.crit) } : { mount: m.mount, label: m.label, totalBytes: 0, freeBytes: 0, usedPct: 0, level: "unknown" as HealthLevel };
    });
    const powerLevel: HealthLevel = power.underVoltageNow === null ? "unknown" : power.underVoltageNow ? "unhealthy" : power.throttledNow || power.underVoltageSinceBoot ? "degraded" : "healthy";
    let nvmeLevel: HealthLevel = "unknown";
    if (nvme.present) {
      nvmeLevel = nvme.state && nvme.state !== "live" ? "degraded" : nvme.temperatureC !== null ? thresholdLevel(nvme.temperatureC, th.nvmeTempC.warn, th.nvmeTempC.crit) : "healthy";
    }
    const mem2 = process.memoryUsage();
    // Components without any data source on this host (no thermal zone, not a Pi, no NVMe)
    // are shown as "not available" and left out of the verdict; a source that fails counts.
    const systemLevels: HealthLevel[] = [usageLevel === "unknown" ? "healthy" : usageLevel, memLevel, swapLevel, ...storage.map((s) => s.level)];
    if (temp !== null || fs.existsSync("/sys/class/thermal/thermal_zone0")) systemLevels.push(tempLevel);
    if (power.source) systemLevels.push(powerLevel);
    if (nvme.present) systemLevels.push(nvmeLevel);
    const system: SystemStatus = {
      level: combineHealth(systemLevels),
      hostname: os.hostname(),
      model: collect.readText("/proc/device-tree/model")?.replace(/\0/g, "") ?? null,
      bootAt: bootAt ? new Date(bootAt).toISOString() : null,
      hostUptimeSec: bootAt ? Math.round((now - bootAt) / 1000) : null,
      jamesStartedAt: new Date(this.startedAt).toISOString(),
      jamesUptimeSec: Math.round((now - this.startedAt) / 1000),
      cpu: { usagePct: usage, temperatureC: temp, load1: this.r.load1(), cores: os.cpus().length, level: combineHealth([tempLevel === "unknown" && temp === null ? "healthy" : tempLevel, usageLevel === "unknown" ? "healthy" : usageLevel]), tempLevel },
      memory: { totalBytes: mem.totalBytes, availableBytes: mem.availableBytes, usedPct: memPct, level: memLevel },
      swap: { totalBytes: mem.swapTotalBytes, usedBytes: swapUsed, usedPct: swapPct, level: swapLevel },
      storage,
      power: { ...power, level: powerLevel },
      nvme: { ...nvme, level: nvmeLevel },
      james: { rssBytes: mem2.rss, heapUsedBytes: mem2.heapUsed, cpuPct: null, eventLoopLagMs: this.loopLag.value },
    };

    // Services
    const svcs = this.services();
    const units = svcs.flatMap((s) => toChecks(s).flatMap((c) => (c.type === "systemd" ? [c.unit] : [])));
    const procNames = new Set(svcs.flatMap((s) => toChecks(s).flatMap((c) => (c.type === "process" ? [c.name] : []))));
    const sd = units.length ? await this.r.systemd(units, bootAt) : { states: new Map(), error: null };
    const procs = this.r.processes(procNames, bootAt);
    const sources = new Map(this.o.hub.sources) as Map<SourceId, import("@james/marine").SourceStatus>;
    const ctx = { now, units: sd.states, systemdError: sd.error, processes: procs, sources, selfLoopLagMs: this.loopLag.value };
    const observed = await Promise.all(svcs.map(async (s) => [s, await observeService(s, ctx)] as const));
    const services = observed.map(([s, obs]) => this.trackService(s, obs, now));

    // Connectivity
    const connectivity = await this.connectivity(now);

    // Backup and heartbeat
    const backup = readBackupStatus(cfg.backup, now);
    const heartbeat = this.o.heartbeat.status();

    // History (only real measurements; unknown is not recorded as zero)
    const h = this.history;
    h.add("cpu.usage", usage, now);
    h.add("cpu.temp", temp, now);
    h.add("memory.used", memPct, now);
    if (mem.swapTotalBytes) h.add("swap.used", swapPct, now);
    for (const s of storage) if (s.totalBytes) h.add(`disk:${s.mount}`, s.usedPct, now);
    const inet = connectivity.find((l) => l.id === "internet");
    if (inet && (inet.state === "up" || inet.state === "down")) h.add("internet.up", inet.state === "up" ? 1 : 0, now);
    const known = services.filter((s) => s.level !== "unknown" && s.level !== "stale");
    for (const s of known) h.add(`service:${s.id}`, s.level === "unhealthy" ? 0 : 1, now);
    if (known.length) h.add("services.up", known.filter((s) => s.level !== "unhealthy").length / known.length, now);

    // Rules → events
    const seen = new Set<string>();
    this.systemRules(system, now, seen);
    this.serviceRules(services, now, seen);
    this.linkRules(connectivity, services, now, seen);
    this.backupRules(backup, now, seen);
    this.heartbeatRules(heartbeat, now, seen);
    if (bootAt !== null && power.underVoltageSinceBoot && !power.underVoltageNow && this.state.underVoltageBootNotified !== bootAt) {
      this.state.underVoltageBootNotified = bootAt;
      this.stateDirty = true;
      this.o.engine.record({
        dedupKey: `rel:power.uv-since-boot:${bootAt}`,
        type: "power.undervoltage_since_boot",
        category: "power",
        severity: "WARNING",
        title: "Under-voltage occurred since boot",
        message: "The Raspberry Pi firmware reports that the supply voltage dropped too low at some point since the last boot. Check the power supply and cabling.",
        source: "reliability.monitor",
        subject: { kind: "system", id: "power", label: "Power supply" },
        link: "/reliability",
        context: { source: power.source },
      });
    }
    evaluateDataRules({ hub: this.o.hub, metrics: this.o.mapping.metrics, rules: cfg.rules, mode: this.o.mode(), engine: this.o.engine, conditions: this.conditions, now, startedAt: this.startedAt, defaultDebounceMs: cfg.reliability.debounceSec * 1000, seen });
    if (!this.firstTickDone) {
      this.firstTickDone = true;
      for (const e of this.o.engine.activeAlarms()) {
        if ((e.dedupKey.startsWith("rel:") || e.dedupKey.startsWith("rule:")) && !seen.has(e.dedupKey)) {
          this.o.engine.resolve(e.dedupKey, { resolution: "expired", message: "No longer monitored (configuration changed)." });
          this.conditions.forget(e.dedupKey);
        }
      }
    }

    // Overview
    this.lastTickAt = this.clock();
    this.lastOverview = this.buildOverview({ system, services, connectivity, backup, heartbeat });
    if (this.lastOverview.overall.level === "healthy") {
      this.lastHealthyAt = this.lastTickAt;
      this.lastOverview.lastHealthyAt = new Date(this.lastTickAt).toISOString();
    }
    this.writeState();

    const ms = Date.now() - t0;
    this.stats.ticks++;
    this.stats.lastTickMs = ms;
    this.tickDurations = [...this.tickDurations.slice(-59), ms];
    this.stats.avgTickMs = Math.round((this.tickDurations.reduce((a, b) => a + b, 0) / this.tickDurations.length) * 10) / 10;
  }

  private trackService(s: ServiceProbe, obs: ServiceObservation, now: number): ServiceStatus {
    const st: ServiceState = (this.state.services[s.id] ??= { startedAt: null, restarts: null, lastHealthyAt: null, lastRestartAt: null, failures: [], level: null });
    // Restart detection: the process/unit start time moved, or systemd counted another restart.
    const moved = obs.startedAt !== null && st.startedAt !== null && Math.abs(obs.startedAt - st.startedAt) > 5000;
    const counted = obs.restarts !== null && st.restarts !== null && obs.restarts > st.restarts;
    if (moved || counted) {
      st.lastRestartAt = obs.startedAt ?? now;
      this.o.engine.record({
        dedupKey: `rel:service.restart:${s.id}`,
        type: "service.restarted",
        category: "service",
        severity: "INFO",
        title: `${s.name} restarted`,
        message: `${s.name} was (re)started${obs.startedAt ? ` at ${new Date(obs.startedAt).toISOString().slice(11, 19)} UTC` : ""}${counted ? ` — automatic restart #${obs.restarts} by systemd` : ""}.`,
        source: "reliability.services",
        subject: { kind: "service", id: s.id, label: s.name },
        link: `/reliability#service-${s.id}`,
        context: { restarts: obs.restarts, startedAt: obs.startedAt ? new Date(obs.startedAt).toISOString() : null },
        at: obs.startedAt ?? now,
      });
      this.stateDirty = true;
    }
    if (obs.startedAt !== null && st.startedAt !== obs.startedAt) {
      // Only a real change is worth a disk write; sub-second differences are measurement noise.
      if (st.startedAt === null || Math.abs(obs.startedAt - st.startedAt) > 5000) this.stateDirty = true;
      st.startedAt = obs.startedAt;
    }
    if (obs.restarts !== null && st.restarts !== obs.restarts) {
      st.restarts = obs.restarts;
      this.stateDirty = true;
    }
    if (obs.level === "healthy") st.lastHealthyAt = now;
    if (obs.level === "unhealthy" && st.level !== "unhealthy") {
      st.failures.push(now);
      this.stateDirty = true;
    }
    st.failures = st.failures.filter((t) => now - t < DAY);
    st.level = obs.level;
    const started = obs.startedAt ?? null;
    return {
      id: s.id,
      name: s.name,
      level: obs.level,
      summary: obs.summary,
      checks: obs.checks,
      startedAt: started ? new Date(started).toISOString() : null,
      uptimeSec: started && obs.level !== "unhealthy" ? Math.max(0, Math.round((now - started) / 1000)) : null,
      restarts: obs.restarts,
      lastRestartAt: st.lastRestartAt ? new Date(st.lastRestartAt).toISOString() : null,
      lastCheckAt: new Date(now).toISOString(),
      lastHealthyAt: st.lastHealthyAt ? new Date(st.lastHealthyAt).toISOString() : null,
      responseMs: obs.responseMs,
      failures24h: st.failures.length,
      lastFailureAt: st.failures.length ? new Date(st.failures[st.failures.length - 1]!).toISOString() : null,
      link: s.link ?? null,
      severity: s.severity,
    };
  }

  private async connectivity(now: number): Promise<ConnectivityLink[]> {
    const links: ConnectivityLink[] = [];
    const cfg = this.cfg;
    const mk = (id: string, label: string, kind: ConnectivityLink["kind"], state: UplinkState, detail: string | null, latencyMs: number | null = null, extra: Partial<ConnectivityLink> = {}): ConnectivityLink => {
      const level: HealthLevel = state === "up" ? "healthy" : state === "down" ? "unhealthy" : "unknown";
      return { id, label, kind, state, level, detail, latencyMs, since: null, lastCheckAt: new Date(now).toISOString(), lastUpAt: null, losses24h: 0, ...extra };
    };

    // Local network: a default route over an interface that is up and has an address.
    if (cfg.connectivity.lan.enabled) {
      const ifc = this.r.defaultRoute();
      if (!ifc) links.push(mk("lan", "Local network", "lan", "down", "No default route (not connected to a network)"));
      else {
        const op = this.r.ifaceState(ifc);
        const addr = this.r.ifaceHasIPv4(ifc);
        const up = (op === "up" || op === "unknown") && addr;
        links.push(mk("lan", "Local network", "lan", up ? "up" : "down", up ? `Connected via ${ifc}` : `${ifc} is ${op ?? "missing"}${addr ? "" : ", no IPv4 address"}`));
      }
    } else links.push(mk("lan", "Local network", "lan", "disabled", "Check disabled in configuration"));

    // Internet: one small TCP handshake; faster rechecks while down.
    const targets = this.internetTargets();
    if (!targets.length) links.push(mk("internet", "Internet", "internet", "disabled", "Internet check not configured (connectivity.internet.targets)"));
    else {
      const ic = cfg.connectivity.internet;
      const due = !this.internet || now - this.internet.at >= (this.internet.state === "down" ? ic.downIntervalSec : ic.intervalSec) * 1000;
      if (due) {
        let res: { state: UplinkState; detail: string | null; latencyMs: number | null } = { state: "down", detail: "No target reachable", latencyMs: null };
        const errors: string[] = [];
        for (const t of targets) {
          const r = await this.r.tcp(t.host, t.port, ic.timeoutMs);
          this.stats.internetProbes++;
          this.stats.internetBytesEstimate += TCP_PROBE_BYTES;
          if (r.state === "up") {
            res = { state: "up", detail: `Reached ${t.host}:${t.port}`, latencyMs: r.latencyMs };
            break;
          }
          errors.push(`${t.host}: ${r.detail ?? "down"}`);
        }
        if (res.state === "down") res.detail = errors.join("; ");
        this.internet = { at: now, ...res };
      }
      const i = this.internet!;
      links.push(mk("internet", "Internet", "internet", i.state, i.detail, i.latencyMs, { lastCheckAt: new Date(i.at).toISOString() }));
    }

    // Tailscale (remote access)
    if (cfg.system.tailscaleInterface) {
      const ts = this.r.tailscale();
      links.push(mk("tailscale", "Tailscale", "vpn", ts ? "up" : "down", ts ? `${ts.address} on ${ts.iface}` : "No Tailscale address on this host"));
    }

    // Integrations James itself uses (their failures are reported by the service checks).
    for (const id of ["signalk", "homeassistant"] as SourceId[]) {
      const s = this.o.hub.sources.get(id);
      const label = id === "signalk" ? "Signal K" : "Home Assistant";
      if (!s) continue;
      const state: UplinkState = s.state === "connected" ? "up" : s.state === "not_configured" ? "not_configured" : s.state === "connecting" ? "unknown" : "down";
      links.push(mk(id, label, "integration", state, s.detail ?? (s.state === "connected" ? `Connected${s.version ? ` (v${s.version})` : ""}` : s.state)));
    }

    // Starlink / cellular / Wi-Fi uplinks: only what is configured; nothing is assumed installed.
    for (const u of cfg.connectivity.uplinks) {
      if (!u.interface) {
        links.push(mk(u.id, u.label, u.kind, "unknown", "No status source configured for this uplink"));
        continue;
      }
      const op = this.r.ifaceState(u.interface);
      links.push(mk(u.id, u.label, u.kind, op === null ? "unknown" : op === "up" ? "up" : "down", op === null ? `Interface ${u.interface} not present` : `${u.interface} is ${op}`));
    }
    for (const kind of ["cellular", "starlink"] as const) {
      if (!cfg.connectivity.uplinks.some((u) => u.kind === kind)) links.push(mk(`planned-${kind}`, kind === "cellular" ? "Cellular" : "Starlink", kind, "not_configured", "Not installed", null, { planned: true }));
    }

    // Track transitions (since, last up, losses)
    for (const l of links) {
      if (l.planned) continue;
      const st: LinkState = (this.state.links[l.id] ??= { state: l.state, since: now, lastUpAt: null, losses: [] });
      if (st.state !== l.state) {
        if (st.state === "up" && l.state === "down") st.losses.push(now);
        st.state = l.state;
        st.since = now;
        this.stateDirty = true;
      }
      if (l.state === "up") st.lastUpAt = now;
      st.losses = st.losses.filter((t) => now - t < DAY);
      l.since = st.since ? new Date(st.since).toISOString() : null;
      l.lastUpAt = st.lastUpAt ? new Date(st.lastUpAt).toISOString() : null;
      l.losses24h = st.losses.length;
    }
    return links;
  }

  // --- rules ----------------------------------------------------------------

  private cond(key: string, present: boolean | null, now: number, seen: Set<string>, debounceMs: number, raise: (since: number) => Omit<RaiseInput, "dedupKey">, clear: string, clearAfterMs = Math.min(debounceMs, 60_000)): void {
    seen.add(key);
    const t = this.conditions.update(key, present, now, debounceMs, clearAfterMs);
    if (!t) return;
    if (t.kind === "clear") this.o.engine.resolve(key, { message: clear });
    else this.o.engine.raise({ ...raise(t.since), dedupKey: key, at: t.since });
  }

  /** Hysteresis: once raised, the condition holds until the value is `hyst` below the threshold. */
  private above(key: string, v: number | null, warn: number, hyst: number): boolean | null {
    if (v === null || !Number.isFinite(v)) return null;
    return this.conditions.isRaised(key) ? v >= warn - hyst : v >= warn;
  }

  private systemRules(s: SystemStatus, now: number, seen: Set<string>): void {
    const th = this.cfg.reliability.thresholds;
    const deb = this.cfg.reliability.debounceSec * 1000;
    const sub = (id: string, label: string) => ({ kind: "system" as const, id, label });
    const base = { source: "reliability.system", link: "/reliability#system" };
    const t = s.cpu.temperatureC;
    this.cond("rel:cpu.temp", this.above("rel:cpu.temp", t, th.cpuTempC.warn, th.hysteresis), now, seen, deb, () => ({
      ...base,
      type: "system.cpu_temperature",
      category: "system",
      severity: t !== null && t >= th.cpuTempC.crit ? "ALARM" : "WARNING",
      title: `High CPU temperature: ${t?.toFixed(0)} °C`,
      message: `The boat server's CPU is at ${t?.toFixed(1)} °C (warning ${th.cpuTempC.warn} °C, alarm ${th.cpuTempC.crit} °C). The Pi slows itself down at about 85 °C. Check ventilation and the fan.`,
      subject: sub("cpu", "CPU"),
      context: { temperatureC: t === null ? null : Math.round(t * 10) / 10 },
    }), "CPU temperature is back to normal.");

    const u = s.cpu.usagePct;
    this.cond("rel:cpu.usage", this.above("rel:cpu.usage", u, th.cpuUsagePct.warn, th.hysteresis * 2), now, seen, Math.max(600_000, deb), () => ({
      ...base,
      type: "system.cpu_usage",
      category: "system",
      severity: "WARNING",
      title: `CPU busy: ${u?.toFixed(0)} % for 10 minutes`,
      message: `CPU usage has stayed above ${th.cpuUsagePct.warn} % for at least 10 minutes; navigation software may respond slowly.`,
      subject: sub("cpu", "CPU"),
      context: { usagePct: u === null ? null : Math.round(u) },
    }), "CPU usage is back to normal.");

    const m = s.memory.usedPct;
    this.cond("rel:memory", this.above("rel:memory", m, th.memoryPct.warn, th.hysteresis), now, seen, deb, () => ({
      ...base,
      type: "system.memory",
      category: "system",
      severity: m !== null && m >= th.memoryPct.crit ? "ALARM" : "WARNING",
      title: `Memory almost full: ${m?.toFixed(0)} % used`,
      message: `Only ${s.memory.availableBytes !== null ? (s.memory.availableBytes / 1024 ** 2).toFixed(0) : "?"} MB of memory is available. Services may be stopped by the system if this continues.`,
      subject: sub("memory", "Memory"),
      context: { usedPct: m === null ? null : Math.round(m) },
    }), "Memory use is back to normal.");

    for (const d of s.storage) {
      const key = `rel:disk:${d.mount}`;
      const v = d.totalBytes ? d.usedPct : null;
      this.cond(key, this.above(key, v, th.diskPct.warn, th.hysteresis), now, seen, deb, () => ({
        ...base,
        type: "storage.low_space",
        category: "storage",
        severity: v !== null && v >= th.diskPct.crit ? "ALARM" : "WARNING",
        title: `Low disk space: ${d.label} ${v?.toFixed(0)} % full`,
        message: `${d.label} (${d.mount}) has ${(d.freeBytes / 1024 ** 3).toFixed(1)} GB free (${v?.toFixed(0)} % used).`,
        subject: { kind: "device", id: d.mount, label: d.label },
        context: { usedPct: v === null ? null : Math.round(v), freeGB: Math.round((d.freeBytes / 1024 ** 3) * 10) / 10 },
      }), `${d.label} has enough free space again.`);
    }

    const p = s.power;
    this.cond("rel:power.undervoltage", p.underVoltageNow, now, seen, 0, () => ({
      ...base,
      type: "power.undervoltage",
      category: "power",
      severity: "ALARM",
      title: "Under-voltage on the boat server",
      message: "The Raspberry Pi reports that its supply voltage is too low right now. It may slow down, corrupt storage or reboot. Check the 5 V supply and the boat's battery voltage.",
      subject: sub("power", "Power supply"),
      context: { source: p.source },
    }), "Supply voltage is normal again.", 300_000);
    this.cond("rel:power.throttled", p.throttledNow, now, seen, deb, () => ({
      ...base,
      type: "power.throttled",
      category: "power",
      severity: "WARNING",
      title: "Boat server is throttled",
      message: "The Raspberry Pi is reducing its speed (too hot or too little power).",
      subject: sub("power", "Power supply"),
      context: { softTempLimit: p.softTempLimitNow, frequencyCapped: p.frequencyCappedNow },
    }), "The boat server is no longer throttled.");

    if (s.nvme.present) {
      const nt = s.nvme.temperatureC;
      this.cond("rel:nvme.temp", this.above("rel:nvme.temp", nt, th.nvmeTempC.warn, th.hysteresis), now, seen, deb, () => ({
        ...base,
        type: "storage.nvme_temperature",
        category: "storage",
        severity: nt !== null && nt >= th.nvmeTempC.crit ? "ALARM" : "WARNING",
        title: `NVMe drive hot: ${nt?.toFixed(0)} °C`,
        message: `The NVMe drive reports ${nt?.toFixed(0)} °C (warning ${th.nvmeTempC.warn} °C).`,
        subject: { kind: "device", id: s.nvme.device ?? "nvme", label: "NVMe drive" },
        context: { temperatureC: nt },
      }), "NVMe temperature is back to normal.");
      this.cond("rel:nvme.state", s.nvme.state === null ? null : s.nvme.state !== "live", now, seen, deb, () => ({
        ...base,
        type: "storage.nvme_state",
        category: "storage",
        severity: "ALARM",
        title: `NVMe controller state: ${s.nvme.state}`,
        message: `The NVMe controller reports "${s.nvme.state}" instead of "live". Storage errors are likely; check the drive and back up now.`,
        subject: { kind: "device", id: s.nvme.device ?? "nvme", label: "NVMe drive" },
        context: { state: s.nvme.state },
      }), "NVMe controller is live again.");
    }
  }

  private serviceRules(services: ServiceStatus[], now: number, seen: Set<string>): void {
    const deb = this.cfg.reliability.debounceSec * 1000;
    for (const s of services) {
      const present = s.level === "unhealthy" ? true : s.level === "healthy" || s.level === "degraded" ? false : null;
      this.cond(`rel:service:${s.id}`, present, now, seen, deb, () => ({
        type: "service.down",
        category: "service",
        severity: s.severity,
        title: `${s.name} is not working`,
        message: `${s.name}: ${s.summary}.`,
        source: "reliability.services",
        subject: { kind: "service", id: s.id, label: s.name },
        link: `/reliability#service-${s.id}`,
        context: Object.fromEntries(s.checks.map((c) => [c.label, `${c.level}${c.detail ? `: ${c.detail}` : ""}`])),
      }), `${s.name} is working again.`);
    }
  }

  private linkRules(links: ConnectivityLink[], services: ServiceStatus[], now: number, seen: Set<string>): void {
    const deb = this.cfg.reliability.debounceSec * 1000;
    const failedServices = new Set(services.filter((s) => s.level === "unhealthy").map((s) => s.id));
    for (const l of links) {
      if (l.kind === "integration" || l.planned) continue; // integrations are covered by service checks
      // One alarm per problem: while the service of the same id (e.g. tailscaled) is down, its
      // service alarm covers the link; the link alarm neither starts nor clears meanwhile.
      const present = l.state === "down" ? (failedServices.has(l.id) ? null : true) : l.state === "up" ? false : null;
      this.cond(`rel:link:${l.id}`, present, now, seen, l.id === "internet" ? Math.min(deb, 60_000) : deb, () => ({
        type: `connectivity.${l.id}_lost`,
        category: "connectivity",
        severity: "WARNING",
        title: `${l.label} connection lost`,
        message: `${l.label}: ${l.detail ?? "down"}.${l.id === "internet" ? " Push notifications through the internet are delayed until it returns; James keeps working locally." : ""}`,
        source: "reliability.connectivity",
        subject: { kind: "link", id: l.id, label: l.label },
        link: "/reliability#connectivity",
        context: { detail: l.detail },
      }), `${l.label} connection restored.`);
    }
  }

  private backupRules(b: BackupStatus, now: number, seen: Set<string>): void {
    if (!b.configured) return;
    const base = { source: "reliability.backup", category: "backup" as const, subject: { kind: "backup" as const, id: "backup", label: "Backup" }, link: "/reliability#backup" };
    this.cond("rel:backup.failed", b.lastResult === "failure", now, seen, 0, () => ({
      ...base,
      type: "backup.failed",
      severity: "WARNING",
      title: "Backup failed",
      message: `The last backup${b.lastAttemptAt ? ` (${b.lastAttemptAt.slice(0, 16).replace("T", " ")} UTC)` : ""} reported a failure${b.detail ? `: ${b.detail}` : "."}`,
      context: { lastAttemptAt: b.lastAttemptAt, lastSuccessAt: b.lastSuccessAt },
    }), "The last backup succeeded.", 0);
    this.cond("rel:backup.overdue", b.lastResult === "failure" ? false : b.overdue, now, seen, 0, () => ({
      ...base,
      type: "backup.overdue",
      severity: "WARNING",
      title: "Backup overdue",
      message: b.lastSuccessAt ? `The last successful backup is ${fmtDuration(b.ageSec ?? 0)} old (expected within ${b.maxAgeHours} h).` : `No successful backup found${b.detail ? ` (${b.detail})` : ""}.`,
      context: { lastSuccessAt: b.lastSuccessAt, maxAgeHours: b.maxAgeHours },
    }), "A recent backup exists again.", 0);
    if (b.lastSuccessAt && b.lastSuccessAt !== this.state.backupLastSuccessAt) {
      if (this.state.backupLastSuccessAt) {
        this.o.engine.record({ ...base, dedupKey: `rel:backup.completed:${b.lastSuccessAt}`, type: "backup.completed", severity: "INFO", title: "Backup completed", message: `A backup finished successfully at ${b.lastSuccessAt.slice(0, 16).replace("T", " ")} UTC${b.remoteVerifiedAt ? "; remote copy verified" : ""}.`, context: { remoteVerifiedAt: b.remoteVerifiedAt }, at: Date.parse(b.lastSuccessAt) });
      }
      this.state.backupLastSuccessAt = b.lastSuccessAt;
      this.stateDirty = true;
    }
  }

  private heartbeatRules(h: ReliabilityOverview["heartbeat"], now: number, seen: Set<string>): void {
    if (h.state === "not_configured" || h.state === "disabled") return;
    this.cond("rel:heartbeat.failing", h.consecutiveFailures >= 3, now, seen, 0, () => ({
      type: "heartbeat.failing",
      category: "heartbeat",
      severity: "WARNING",
      title: "External heartbeat not accepted",
      message: `The last ${h.consecutiveFailures} heartbeats to ${h.endpointHost} failed (${h.lastError ?? "error"}). The external monitor may report this boat as offline.`,
      source: "reliability.heartbeat",
      subject: { kind: "heartbeat", id: "heartbeat", label: "External heartbeat" },
      link: "/reliability#heartbeat",
      context: { lastError: h.lastError },
    }), "Heartbeats are accepted again.", 0);
  }

  // --- overview -------------------------------------------------------------

  private buildOverview(p: { system: SystemStatus; services: ServiceStatus[]; connectivity: ConnectivityLink[]; backup: BackupStatus; heartbeat: ReliabilityOverview["heartbeat"] }): ReliabilityOverview {
    const alarms = this.o.engine.activeAlarms();
    const real = alarms.filter((a) => !a.simulated && !a.test);
    // Services configured with severity INFO (e.g. a desktop app that is closed at times)
    // make the verdict "degraded" at most.
    const infoOnly = new Set(this.cfg.system.services.filter((s) => s.severity === "INFO").map((s) => s.id));
    const levels: HealthLevel[] = [p.system.level, ...p.services.map((s) => (infoOnly.has(s.id) && s.level === "unhealthy" ? "degraded" : s.level))];
    for (const l of p.connectivity) if (!l.planned && l.state !== "disabled" && l.state !== "not_configured") levels.push(l.level);
    if (p.backup.configured) levels.push(p.backup.level);
    let level = combineHealth(levels);
    if (real.some((a) => atLeast(a.severity, "ALARM"))) level = "unhealthy";
    else if (real.some((a) => a.severity === "WARNING") && level === "healthy") level = "degraded";

    const attention: AttentionItem[] = [];
    const sorted = [...alarms].sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || (a.createdAt < b.createdAt ? 1 : -1));
    for (const a of sorted) {
      attention.push({ id: a.id, severity: a.severity, title: a.title, detail: a.message, link: a.link, eventId: a.id, simulated: a.simulated || a.test });
    }
    const covered = new Set(alarms.map((a) => a.subject?.id).filter(Boolean));
    for (const s of p.services) {
      if (covered.has(s.id) || s.level === "healthy") continue;
      attention.push({ id: `service-${s.id}`, severity: s.level === "unhealthy" && !infoOnly.has(s.id) ? "WARNING" : "INFO", title: `${s.name}: ${s.level === "unknown" ? "status unknown" : s.level}`, detail: s.summary, link: `/reliability#service-${s.id}`, eventId: null });
    }
    for (const s of p.services) if (s.level !== "healthy") covered.add(s.id);
    for (const l of p.connectivity) {
      if (covered.has(l.id) || l.planned || l.kind === "integration" || l.level === "healthy" || l.state === "disabled" || l.state === "not_configured") continue;
      attention.push({ id: `link-${l.id}`, severity: l.level === "unhealthy" ? "WARNING" : "INFO", title: `${l.label}: ${l.state}`, detail: l.detail, link: "/reliability#connectivity", eventId: null });
    }
    if (p.system.level !== "healthy" && !real.some((a) => a.category === "system" || a.category === "power" || a.category === "storage")) {
      attention.push({ id: "system", severity: p.system.level === "unhealthy" ? "WARNING" : "INFO", title: `Boat server: ${p.system.level}`, detail: systemDetail(p.system), link: "/reliability#system", eventId: null });
    }
    const top = attention.find((a) => !a.simulated) ?? null;
    const headline =
      level === "healthy"
        ? "All monitored systems are healthy."
        : level === "unhealthy"
          ? `Needs attention: ${top?.title ?? "a component is unhealthy"}.`
          : level === "degraded"
            ? `Running, with ${attention.filter((a) => !a.simulated).length || "some"} item(s) to check.`
            : "Health is not known yet.";
    const summary = this.o.engine.summary();
    return {
      generatedAt: new Date(this.clock()).toISOString(),
      vesselId: this.o.vesselId,
      version: this.o.version,
      overall: { level, headline, attention: attention.slice(0, 12) },
      lastCheckAt: this.lastTickAt ? new Date(this.lastTickAt).toISOString() : null,
      lastHealthyAt: this.lastHealthyAt ? new Date(this.lastHealthyAt).toISOString() : null,
      sampleIntervalSec: this.cfg.reliability.sampleIntervalSec,
      system: p.system,
      services: p.services,
      connectivity: p.connectivity,
      backup: p.backup,
      heartbeat: p.heartbeat,
      notifications: { unread: summary.unread, activeAlarms: summary.activeAlarms },
      mode: this.o.mode(),
    };
  }

  /** Current overview; marked stale when the checks have stopped running. */
  overview(): ReliabilityOverview {
    const now = this.clock();
    const summary = this.o.engine.summary();
    if (!this.lastOverview) {
      return {
        generatedAt: new Date(now).toISOString(),
        vesselId: this.o.vesselId,
        version: this.o.version,
        overall: { level: this.cfg.reliability.enabled ? "unknown" : "unknown", headline: this.cfg.reliability.enabled ? "First health check is running…" : "Reliability monitoring is disabled in the configuration.", attention: [] },
        lastCheckAt: null,
        lastHealthyAt: null,
        sampleIntervalSec: this.cfg.reliability.sampleIntervalSec,
        system: null,
        services: [],
        connectivity: [],
        backup: readBackupStatus(this.cfg.backup, now),
        heartbeat: this.o.heartbeat.status(),
        notifications: { unread: summary.unread, activeAlarms: summary.activeAlarms },
        mode: this.o.mode(),
      };
    }
    const o: ReliabilityOverview = { ...this.lastOverview, generatedAt: new Date(now).toISOString(), notifications: { unread: summary.unread, activeAlarms: summary.activeAlarms }, heartbeat: this.o.heartbeat.status(), mode: this.o.mode() };
    const maxAge = this.cfg.reliability.sampleIntervalSec * 3000;
    if (this.lastTickAt && now - this.lastTickAt > maxAge) {
      const stale = <T extends { level: HealthLevel }>(x: T): T => ({ ...x, level: "stale" });
      o.overall = { ...o.overall, level: "stale", headline: `Health data is out of date: last check ${fmtDuration((now - this.lastTickAt) / 1000)} ago.` };
      o.system = o.system ? stale(o.system) : null;
      o.services = o.services.map(stale);
      o.connectivity = o.connectivity.map((l) => (l.planned ? l : stale(l)));
    }
    return o;
  }

  historyQuery(range: HistoryRange): HistoryResponse {
    return this.history.query(range);
  }

  overhead(): MonitorStats & { eventsFileBytes?: number } {
    this.stats.historyFileBytes = this.history.lastBytes;
    this.stats.historyWrites = this.history.writes;
    this.stats.historyMemoryBytes = this.history.memoryBytes();
    return { ...this.stats };
  }
}

function systemDetail(s: SystemStatus): string {
  const parts: string[] = [];
  if (s.cpu.tempLevel !== "healthy" && s.cpu.temperatureC !== null) parts.push(`CPU ${s.cpu.temperatureC.toFixed(0)} °C`);
  if (s.memory.level !== "healthy") parts.push(`memory ${s.memory.usedPct?.toFixed(0) ?? "?"} %`);
  for (const d of s.storage) if (d.level !== "healthy") parts.push(`${d.label} ${d.level === "unknown" ? "not found" : `${d.usedPct.toFixed(0)} %`}`);
  if (s.power.level !== "healthy" && s.power.source) parts.push(`power ${s.power.level}`);
  if (s.nvme.present && s.nvme.level !== "healthy") parts.push(`NVMe ${s.nvme.level}`);
  return parts.join(", ") || s.level;
}
