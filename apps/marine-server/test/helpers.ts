import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

export const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

export const close = (server: http.Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

export async function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Minimal Signal K server: REST full model + delta stream, recording what clients send. */
export class MockSignalK {
  server: http.Server;
  wss = new WebSocketServer({ noServer: true });
  received: unknown[] = [];
  requests: { url: string; auth?: string; method?: string }[] = [];
  sockets = new Set<WebSocket>();
  requireToken: string | null = null;
  full: Record<string, unknown> = {};
  port = 0;

  constructor() {
    this.server = http.createServer((req, res) => {
      this.requests.push({ url: req.url ?? "", auth: req.headers.authorization, method: req.method });
      if (this.requireToken && req.headers.authorization !== `Bearer ${this.requireToken}`) {
        res.writeHead(401).end();
        return;
      }
      if (req.url === "/signalk") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ server: { id: "signalk-server-node", version: "2.38.0" } }));
        return;
      }
      if (req.url === "/signalk/v1/api/vessels/self") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(this.full));
        return;
      }
      res.writeHead(404).end();
    });
    this.server.on("upgrade", (req, socket, head) => {
      if (this.requireToken && req.headers.authorization !== `Bearer ${this.requireToken}`) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.sockets.add(ws);
        ws.send(JSON.stringify({ name: "signalk-server", version: "2.38.0", self: "vessels.urn:mrn:imo:mmsi:244000000", roles: ["master", "main"] }));
        ws.on("message", (d) => this.received.push(JSON.parse(d.toString())));
        ws.on("close", () => this.sockets.delete(ws));
      });
    });
  }

  async start(port = 0): Promise<this> {
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", () => r()));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  delta(values: { path: string; value: unknown }[], opts: { timestamp?: string; source?: string; context?: string } = {}): void {
    const msg = {
      context: opts.context ?? "vessels.urn:mrn:imo:mmsi:244000000",
      updates: [{ $source: opts.source ?? "nmea0183.GP", timestamp: opts.timestamp ?? new Date().toISOString(), values }],
    };
    for (const ws of this.sockets) ws.send(JSON.stringify(msg));
  }

  dropClients(): void {
    for (const ws of this.sockets) ws.terminate();
  }

  async stop(): Promise<void> {
    for (const ws of this.sockets) ws.terminate();
    await close(this.server);
  }
}

/** Minimal Home Assistant WebSocket API. */
export class MockHomeAssistant {
  server = http.createServer((_req, res) => res.writeHead(404).end());
  wss = new WebSocketServer({ server: this.server, path: "/api/websocket" });
  received: { type: string; id?: number; [k: string]: unknown }[] = [];
  sockets = new Set<WebSocket>();
  token = "test-token";
  states: { entity_id: string; state: string; attributes: Record<string, unknown>; last_updated: string }[] = [];
  port = 0;

  constructor() {
    this.wss.on("connection", (ws) => {
      this.sockets.add(ws);
      ws.on("close", () => this.sockets.delete(ws));
      ws.send(JSON.stringify({ type: "auth_required", ha_version: "2026.12.0" }));
      ws.on("message", (d) => {
        const msg = JSON.parse(d.toString());
        this.received.push(msg);
        if (msg.type === "auth") {
          ws.send(JSON.stringify(msg.access_token === this.token ? { type: "auth_ok", ha_version: "2026.12.0" } : { type: "auth_invalid", message: "Invalid access token" }));
        } else if (msg.type === "subscribe_entities") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const s of this.states) {
            if (msg.entity_ids.includes(s.entity_id)) a[s.entity_id] = { s: s.state, a: s.attributes, lu: Date.parse(s.last_updated) / 1000 };
          }
          ws.send(JSON.stringify({ id: msg.id, type: "event", event: { a } }));
        } else if (msg.type === "get_states") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: this.states }));
        } else if (msg.type === "ping") {
          ws.send(JSON.stringify({ id: msg.id, type: "pong" }));
        }
      });
    });
  }

  async start(): Promise<this> {
    this.port = await listen(this.server);
    return this;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Push a state change to the subscription. */
  change(entityId: string, state: string, lu: number): void {
    const sub = [...this.received].reverse().find((m) => m.type === "subscribe_entities");
    for (const ws of this.sockets) ws.send(JSON.stringify({ id: sub?.id, type: "event", event: { c: { [entityId]: { "+": { s: state, lu } } } } }));
  }

  async stop(): Promise<void> {
    for (const ws of this.sockets) ws.terminate();
    this.wss.close();
    await close(this.server);
  }
}
