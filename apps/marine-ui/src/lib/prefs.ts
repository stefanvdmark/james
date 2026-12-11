import { useSyncExternalStore } from "react";
import type { ChartProviderId, DemoScenario, SplitPreset } from "@james/marine";

/**
 * Per-device interface preferences, stored in localStorage. Never contains
 * secrets (the VNC password is held in memory only, see vnc.ts).
 */
export interface Prefs {
  theme: "night" | "day" | "red";
  demo: boolean;
  scenario: DemoScenario;
  /** Device-specific override of the Helm split; null = use the shared layout. */
  helmSplit: SplitPreset | null;
  /** Device-specific chart provider; null = use the shared layout. */
  chartProvider: ChartProviderId | null;
  dimChartAtNight: boolean;
  vncQuality: "auto" | "low" | "high";
  showAdvancedApps: boolean;
}

const KEY = "james.prefs.v1";
const DEFAULTS: Prefs = {
  theme: "night",
  demo: false,
  scenario: "sailing",
  helmSplit: null,
  chartProvider: null,
  dimChartAtNight: true,
  vncQuality: "auto",
  showAdvancedApps: false,
};

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>;
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

let current = load();
const listeners = new Set<() => void>();

export function getPrefs(): Prefs {
  return current;
}

export function setPrefs(patch: Partial<Prefs>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* private mode */
  }
  for (const l of listeners) l();
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

// Keep tabs in sync.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) {
      current = load();
      for (const l of listeners) l();
    }
  });
}
