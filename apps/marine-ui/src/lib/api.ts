import type { AppDefinition, AppStatus, Binding, Capabilities, Layout, MetricDef, SystemHealth, VesselMode, VesselModeState } from "@james/marine";
import type {
  ChannelInfo,
  ChannelKind,
  DemoScenario,
  EventCategory,
  HistoryRange,
  HistoryResponse,
  JamesEvent,
  NotificationSummary,
  NotificationTestResult,
  ReliabilityOverview,
  Severity,
  SimulationKind,
} from "@james/marine";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(res.status, data.message ?? `HTTP ${res.status}`);
  return data as T;
}

export interface Bootstrap {
  version: string;
  vessel: { name: string; type: string };
  auth: { mode: "password" | "none" };
  capabilities: Capabilities;
  apps: AppDefinition[];
  metrics: MetricDef[];
  bindings: Record<string, Binding>;
  mode: VesselModeState;
  layouts: { helm: Layout; overview: Layout };
  vnc: { enabled: boolean; label: string };
  demo: { enabled: boolean; scenarios: { id: DemoScenario; label: string; description: string }[] };
  /** Experimental features enabled on the server (absent on older servers). */
  experiments?: { navigation: boolean };
  serverTime: number;
}

export interface DiscoveredEntity {
  entityId: string;
  name: string | null;
  deviceClass: string | null;
  unit: string | null;
  state: string;
  lastUpdated: string | null;
}

/** Effective notification policy for one category (server-resolved, read-only in the UI). */
export interface EffectivePolicy {
  enabled: boolean;
  minSeverity: Severity;
  pushMinSeverity: Severity;
  channels: ChannelKind[];
  recipients: string[] | null;
  cooldownSec: number;
  repeatIntervalSec: number;
  maxRepeats: number;
  recovery: boolean;
  escalation: { afterSec: number; channels: ChannelKind[] } | null;
}

export interface ChannelsResponse {
  channels: ChannelInfo[];
  mode: VesselMode;
  policies: Record<EventCategory, EffectivePolicy>;
  modes: Record<VesselMode, Record<EventCategory, EffectivePolicy>>;
  retry: { maxAttempts: number; baseDelaySec: number; maxDelaySec: number; maxAgeSec: number };
}

export interface EventQuery {
  state?: "active" | "resolved" | "all";
  severity?: Severity[];
  category?: EventCategory[];
  simulated?: boolean;
  dismissed?: boolean;
  limit?: number;
  before?: string;
}

function eventQs(q: EventQuery): string {
  const p = new URLSearchParams();
  if (q.state && q.state !== "all") p.set("state", q.state);
  if (q.severity?.length) p.set("severity", q.severity.join(","));
  if (q.category?.length) p.set("category", q.category.join(","));
  if (q.simulated === false) p.set("simulated", "0");
  if (q.dismissed) p.set("dismissed", "1");
  if (q.limit) p.set("limit", String(q.limit));
  if (q.before) p.set("before", q.before);
  const s = p.toString();
  return s ? `?${s}` : "";
}

type EventList = { events: JamesEvent[]; summary: NotificationSummary };

export const api = {
  session: () => request<{ authRequired: boolean; authenticated: boolean }>("GET", "/api/v1/session"),
  login: (password: string) => request<{ authenticated: boolean }>("POST", "/api/v1/session/login", { password }),
  logout: () => request<{ authenticated: boolean }>("POST", "/api/v1/session/logout", {}),
  bootstrap: () => request<Bootstrap>("GET", "/api/v1/bootstrap"),
  system: () => request<SystemHealth>("GET", "/api/v1/system"),
  appsStatus: () => request<{ apps: AppStatus[] }>("GET", "/api/v1/apps/status"),
  setMode: (mode: VesselMode) => request<VesselModeState>("PUT", "/api/v1/mode", { mode }),
  saveLayout: (layout: Layout) => request<Layout>("PUT", `/api/v1/layouts/${layout.id}`, layout),
  resetLayout: (kind: "helm" | "overview") => request<Layout>("DELETE", `/api/v1/layouts/${kind}`),
  reliability: () => request<ReliabilityOverview>("GET", "/api/v1/reliability"),
  history: (range: HistoryRange) => request<HistoryResponse>("GET", `/api/v1/reliability/history?range=${range}`),
  notifications: (q: EventQuery = {}) => request<EventList>("GET", `/api/v1/notifications${eventQs(q)}`),
  timeline: (q: EventQuery = {}) => request<EventList>("GET", `/api/v1/events${eventQs(q)}`),
  notificationAction: (id: string, action: "ack" | "read" | "dismiss") => request<{ event: JamesEvent; summary: NotificationSummary }>("POST", `/api/v1/notifications/${id}/${action}`, {}),
  readAll: () => request<{ marked: number; summary: NotificationSummary }>("POST", "/api/v1/notifications/read-all", {}),
  channels: () => request<ChannelsResponse>("GET", "/api/v1/notifications/channels"),
  testNotification: (b: { severity: Severity; channel: ChannelKind; recipient?: string; message?: string }) => request<NotificationTestResult>("POST", "/api/v1/notifications/test", b),
  simulate: (kind: SimulationKind, deliver: boolean) => request<{ events: JamesEvent[]; summary: NotificationSummary }>("POST", "/api/v1/notifications/simulate", { kind, deliver }),
  haEntities: () => request<{ entities: DiscoveredEntity[] }>("GET", "/api/v1/homeassistant/entities"),
};
