import type { ReactNode } from "react";
import {
  AudioWaveform, BatteryCharging, BatteryFull, Box, Cable, Cctv, Check, CircleDashed, CircuitBoard, CircleHelp, Container, Droplets, Gauge, MapPinned, PlugZap, Radar, Refrigerator, Router, SatelliteDish, SolarPanel, ToggleRight, Waypoints, X,
  type LucideIcon,
} from "lucide-react";
import type { Connection, ConnectionKind, Device, EquipmentKind, EvidenceSource, Installation, ReviewState } from "@james/marine/boat";
import { cn } from "@/lib/utils";

const ICONS: Record<EquipmentKind, LucideIcon> = {
  house_battery: BatteryFull, starter_battery: BatteryCharging, solar_panels: SolarPanel, solar_controller: CircuitBoard, shore_charger: PlugZap, inverter: AudioWaveform, distribution_panel: ToggleRight,
  fridge: Refrigerator, water_pump: Droplets, water_tank: Container, chartplotter: MapPinned, instruments: Gauge, ais: Radar, nmea_backbone: Waypoints, router: Router, starlink: SatelliteDish, cameras: Cctv, other: Box,
};
export function KindIcon({ kind, technical, size = 20 }: { kind: EquipmentKind; technical?: boolean; size?: number }) {
  const I = technical ? Cable : ICONS[kind];
  return <I size={size} aria-hidden />;
}

export const REVIEW: Record<ReviewState | "unknown", { label: string; dash: string | undefined; cls: string; icon: LucideIcon; border: string }> = {
  confirmed: { label: "Confirmed", dash: undefined, cls: "text-ok", icon: Check, border: "border-solid border-ok" },
  suggested: { label: "Suggested", dash: "9 6", cls: "text-primary", icon: CircleDashed, border: "border-dashed border-primary" },
  unknown: { label: "Unknown", dash: "2 6", cls: "text-muted-foreground", icon: CircleHelp, border: "border-dotted border-muted-foreground" },
  rejected: { label: "Not true", dash: "2 4", cls: "text-muted-foreground", icon: X, border: "border-dotted border-border" },
  superseded: { label: "Out of date", dash: "2 4", cls: "text-muted-foreground", icon: X, border: "border-dotted border-border" },
};
/** Always an icon and a word, so the state never depends on colour alone. */
export function StateTag({ state, className }: { state: ReviewState | "unknown"; className?: string }) {
  const r = REVIEW[state];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-semibold", r.cls, className)}>
      <r.icon size={14} aria-hidden /> {r.label}
    </span>
  );
}
export function Legend({ extra }: { extra?: ReactNode }) {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground" aria-label="Line styles">
      {(["confirmed", "suggested", "unknown"] as const).map((s) => (
        <li key={s} className="flex items-center gap-2">
          <svg width="34" height="8" aria-hidden className={REVIEW[s].cls}>
            <line x1="1" x2="33" y1="4" y2="4" stroke="currentColor" strokeWidth="2.5" strokeDasharray={REVIEW[s].dash} strokeLinecap="round" />
          </svg>
          {REVIEW[s].label}
        </li>
      ))}
      {extra}
    </ul>
  );
}

export const SOURCE_LABEL: Record<EvidenceSource, string> = { owner: "You", rule: "Suggested by James", import: "Signal K Wiring", text: "You, in your own words", demo: "Example boat" };

export const displayName = (d: Pick<Device, "name" | "quantity">): string => (d.quantity > 1 ? `${d.quantity} × ${d.name}` : d.name);
export const deviceOf = (inst: Installation, id: string | null): Device | undefined => (id ? inst.devices.find((d) => d.id === id) : undefined);

/** Verbs for "pick two things": subject on the left, supplier on the right. */
export const VERBS: { kind: ConnectionKind; label: string }[] = [
  { kind: "power", label: "gets power from" },
  { kind: "charge", label: "is charged by" },
  { kind: "internet", label: "gets internet from" },
  { kind: "network", label: "shares data over" },
  { kind: "water", label: "takes water from" },
];

export const selectClass = "h-11 w-full min-w-0 rounded-md border border-input bg-card px-3 text-base text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm";

/** What is lit up in every view: the selection and what depends on it. */
export interface Highlight {
  devices: Map<string, "confirmed" | "possible">;
  connections: Set<string>;
}
export const NO_HIGHLIGHT: Highlight = { devices: new Map(), connections: new Set() };
export const touches = (c: Connection, id: string | null): boolean => id !== null && (c.from === id || c.to === id);
