import { combineHealth, type CheckResult, type HealthLevel, type SourceId, type SourceStatus } from "@james/marine";
import type { CheckSpec, ServiceProbe } from "@james/marine/schema";
import { probeHttp, probeTcp } from "../probes.js";
import { probeMqtt, type ProcessInfo, type UnitState } from "./collect.js";

export interface CheckContext {
  now: number;
  units: Map<string, UnitState>;
  systemdError: string | null;
  processes: Map<string, ProcessInfo>;
  sources: Map<SourceId, SourceStatus>;
  selfLoopLagMs: number | null;
  /** Response time above this counts as degraded. */
  slowMs?: number;
}

export interface ServiceObservation {
  level: HealthLevel;
  summary: string;
  checks: CheckResult[];
  startedAt: number | null;
  restarts: number | null;
  responseMs: number | null;
}

/** Checks of a service; the legacy single-check form maps to one check. */
export function toChecks(s: ServiceProbe): CheckSpec[] {
  if (s.checks?.length) return s.checks;
  if (s.kind === "systemd" && s.unit) return [{ type: "systemd", unit: s.unit }];
  if (s.kind === "http" && s.url) return [{ type: "http", url: s.url }];
  if (s.kind === "tcp" && s.host && s.port) return [{ type: "tcp", host: s.host, port: s.port }];
  return [];
}

const SOURCE_LABEL: Record<string, string> = { signalk: "Signal K", homeassistant: "Home Assistant" };

/** Start time of this process, fixed once (recomputing it from uptime jitters by milliseconds). */
const SELF_STARTED_AT = Math.round(Date.now() - process.uptime() * 1000);

