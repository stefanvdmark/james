import type { ConnectionHealth } from "@james/shared";
import type { IngestUpdate, NotificationInput } from "../state/store.js";

/** Where adapters deliver normalised data. Implemented by VesselStateStore. */
export interface StateSink {
  ingestBatch(updates: IngestUpdate[]): unknown;
  notify(n: NotificationInput): unknown;
  setConnection(h: ConnectionHealth): void;
}

/** A read-only data source. Adapters never write to the boat's systems. */
export interface SourceAdapter {
  readonly id: string;
  start(): void;
  stop(): Promise<void>;
  health(): ConnectionHealth;
}

export interface AdapterLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  debug?(obj: object, msg?: string): void;
}

export const silentLogger: AdapterLogger = { info() {}, warn() {} };

/** Remove credentials and query strings from a URL before showing or logging it. */
export function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    u.search = "";
    return u.toString();
  } catch {
    return "(invalid url)";
  }
}
