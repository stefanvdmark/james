import { useEffect, useRef, useState } from "react";
import {
  CloudSun,
  Crosshair,
  Hand,
  Layers,
  ListOrdered,
  Loader2,
  Menu,
  Minus,
  Plus,
  Route as RouteIcon,
  Square,
  Undo2,
  Check,
  FlaskConical,
} from "lucide-react";
import { etaAtSog, NAV_KEYS, remainingRouteNm, type NavCommandResult, type NavigationState, type NavKeyAction } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { useMediaQuery, useTick } from "../lib/hooks";
import { usePrefs } from "../lib/prefs";
import { clientId, fmtDeg, fmtKn, fmtLatLon, fmtNm, fmtTime, navCommand, useNavState } from "../lib/navigation";
import { VncView, type VncControl, type VncStatus } from "../components/VncView";
import { Button, cx, Dot, Pill } from "../components/common";
import { NavPanel, ResultNote, ConfirmBox } from "../components/nav/ui";
import { RoutesPanel, routeTitle } from "../components/nav/RoutesPanel";
import { WeatherPanel } from "../components/nav/WeatherPanel";
import { ChartPanel, MorePanel, WaypointsPanel } from "../components/nav/MorePanels";

type PanelId = "routes" | "weather" | "waypoints" | "chart" | "more";
const TOOLS: { id: PanelId; label: string; icon: typeof RouteIcon }[] = [
  { id: "routes", label: "Routes", icon: RouteIcon },
  { id: "weather", label: "Weather", icon: CloudSun },
  { id: "waypoints", label: "Waypoints", icon: ListOrdered },
  { id: "chart", label: "Chart", icon: Layers },
  { id: "more", label: "More", icon: Menu },
];
const PANEL_TITLE: Record<PanelId, string> = {
  routes: "Routes",
  weather: "Weather routing",
  waypoints: "Waypoints",
  chart: "Chart",
  more: "More",
};

/**
 * Experimental touch Navigation view. OpenCPN renders the chart (shared noVNC
 * connection) and stays the authority; James adds touch controls, routes,
 * weather routing and navigation status read back from OpenCPN.
 */