async function runOne(c: CheckSpec, ctx: CheckContext): Promise<CheckResult & { startedAt?: number | null; restarts?: number | null }> {
  const slow = ctx.slowMs ?? 2000;
  switch (c.type) {
    case "systemd": {
      if (ctx.systemdError) return { kind: "process", label: c.unit, level: "unknown", detail: `Unit state not readable (${ctx.systemdError})`, latencyMs: null };
      const u = ctx.units.get(c.unit);
      if (!u || u.loadState === "not-found") return { kind: "process", label: c.unit, level: "unknown", detail: "Unit not found on this host — check the unit name (discover-services)", latencyMs: null };
      const a = u.activeState;
      const level: HealthLevel = a === "active" ? "healthy" : a === "activating" || a === "reloading" || a === "deactivating" ? "degraded" : a === "failed" || a === "inactive" ? "unhealthy" : "unknown";
      const detail = a === "active" ? `${c.unit} active (${u.subState ?? "?"})` : `${c.unit} ${a ?? "unknown"}${u.result && u.result !== "success" ? ` (${u.result})` : ""}`;
      return { kind: "process", label: c.unit, level, detail, latencyMs: null, startedAt: a === "active" ? u.activeSince : null, restarts: u.nRestarts };
    }
    case "process": {
      const p = ctx.processes.get(c.name);
      return p
        ? { kind: "process", label: `process ${c.name}`, level: "healthy", detail: `Running (pid ${p.pid})`, latencyMs: null, startedAt: p.startedAt }
        : { kind: "process", label: `process ${c.name}`, level: "unhealthy", detail: "Process not running", latencyMs: null };
    }
    case "http": {
      const started = Date.now();
      let r = await probeHttp(c.url, 5000);
      let level: HealthLevel = r.state === "up" ? "healthy" : "unhealthy";
      if (c.okStatus && r.state === "up") {
        // Re-check the status code against the allowed list.
        try {
          const res = await fetch(c.url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
          await res.body?.cancel();
          if (!c.okStatus.includes(res.status)) {
            level = "unhealthy";
            r = { ...r, detail: `HTTP ${res.status}` };
          }
        } catch {
          /* first probe already succeeded */
        }
      }
      const latency = r.latencyMs ?? Date.now() - started;
      if (level === "healthy" && latency > slow) level = "degraded";
      return { kind: "api", label: "API", level, detail: level === "healthy" ? "Responding" : level === "degraded" ? `Slow response (${latency} ms)` : `Not responding${r.detail ? ` (${r.detail})` : ""}`, latencyMs: r.latencyMs };
    }
    case "tcp": {
      const r = await probeTcp(c.host, c.port, 3000);
      return { kind: "port", label: `port ${c.port}`, level: r.state === "up" ? "healthy" : "unhealthy", detail: r.state === "up" ? "Accepting connections" : `Not reachable${r.detail ? ` (${r.detail})` : ""}`, latencyMs: r.latencyMs };
    }
    case "mqtt": {
      const r = await probeMqtt(c.host, c.port, 3000);
      return { kind: "api", label: "MQTT broker", level: r.ok ? "healthy" : "unhealthy", detail: r.ok ? (r.detail ?? "Broker answers") : (r.detail ?? "No answer"), latencyMs: r.latencyMs };
    }
    case "source": {
      const s = ctx.sources.get(c.source);
      const label = `${SOURCE_LABEL[c.source]} data`;
      if (!s || s.state === "not_configured") return { kind: "data", label, level: "unknown", detail: s?.detail ?? "Integration not configured", latencyMs: null };
      if (s.state === "auth_failed") return { kind: "data", label, level: "unhealthy", detail: s.detail ?? "Access denied", latencyMs: null };
      if (s.state !== "connected") return { kind: "data", label, level: "unhealthy", detail: s.detail ?? `James is ${s.state.replace("_", " ")}`, latencyMs: null };
      const age = s.lastMessageAt ? (ctx.now - s.lastMessageAt) / 1000 : null;
      if (age === null || age > c.maxSilenceSec) return { kind: "data", label, level: "degraded", detail: age === null ? "Connected, no data received yet" : `Connected, but no data for ${Math.round(age)} s`, latencyMs: null };
      return { kind: "data", label, level: "healthy", detail: `Receiving data (last ${Math.max(0, Math.round(age))} s ago)`, latencyMs: null };
    }
    case "self": {
      const lag = ctx.selfLoopLagMs;
      return { kind: "process", label: "James process", level: lag === null ? "healthy" : lag > 1000 ? "degraded" : "healthy", detail: lag === null ? "Running" : `Running (event loop delay ${Math.round(lag)} ms)`, latencyMs: null, startedAt: SELF_STARTED_AT };
    }
  }
}

/**
 * Run every check of a service. The service is healthy only when all checks
 * pass; the summary says plainly which part failed, so "process running but
 * API not answering" is visible as such.
 */
export async function observeService(s: ServiceProbe, ctx: CheckContext): Promise<ServiceObservation> {
  const specs = toChecks(s);
  if (!specs.length) return { level: "unknown", summary: "No checks configured", checks: [], startedAt: null, restarts: null, responseMs: null };
  const results = await Promise.all(specs.map((c) => runOne(c, ctx)));
  const checks: CheckResult[] = results.map(({ kind, label, level, detail, latencyMs }) => ({ kind, label, level, detail, latencyMs }));
  const level = combineHealth(checks.map((c) => c.level));
  const startedAt = results.find((r) => r.startedAt !== undefined && r.startedAt !== null)?.startedAt ?? null;
  const restarts = results.find((r) => r.restarts !== undefined && r.restarts !== null)?.restarts ?? null;
  const responseMs = checks.find((c) => c.kind === "api" && c.latencyMs !== null)?.latencyMs ?? checks.find((c) => c.latencyMs !== null)?.latencyMs ?? null;
  const proc = checks.find((c) => c.kind === "process");
  const bad = checks.find((c) => c.level === "unhealthy") ?? checks.find((c) => c.level === "degraded") ?? checks.find((c) => c.level === "unknown");
  let summary: string;
  if (level === "healthy") summary = "Working";
  else if (bad && proc?.level === "healthy" && bad !== proc) summary = `Process is running, but ${bad.label}: ${bad.detail ?? bad.level}`;
  else if (bad) summary = `${bad.label}: ${bad.detail ?? bad.level}`;
  else summary = level;
  return { level, summary, checks, startedAt, restarts, responseMs };
}
