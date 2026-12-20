import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type { NvmeStatus, PowerStatus } from "@james/marine";
import { describeError } from "../adapters/common.js";

/**
 * Read-only host observations for the Reliability dashboard. Everything here
 * reads /proc and /sys, or runs `systemctl show` for units named in the
 * configuration (no shell, fixed arguments). No root, no Docker socket,
 * nothing that changes the system.
 */

export function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

/** CPU utilisation between two calls (its own state, independent of /api/v1/system). */
export class CpuMeter {
  private last: { idle: number; total: number } | null = null;
  constructor(private readonly statFile = "/proc/stat") {}
  sample(): number | null {
    const line = readText(this.statFile)?.split("\n")[0];
    if (!line?.startsWith("cpu ")) return null;
    const f = line.split(/\s+/).slice(1).map(Number);
    const idle = (f[3] ?? 0) + (f[4] ?? 0);
    const total = f.reduce((a, b) => a + b, 0);
    const prev = this.last;
    this.last = { idle, total };
    if (!prev || total <= prev.total) return null;
    return Math.max(0, Math.min(100, (1 - (idle - prev.idle) / (total - prev.total)) * 100));
  }
}

export interface MemInfo {
  totalBytes: number | null;
  availableBytes: number | null;
  swapTotalBytes: number | null;
  swapFreeBytes: number | null;
}

export function memInfo(file = "/proc/meminfo"): MemInfo {
  const info = readText(file);
  const get = (k: string) => {
    const m = info?.match(new RegExp(`^${k}:\\s+(\\d+) kB`, "m"));
    return m ? Number(m[1]) * 1024 : null;
  };
  return { totalBytes: get("MemTotal"), availableBytes: get("MemAvailable"), swapTotalBytes: get("SwapTotal"), swapFreeBytes: get("SwapFree") };
}

/** Boot time (epoch ms) from /proc/stat `btime`. */
export function bootTime(file = "/proc/stat"): number | null {
  const m = readText(file)?.match(/^btime\s+(\d+)/m);
  return m ? Number(m[1]) * 1000 : null;
}

export function cpuTemperatureC(file = "/sys/class/thermal/thermal_zone0/temp"): number | null {
  const raw = readText(file);
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) ? n / 1000 : null;
}

/**
 * Raspberry Pi firmware flags (`get_throttled`): bit 0 under-voltage now, 1 ARM frequency
 * capped now, 2 throttled now, 3 soft temperature limit now; bits 16-19 the same "since boot".
 * Falls back to the hwmon under-voltage alarm. Everything else stays null (unknown).
 */
export function powerFlags(root = "/sys"): Omit<PowerStatus, "level"> {
  const raw = readText(`${root}/devices/platform/soc/soc:firmware/get_throttled`);
  if (raw !== null) {
    const v = parseInt(raw, 16);
    if (Number.isFinite(v)) {
      return {
        underVoltageNow: (v & 0x1) !== 0,
        frequencyCappedNow: (v & 0x2) !== 0,
        throttledNow: (v & 0x4) !== 0,
        softTempLimitNow: (v & 0x8) !== 0,
        underVoltageSinceBoot: (v & 0x10000) !== 0,
        throttledSinceBoot: (v & 0x40000) !== 0,
        source: "firmware get_throttled",
      };
    }
  }
  try {
    for (const d of fs.readdirSync(`${root}/class/hwmon`)) {
      if (readText(`${root}/class/hwmon/${d}/name`) === "rpi_volt") {
        const alarm = readText(`${root}/class/hwmon/${d}/in0_lcrit_alarm`);
        return { underVoltageNow: alarm === null ? null : alarm === "1", underVoltageSinceBoot: null, throttledNow: null, throttledSinceBoot: null, frequencyCappedNow: null, softTempLimitNow: null, source: "hwmon rpi_volt" };
      }
    }
  } catch {
    /* not a Pi */
  }
  return { underVoltageNow: null, underVoltageSinceBoot: null, throttledNow: null, throttledSinceBoot: null, frequencyCappedNow: null, softTempLimitNow: null, source: null };
}

