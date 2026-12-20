import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Anchor,
  Bell,
  BellRing,
  HeartPulse,
  Compass,
  Expand,
  Gauge,
  LayoutDashboard,
  LayoutGrid,
  Minimize2,
  Moon,
  Navigation,
  Settings,
  Sun,
  SunMoon,
  Wifi,
  WifiOff,
} from "lucide-react";
import { VESSEL_MODES, VESSEL_MODE_LABEL, formatAge, type VesselMode } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { useMetric, useNotificationSummary, usePoll, useStream } from "../lib/hooks";
import { navigate, usePath } from "../lib/router";
import { setPrefs, usePrefs } from "../lib/prefs";
import { store } from "../lib/store";
import { api } from "../lib/api";
import { Button, cx, DemoBadge, Dot, IconButton, Sheet, StatusAlert } from "./common";
import { EventRow } from "./health";

export const NAV = [
  { path: "/", label: "Overview", icon: LayoutDashboard },
  { path: "/helm", label: "Helm", icon: Navigation },
  { path: "/anchor", label: "Anchor", icon: Anchor },
  { path: "/systems", label: "Systems", icon: Gauge },
  { path: "/reliability", label: "Health", icon: HeartPulse },
  { path: "/apps", label: "Apps", icon: LayoutGrid },
  { path: "/settings", label: "Settings", icon: Settings },
] as const;

/** Main navigation entries, plus the experimental Navigation view when the server enables it. */
export function useNavItems() {
  const boot = useBootstrap();
  return useMemo(() => {
    const items: { path: string; label: string; icon: typeof Compass }[] = [...NAV];
    if (boot.experiments?.navigation) items.splice(2, 0, { path: "/navigation", label: "Nav", icon: Compass });
    return items;
  }, [boot.experiments?.navigation]);
}

export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden>
      <rect width="64" height="64" rx="14" fill="#0b2239" />
      <path d="M18 40c6 5 22 5 28 0" stroke="#4fd1c5" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M34 12v22H20z" fill="#f7f4ee" />
      <path d="M36 16v18h10z" fill="#4fd1c5" />
    </svg>
  );
}

export interface Warning {
  id: string;
  level: "warn" | "crit";
  title: string;
  detail?: string;
}

/** Active warnings derived from real states only (no invented alarms). */
export function useWarnings(): Warning[] {
  const stream = useStream();
  const anchorNote = useMetric("notifications.navigation.anchor");
  const position = useMetric("navigation.position");
  const { data: health } = usePoll(() => api.system(), 60_000);
  return useMemo(() => {
    const w: Warning[] = [];
    if (stream.link !== "open" && stream.linkDownSince && Date.now() - stream.linkDownSince > 4000) {
      w.push({ id: "link", level: "crit", title: "No connection to the James server", detail: "Values on screen are not being updated." });
    }
    for (const s of stream.sources) {
      if (s.state === "auth_failed") w.push({ id: `src-${s.id}`, level: "warn", title: `${s.label}: access denied`, detail: s.detail ?? undefined });
      else if (s.state === "disconnected") w.push({ id: `src-${s.id}`, level: "warn", title: `${s.label} disconnected`, detail: s.detail ?? undefined });
    }
    const note = anchorNote.availability === "live" ? (anchorNote.point?.value as { state?: string; message?: string } | null) : null;
    if (note?.state && note.state !== "normal" && note.state !== "nominal") {
      w.push({
        id: "anchor",
        level: note.state === "warn" ? "warn" : "crit",
        title: `Anchor alarm: ${note.message || note.state}`,
        detail: stream.feed === "demo" ? "Simulated (demo data)." : "Reported by the anchor alarm in Signal K.",
      });
    }
    if (position.availability === "stale") w.push({ id: "gps", level: "warn", title: "GPS position is stale", detail: position.reason ?? undefined });
    if (health?.power.underVoltageNow) w.push({ id: "uv", level: "warn", title: "Under-voltage on the boat server", detail: "The Raspberry Pi reports low supply voltage." });
    return w;
  }, [stream, anchorNote, position, health]);
}

