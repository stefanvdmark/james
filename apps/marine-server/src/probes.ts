import net from "node:net";
import { describeError } from "./adapters/common.js";

export interface ProbeResult {
  state: "up" | "down" | "unknown";
  detail: string | null;
  latencyMs: number | null;
}

export async function probeTcp(host: string, port: number, timeoutMs = 2000): Promise<ProbeResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (r: ProbeResult) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(r);
    };
    sock.setTimeout(timeoutMs, () => done({ state: "down", detail: "Timed out", latencyMs: null }));
    sock.once("connect", () => done({ state: "up", detail: null, latencyMs: Date.now() - started }));
    sock.once("error", (err) => done({ state: "down", detail: describeError(err), latencyMs: null }));
  });
}

/** Any HTTP response (even 401/404) means the service is up; only network errors mean down. */
export async function probeHttp(url: string, timeoutMs = 3000): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return { state: res.status >= 500 ? "down" : "up", detail: res.status >= 500 ? `HTTP ${res.status}` : null, latencyMs: Date.now() - started };
  } catch (err) {
    return { state: "down", detail: describeError(err), latencyMs: null };
  }
}

/** Tiny TTL cache so probes run at most once per interval, and only on demand. */
export class Cached<T> {
  private value: T | null = null;
  private at = 0;
  private inflight: Promise<T> | null = null;
  constructor(private readonly ttlMs: number, private readonly fn: () => Promise<T>) {}
  async get(): Promise<T> {
    if (this.value !== null && Date.now() - this.at < this.ttlMs) return this.value;
    this.inflight ??= this.fn().then(
      (v) => {
        this.value = v;
        this.at = Date.now();
        this.inflight = null;
        return v;
      },
      (err) => {
        this.inflight = null;
        throw err;
      },
    );
    return this.inflight;
  }
}
