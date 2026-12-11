import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { AppStatus, Layout, MetricDef, VesselMode, VesselModeState } from "@james/marine";
import { api, type Bootstrap } from "./api";
import { usePoll } from "./hooks";

interface BootstrapCtx extends Bootstrap {
  metricMap: Map<string, MetricDef>;
  setMode(mode: VesselMode): Promise<void>;
  saveLayout(layout: Layout): Promise<void>;
  resetLayout(kind: "helm" | "overview"): Promise<void>;
  appStatus: Map<string, AppStatus>;
}

const Ctx = createContext<BootstrapCtx | null>(null);

export function BootstrapProvider({ initial, children }: { initial: Bootstrap; children: ReactNode }) {
  const [boot, setBoot] = useState(initial);
  const metricMap = useMemo(() => new Map(boot.metrics.map((m) => [m.id, m])), [boot.metrics]);
  const { data: statuses } = usePoll(() => api.appsStatus(), 30_000);
  const appStatus = useMemo(() => new Map((statuses?.apps ?? []).map((s) => [s.id, s])), [statuses]);

  const setMode = useCallback(async (mode: VesselMode) => {
    const state: VesselModeState = await api.setMode(mode);
    setBoot((b) => ({ ...b, mode: state }));
  }, []);
  const saveLayout = useCallback(async (layout: Layout) => {
    const saved = await api.saveLayout(layout);
    setBoot((b) => ({ ...b, layouts: { ...b.layouts, [saved.kind]: saved } }));
  }, []);
  const resetLayout = useCallback(async (kind: "helm" | "overview") => {
    const saved = await api.resetLayout(kind);
    setBoot((b) => ({ ...b, layouts: { ...b.layouts, [kind]: saved } }));
  }, []);

  const value = useMemo(() => ({ ...boot, metricMap, setMode, saveLayout, resetLayout, appStatus }), [boot, metricMap, setMode, saveLayout, resetLayout, appStatus]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBootstrap(): BootstrapCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBootstrap outside BootstrapProvider");
  return v;
}