function useFullscreen(): [boolean, () => void, boolean] {
  const [fs, setFs] = useState(Boolean(document.fullscreenElement));
  useEffect(() => {
    const on = () => setFs(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const supported = Boolean(document.fullscreenEnabled);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  };
  return [fs, toggle, supported];
}

function FreshnessIndicator() {
  const s = useStream();
  let newest = 0;
  for (const p of store.points.values()) newest = Math.max(newest, p.basis);
  const age = newest ? Math.max(0, (s.now - newest) / 1000) : null;
  const linkOk = s.link === "open";
  const state: "ok" | "warn" | "crit" | "off" = !linkOk ? "crit" : age === null ? "off" : age < 10 ? "ok" : "warn";
  const label = !linkOk ? "Offline" : age === null ? "No data" : age < 10 ? "Live" : formatAge(age);
  return (
    <span
      className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold", state === "crit" ? "border-destructive text-destructive" : state === "warn" ? "border-warn/60 text-warn" : "border-border text-muted-foreground")}
      title={linkOk ? "Connected to the James server; newest value age" : "No connection to the James server"}
      data-testid="freshness"
    >
      {linkOk ? <Wifi size={14} /> : <WifiOff size={14} />}
      <Dot state={state} pulse={state === "ok"} />
      <span className="hidden sm:inline">{label}</span>
    </span>
  );
}

function ModeSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const boot = useBootstrap();
  const [busy, setBusy] = useState<VesselMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pick = async (m: VesselMode) => {
    setBusy(m);
    setError(null);
    try {
      await boot.setMode(m);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Vessel operating mode" side="bottom">
      <div className="mx-auto max-w-xl">
        <div className="grid grid-cols-2 gap-3">
          {VESSEL_MODES.map((m) => (
            <Button key={m} size="lg" variant={boot.mode.mode === m ? "primary" : "outline"} onClick={() => void pick(m)} disabled={busy !== null} aria-pressed={boot.mode.mode === m}>
              {VESSEL_MODE_LABEL[m]}
            </Button>
          ))}
        </div>
        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        <p className="mt-4 text-xs text-muted-foreground">
          The operating mode describes the boat's situation for James. Changing it never switches equipment, alarms or navigation systems.
          {boot.mode.changedAt && ` Last changed ${new Date(boot.mode.changedAt).toLocaleString()}.`}
        </p>
      </div>
    </Sheet>
  );
}

export function StatusBar({ immersive, onExitImmersive }: { immersive: boolean; onExitImmersive: () => void }) {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const warnings = useWarnings();
  const [modeOpen, setModeOpen] = useState(false);
  const [warnOpen, setWarnOpen] = useState(false);
  const [fs, toggleFs, fsSupported] = useFullscreen();
  const crit = warnings.some((w) => w.level === "crit");
  const nextTheme = prefs.theme === "night" ? "red" : prefs.theme === "red" ? "day" : "night";
  const ThemeIcon = prefs.theme === "day" ? Sun : prefs.theme === "red" ? SunMoon : Moon;
  return (
    <header className={cx("safe-t z-30 flex shrink-0 items-center gap-2 border-b border-border bg-card/95 px-2 backdrop-blur sm:gap-3 sm:px-3", immersive ? "h-11" : "h-14")} data-testid="statusbar">
      <button type="button" onClick={() => navigate("/")} className="flex items-center gap-2 rounded-lg pr-1" aria-label="James — Overview">
        <Mark size={immersive ? 22 : 26} />
        <span className="hidden text-[15px] font-semibold tracking-tight md:inline">James</span>
      </button>
      <span className="hidden h-5 w-px bg-border md:block" />
      <span className="min-w-0 truncate text-sm font-medium text-muted-foreground" data-testid="vessel-name">
        {boot.vessel.name}
      </span>
      <button
        type="button"
        onClick={() => setModeOpen(true)}
        className="shrink-0 rounded-full border border-primary/50 px-2.5 py-1 text-xs font-semibold uppercase tracking-wider text-primary hover:bg-primary/10"
        data-testid="vessel-mode"
        aria-label={`Vessel mode: ${VESSEL_MODE_LABEL[boot.mode.mode]}. Change`}
      >
        {VESSEL_MODE_LABEL[boot.mode.mode]}
      </button>
      <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
        {prefs.demo && <DemoBadge className="demo-stripes" />}
        {warnings.length > 0 && (
          <button
            type="button"
            onClick={() => setWarnOpen(true)}
            className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold", crit ? "border-destructive bg-destructive/15 text-destructive" : "border-warn/60 bg-warn/10 text-warn")}
            aria-label={`${warnings.length} active warnings`}
            data-testid="warnings"
          >
            <AlertTriangle size={14} /> {warnings.length}
          </button>
        )}
        <NotificationBell compact={immersive} />
        <FreshnessIndicator />
        <IconButton label={`Theme: ${prefs.theme}. Switch to ${nextTheme}`} onClick={() => setPrefs({ theme: nextTheme })} className={immersive ? "h-9 min-w-9" : ""}>
          <ThemeIcon size={18} />
        </IconButton>
        {fsSupported && (
          <IconButton label={fs ? "Leave full screen" : "Full screen"} onClick={toggleFs} className={cx("hidden sm:inline-flex", immersive && "h-9 min-w-9")}>
            {fs ? <Minimize2 size={18} /> : <Expand size={18} />}
          </IconButton>
        )}
        {immersive && (
          <Button size="sm" onClick={onExitImmersive} aria-label="Leave Helm Mode">
            Exit
          </Button>
        )}
      </div>
      <ModeSheet open={modeOpen} onClose={() => setModeOpen(false)} />
      <Sheet open={warnOpen} onClose={() => setWarnOpen(false)} title="Active warnings">
        <ul className="space-y-3">
          {warnings.map((w) => (
            <li key={w.id}>
              <StatusAlert tone={w.level} icon={<AlertTriangle />} title={w.title}>
                {w.detail}
              </StatusAlert>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-faint">James shows warnings from connected systems. It is not a certified alarm system; the anchor alarm itself runs in Signal K.</p>
      </Sheet>
    </header>
  );
}

/** Bell with unread counter; opens the Notification Center panel with the latest items. */
function NotificationBell({ compact }: { compact: boolean }) {
  const summary = useNotificationSummary();
  const [open, setOpen] = useState(false);
  const unread = summary?.unread ?? 0;
  const active = summary?.activeAlarms ?? 0;
  const top = summary?.highestActive;
  const alarm = top === "ALARM" || top === "CRITICAL";
  const label = summary ? `Notifications: ${unread} unread${active ? `, ${active} active alarm${active > 1 ? "s" : ""}` : ""}` : "Notifications";
  const Icon = active ? BellRing : Bell;
  const goTo = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={label}
        title={label}
        data-testid="notification-bell"
        className={cx(
          "relative inline-flex items-center justify-center rounded-md border",
          compact ? "h-9 min-w-9" : "size-10",
          alarm ? "border-destructive bg-destructive/15 text-destructive" : top === "WARNING" ? "border-warn/60 bg-warn/10 text-warn" : "border-border text-foreground hover:bg-muted",
        )}
      >
        <Icon size={18} />
        {unread > 0 && (
          <span className={cx("tnum absolute -right-1.5 -top-1.5 min-w-5 rounded-full px-1 text-center text-[11px] font-bold leading-5", alarm ? "bg-destructive text-white" : "bg-primary text-primary-foreground")} data-testid="unread-count">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Notifications" description={summary ? `${unread} unread · ${active} active alarm${active === 1 ? "" : "s"}` : undefined}>
        {!summary ? (
          <p className="text-sm text-muted-foreground">Waiting for the James server…</p>
        ) : summary.latest.length === 0 ? (
          <p className="text-sm text-muted-foreground">No notifications.</p>
        ) : (
          <ul className="space-y-2">
            {[...summary.latest]
              .sort((a, b) => Number(b.kind === "alarm" && b.active) - Number(a.kind === "alarm" && a.active) || (a.createdAt < b.createdAt ? 1 : -1))
              .slice(0, 8)
              .map((e) => (
              <EventRow key={e.id} e={e} expandable={false} />
            ))}
          </ul>
        )}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button variant="primary" onClick={() => goTo("/notifications")}>
            Notification Center
          </Button>
          <Button onClick={() => goTo("/reliability")}>
            <HeartPulse size={16} /> Server health
          </Button>
        </div>
      </Sheet>
    </>
  );
}

export function NavRail() {
  const path = usePath();
  const items = useNavItems();
  return (
    <nav aria-label="Main" className="hidden w-[84px] shrink-0 flex-col items-stretch gap-1 border-r border-border bg-card px-2 py-3 md:flex">
      {items.map((n) => {
        const active = n.path === "/" ? path === "/" : path.startsWith(n.path);
        return (
          <a
            key={n.path}
            href={n.path}
            onClick={(e) => {
              e.preventDefault();
              navigate(n.path);
            }}
            aria-current={active ? "page" : undefined}
            className={cx("flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-semibold", active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}
          >
            <n.icon size={22} strokeWidth={active ? 2.2 : 1.8} />
            {n.label}
          </a>
        );
      })}
    </nav>
  );
}

export function BottomNav() {
  const path = usePath();
  const items = useNavItems();
  return (
    <nav aria-label="Main" className="safe-b grid shrink-0 border-t border-border bg-card md:hidden" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((n) => {
        const active = n.path === "/" ? path === "/" : path.startsWith(n.path);
        return (
          <a
            key={n.path}
            href={n.path}
            onClick={(e) => {
              e.preventDefault();
              navigate(n.path);
            }}
            aria-current={active ? "page" : undefined}
            className={cx("flex h-15 flex-col items-center justify-center gap-0.5 text-[10px] font-semibold", active ? "text-primary" : "text-muted-foreground")}
          >
            <span className={cx("grid h-7 w-12 place-items-center rounded-full transition-colors", active && "bg-primary/15")}>
              <n.icon size={20} strokeWidth={active ? 2.2 : 1.8} />
            </span>
            {n.label}
          </a>
        );
      })}
    </nav>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="ml-auto flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
