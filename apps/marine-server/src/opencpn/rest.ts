/**
 * Client for OpenCPN's built-in REST server (OpenCPN 5.10 and newer; 5.8 only
 * accepts object uploads). Verified against OpenCPN Release_5.10.2 and
 * Release_5.12.4 model/src/rest_server.cpp:
 *
 *  - HTTPS on port 8443 with a self-signed certificate created by OpenCPN.
 *    James pins the certificate fingerprint at pairing time (trust on first
 *    use) instead of disabling verification for good.
 *  - GET /api/get-version → {"version": "x.y.z"} (no authentication, no dialog).
 *  - GET /api/ping?source&apikey → {"result": n, "version": "…"}.
 *  - GET /api/activate-route?source&apikey&guid → {"result": n}. OpenCPN
 *    returns NoError without checking that the GUID exists, so the caller must
 *    read the active route back (James does so through the bridge).
 *  - An unknown source/apikey makes OpenCPN show a PIN on its own screen and
 *    answer NewPinRequested (5). apikey = first 12 hex chars of
 *    sha256(4-digit PIN).
 *
 * The REST server is only touched on explicit user actions (pairing,
 * activation) because a stale key makes OpenCPN pop up a PIN dialog.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import type { TLSSocket } from "node:tls";

export const REST_RESULT: Record<number, string> = {
  0: "OK",
  1: "Generic error",
  2: "Object rejected",
  3: "Duplicate rejected",
  4: "Route insert error",
  5: "New PIN requested",
  6: "Object parse error",
  100: "No reply",
};

export function apiKeyForPin(pin: string): string {
  if (!/^\d{4}$/.test(pin)) throw new Error("The PIN has four digits.");
  return crypto.createHash("sha256").update(pin).digest("hex").slice(0, 12);
}

export interface RestPairing {
  source: string;
  apikey: string;
  fingerprint256: string;
  pairedAt: number;
}

export class RestError extends Error {
  constructor(
    readonly kind: "unreachable" | "tls" | "http" | "protocol" | "pin" | "result",
    message: string,
    readonly result: number | null = null,
  ) {
    super(message);
  }
}

export interface RestReply {
  body: Record<string, unknown>;
  fingerprint256: string;
}

export class OpenCpnRest {
  private pairing: RestPairing | null = null;
  private readonly file: string;

  constructor(
    private readonly url: string,
    readonly source: string,
    dataDir: string,
    private readonly timeoutMs = 12_000,
  ) {
    this.file = path.join(dataDir, "opencpn-rest.json");
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as RestPairing;
      if (raw && typeof raw.apikey === "string" && typeof raw.fingerprint256 === "string" && raw.source === source) this.pairing = raw;
    } catch {
      /* not paired yet */
    }
  }

  get paired(): RestPairing | null {
    return this.pairing;
  }

  forget() {
    this.pairing = null;
    fs.rmSync(this.file, { force: true });
  }

  private save(p: RestPairing) {
    this.pairing = p;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** GET with optional certificate pin. */
  get(pathAndQuery: string, pin: string | null): Promise<RestReply> {
    const u = new URL(pathAndQuery, this.url);
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: u.hostname,
          port: Number(u.port || 443),
          path: u.pathname + u.search,
          method: "GET",
          // OpenCPN's certificate is self-signed; identity is checked by the fingerprint pin below.
          rejectUnauthorized: false,
          agent: false,
          headers: { Accept: "application/json" },
        },
        (res) => {
          const sock = res.socket as TLSSocket;
          const fp = sock.getPeerCertificate?.()?.fingerprint256 ?? "";
          if (pin && fp !== pin) {
            res.destroy();
            return reject(new RestError("tls", "OpenCPN's certificate changed since pairing. Pair again if OpenCPN was reinstalled."));
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > 256 * 1024) res.destroy(new Error("Response too large"));
            else chunks.push(c);
          });
          res.on("end", () => {
            if ((res.statusCode ?? 0) >= 400) return reject(new RestError("http", `OpenCPN REST answered HTTP ${res.statusCode}`));
            try {
              resolve({ body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>, fingerprint256: fp });
            } catch {
              reject(new RestError("protocol", "OpenCPN REST returned invalid JSON"));
            }
          });
          res.on("error", (e) => reject(new RestError("unreachable", e.message)));
        },
      );
      req.setTimeout(this.timeoutMs, () => req.destroy(new RestError("unreachable", "OpenCPN REST did not answer in time")));
      req.on("error", (e: NodeJS.ErrnoException) =>
        reject(e instanceof RestError ? e : new RestError("unreachable", e.code === "ECONNREFUSED" ? "OpenCPN REST server is not enabled or not reachable" : e.message)),
      );
      req.end();
    });
  }

  /** Unauthenticated version probe (no dialog on the OpenCPN screen). */
  async version(): Promise<string | null> {
    const r = await this.get("/api/get-version", this.pairing?.fingerprint256 ?? null);
    return typeof r.body.version === "string" ? r.body.version : null;
  }

  /**
   * Step 1 of pairing: a ping with a fresh random key. OpenCPN shows a PIN on
   * its own screen and answers NewPinRequested.
   */
  async requestPin(): Promise<{ fingerprint256: string; result: number }> {
    const dummy = crypto.randomBytes(6).toString("hex"); // ≥10 chars → OpenCPN uses the sha256 key scheme
    const r = await this.get(`/api/ping?source=${encodeURIComponent(this.source)}&apikey=${dummy}`, null);
    const result = Number(r.body.result);
    return { fingerprint256: r.fingerprint256, result };
  }

  /** Step 2: confirm with the PIN shown in OpenCPN. Stores the key only if OpenCPN accepts it. */
  async confirmPin(pin: string, fingerprint256: string): Promise<RestPairing> {
    const apikey = apiKeyForPin(pin);
    const r = await this.get(`/api/ping?source=${encodeURIComponent(this.source)}&apikey=${apikey}`, fingerprint256);
    const result = Number(r.body.result);
    if (result !== 0) throw new RestError(result === 5 ? "pin" : "result", result === 5 ? "OpenCPN did not accept that PIN. It shows a new PIN now." : `OpenCPN answered: ${REST_RESULT[result] ?? result}`, result);
    const p = { source: this.source, apikey, fingerprint256, pairedAt: Date.now() };
    this.save(p);
    return p;
  }

  /** Ask OpenCPN to activate a route. The caller must verify the result by reading OpenCPN's active route back. */
  async activateRoute(guid: string): Promise<number> {
    const p = this.pairing;
    if (!p) throw new RestError("pin", "James is not paired with OpenCPN's REST server.");
    const r = await this.get(`/api/activate-route?source=${encodeURIComponent(p.source)}&apikey=${p.apikey}&guid=${encodeURIComponent(guid)}`, p.fingerprint256);
    const result = Number(r.body.result);
    if (result === 5) this.forget(); // OpenCPN discarded our key and shows a new PIN
    return result;
  }
}
