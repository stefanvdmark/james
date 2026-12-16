import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, CloudSun, Eye, Navigation2, Plus, Route as RouteIcon, Square } from "lucide-react";
import type { NavCommandResult, NavigationState, NavRoute } from "@james/marine";
import { fmtNm, fmtLatLon, navCommand } from "../../lib/navigation";
import { Button, EmptyState, Pill } from "../common";
import { ActionButton, ConfirmBox, ResultNote, Row, SectionTitle } from "./ui";

/**
 * Routes as OpenCPN lists them (no James copy), route details, and the start /
 * stop navigation workflow with explicit confirmation and read-back.
 */
export function RoutesPanel({
  state,
  selected,
  onSelect,
  onNewRoute,
  canCreate,
}: {
  state: NavigationState;
  selected: string | null;
  onSelect: (guid: string | null) => void;
  onNewRoute: () => void;
  canCreate: { ok: boolean; why: string };
}) {
  const routes = state.routes ?? [];
  const route = selected ? routes.find((r) => r.guid === selected) : undefined;
  if (selected && route) return <RouteDetail state={state} route={route} onBack={() => onSelect(null)} />;
  const sorted = [...routes].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  return (
    <div>
      <Button variant="primary" className="min-h-12 w-full" disabled={!canCreate.ok} onClick={onNewRoute}>
        <Plus size={18} /> New route
      </Button>
      {!canCreate.ok && <p className="mt-1.5 text-xs text-muted-foreground">{canCreate.why}</p>}
      <SectionTitle>In OpenCPN</SectionTitle>
      {state.routes === null ? (
        <EmptyState icon={<RouteIcon />} title="Routes unavailable">
          OpenCPN is not reachable through the bridge.
        </EmptyState>
      ) : !routes.length ? (
        <EmptyState icon={<RouteIcon />} title="No routes in OpenCPN yet">
          Create one with New route, or save a weather route.
        </EmptyState>
      ) : (
        <ul className="-mx-1 divide-y divide-border/60">
          {sorted.map((r) => (
            <li key={r.guid}>
              <button type="button" data-guid={r.guid} onClick={() => onSelect(r.guid)} className="flex min-h-14 w-full items-center gap-3 rounded-lg px-1 py-2 text-left active:bg-muted">
                <span className={r.active ? "text-ok" : "text-muted-foreground"}>{r.weatherRouting ? <CloudSun size={20} /> : <RouteIcon size={20} />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{routeTitle(r)}</span>
                  <span className="tnum block text-xs text-muted-foreground">
                    {r.pointCount} points · {fmtNm(r.distanceNm)}
                    {!r.visible && " · hidden in OpenCPN"}
                  </span>
                </span>
                {r.active && <Pill tone="ok">Active</Pill>}
                <ChevronRight size={18} className="text-faint" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {state.routesAt && <p className="mt-2 text-[11px] text-faint">Read from OpenCPN {new Date(state.routesAt).toLocaleTimeString()}.</p>}
    </div>
  );
}

export function routeTitle(r: Pick<NavRoute, "name" | "start" | "end">) {
  if (r.name) return r.name;
  if (r.start || r.end) return `${r.start || "?"} → ${r.end || "?"}`;
  return "Unnamed route";
}

function RouteDetail({ state, route, onBack }: { state: NavigationState; route: NavRoute; onBack: () => void }) {
  const [confirm, setConfirm] = useState<"start" | "stop" | null>(null);
  const [result, setResultState] = useState<NavCommandResult | null>(null);
  const [resultOp, setResultOp] = useState<"activate" | "deactivate" | null>(null);
  const setResult = (r: NavCommandResult | null, op: "activate" | "deactivate" | null = null) => {
    setResultState(r);
    setResultOp(op);
  };
  const [showAll, setShowAll] = useState(false);
  const active = state.active?.routeGuid === route.guid;
  const otherActive = state.active && !active ? state.active : null;
  const awaiting = state.pending && (state.pending.op === "nav.activate" || state.pending.op === "nav.deactivate") ? state.pending.op : null;
  const activateCap = state.capabilities.find((c) => c.id === "nav.activate");
  const deactivateCap = state.capabilities.find((c) => c.id === "nav.deactivate");
  useEffect(() => setResult(null), [route.guid]);
  // A fallback instruction is resolved by OpenCPN's own read-back, nothing else.
  const waitedFor = result?.data?.awaiting as string | undefined;
  const resolved =
    result?.outcome === "fallback" &&
    ((resultOp === "activate" && state.active?.routeGuid === route.guid) || (resultOp === "deactivate" && (!state.active || state.active.routeGuid !== waitedFor)));
  const pts = showAll ? route.points : route.points.slice(0, 8);
  return (
    <div>
      <button type="button" onClick={onBack} className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-1 rounded-lg px-1 text-sm text-muted-foreground active:bg-muted">
        <ChevronLeft size={18} /> All routes
      </button>
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 text-lg font-semibold leading-tight">{routeTitle(route)}</h3>
        {active && <Pill tone="ok">Active</Pill>}
        {route.weatherRouting && <Pill tone="neutral">Weather route</Pill>}
      </div>
      {route.description && <p className="mt-1 text-sm text-muted-foreground">{route.description}</p>}
      <dl className="mt-2">
        <Row label="Points">{route.pointCount}</Row>
        <Row label="Length (great circle)">{fmtNm(route.distanceNm)}</Row>
        {route.start && <Row label="From">{route.start}</Row>}
        {route.end && <Row label="To">{route.end}</Row>}
      </dl>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <ActionButton onRun={async () => setResult(await navCommand("route.show", { guid: route.guid }))}>
          <Eye size={16} /> Show on chart
        </ActionButton>
        {active ? (
          <Button variant="danger" className="min-h-11" onClick={() => (setConfirm("stop"), setResult(null))} disabled={!!confirm}>
            <Square size={16} /> Stop navigation
          </Button>
        ) : (
          <Button variant="primary" className="min-h-11" onClick={() => (setConfirm("start"), setResult(null))} disabled={!!confirm || route.pointCount < 2 || state.routeCreation.phase !== "idle"}>
            <Navigation2 size={16} /> Start navigation
          </Button>
        )}
      </div>

      {confirm === "start" && (
        <div className="mt-3">
          <ConfirmBox
            title={`Start navigation on “${routeTitle(route)}”?`}
            confirmLabel={activateCap?.status === "available" ? "Start navigation" : "Show me how"}
            onCancel={() => setConfirm(null)}
            onConfirm={async () => {
              const r = await navCommand("nav.activate", { guid: route.guid }, { confirm: true });
              setResult(r, "activate");
              setConfirm(null);
            }}
          >
            <p>
              {route.pointCount} points, {fmtNm(route.distanceNm)}. OpenCPN chooses the first waypoint (it may start from the nearest point).
            </p>
            {otherActive &&
              (activateCap?.status === "available" ? (
                <p className="text-warn">“{otherActive.routeName || "Another route"}” is active now. Stop it first: James does not replace an active route.</p>
              ) : (
                <p className="text-warn">“{otherActive.routeName || "Another route"}” is active now; OpenCPN replaces it when you activate this one.</p>
              ))}
            <p>
              An active route makes OpenCPN send steering data (RMB/APB/XTE) on its configured NMEA outputs. James never sends autopilot commands; make sure no autopilot is set to follow OpenCPN unless you intend it.
            </p>
            {activateCap?.status !== "available" && <p>{activateCap?.detail}</p>}
          </ConfirmBox>
        </div>
      )}
      {confirm === "stop" && (
        <div className="mt-3">
          <ConfirmBox
            danger
            title="Stop navigation?"
            confirmLabel={deactivateCap?.status === "available" ? "Stop navigation" : "Show me how"}
            onCancel={() => setConfirm(null)}
            onConfirm={async () => {
              setResult(await navCommand("nav.deactivate", { guid: route.guid }, { confirm: true }), "deactivate");
              setConfirm(null);
            }}
          >
            <p>The route stays saved in OpenCPN. OpenCPN stops sending steering data for it; an autopilot following OpenCPN loses its track.</p>
            {deactivateCap?.status !== "available" && <p>{deactivateCap?.detail}</p>}
          </ConfirmBox>
        </div>
      )}
      {result && (
        <div className="mt-3">
          {resolved ? (
            <ResultNote
              result={{ outcome: "confirmed", message: resultOp === "activate" ? `Navigation active: OpenCPN reports “${routeTitle(route)}” active.` : "Navigation stopped: OpenCPN no longer reports the route active. The route is still saved." }}
              onDismiss={() => setResult(null)}
            />
          ) : (
            <ResultNote result={result} onDismiss={() => setResult(null)}>
              {result.outcome === "fallback" && awaiting && <p className="mt-2 text-xs text-muted-foreground">Waiting for OpenCPN to report the change…</p>}
            </ResultNote>
          )}
        </div>
      )}

      <SectionTitle>Waypoints</SectionTitle>
      <ol className="divide-y divide-border/60">
        {pts.map((p, i) => (
          <li key={p.guid} className="flex min-h-12 items-center gap-3 py-1.5">
            <span className="tnum w-6 text-right text-xs text-faint">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {p.name || `Point ${i + 1}`} {p.active && <Pill tone="ok">Next</Pill>}
              </span>
              <span className="tnum block text-xs text-muted-foreground">{fmtLatLon(p.lat, p.lon)}</span>
            </span>
            <ActionButton size="sm" variant="ghost" onRun={async () => setResult(await navCommand("chart.jumpTo", { lat: p.lat, lon: p.lon }))}>
              <Eye size={15} />
              <span className="sr-only">Show point {i + 1} on chart</span>
            </ActionButton>
          </li>
        ))}
      </ol>
      {route.points.length > 8 && (
        <Button variant="ghost" className="mt-1 min-h-11 w-full" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `Show all ${route.points.length} points`}
        </Button>
      )}
      <p className="mt-3 text-[11px] text-faint">Rename, edit or delete routes in OpenCPN's Route Manager (Advanced Desktop). James does not keep its own copy.</p>
    </div>
  );
}
