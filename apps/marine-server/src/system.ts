import fs from "node:fs";
import os from "node:os";
import { execFile } from "node:child_process";
import type { Config } from "@james/marine/schema";
import type { ServiceCheck, SystemHealth } from "@james/marine";
import { probeHttp, probeTcp } from "./probes.js";

/**
 * Minimal, allowlisted host health. Reads a few kernel files, statfs on the
 * configured mounts, probes configured endpoints and — only for units listed
 * in the configuration — runs `systemctl is-active <unit>` without a shell.
 * There is no generic command execution and no Docker socket access.
 */

const UNIT_RE = /^[A-Za-z0-9@._-]{1,100}\.service$/;

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

let lastCpu: { idle: number; total: number; at: number } | null = null;
function cpuUsagePct(): number | null {
  const line = readText("/proc/stat")?.split("\n")[0];
  if (!line?.startsWith("cpu ")) return null;
  const f = line.split(/\s+/).slice(1).map(Number);
  const idle = (f[3] ?? 0) + (f[4] ?? 0);
  const total = f.reduce((a, b) => a + b, 0);
  const prev = lastCpu;
  lastCpu = { idle, total, at: Date.now() };
  if (!prev || Date.now() - prev.at > 120_000 || total === prev.total) return null;
  return Math.max(0, Math.min(100, (1 - (idle - prev.idle) / (total - prev.total)) * 100));
}

let lastProc: { cpu: NodeJS.CpuUsage; at: number } | null = null;
function processCpuPct(): number | null {
  const now = { cpu: process.cpuUsage(), at: Date.now() };
  const prev = lastProc;
  lastProc = now;
  if (!prev || now.at === prev.at) return null;
  const usedUs = now.cpu.user - prev.cpu.user + (now.cpu.system - prev.cpu.system);
  return (usedUs / 1000 / (now.at - prev.at)) * 100;
}

function cpuTemperatureC(): number | null {
  // Raspberry Pi: thermal_zone0 is the SoC. Millidegrees Celsius.
  const raw = readText("/sys/class/thermal/thermal_zone0/temp");
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) ? n / 1000 : null;
}

function memory(): SystemHealth["memory"] {
  const info = readText("/proc/meminfo");
  const get = (k: string) => {
    const m = info?.match(new RegExp(`^${k}:\\s+(\\d+) kB`, "m"));
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = get("MemTotal") ?? os.totalmem();
  const avail = get("MemAvailable") ?? os.freemem();
  return { totalBytes: total, availableBytes: avail, usedPct: total ? ((total - avail) / total) * 100 : 0 };
}

function storage(mounts: Config["system"]["storage"]): SystemHealth["storage"] {
  const out: SystemHealth["storage"] = [];
  for (const m of mounts) {
    try {
      const s = fs.statfsSync(m.mount);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      out.push({ mount: m.mount, label: m.label, totalBytes: total, freeBytes: free, usedPct: total ? ((total - free) / total) * 100 : 0 });
    } catch {
      /* mount not present on this host */
    }
  }
  return out;
}

/**
 * Raspberry Pi firmware throttling flags (bit 0 under-voltage now, bit 16 under-voltage
 * occurred, bit 18 throttling occurred). Read from sysfs when the firmware driver exposes it;
 * otherwise the hwmon under-voltage alarm. Read-only.
 */
function power(): SystemHealth["power"] {
  const raw = readText("/sys/devices/platform/soc/soc:firmware/get_throttled");
  if (raw !== null) {
    const v = parseInt(raw, 16);
    if (Number.isFinite(v)) {
      return { underVoltageNow: (v & 0x1) !== 0, underVoltageSinceBoot: (v & 0x10000) !== 0, throttledSinceBoot: (v & 0x40000) !== 0, source: "firmware get_throttled" };
    }
  }
  try {
    for (const d of fs.readdirSync("/sys/class/hwmon")) {
      if (readText(`/sys/class/hwmon/${d}/name`) === "rpi_volt") {
        const alarm = readText(`/sys/class/hwmon/${d}/in0_lcrit_alarm`);
        return { underVoltageNow: alarm === "1", underVoltageSinceBoot: null, throttledSinceBoot: null, source: "hwmon rpi_volt" };
      }
    }
  } catch {
    /* not a Pi */
  }
  return { underVoltageNow: null, underVoltageSinceBoot: null, throttledSinceBoot: null, source: null };
}

function systemdActive(unit: string): Promise<ServiceCheck["state"]> {
  if (!UNIT_RE.test(unit)) return Promise.resolve("unknown");
  return new Promise((resolve) => {
    execFile("systemctl", ["is-active", "--", unit], { timeout: 3000, env: { PATH: "/usr/bin:/bin" } }, (err, stdout) => {
      const s = String(stdout).trim();
      if (s === "active") resolve("up");
      else if (s === "inactive" || s === "failed") resolve("down");
      else resolve(err && !s ? "unknown" : "down");
    });
  });
}

function tailscaleUp(): { tailscale: "up" | "down" | "unknown"; detail: string | null } {
  const ifs = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifs)) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4") continue;
      const [o1, o2] = a.address.split(".").map(Number);
      // 100.64.0.0/10 (CGNAT range used by Tailscale)
      if (o1 === 100 && o2! >= 64 && o2! <= 127) return { tailscale: "up", detail: `Tailscale address on ${name}` };
    }
  }
  return { tailscale: "down", detail: "No Tailscale address on this host" };
}

