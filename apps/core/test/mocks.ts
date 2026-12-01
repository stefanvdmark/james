import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

/** Minimal Signal K server: REST full model + delta stream, optional bearer token. */
export class MockSignalK {
  server = http.createServer((req, res) => this.onHttp(req, res));
  wss = new WebSocketServer({ noServer: true });
  clients = new Set<WebSocket>();
  subscriptions: unknown[] = [];
  restCalls = 0;
  authHeaders: (string | undefined)[] = [];
  model: Record<string, unknown> = {};
  requireToken: string | null;
  /** Simulate the server being unreachable (REST 503, stream refused). */
  down = false;

  constructor(requireToken: string | null = null) {
    this.requireToken = requireToken;
    this.server.on("upgrade", (req, socket, head) => {
      this.authHeaders.push(req.headers.authorization);
      if (this.down) {
        socket.destroy();
        return;
      }
      if (this.requireToken && req.headers.authorization !== `Bearer ${this.requireToken}`) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.clients.add(ws);
        ws.send(JSON.stringify({ name: "mock-signalk", version: "2.0.0", self: "vessels.urn:mrn:imo:mmsi:000000000" }));
        ws.on("message", (d) => this.subscriptions.push(JSON.parse(d.toString())));
        ws.on("close", () => this.clients.delete(ws));
      });
    });
  }

  private onHttp(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.url === "/signalk/v1/api/vessels/self") {
      this.restCalls++;
      this.authHeaders.push(req.headers.authorization);
      if (this.down) {
        res.writeHead(503).end();
        return;
      }
      if (this.requireToken && req.headers.authorization !== `Bearer ${this.requireToken}`) {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(this.model));
      return;
    }
    res.writeHead(404).end();
  }

  async start(): Promise<string> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  delta(path: string, value: unknown, timestamp = new Date().toISOString()) {
    const msg = JSON.stringify({ context: "vessels.self", updates: [{ $source: "mock.1", timestamp, values: [{ path, value }] }] });
    for (const c of this.clients) c.send(msg);
  }

  dropClients() {
    for (const c of this.clients) c.terminate();
  }

  async stop() {
    this.dropClients();
    this.wss.close();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

/** Builds a Signal K full-model node at a dotted path. */
export function setNode(model: Record<string, unknown>, path: string, node: unknown) {
  const parts = path.split(".");
  let cur = model;
  for (const p of parts.slice(0, -1)) {
    cur[p] = (cur[p] as Record<string, unknown>) ?? {};
    cur = cur[p] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = node;
}

type HaState = { entity_id: string; state: string; attributes?: Record<string, unknown>; last_updated: string; last_reported?: string };

/** Minimal Home Assistant WebSocket API: auth, get_states, subscribe_events, ping. */
export class MockHomeAssistant {
  server = http.createServer((_req, res) => res.writeHead(404).end());
  wss = new WebSocketServer({ server: this.server, path: "/api/websocket" });
  clients = new Set<WebSocket>();
  subscriptions = new Map<WebSocket, number>();
  states: HaState[] = [];
  authAttempts = 0;
  received: Record<string, unknown>[] = [];

  constructor(private readonly token: string) {
    this.wss.on("connection", (ws) => {
      this.clients.add(ws);
      ws.on("close", () => this.clients.delete(ws));
      ws.send(JSON.stringify({ type: "auth_required", ha_version: "2026.11.0" }));
      ws.on("message", (d) => {
        const msg = JSON.parse(d.toString()) as Record<string, unknown>;
        this.received.push(msg);
        if (msg.type === "auth") {
          this.authAttempts++;
          if (msg.access_token === this.token) ws.send(JSON.stringify({ type: "auth_ok", ha_version: "2026.11.0" }));
          else {
            ws.send(JSON.stringify({ type: "auth_invalid", message: "Invalid access token" }));
            ws.close();
          }
        } else if (msg.type === "get_states") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: this.states }));
        } else if (msg.type === "subscribe_events") {
          this.subscriptions.set(ws, msg.id as number);
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: null }));
        } else if (msg.type === "ping") {
          ws.send(JSON.stringify({ id: msg.id, type: "pong" }));
        }
      });
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  change(entity_id: string, state: string, attributes: Record<string, unknown> = {}) {
    const ts = new Date().toISOString();
    const new_state = { entity_id, state, attributes, last_updated: ts, last_reported: ts };
    this.states = this.states.filter((s) => s.entity_id !== entity_id).concat(new_state);
    for (const [ws, id] of this.subscriptions) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ id, type: "event", event: { event_type: "state_changed", data: { entity_id, new_state } } }));
      }
    }
  }

  dropClients() {
    for (const c of this.clients) c.terminate();
    this.subscriptions.clear();
  }

  async stop() {
    this.dropClients();
    this.wss.close();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}
