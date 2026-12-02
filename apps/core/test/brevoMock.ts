import http from "node:http";
import type { AddressInfo } from "node:net";

/** In-memory Brevo API v3 mock. No real API calls or e-mails in tests. */

export interface MockContact {
  listIds: number[];
  emailBlacklisted: boolean;
  listUnsubscribed: number[];
  attributes: Record<string, unknown>;
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  apiKey: string | null;
  body: Record<string, unknown> | null;
}

type Scripted = { status: number; body?: unknown; headers?: Record<string, string>; hang?: boolean };

export class MockBrevo {
  server: http.Server;
  url = "";
  contacts = new Map<string, MockContact>();
  /** Pending double opt-ins: email → list ids to add once "confirmed". */
  pendingDoi = new Map<string, number[]>();
  requests: RecordedRequest[] = [];
  /** Responses to use instead of normal behaviour, per "METHOD /path-prefix", consumed in order. */
  script = new Map<string, Scripted[]>();
  readonly apiKey = "xkeysib-test-key";

  constructor() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => void this.handle(req, res, Buffer.concat(chunks).toString("utf8")));
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v3`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  on(route: string, ...responses: Scripted[]): void {
    this.script.set(route, [...(this.script.get(route) ?? []), ...responses]);
  }

  /** Simulates the person clicking the confirmation link. */
  confirm(email: string): void {
    const lists = this.pendingDoi.get(email);
    if (!lists) throw new Error("no pending DOI");
    const c = this.contacts.get(email) ?? { listIds: [], emailBlacklisted: false, listUnsubscribed: [], attributes: {} };
    c.listIds = [...new Set([...c.listIds, ...lists])];
    this.contacts.set(email, c);
    this.pendingDoi.delete(email);
  }

  writes(): RecordedRequest[] {
    return this.requests.filter((r) => r.method !== "GET");
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse, raw: string): Promise<void> {
    const u = new URL(req.url ?? "/", "http://x");
    const path = u.pathname.replace(/^\/v3/, "");
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    const rec: RecordedRequest = { method: req.method!, path, query: u.searchParams, apiKey: (req.headers["api-key"] as string) ?? null, body };
    this.requests.push(rec);
    const send = (status: number, payload?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(payload === undefined ? "" : JSON.stringify(payload));
    };

    const route = `${req.method} ${path.startsWith("/contacts/doubleOptinConfirmation") ? "/contacts/doubleOptinConfirmation" : path.startsWith("/contacts/") ? "/contacts/:id" : path}`;
    const scripted = this.script.get(route)?.shift();
    if (scripted) {
      if (scripted.hang) return; // never answers → client timeout
      return send(scripted.status, scripted.body ?? (scripted.status >= 400 ? { code: "scripted", message: "scripted" } : undefined), scripted.headers);
    }
    if (rec.apiKey !== this.apiKey) return send(401, { code: "unauthorized", message: "Key not found" });

    if (route === "GET /contacts/:id") {
      const email = decodeURIComponent(path.slice("/contacts/".length));
      const c = this.contacts.get(email);
      if (!c) return send(404, { code: "document_not_found", message: "Contact does not exist" });
      return send(200, { email, id: 1, emailBlacklisted: c.emailBlacklisted, listIds: c.listIds, listUnsubscribed: c.listUnsubscribed, attributes: c.attributes });
    }
    if (route === "POST /contacts") {
      const email = String(body?.email);
      if (this.contacts.has(email)) return send(400, { code: "duplicate_parameter", message: "Contact already exist" });
      this.contacts.set(email, { listIds: (body?.listIds as number[]) ?? [], emailBlacklisted: false, listUnsubscribed: [], attributes: (body?.attributes as Record<string, unknown>) ?? {} });
      return send(201, { id: 2 });
    }
    if (route === "PUT /contacts/:id") {
      const email = decodeURIComponent(path.slice("/contacts/".length));
      const c = this.contacts.get(email);
      if (!c) return send(404, { code: "document_not_found", message: "Contact does not exist" });
      c.listIds = [...new Set([...c.listIds, ...((body?.listIds as number[]) ?? [])])];
      c.attributes = { ...c.attributes, ...((body?.attributes as Record<string, unknown>) ?? {}) };
      return send(204);
    }
    if (route === "POST /contacts/doubleOptinConfirmation") {
      const email = String(body?.email);
      if (!Array.isArray(body?.includeListIds) || typeof body?.templateId !== "number" || typeof body?.redirectionUrl !== "string") {
        return send(400, { code: "missing_parameter", message: "missing" });
      }
      this.pendingDoi.set(email, body.includeListIds as number[]);
      return send(this.contacts.has(email) ? 204 : 201);
    }
    return send(404, { code: "not_found" });
  }
}