export function storage(mounts: { mount: string; label: string }[]): { mount: string; label: string; totalBytes: number; freeBytes: number; usedPct: number }[] {
  const out = [];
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
 * NVMe controller facts readable without privileges: model, firmware, controller
 * state and the composite temperature (hwmon). SMART health (critical warnings,
 * media errors, wear) needs NVMe admin commands, i.e. root; James does not have
 * that by design and says so instead of guessing.
 */
export function nvmeInfo(controller?: string, root = "/sys/class/nvme"): Omit<NvmeStatus, "level"> {
  let name = controller ?? null;
  if (!name) {
    try {
      name = fs.readdirSync(root).filter((d) => /^nvme\d+$/.test(d)).sort()[0] ?? null;
    } catch {
      name = null;
    }
  }
  if (!name) return { present: false, device: null, model: null, firmware: null, temperatureC: null, state: null, smart: null, detail: "No NVMe controller found" };
  const dir = path.join(root, name);
  if (!fs.existsSync(dir)) return { present: false, device: name, model: null, firmware: null, temperatureC: null, state: null, smart: null, detail: `${name} not found` };
  let temperatureC: number | null = null;
  for (const base of [dir, path.join(dir, "device")]) {
    try {
      for (const h of fs.readdirSync(base).filter((d) => d.startsWith("hwmon"))) {
        const t = Number(readText(path.join(base, h, "temp1_input")));
        if (Number.isFinite(t) && t > 0) temperatureC = t / 1000;
      }
    } catch {
      /* no hwmon */
    }
    if (temperatureC !== null) break;
  }
  return {
    present: true,
    device: name,
    model: readText(path.join(dir, "model")),
    firmware: readText(path.join(dir, "firmware_rev")),
    temperatureC,
    state: readText(path.join(dir, "state")),
    smart: "not_accessible",
    detail: null,
  };
}

export interface ProcessInfo {
  pid: number;
  startedAt: number | null;
}

/** USER_HZ on Linux (arm64 and x86_64). */
const CLK_TCK = 100;

/** Find processes by name (/proc/<pid>/comm). Returns the oldest instance of each name. */
export function findProcesses(names: Set<string>, boot: number | null, procRoot = "/proc"): Map<string, ProcessInfo> {
  const out = new Map<string, ProcessInfo>();
  if (!names.size) return out;
  let entries: string[];
  try {
    entries = fs.readdirSync(procRoot);
  } catch {
    return out;
  }
  for (const d of entries) {
    if (!/^\d+$/.test(d)) continue;
    const comm = readText(path.join(procRoot, d, "comm"));
    if (!comm || !names.has(comm)) continue;
    let startedAt: number | null = null;
    const stat = readText(path.join(procRoot, d, "stat"));
    if (stat && boot !== null) {
      // Fields after the ")" that ends the command name; starttime is field 22 overall.
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = Number(rest[19]);
      if (Number.isFinite(ticks)) startedAt = boot + (ticks / CLK_TCK) * 1000;
    }
    const prev = out.get(comm);
    if (!prev || (startedAt !== null && (prev.startedAt === null || startedAt < prev.startedAt))) out.set(comm, { pid: Number(d), startedAt });
  }
  return out;
}

export interface UnitState {
  unit: string;
  loadState: string | null;
  activeState: string | null;
  subState: string | null;
  /** When the unit last entered "active" (epoch ms), from the monotonic timestamp. */
  activeSince: number | null;
  nRestarts: number | null;
  result: string | null;
}

const UNIT_RE = /^[A-Za-z0-9@._-]{1,100}\.service$/;
const PROPS = ["Id", "LoadState", "ActiveState", "SubState", "ActiveEnterTimestampMonotonic", "NRestarts", "Result"];

/** Parse `systemctl show -p … unit…` output: one block of KEY=value lines per unit, blank line between. */
export function parseSystemctlShow(stdout: string, units: string[], boot: number | null): Map<string, UnitState> {
  const out = new Map<string, UnitState>();
  const blocks = stdout.split(/\n\s*\n/).filter((b) => b.trim());
  blocks.forEach((block, i) => {
    const kv: Record<string, string> = {};
    for (const line of block.split("\n")) {
      const eq = line.indexOf("=");
      if (eq > 0) kv[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    const unit = kv.Id && units.includes(kv.Id) ? kv.Id : units[i];
    if (!unit) return;
    const mono = Number(kv.ActiveEnterTimestampMonotonic);
    const restarts = kv.NRestarts === undefined || kv.NRestarts === "" ? null : Number(kv.NRestarts);
    out.set(unit, {
      unit,
      loadState: kv.LoadState ?? null,
      activeState: kv.ActiveState ?? null,
      subState: kv.SubState ?? null,
      activeSince: boot !== null && Number.isFinite(mono) && mono > 0 ? Math.round(boot + mono / 1000) : null,
      nRestarts: restarts !== null && Number.isFinite(restarts) ? restarts : null,
      result: kv.Result ?? null,
    });
  });
  return out;
}

/** One `systemctl show` for all configured units (read-only; works unprivileged). */
export function systemdShow(units: string[], boot: number | null, timeoutMs = 4000): Promise<{ states: Map<string, UnitState>; error: string | null }> {
  const valid = [...new Set(units.filter((u) => UNIT_RE.test(u)))];
  if (!valid.length) return Promise.resolve({ states: new Map(), error: null });
  return new Promise((resolve) => {
    execFile("systemctl", ["show", "--no-pager", `--property=${PROPS.join(",")}`, "--", ...valid], { timeout: timeoutMs, env: { PATH: "/usr/bin:/bin" }, maxBuffer: 256 * 1024 }, (err, stdout) => {
      const text = String(stdout ?? "");
      if (err && !text.trim()) {
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        const why = e.code === "ENOENT" ? "systemctl is not installed" : e.killed ? "systemctl timed out" : /System has not been booted with systemd|Failed to connect to bus/i.test(String(err)) ? "systemd is not running here" : describeError(err).split("\n")[0]!.slice(0, 120);
        return resolve({ states: new Map(), error: why });
      }
      resolve({ states: parseSystemctlShow(text, valid, boot), error: null });
    });
  });
}

/**
 * MQTT functional check: send CONNECT and wait for CONNACK. Any CONNACK (even
 * "not authorised") proves the broker is running and answering. Disconnects at once.
 */
export function probeMqtt(host: string, port: number, timeoutMs = 3000): Promise<{ ok: boolean; detail: string | null; latencyMs: number | null }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let connected = false;
    const done = (ok: boolean, detail: string | null) => {
      sock.removeAllListeners();
      sock.on("error", () => {});
      if (connected) sock.end(Buffer.from([0xe0, 0x00]));
      sock.destroy();
      resolve({ ok, detail, latencyMs: ok ? Date.now() - started : null });
    };
    sock.setTimeout(timeoutMs, () => done(false, connected ? "Port open, but the broker did not answer" : "Timed out"));
    sock.once("connect", () => {
      connected = true;
      const clientId = Buffer.from(`james-probe-${process.pid}`);
      const variable = Buffer.from([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x1e]);
      const payload = Buffer.concat([Buffer.from([clientId.length >> 8, clientId.length & 0xff]), clientId]);
      const remaining = variable.length + payload.length;
      sock.write(Buffer.concat([Buffer.from([0x10, remaining]), variable, payload]));
    });
    sock.on("data", (d: Buffer) => {
      if (d[0] === 0x20 && d.length >= 4) {
        const rc = d[3];
        done(true, rc === 0 ? null : `Broker answered (CONNACK code ${rc}: ${rc === 5 || rc === 4 ? "authentication required" : "refused"})`);
      } else done(false, "Unexpected answer (not an MQTT broker?)");
    });
    sock.once("error", (err) => done(false, describeError(err)));
  });
}

