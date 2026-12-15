import type * as React from "react";
import {
  MEASUREMENTS,
  MEASUREMENT_IDS,
  formatDuration,
  formatMeasurement,
  qualityExplanation,
  type ConnectionHealth,
  type StateSnapshot,
} from "@james/shared";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@james/ui/table";
import { CardHeading, Disclosure, Panel, QualityBadge, SectionTitle, StatusBadge } from "./ui";

/** One row in the health lists. `j-health-row` is a stable hook for tests. */
function HealthRow({ children }: { children: React.ReactNode }) {
  return (
    <div className="j-health-row grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b border-[#ece7de] py-2.5 last:border-b-0 [&>p]:col-span-full [&>p]:m-0 [&>p]:text-[0.86rem] [&>p]:text-muted-foreground">
      {children}
    </div>
  );
}

const techTable = "font-mono text-[0.78rem] [&_td]:h-auto [&_td]:px-1.5 [&_td]:py-1 [&_td]:align-top [&_td]:whitespace-normal [&_td]:[overflow-wrap:anywhere] [&_th]:h-auto [&_th]:px-1.5 [&_th]:py-1";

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

const STATUS_BADGE: Record<ConnectionHealth["status"], { tone: "ok" | "warn" | "danger" | "neutral"; label: string; icon: "check" | "clock" | "alert" | "question" }> = {
  connected: { tone: "ok", label: "Connected", icon: "check" },
  connecting: { tone: "neutral", label: "Connecting", icon: "clock" },
  disconnected: { tone: "warn", label: "Disconnected", icon: "alert" },
  error: { tone: "danger", label: "Error", icon: "alert" },
  disabled: { tone: "neutral", label: "Off", icon: "question" },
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
      <Panel>
        <CardHeading>Connections</CardHeading>
        <HealthRow>
          <strong>This screen ↔ James</strong>
          <StatusBadge tone={linkStatus === "live" ? "ok" : "warn"} icon={linkStatus === "live" ? "check" : "clock"}>
            {linkStatus === "live" ? "Live" : "Reconnecting"}
          </StatusBadge>
        </HealthRow>
        {snapshot.connections.length === 0 && <p className="m-0 py-6 text-center text-muted-foreground">No data sources are configured.</p>}
        {snapshot.connections.map((c) => {
          const b = STATUS_BADGE[c.status];
          return (
            <HealthRow key={c.id}>
              <strong>{FRIENDLY[c.kind] ?? c.label}</strong>
              <StatusBadge tone={b.tone} icon={b.icon}>
                {b.label}
              </StatusBadge>
              <p>{connectionText(c, boatNow)}</p>
            </HealthRow>
          );
        })}
      </Panel>

      <SectionTitle>Sensors and readings</SectionTitle>
      <Panel>
        {configured.map((id) => {
          const m = snapshot.measurements[id]!;
          return (
            <HealthRow key={id}>
              <span>
                <strong>{MEASUREMENTS[id].label}</strong>{" "}
                <span className="text-muted-foreground">· {m.quality === "ok" || m.quality === "stale" ? formatMeasurement(m) : "—"}</span>
              </span>
              <QualityBadge quality={m.quality} />
              <p>
                {qualityExplanation(m.quality, m.reason, m.staleAfterSec)}
                {m.ageSec !== null && m.quality !== "missing" ? ` Last fresh reading ${formatDuration(m.ageSec)} ago.` : ""}
              </p>
            </HealthRow>
          );
        })}
      </Panel>

      <Disclosure summary="Technical view" className="mt-4">
        <p className="my-2 text-sm text-muted-foreground">
          Source references, timestamps and connection details for troubleshooting. Times are ISO 8601 (UTC). Observed = time reported by the
          source; received = time James received it (used for freshness).
        </p>
        <Panel className="p-2">
          <Table className={techTable}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Measurement</TableHead>
                <TableHead scope="col">Source</TableHead>
                <TableHead scope="col">Value (canonical)</TableHead>
                <TableHead scope="col">Quality</TableHead>
                <TableHead scope="col">Observed</TableHead>
                <TableHead scope="col">Received</TableHead>
                <TableHead scope="col">Stale after</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {MEASUREMENT_IDS.map((id) => {
                const m = snapshot.measurements[id]!;
                return (
                  <TableRow key={id}>
                    <TableCell>{id}</TableCell>
                    <TableCell>{m.source ? `${m.source.adapter}: ${m.source.ref}${m.source.label ? ` (${m.source.label})` : ""}` : "—"}</TableCell>
                    <TableCell>
                      {m.value === null ? "null" : String(m.value)} {m.unit}
                    </TableCell>
                    <TableCell>
                      {m.quality}
                      {m.reason ? ` / ${m.reason}` : ""}
                    </TableCell>
                    <TableCell>{m.observedAt ?? "—"}</TableCell>
                    <TableCell>{m.receivedAt ?? "—"}</TableCell>
                    <TableCell>{m.staleAfterSec} s</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Panel>
        <Panel className="mt-3 p-2">
          <Table className={techTable}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Connection</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Last message</TableHead>
                <TableHead scope="col">Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {snapshot.connections.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>{c.id}</TableCell>
                  <TableCell>{c.status}</TableCell>
                  <TableCell>{c.lastMessageAt ?? "—"}</TableCell>
                  <TableCell>
                    {Object.entries(c.technical ?? {})
                      .map(([k, v]) => `${k}=${v}`)
                      .join("; ")}
                    {c.lastError ? `; lastError=${c.lastError}` : ""}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
        <p className="my-2 text-sm text-muted-foreground">
          API: <code>GET /api/v1/state</code>, <code>/api/v1/events</code>, <code>/api/v1/history</code>; live updates over <code>/api/v1/ws</code>.
          Snapshot generated {snapshot.generatedAt}.
        </p>
      </Disclosure>
    </div>
  );
}
