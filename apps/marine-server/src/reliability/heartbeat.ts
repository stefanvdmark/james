import crypto from "node:crypto";
import type { HealthLevel, HeartbeatStatus } from "@james/marine";
import type { Config } from "@james/marine/schema";
import { describeError, silentLogger, type Logger } from "../adapters/common.js";

export interface HeartbeatOptions {
  config: Config["heartbeat"];
  token: string | null;
  vesselId: string;
  version: string;
  /** Minimal health: overall level and number of active alarms. */
  health: () => { level: HealthLevel; activeAlarms: number };
  clock?: () => number;
  log?: Logger;
  fetchImpl?: typeof fetch;
}

/**
 * Outbound heartbeat for an external monitor, so someone can be told when James
 * goes silent (power loss, crash, no connectivity) — the one failure James
 * cannot report itself.
 *
 * Off unless the configuration enables it, names an https endpoint and the
 * secrets file holds `heartbeatToken`. Payload is a few hundred bytes of JSON,
 * authenticated with a Bearer token and an HMAC-SHA256 signature over
 * "<timestamp>.<body>". The receiver decides when a heartbeat is missed; James
 * only claims "operational" after the operator has tested that receiver and set
 * `receiverTested`.
 */
export class Heartbeat {
  private timer: NodeJS.Timeout | null = null;
  private seq = 0;
  private readonly clock: () => number;
  private readonly log: Logger;
  private readonly fetchImpl: typeof fetch;
  private st = { lastAttemptAt: null as string | null, lastSuccessAt: null as string | null, lastError: null as string | null, consecutiveFailures: 0, lastBytes: 0 };

  constructor(private readonly o: HeartbeatOptions) {
    this.clock = o.clock ?? Date.now;
    this.log = o.log ?? silentLogger;
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  get active(): boolean {
    return this.o.config.enabled && Boolean(this.o.config.url) && Boolean(this.o.token);
  }

  status(): HeartbeatStatus {
    const c = this.o.config;
    let host: string | null;
    try {
      host = c.url ? new URL(c.url).host : null;
    } catch {
      host = null;
    }
    let state: HeartbeatStatus["state"];
    if (!c.url || !this.o.token) state = "not_configured";
    else if (!c.enabled) state = "disabled";
    else if (!this.st.lastAttemptAt) state = "pending";
    else if (this.st.consecutiveFailures > 0) state = "failing";
    else if (c.receiverTested && this.st.lastSuccessAt && this.clock() - Date.parse(this.st.lastSuccessAt) < c.intervalSec * 2000) state = "operational";
    else state = "sending";
    // Request ≈ payload + headers; a fresh TLS handshake per beat dominates (~5 KB).
    const perBeat = (this.st.lastBytes || 260) + 450 + 5000;
    return {
      state,
      endpointHost: host,
      intervalSec: c.url ? c.intervalSec : null,
      lastAttemptAt: this.st.lastAttemptAt,
      lastSuccessAt: this.st.lastSuccessAt,
      lastError: this.st.lastError,
      consecutiveFailures: this.st.consecutiveFailures,
      receiverTested: c.receiverTested,
      bytesPerDayEstimate: c.url ? Math.round((86_400 / c.intervalSec) * perBeat) : null,
    };
  }

  start(): void {
    if (!this.active || this.timer) return;
    const first = setTimeout(() => void this.beat(), 30_000);
    first.unref?.();
    this.timer = setInterval(() => void this.beat(), this.o.config.intervalSec * 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Build the signed request (exported for receiver documentation and tests). */
  request(now = this.clock()): { body: string; headers: Record<string, string> } {
    const h = this.o.health();
    const payload = {
      v: 1,
      vessel: this.o.vesselId,
      ts: new Date(now).toISOString(),
      seq: ++this.seq,
      version: this.o.version,
      health: h.level,
      alarms: h.activeAlarms,
      uptime: Math.round(process.uptime()),
      interval: this.o.config.intervalSec,
    };
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(now / 1000));
    const sig = crypto.createHmac("sha256", this.o.token ?? "").update(`${ts}.${body}`).digest("hex");
    return {
      body,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.o.token}`,
        "X-James-Timestamp": ts,
        "X-James-Signature": `sha256=${sig}`,
        "X-James-Vessel": this.o.vesselId,
      },
    };
  }

  async beat(): Promise<boolean> {
    if (!this.active) return false;
    const now = this.clock();
    const { body, headers } = this.request(now);
    this.st.lastAttemptAt = new Date(now).toISOString();
    this.st.lastBytes = Buffer.byteLength(body);
    try {
      const res = await this.fetchImpl(this.o.config.url!, { method: "POST", headers, body, signal: AbortSignal.timeout(this.o.config.timeoutSec * 1000), redirect: "error" });
      await res.body?.cancel().catch(() => {});
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "Receiver rejected the heartbeat token" : `Receiver answered HTTP ${res.status}`);
      this.st.lastSuccessAt = new Date(this.clock()).toISOString();
      this.st.lastError = null;
      this.st.consecutiveFailures = 0;
      return true;
    } catch (err) {
      this.st.lastError = describeError(err);
      this.st.consecutiveFailures++;
      if (this.st.consecutiveFailures === 1 || this.st.consecutiveFailures % 10 === 0) this.log.warn({ area: "heartbeat", error: this.st.lastError, failures: this.st.consecutiveFailures }, "Heartbeat not accepted");
      return false;
    }
  }
}
