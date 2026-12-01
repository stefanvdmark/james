import type { AssistantAnswer, HistoryResponse, LocalSummary, PublicConfig, ScenarioActionId, ScenarioId, StateSnapshot } from "@james/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** API base: works when served at / (onboard) and /demo/ (public demo). */
const API = "/api/v1";

async function request<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method: init?.method ?? "GET",
      credentials: "same-origin",
      headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "network", "James could not be reached. Check the connection.");
  }
  const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "error", data?.message ?? `Request failed (${res.status}).`);
  return data as T;
}

export const api = {
  config: () => request<PublicConfig>("/config"),
  ensureDemoSession: () => request<{ scenario: ScenarioId; created: boolean }>("/demo/session", { method: "POST", body: {} }),
  state: () => request<StateSnapshot>("/state"),
  history: (minutes = 60) => request<HistoryResponse>(`/history?minutes=${minutes}`),
  scenario: (scenarioId: ScenarioId) => request<StateSnapshot>("/demo/scenario", { method: "POST", body: { scenarioId } }),
  action: (action: ScenarioActionId) => request<StateSnapshot>("/demo/action", { method: "POST", body: { action } }),
  reset: () => request<StateSnapshot>("/demo/reset", { method: "POST", body: {} }),
  advance: (seconds: 60 | 300 | 600) => request<StateSnapshot>("/demo/advance", { method: "POST", body: { seconds } }),
  ask: (question: string) => request<AssistantAnswer>("/assistant/ask", { method: "POST", body: { question } }),
  summary: () => request<LocalSummary>("/assistant/summary"),
  preview: () => request<StateSnapshot>("/demo/preview"),
  authStatus: () => request<{ authenticated: boolean }>("/auth/status"),
  login: (password: string) => request<{ authenticated: boolean }>("/auth/login", { method: "POST", body: { password } }),
  logout: () => request<{ authenticated: boolean }>("/auth/logout", { method: "POST", body: {} }),
};
