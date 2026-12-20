import { useEffect, useState, useSyncExternalStore } from "react";
import { formatValue, metric as catalogueMetric, type Availability, type DataPoint, type Formatted, type MetricDef } from "@james/marine";
import { store } from "./store";
import { useBootstrap } from "./bootstrap";

// One shared 1 Hz ticker so every age/freshness label updates together.
let tick = 0;
const tickListeners = new Set<() => void>();
setInterval(() => {
  tick++;
  for (const l of tickListeners) l();
}, 1000);

export function useTick(): number {
  return useSyncExternalStore(
    (cb) => {
      tickListeners.add(cb);
      return () => tickListeners.delete(cb);
    },
    () => tick,
  );
}

export interface MetricView {
  id: string;
  def: MetricDef | undefined;
  point: DataPoint | undefined;
  availability: Availability;
  ageSec: number | null;
  reason: string | null;
  formatted: Formatted | null;
  /** Numeric canonical value when live or stale (null otherwise). */
  value: number | null;
  sourceLabel: string | null;
  feed: "live" | "demo";
}

export function useMetric(id: string | undefined, opts: { decimals?: number; staleAfterSec?: number } = {}): MetricView {
  const boot = useBootstrap();
  useSyncExternalStore(
    (cb) => (id ? store.subscribeId(id, cb) : () => {}),
    () => (id ? store.points.get(id) : undefined),
  );
  useSyncExternalStore(
    (cb) => store.subscribeGlobal(cb),
    () => store.version,
  );
  useTick();
  const def = id ? (boot.metricMap.get(id) ?? catalogueMetric(id)) : undefined;
  if (!id) {
    return { id: "", def, point: undefined, availability: "not_configured", ageSec: null, reason: null, formatted: null, value: null, sourceLabel: null, feed: store.feed };
  }
  const f = store.freshness(id, opts.staleAfterSec);
  const shown = f.point && (f.availability === "live" || f.availability === "stale") ? f.point.value : null;
  const formatted = def && shown !== null ? formatValue(def.quantity, shown, { decimals: opts.decimals, reference: def.reference }) : null;
  const src = f.point?.source ?? f.binding?.source;
  const sourceLabel = src === "signalk" ? "Signal K" : src === "homeassistant" ? "Home Assistant" : src === "demo" ? "Demo" : null;
  return {
    id,
    def,
    point: f.point,
    availability: formatted === null && (f.availability === "live" || f.availability === "stale") ? "invalid" : f.availability,
    ageSec: f.ageSec,
    reason: f.reason,
    formatted,
    value: typeof shown === "number" ? shown : null,
    sourceLabel,
    feed: store.feed,
  };
}

/** Notification Center summary pushed over the stream (null until the server sends it). */
export function useNotificationSummary() {
  return useSyncExternalStore(
    (cb) => store.subscribeNotifications(cb),
    () => store.notifications,
  );
}

export function useStream() {
  useSyncExternalStore(
    (cb) => store.subscribeGlobal(cb),
    () => store.version,
  );
  useTick();
  return {
    feed: store.feed,
    scenario: store.scenario,
    link: store.link,
    linkDownSince: store.linkDownSince,
    lastMessageAt: store.lastMessageAt,
    sources: [...store.sources.values()],
    snapshotReceived: store.snapshotReceived,
    now: store.now(),
  };
}

/** Poll an endpoint while mounted (and the tab is visible). */
export function usePoll<T>(fn: () => Promise<T>, intervalMs: number, deps: unknown[] = []): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const run = async () => {
      if (document.visibilityState === "visible") {
        try {
          const d = await fn();
          if (alive) {
            setData(d);
            setError(null);
          }
        } catch (e) {
          if (alive) setError((e as Error).message);
        }
      }
      if (alive) timer = window.setTimeout(run, intervalMs);
    };
    void run();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error };
}

export function useMediaQuery(q: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = matchMedia(q);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => matchMedia(q).matches,
  );
}
