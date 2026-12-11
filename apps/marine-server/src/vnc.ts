import net from "node:net";
import WebSocket, { type WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { describeError, redactUrl, type Logger } from "./adapters/common.js";

/**
 * Same-origin WebSocket proxy for the browser noVNC client.
 *
 * The destination is fixed by configuration (the existing websockify endpoint,
 * or a VNC server over TCP); the browser cannot choose it, so this is not an
 * open proxy. VNC authentication stays end-to-end between the noVNC client and
 * the VNC server: the VNC password never reaches James (VNC auth is a
 * challenge-response computed in the browser) and is not logged or stored.
 */
export class VncProxy {
  private active = 0;

  constructor(
    private readonly upstream: string,
    private readonly maxClients: number,
    private readonly wss: WebSocketServer,
    private readonly log: Logger,
  ) {}

  get clients(): number {
    return this.active;
  }

  /** Called after the server has checked origin and session. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.active >= this.maxClients) {
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (client) => this.bridge(client));
  }

  private bridge(client: WebSocket): void {
    this.active++;
    let closed = false;
    const queue: Buffer[] = [];
    let queued = 0;
    let sendUp: ((b: Buffer) => void) | null = null;
    let closeUp: () => void = () => {};

    const finish = (why: string) => {
      if (closed) return;
      closed = true;
      this.active--;
      closeUp();
      if (client.readyState === client.OPEN || client.readyState === client.CONNECTING) client.close(1000, why.slice(0, 100));
      this.log.info({ area: "vnc", clients: this.active }, "Remote desktop connection closed");
    };

    client.on("message", (data: Buffer, isBinary: boolean) => {
      const buf = isBinary ? data : Buffer.from(data);
      if (sendUp) return sendUp(buf);
      queued += buf.length;
      if (queued > 256 * 1024) return finish("buffer overflow");
      queue.push(buf);
    });
    client.on("close", () => finish("client closed"));
    client.on("error", () => finish("client error"));

    const flushQueue = () => {
      for (const b of queue.splice(0)) sendUp?.(b);
    };

    if (this.upstream.startsWith("tcp://")) {
      const u = new URL(this.upstream);
      const sock = net.connect({ host: u.hostname, port: Number(u.port) });
      sock.setNoDelay(true);
      sock.on("connect", () => {
        sendUp = (b) => sock.write(b);
        flushQueue();
      });
      sock.on("data", (d) => client.readyState === client.OPEN && client.send(d, { binary: true }));
      sock.on("error", (err) => {
        this.log.warn({ area: "vnc", error: describeError(err) }, "VNC server not reachable");
        finish("upstream error");
      });
      sock.on("close", () => finish("upstream closed"));
      closeUp = () => sock.destroy();
    } else {
      const up = new WebSocket(this.upstream, ["binary"], { handshakeTimeout: 5000, perMessageDeflate: false });
      up.binaryType = "nodebuffer";
      up.on("open", () => {
        sendUp = (b) => up.send(b, { binary: true });
        flushQueue();
      });
      up.on("message", (d: Buffer) => client.readyState === client.OPEN && client.send(d, { binary: true }));
      up.on("error", (err) => {
        this.log.warn({ area: "vnc", upstream: redactUrl(this.upstream), error: describeError(err) }, "websockify not reachable");
        finish("upstream error");
      });
      up.on("close", () => finish("upstream closed"));
      closeUp = () => {
        if (up.readyState === up.OPEN || up.readyState === up.CONNECTING) up.terminate();
      };
    }
    this.log.info({ area: "vnc", clients: this.active }, "Remote desktop connection opened");
  }
}