export function NavigationPage() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const { state, linkDown, receivedAt } = useNavState();
  const wide = useMediaQuery("(min-width: 900px)");
  const [panel, setPanel] = useState<PanelId | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [interact, setInteract] = useState(false);
  const [vnc, setVnc] = useState<VncStatus | null>(null);
  const [toast, setToast] = useState<NavCommandResult | null>(null);
  const [takeOver, setTakeOver] = useState(false);
  const control = useRef<VncControl | null>(null);
  // On a short chart (phone portrait) the four chart buttons do not fit in one column: use 2×2.
  const chartBox = useRef<HTMLDivElement>(null);
  const [shortChart, setShortChart] = useState(false);
  useEffect(() => {
    const el = chartBox.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setShortChart(el.clientHeight < 240));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Informational results fade; failures and unknown outcomes stay until dismissed.
  useEffect(() => {
    if (!toast || !["confirmed", "requested", "ready"].includes(toast.outcome)) return;
    const t = window.setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const creation = state?.routeCreation;
  const mine = Boolean(creation && creation.phase !== "idle" && creation.holderId === clientId);
  const othersDrawing = Boolean(creation && creation.phase !== "idle" && creation.holderId !== clientId);
  useWakeLock(Boolean(state?.active) && !linkDown);

  if (!boot.experiments?.navigation) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        The experimental Navigation view is not enabled on this James server (<code>experiments.navigation</code>).
      </div>
    );
  }

  const canCreate = (() => {
    if (!state) return { ok: false, why: "Waiting for OpenCPN state." };
    if (state.bridge.state !== "connected") return { ok: false, why: "OpenCPN is not reachable through the bridge." };
    if (vnc?.state !== "connected") return { ok: false, why: "The chart display is not connected." };
    if (othersDrawing)
      return {
        ok: false,
        why: `${creation!.holder ?? "Another device"} is drawing a route.`,
      };
    if (mine) return { ok: false, why: "You are already drawing a route." };
    if (state.opencpn.modalDialog)
      return {
        ok: false,
        why: `Close the OpenCPN dialog “${state.opencpn.modalDialog}” first.`,
      };
    return { ok: true, why: "" };
  })();

  const startCreation = async () => {
    if (!control.current?.connected())
      return setToast({
        outcome: "failed",
        message: "The chart display is not connected.",
      });
    const r = await navCommand("routeCreation.begin");
    if (r.outcome === "requested" || r.outcome === "confirmed") {
      // OpenCPN 5.14+: the bridge started OpenCPN's route tool; no key needed.
      setToast(r);
      setInteract(true);
      if (!wide) setPanel(null);
      return;
    }
    if (r.outcome !== "ready") return setToast(r);
    if (!control.current?.sendShortcut(NAV_KEYS["route.start"])) {
      await navCommand("routeCreation.release");
      return setToast({
        outcome: "failed",
        message: "The chart display disconnected before the key could be sent.",
      });
    }
    setToast(await navCommand("input.sent", { key: "route.start" }));
    setInteract(true);
    if (!wide) setPanel(null);
  };

  const finishedRoute = (s: NavCommandResult) => {
    if (s.outcome !== "confirmed") return;
    setInteract(false);
    if (typeof s.data?.guid === "string") {
      setSelected(s.data.guid);
      setPanel("routes");
    }
  };

  const sendKey = async (key: NavKeyAction) => {
    if (key === "route.finish" && state?.capabilities.find((c) => c.id === "routes.finish")?.mechanism === "bridge") {
      const s = await navCommand("routeCreation.finish");
      setToast(s);
      return finishedRoute(s);
    }
    const r = await navCommand("input.prepare", { key });
    if (r.outcome !== "ready") return setToast(r);
    if (!control.current?.sendShortcut(NAV_KEYS[key]))
      return setToast({
        outcome: "unknown",
        message: "The chart display disconnected; the key may not have reached OpenCPN.",
      });
    const s = await navCommand("input.sent", { key });
    setToast(s);
    if (key === "route.finish") finishedRoute(s);
  };

  const zoom = async (factor: number) => {
    const r = await navCommand("chart.zoom", { factor });
    if (r.outcome !== "confirmed") setToast(r);
  };
  const center = async () => {
    const r = await navCommand("chart.centerVessel");
    if (r.outcome !== "confirmed") setToast(r);
  };

  const panelBody =
    panel && state ? (
      panel === "routes" ? (
        <RoutesPanel state={state} selected={selected} onSelect={setSelected} onNewRoute={() => void startCreation()} canCreate={canCreate} />
      ) : panel === "weather" ? (
        <WeatherPanel state={state} />
      ) : panel === "waypoints" ? (
        <WaypointsPanel state={state} selected={selected} />
      ) : panel === "chart" ? (
        <ChartPanel state={state} vnc={vnc} interact={interact} setInteract={setInteract} />
      ) : (
        <MorePanel state={state} />
      )
    ) : panel ? (
      <p className="text-sm text-muted-foreground">Waiting for OpenCPN state from James…</p>
    ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="navigation-page">
      <StatusStrip
        state={state}
        linkDown={linkDown}
        receivedAt={receivedAt}
        onStop={() => (setSelected(state?.active?.routeGuid ?? null), setPanel("routes"))}
        onSelectRoute={() => setPanel("routes")}
      />
      <div className="relative flex min-h-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={chartBox} className="relative min-h-0 flex-1">
            <VncView interactive={interact || mine} quality={prefs.vncQuality} onStatus={setVnc} control={control} />
            {/* Chart controls: always reachable with one thumb, never hover-dependent. */}
            <div className={cx("absolute right-2 top-2 z-10 gap-2", shortChart ? "grid grid-cols-2" : "flex flex-col")}>
              <ChartBtn label="Zoom in" onClick={() => zoom(2)} disabled={state?.bridge.state !== "connected"}>
                <Plus size={20} />
              </ChartBtn>
              <ChartBtn label="Zoom out" onClick={() => zoom(0.5)} disabled={state?.bridge.state !== "connected"}>
                <Minus size={20} />
              </ChartBtn>
              <ChartBtn label="Center on vessel" onClick={center} disabled={!state?.fix}>
                <Crosshair size={20} />
              </ChartBtn>
              <ChartBtn
                label={interact || mine ? "Lock chart touch" : "Interact with chart"}
                active={interact || mine}
                onClick={async () => setInteract(!interact)}
                disabled={mine}
              >
                <Hand size={20} />
              </ChartBtn>
            </div>
            <div className="pointer-events-none absolute left-2 top-2 z-10 flex flex-col items-start gap-1">
              <Pill tone="demo" className="pointer-events-auto">
                <FlaskConical size={12} /> Experimental
              </Pill>
              {(interact || mine) && <Pill tone="warn">Touch goes to OpenCPN</Pill>}
            </div>
          </div>
          {/* Below the chart, never over it: taps on the picture must reach OpenCPN. */}
          <div className="flex shrink-0 flex-col gap-2 px-2 pb-2 empty:hidden">
            {toast && <ResultNote result={toast} onDismiss={() => setToast(null)} />}
            {mine && creation && <CreationBar count={creation.pointCount} phase={creation.phase} onKey={sendKey} onZoom={zoom} />}
            {othersDrawing && creation && (
              <div className="rounded-xl border border-warn/50 bg-card/95 p-3 text-sm shadow-xl backdrop-blur">
                {takeOver ? (
                  <ConfirmBox
                    title="Take over route drawing?"
                    confirmLabel="Take over"
                    danger
                    onCancel={() => setTakeOver(false)}
                    onConfirm={async () => {
                      setToast(await navCommand("routeCreation.takeOver", {}, { confirm: true }));
                      setTakeOver(false);
                    }}
                  >
                    <p>
                      {creation.holder ?? "Another device"} started this route. Both devices see the same OpenCPN screen; taking over lets you add points and
                      finish it here.
                    </p>
                  </ConfirmBox>
                ) : (
                  <div className="flex items-center gap-2">
                    <Loader2 size={16} className="animate-spin text-warn" />
                    <span className="flex-1">
                      {creation.holder ?? "Another device"} is drawing a route ({creation.pointCount} points).
                    </span>
                    <Button size="sm" className="min-h-11" onClick={() => setTakeOver(true)}>
                      Take over
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
          {panel && !wide && (
            <NavPanel title={PANEL_TITLE[panel]} wide={false} onClose={() => setPanel(null)}>
              {panelBody}
            </NavPanel>
          )}
        </div>
        {panel && wide && (
          <NavPanel title={PANEL_TITLE[panel]} wide onClose={() => setPanel(null)}>
            {panelBody}
          </NavPanel>
        )}
      </div>
      <nav aria-label="Navigation tools" className="flex shrink-0 border-t border-border bg-card pb-[env(safe-area-inset-bottom)]">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={panel === t.id}
            onClick={() => setPanel(panel === t.id ? null : t.id)}
            className={cx(
              "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium",
              panel === t.id ? "text-primary" : "text-muted-foreground",
            )}
          >
            <t.icon size={21} />
            {t.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

function ChartBtn({
  label,
  onClick,
  children,
  disabled,
  active,
}: {
  label: string;
  onClick: () => Promise<unknown> | void;
  children: React.ReactNode;
  disabled?: boolean;
  active?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          await onClick();
        } finally {
          setBusy(false);
        }
      }}
      className={cx(
        "inline-flex size-12 items-center justify-center rounded-xl border bg-card/90 shadow-lg backdrop-blur active:scale-95 disabled:opacity-40",
        active ? "border-primary text-primary" : "border-border text-foreground",
      )}
    >
      {busy ? <Loader2 size={18} className="animate-spin" /> : children}
    </button>
  );
}

function CreationBar({
  count,
  phase,
  onKey,
  onZoom,
}: {
  count: number;
  phase: string;
  onKey: (k: NavKeyAction) => Promise<void>;
  onZoom: (f: number) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<void>) => async () => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-2xl border border-primary/50 bg-card/95 p-2 shadow-2xl backdrop-blur" role="toolbar" aria-label="Route drawing">
      <p className="px-1 pb-2 text-sm">
        <span className="font-semibold">Drawing a route</span> ·{" "}
        <span className="tnum">{phase === "starting" ? "tap the chart to place the first point" : `${count} point${count === 1 ? "" : "s"} · tap to add`}</span>
      </p>
      <div className="grid grid-cols-4 gap-2">
        <Button className="min-h-12" disabled={busy} onClick={run(() => onZoom(0.5))} aria-label="Zoom out">
          <Minus size={18} />
        </Button>
        <Button className="min-h-12" disabled={busy} onClick={run(() => onZoom(2))} aria-label="Zoom in">
          <Plus size={18} />
        </Button>
        <Button className="min-h-12" disabled={busy || count < 1} onClick={run(() => onKey("route.undoPoint"))}>
          <Undo2 size={18} /> Undo
        </Button>
        <Button variant="primary" className="min-h-12" disabled={busy} onClick={run(() => onKey("route.finish"))}>
          {busy ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />} Finish
        </Button>
      </div>
      <p className="px-1 pt-1.5 text-[11px] text-muted-foreground">
        OpenCPN has no cancel: Finish keeps routes with two or more points. Delete unwanted routes in OpenCPN's Route Manager.
      </p>
    </div>
  );
}

const FIX_STALE_MS = 10_000;

/** Navigation status from OpenCPN. Missing or old values are labelled, never filled in. */
function StatusStrip({
  state,
  linkDown,
  receivedAt,
  onStop,
  onSelectRoute,
}: {
  state: NavigationState | null;
  linkDown: boolean;
  receivedAt: number | null;
  onStop: () => void;
  onSelectRoute: () => void;
}) {
  useTick();
  if (!state) {
    return (
      <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-3 text-sm text-muted-foreground">
        <Loader2 size={16} className="animate-spin" /> Waiting for OpenCPN state from James…
      </div>
    );
  }
  // Server clock now: the state is only pushed on change, so age must keep growing between pushes.
  const now = state.serverTime + (receivedAt ? Date.now() - receivedAt : 0);
  const age = (t: number | null | undefined) => (t ? Math.max(0, now - t) : null);
  const fixAge = age(state.fix?.receivedAt);
  const fixOk = state.fix !== null && fixAge !== null && fixAge < FIX_STALE_MS;
  const bridgeDown = state.bridge.state !== "connected";
  const route = state.active ? state.routes?.find((r) => r.guid === state.active!.routeGuid) : undefined;
  const legAge = age(state.leg?.receivedAt);
  const legOk = state.leg !== null && legAge !== null && legAge < FIX_STALE_MS;
  const remaining = route && legOk ? remainingRouteNm(route, state.active?.waypointGuid ?? null, state.leg!.dtwNm) : null;
  const eta = fixOk ? etaAtSog(remaining, state.fix!.sogKn, now) : null;
  const banner = linkDown
    ? "Connection to James lost — figures are not updating."
    : bridgeDown
      ? `OpenCPN not reachable (${state.bridge.state.replace("_", " ")}). ${state.bridge.detail ?? ""}`
      : null;

  return (
    <div className="shrink-0 border-b border-border bg-card" data-testid="nav-status">
      {banner && <div className="bg-warn/15 px-3 py-1.5 text-xs font-medium text-warn">{banner}</div>}
      {state.active ? (
        <div className={cx("flex items-stretch gap-1 px-2 py-1.5", (linkDown || bridgeDown) && "opacity-60")}>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs">
              <Dot state={linkDown || bridgeDown ? "warn" : "ok"} pulse={!linkDown && !bridgeDown} />
              <span className="font-semibold text-ok">Navigation active</span>
              <span className="truncate text-muted-foreground">· {route ? routeTitle(route) : state.active.routeName || "route"}</span>
            </div>
            <div className="tnum mt-1 grid grid-cols-3 gap-x-3 gap-y-0.5 text-[13px] sm:grid-cols-6">
              <Fig label="Next" value={state.active.waypointName ?? state.leg?.waypointName ?? "—"} />
              <Fig label="BTW" value={legOk ? fmtDeg(state.leg!.btwDeg) : "—"} stale={!legOk} />
              <Fig label="DTW" value={legOk ? fmtNm(state.leg!.dtwNm) : "—"} stale={!legOk} />
              <Fig label="Remaining" value={fmtNm(remaining)} stale={!legOk} />
              <Fig
                label="XTE"
                value={legOk && state.leg!.xteNm !== null ? `${Math.abs(state.leg!.xteNm).toFixed(2)} ${state.leg!.xteNm < 0 ? "L" : "R"}` : "—"}
                stale={!legOk}
                title="Negative/left: vessel is left of the track (OpenCPN convention)"
              />
              <Fig label="ETA at SOG" value={fmtTime(eta)} stale={!fixOk || !legOk} />
            </div>
            {!legOk && <p className="mt-0.5 text-[11px] text-warn">{state.leg ? "Leg data is stale." : "OpenCPN has not reported leg data yet."}</p>}
          </div>
          <Button variant="danger" className="min-h-12 self-center" onClick={onStop}>
            <Square size={16} /> Stop
          </Button>
        </div>
      ) : (
        <div className={cx("flex items-center gap-3 px-3 py-1.5", (linkDown || bridgeDown) && "opacity-60")}>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs">
              <Dot state={fixOk ? "ok" : state.fix ? "warn" : "off"} />
              <span className="font-medium">
                {fixOk ? "Position from OpenCPN" : state.fix ? `Position stale (${Math.round((fixAge ?? 0) / 1000)} s)` : "No position in OpenCPN"}
              </span>
              <span className="text-muted-foreground">· No active route</span>
            </div>
            <div className="tnum mt-0.5 flex flex-wrap gap-x-4 text-[13px]">
              <span>{state.fix ? fmtLatLon(state.fix.lat, state.fix.lon) : "—"}</span>
              <Fig inline label="SOG" value={state.fix ? fmtKn(state.fix.sogKn) : "—"} stale={!fixOk} />
              <Fig inline label="COG" value={state.fix ? fmtDeg(state.fix.cogDeg) : "—"} stale={!fixOk} />
            </div>
          </div>
          <Button className="min-h-11" onClick={onSelectRoute}>
            <RouteIcon size={16} /> Routes
          </Button>
        </div>
      )}
    </div>
  );
}

function Fig({ label, value, stale, inline, title }: { label: string; value: string; stale?: boolean; inline?: boolean; title?: string }) {
  return (
    <span className={cx(inline ? "inline-flex gap-1" : "flex min-w-0 flex-col", stale && "text-muted-foreground")} title={title}>
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      <span className="truncate font-semibold">{value}</span>
    </span>
  );
}

/** Keep the screen on while navigation is active (where the browser supports it). */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let lock: { release(): Promise<void> } | null = null;
    let alive = true;
    const req = async () => {
      try {
        if (document.visibilityState === "visible")
          lock = await (
            navigator as Navigator & {
              wakeLock: {
                request(t: "screen"): Promise<{ release(): Promise<void> }>;
              };
            }
          ).wakeLock.request("screen");
        if (!alive) void lock?.release();
      } catch {
        /* not allowed (battery saver, iOS < 16.4): ignore */
      }
    };
    const onVis = () => document.visibilityState === "visible" && void req();
    void req();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVis);
      void lock?.release().catch(() => {});
    };
  }, [on]);
}
