import type { AppDefinition, AppStatus, Binding, Capabilities, Layout, MetricDef, SystemHealth, VesselMode, VesselModeState } from "@james/marine";
import type { DemoScenario } from "@james/marine";

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly body: unknown = null) {
    super(message);
  }
}

export async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(res.status, data.message ?? `HTTP ${res.status}`, data);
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
  experiments?: { navigation: boolean; boatModel?: boolean };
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
  haEntities: () => request<{ entities: DiscoveredEntity[] }>("GET", "/api/v1/homeassistant/entities"),
};
