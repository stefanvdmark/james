import {
  MEASUREMENTS,
  MEASUREMENT_IDS,
  formatDuration,
  formatMeasurement,
  qualityExplanation,
  type ConnectionHealth,
  type StateSnapshot,
} from "@james/shared";
import { Icon, QualityBadge } from "./ui";

const FRIENDLY: Record<ConnectionHealth["kind"], string> = {
  simulator: "Demo simulator (stands in for the boat's systems)",
  signalk: "Boat data and instruments (Signal K)",
  homeassistant: "Home automation and wireless sensors (Home Assistant)",
  assistant: "AI assistant",
};

function connectionText(c: ConnectionHealth, boatNow: number): string {
  const last = c.lastMessageAt ? `last message ${formatDuration(Math.max(0, (boatNow - Date.parse(c.lastMessageAt)) / 1000))} ago` : "no messages yet";
  switch (c.status) {
    case "connected":
      return `Connected · ${last}.`;
    case "connecting":
      return "Connecting…";
    case "disconnected":
      return `Not connected. ${c.nextRetryAt ? `Trying again in ${formatDuration(Math.max(0, (Date.parse(c.nextRetryAt) - boatNow) / 1000))}` : "Retrying"} (attempt ${c.reconnectAttempts}).`;
    case "error":
      return `Problem: ${c.lastError ?? "unknown error"}. James keeps retrying.`;
    case "disabled":
      return "Not configured.";
  }
}

const STATUS_BADGE: Record<ConnectionHealth["status"], { cls: string; label: string; icon: "check" | "clock" | "alert" | "question" }> = {
  connected: { cls: "j-q-ok", label: "Connected", icon: "check" },
  connecting: { cls: "j-q-missing", label: "Connecting", icon: "clock" },
  disconnected: { cls: "j-q-stale", label: "Disconnected", icon: "alert" },
  error: { cls: "j-sev-alarm", label: "Error", icon: "alert" },
  disabled: { cls: "j-q-missing", label: "Off", icon: "question" },
};

export function Health({ snapshot, linkStatus }: { snapshot: StateSnapshot; linkStatus: string }) {
  const boatNow = Date.parse(snapshot.generatedAt);
  const rank = { stale: 0, unavailable: 1, missing: 2, ok: 3 } as const;
  // Problems first, so a quiet sensor is never buried in a long list.
  const configured = MEASUREMENT_IDS.filter((id) => snapshot.measurements[id]!.reason !== "not_configured").sort(
    (a, b) => rank[snapshot.measurements[a]!.quality] - rank[snapshot.measurements[b]!.quality],
  );
  return (
    <div>
      <h1>System health</h1>
      <div className="j-card">
        <h3>Connections</h3>
        <div className="j-health-row">
          <strong>This screen ↔ James</strong>
          <span className={`j-badge ${linkStatus === "live" ? "j-q-ok" : "j-q-stale"}`}>
            <Icon name={linkStatus === "live" ? "check" : "clock"} size={12} />
            {linkStatus === "live" ? "Live" : "Reconnecting"}
          </span>
        </div>
        {snapshot.connections.length === 0 && <p className="j-empty">No data sources are configured.</p>}
        {snapshot.connections.map((c) => {
          const b = STATUS_BADGE[c.status];
          return (
            <div className="j-health-row" key={c.id}>
              <strong>{FRIENDLY[c.kind] ?? c.label}</strong>
              <span className={`j-badge ${b.cls}`}>
                <Icon name={b.icon} size={12} />
                {b.label}
              </span>
              <p>{connectionText(c, boatNow)}</p>
            </div>
          );
        })}
      </div>

      <h2 className="j-section-title">Sensors and readings</h2>
      <div className="j-card">
        {configured.map((id) => {
          const m = snapshot.measurements[id]!;
          return (
            <div className="j-health-row" key={id}>
              <span>
                <strong>{MEASUREMENTS[id].label}</strong> <span className="j-muted">· {m.quality === "ok" || m.quality === "stale" ? formatMeasurement(m) : "—"}</span>
              </span>
              <QualityBadge quality={m.quality} />
              <p>
                {qualityExplanation(m.quality, m.reason, m.staleAfterSec)}
                {m.ageSec !== null && m.quality !== "missing" ? ` Last fresh reading ${formatDuration(m.ageSec)} ago.` : ""}
              </p>
            </div>
          );
        })}
      </div>

      <details className="j-tech">
        <summary>Technical view</summary>
        <p className="j-small j-muted">
          Source references, timestamps and connection details for troubleshooting. Times are ISO 8601 (UTC). Observed = time reported by the
          source; received = time James received it (used for freshness).
        </p>
        <div className="j-card j-table-scroll">
          <table className="j-tech-table">
            <thead>
              <tr>
                <th scope="col">Measurement</th>
                <th scope="col">Source</th>
                <th scope="col">Value (canonical)</th>
                <th scope="col">Quality</th>
                <th scope="col">Observed</th>
                <th scope="col">Received</th>
                <th scope="col">Stale after</th>
              </tr>
            </thead>
            <tbody>
              {MEASUREMENT_IDS.map((id) => {
                const m = snapshot.measurements[id]!;
                return (
                  <tr key={id}>
                    <td>{id}</td>
                    <td>{m.source ? `${m.source.adapter}: ${m.source.ref}${m.source.label ? ` (${m.source.label})` : ""}` : "—"}</td>
                    <td>
                      {m.value === null ? "null" : String(m.value)} {m.unit}
                    </td>
                    <td>
                      {m.quality}
                      {m.reason ? ` / ${m.reason}` : ""}
                    </td>
                    <td>{m.observedAt ?? "—"}</td>
                    <td>{m.receivedAt ?? "—"}</td>
                    <td>{m.staleAfterSec} s</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="j-card j-table-scroll" style={{ marginTop: 12 }}>
          <table className="j-tech-table">
            <thead>
              <tr>
                <th scope="col">Connection</th>
                <th scope="col">Status</th>
                <th scope="col">Last message</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.connections.map((c) => (
                <tr key={c.id}>
                  <td>{c.id}</td>
                  <td>{c.status}</td>
                  <td>{c.lastMessageAt ?? "—"}</td>
                  <td>
                    {Object.entries(c.technical ?? {})
                      .map(([k, v]) => `${k}=${v}`)
                      .join("; ")}
                    {c.lastError ? `; lastError=${c.lastError}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="j-small j-muted">
          API: <code>GET /api/v1/state</code>, <code>/api/v1/events</code>, <code>/api/v1/history</code>; live updates over{" "}
          <code>/api/v1/ws</code>. Snapshot generated {snapshot.generatedAt}.
        </p>
      </details>
    </div>
  );
}
