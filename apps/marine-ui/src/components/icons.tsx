import {
  Anchor,
  AppWindow,
  Compass,
  Cpu,
  Gauge,
  Home,
  Map,
  Monitor,
  Navigation,
  Radio,
  Settings,
  Ship,
  Waves,
  type LucideIcon,
} from "lucide-react";

/** Icons for the application registry (config uses these names). */
export const APP_ICONS: Record<string, LucideIcon> = {
  compass: Compass,
  map: Map,
  anchor: Anchor,
  gauge: Gauge,
  home: Home,
  radio: Radio,
  monitor: Monitor,
  settings: Settings,
  ship: Ship,
  navigation: Navigation,
  waves: Waves,
  cpu: Cpu,
};

export function AppIcon({ name, size = 22 }: { name: string; size?: number }) {
  const I = APP_ICONS[name] ?? AppWindow;
  return <I size={size} strokeWidth={1.8} />;
}
