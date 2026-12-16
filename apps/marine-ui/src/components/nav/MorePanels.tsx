import { useState } from "react";
import { Crosshair, Eye, FileText, Hand, Monitor, Minus, Navigation2, Plus, Unplug } from "lucide-react";
import type { NavCommandResult, NavigationState } from "@james/marine";
import { distanceNm } from "@james/marine";
import { fmtDeg, fmtLatLon, fmtNm, navCommand } from "../../lib/navigation";
import { navigate } from "../../lib/router";
import type { VncStatus } from "../VncView";
import { Button, cx, EmptyState, Pill } from "../common";
import { Input } from "@/components/ui/input";
import { ActionButton, ResultNote, Row, SectionTitle } from "./ui";
import { routeTitle } from "./RoutesPanel";

function bearing(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}

/** Waypoints of the active route (or the selected one), with range and bearing from OpenCPN's fix. */
export function WaypointsPanel({ state, selected }: { state: NavigationState; selected: string | null }) {
  const [result, setResult] = useState<NavCommandResult | null>(null);
  const guid = state.active?.routeGuid ?? selected;
  const route = guid ? state.routes?.find((r) => r.guid === guid) : undefined;
  const fix = state.fix && state.serverTime - state.fix.receivedAt < 15_000 ? state.fix : null; // state is re-pushed every fix, so serverTime is current while fixes arrive
  if (!route) {
    return (
      <EmptyState title="No route selected">
        Start navigation or pick a route under Routes to see its waypoints here. Individual marks are managed in OpenCPN's Route & Mark Manager.
      </EmptyState>
    );
  }
  return (
    <div>
      <p className="mb-2 text-sm">
        <span className="font-semibold">{routeTitle(route)}</span> {route.active && <Pill tone="ok">Active</Pill>}
      </p>
      {!fix && <p className="mb-2 text-xs text-muted-foreground">No current position from OpenCPN: range and bearing are not shown.</p>}
      {result && <ResultNote result={result} onDismiss={() => setResult(null)} />}
      <ol className="divide-y divide-border/60">
        {route.points.map((p, i) => (
          <li key={p.guid} className={cx("flex min-h-14 items-center gap-3 py-1.5", p.active && "rounded-lg bg-ok/10 px-1")}>
            <span className="tnum w-6 text-right text-xs text-faint">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {p.name || `Point ${i + 1}`} {p.active && <Pill tone="ok">Next</Pill>}
              </span>
              <span className="tnum block text-xs text-muted-foreground">
                {fix ? `${fmtNm(distanceNm(fix.lat, fix.lon, p.lat, p.lon))} · ${fmtDeg(bearing(fix.lat, fix.lon, p.lat, p.lon))} from vessel` : fmtLatLon(p.lat, p.lon)}
              </span>
            </span>
            <ActionButton size="sm" variant="ghost" onRun={async () => setResult(await navCommand("chart.jumpTo", { lat: p.lat, lon: p.lon }))}>
              <Eye size={15} />
              <span className="sr-only">Show on chart</span>
            </ActionButton>
          </li>
        ))}
      </ol>
      {fix && <p className="mt-2 text-[11px] text-faint">Range and bearing: great circle from OpenCPN's position, computed by James. Bearings are true.</p>}
    </div>
  );
}

export function ChartPanel({ state, vnc, interact, setInteract }: { state: NavigationState; vnc: VncStatus | null; interact: boolean; setInteract: (v: boolean) => void }) {
  const [result, setResult] = useState<NavCommandResult | null>(null);
  const run = async (p: Promise<NavCommandResult>) => setResult(await p);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <ActionButton onRun={() => run(navCommand("chart.zoom", { factor: 2 }))}>
          <Plus size={16} /> Zoom in
        </ActionButton>
        <ActionButton onRun={() => run(navCommand("chart.zoom", { factor: 0.5 }))}>
          <Minus size={16} /> Zoom out
        </ActionButton>
        <ActionButton onRun={() => run(navCommand("chart.centerVessel"))}>
          <Crosshair size={16} /> Vessel
        </ActionButton>
      </div>
      {state.capabilities.find((c) => c.id === "chart.follow")?.status === "available" && (
        <ActionButton className="min-h-12 w-full" variant={state.follow ? "primary" : "outline"} onRun={() => run(navCommand("chart.follow", { enable: !state.follow }))}>
          <Navigation2 size={16} /> {state.follow === null ? "Follow vessel: unknown" : state.follow ? "Following the vessel (tap to stop)" : "Follow the vessel"}
        </ActionButton>
      )}
      {result && <ResultNote result={result} onDismiss={() => setResult(null)} />}
      <Button className="min-h-12 w-full" variant={interact ? "primary" : "outline"} onClick={() => setInteract(!interact)}>
        <Hand size={16} /> {interact ? "Chart touch goes to OpenCPN (tap to lock)" : "Chart is locked (tap to interact)"}
      </Button>
      <p className="text-xs text-muted-foreground">
        When interacting: tap = click, drag = pan, two-finger drag = zoom, long press = right-click menu. Locked prevents accidental input.
      </p>
      <SectionTitle>Chart picture</SectionTitle>
      <dl>
        <Row label="Remote desktop" tone={vnc?.state === "connected" ? undefined : "warn"}>
          {vnc?.state ?? "—"}
        </Row>
        <Row label="OpenCPN chart view" tone={state.viewport ? undefined : "muted"}>
          {state.viewport ? `${fmtLatLon(state.viewport.clat, state.viewport.clon)}` : "unknown"}
        </Row>
      </dl>
      <p className="text-xs text-muted-foreground">
        The picture is OpenCPN's own screen. A connected picture does not prove the chart is current; navigation figures above come from OpenCPN through the bridge with their own age. Follow mode is OpenCPN's own setting (James can switch it with OpenCPN 5.14 and bridge 0.2; otherwise use OpenCPN's follow button).
      </p>
      <Button className="min-h-11 w-full" onClick={() => navigate("/apps/desktop")}>
        <Monitor size={16} /> Advanced Desktop
      </Button>
    </div>
  );
}

export function MorePanel({ state }: { state: NavigationState }) {
  const [log, setLog] = useState<string[] | null>(null);
  const [result, setResult] = useState<NavCommandResult | null>(null);
  const [pin, setPin] = useState("");
  const b = state.bridge;
  return (
    <div className="space-y-1">
      <SectionTitle>OpenCPN connection</SectionTitle>
      <dl>
        <Row label="Bridge plugin" tone={b.state === "connected" ? undefined : "warn"}>
          {b.state.replace("_", " ")}
          {b.version ? ` · ${b.version}` : ""}
        </Row>
        {b.detail && <p className="pb-2 text-xs text-muted-foreground">{b.detail}</p>}
        <Row label="OpenCPN">{state.opencpn.version ?? "unknown"}</Row>
        <Row label="Chart keyboard focus">{state.opencpn.canvasHasFocus === null ? "unknown" : state.opencpn.canvasHasFocus ? "yes" : "no"}</Row>
        {state.opencpn.modalDialog && <Row label="Open dialog" tone="warn">{state.opencpn.modalDialog}</Row>}
        {state.opencpn.restartedAt && <Row label="OpenCPN restarted">{new Date(state.opencpn.restartedAt).toLocaleTimeString()}</Row>}
        <Row label="Route activation from James">{state.navigationCommands === "enabled" ? "enabled" : "disabled (OpenCPN UI)"}</Row>
        <Row label="OpenCPN REST (5.10+)">
          {state.rest.state}
          {state.rest.version ? ` · ${state.rest.version}` : ""}
        </Row>
        {state.rest.detail && <p className="pb-2 text-xs text-muted-foreground">{state.rest.detail}</p>}
      </dl>
      {(state.rest.state === "unpaired" || state.rest.state === "pairing" || state.rest.state === "paired") && (
        <div className="rounded-xl border border-border p-3">
          {state.rest.state === "paired" ? (
            <ActionButton variant="ghost" onRun={async () => setResult(await navCommand("rest.forget"))}>
              <Unplug size={15} /> Forget pairing
            </ActionButton>
          ) : state.rest.state === "pairing" ? (
            <form
              className="flex gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                setResult(await navCommand("rest.confirmPin", { pin }));
                setPin("");
              }}
            >
              <Input inputMode="numeric" pattern="\d{4}" maxLength={4} placeholder="PIN shown in OpenCPN" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} className="h-11 flex-1 text-base" autoComplete="off" />
              <Button type="submit" variant="primary" className="min-h-11" disabled={pin.length !== 4}>
                Pair
              </Button>
            </form>
          ) : (
            <ActionButton variant="outline" className="w-full" onRun={async () => setResult(await navCommand("rest.requestPin"))}>
              Pair with OpenCPN (shows a PIN in OpenCPN)
            </ActionButton>
          )}
        </div>
      )}
      {result && <ResultNote result={result} onDismiss={() => setResult(null)} />}

      <SectionTitle>What works how</SectionTitle>
      <ul className="divide-y divide-border/60">
        {state.capabilities.map((c) => (
          <li key={c.id} className="py-2">
            <div className="flex items-center gap-2">
              <span className="flex-1 text-sm font-medium">{c.label}</span>
              <Pill tone={c.status === "available" ? "ok" : c.status === "fallback" ? "neutral" : "warn"}>{c.status === "available" ? "In James" : c.status === "fallback" ? "In OpenCPN" : "Unavailable"}</Pill>
            </div>
            <p className="text-xs text-muted-foreground">{c.detail}</p>
          </li>
        ))}
      </ul>

      <SectionTitle>Recent OpenCPN events</SectionTitle>
      {state.events.length ? (
        <ul className="space-y-1 text-xs">
          {[...state.events].reverse().slice(0, 12).map((e, i) => (
            <li key={`${e.seq}-${e.at}-${i}`} className="tnum text-muted-foreground">
              {new Date(e.at).toLocaleTimeString()} · {e.id.replace(/^OCPN_|^JAMES_/, "").replaceAll("_", " ").toLowerCase()}
              {e.id === "JAMES_NOTE" ? `: ${e.text}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">None yet.</p>
      )}

      <SectionTitle>Diagnostics</SectionTitle>
      <ActionButton
        variant="ghost"
        onRun={async () => {
          const r = await fetch("/api/v1/opencpn/log", { credentials: "same-origin" });
          const d = (await r.json().catch(() => ({}))) as { lines?: string[]; message?: string };
          setLog(d.lines ?? [d.message ?? `HTTP ${r.status}`]);
        }}
      >
        <FileText size={15} /> Show OpenCPN log (last 200 lines)
      </ActionButton>
      {log && <pre className="scroll-thin mt-2 max-h-64 overflow-auto rounded-lg bg-muted p-2 text-[10px] leading-snug">{log.join("\n")}</pre>}

      <SectionTitle>Leave Navigation</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        {[
          ["/", "Overview"],
          ["/helm", "Helm"],
          ["/anchor", "Anchor"],
          ["/apps/desktop", "Advanced Desktop"],
          ["/settings", "Settings"],
        ].map(([p, l]) => (
          <Button key={p} className="min-h-11" onClick={() => navigate(p!)}>
            {l}
          </Button>
        ))}
      </div>
      <p className="pt-3 text-[11px] text-faint">Experimental. James never controls the autopilot and never starts navigation on its own.</p>
    </div>
  );
}