let internetCache: { at: number; value: SystemHealth["internet"] } | null = null;
/** Outbound reachability check, at most once a minute (it leaves the boat). */
async function internetState(cfg: Config): Promise<SystemHealth["internet"]> {
  const ip = cfg.system.internetProbe;
  if (!ip) return { state: "disabled", detail: "Internet check disabled in configuration" };
  if (internetCache && Date.now() - internetCache.at < 60_000) return internetCache.value;
  const r = await probeTcp(ip.host, ip.port, 3000);
  const value: SystemHealth["internet"] = { state: r.state, detail: r.state === "up" ? `Reached ${ip.host}:${ip.port}` : r.detail };
  internetCache = { at: Date.now(), value };
  return value;
}

export async function collectHealth(
  cfg: Config,
  extra: { version: string; clients: number; services?: ServiceCheck[]; internet?: SystemHealth["internet"] },
): Promise<SystemHealth> {
  // When the reliability monitor runs, its latest results are reused instead of probing again.
  const services =
    extra.services ??
    (await Promise.all(
      cfg.system.services.map(async (s): Promise<ServiceCheck> => {
        if (s.kind === "systemd" && s.unit) return { id: s.id, name: s.name, kind: "systemd", state: await systemdActive(s.unit), detail: s.unit, latencyMs: null };
        if (s.kind === "http" && s.url) return { id: s.id, name: s.name, kind: "http", ...(await probeHttp(s.url)) };
        if (s.kind === "tcp" && s.host && s.port) return { id: s.id, name: s.name, kind: "tcp", ...(await probeTcp(s.host, s.port)) };
        return { id: s.id, name: s.name, kind: s.kind ?? "http", state: "unknown", detail: "See the Reliability page", latencyMs: null };
      }),
    ));
  const internet = extra.internet ?? (await internetState(cfg));
  const mem = process.memoryUsage();
  const load = os.loadavg();
  return {
    checkedAt: new Date().toISOString(),
    host: {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      model: readText("/proc/device-tree/model")?.replace(/\0/g, "") ?? null,
      uptimeSec: Math.round(os.uptime()),
    },
    cpu: { cores: os.cpus().length, load1: load[0]!, load5: load[1]!, usagePct: cpuUsagePct(), temperatureC: cpuTemperatureC() },
    memory: memory(),
    storage: storage(cfg.system.storage),
    power: power(),
    james: {
      version: extra.version,
      uptimeSec: Math.round(process.uptime()),
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      cpuPct: processCpuPct(),
      clients: extra.clients,
    },
    services,
    internet,
    remoteAccess: cfg.system.tailscaleInterface ? tailscaleUp() : { tailscale: "unknown", detail: "Not checked" },
  };
}