/** Default route interface from /proc/net/route, or null. */
export function defaultRouteInterface(file = "/proc/net/route"): string | null {
  const text = readText(file);
  if (!text) return null;
  for (const line of text.split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f[1] === "00000000" && f[7] === "00000000") return f[0] ?? null;
  }
  return null;
}

export function interfaceState(name: string, root = "/sys/class/net"): string | null {
  return readText(path.join(root, name, "operstate"));
}

export function interfaceHasIPv4(name: string): boolean {
  return (os.networkInterfaces()[name] ?? []).some((a) => a.family === "IPv4" && !a.internal);
}

/** A Tailscale address (100.64.0.0/10) on any interface. */
export function tailscaleAddress(): { iface: string; address: string } | null {
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4") continue;
      const [o1, o2] = a.address.split(".").map(Number);
      if (o1 === 100 && o2! >= 64 && o2! <= 127) return { iface: name, address: a.address };
    }
  }
  return null;
}

/** Event-loop delay of this process, sampled cheaply with a timer. */
export class LoopLag {
  private lag: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  start(intervalMs = 2000): void {
    let expected = Date.now() + intervalMs;
    this.timer = setInterval(() => {
      const now = Date.now();
      this.lag = Math.max(0, now - expected);
      expected = now + intervalMs;
    }, intervalMs);
    this.timer.unref?.();
  }
  get value(): number | null {
    return this.lag;
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
