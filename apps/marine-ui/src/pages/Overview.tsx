import type { ReactNode } from "react";
import { Activity, Anchor, BatteryMedium, Cpu, ExternalLink, Gauge, Info, LayoutGrid, Monitor, Navigation, Network, ShieldCheck, Ship, Thermometer, TriangleAlert } from "lucide-react";
import { VESSEL_MODE_LABEL, formatAge, formatDuration, type OverviewCard, type SystemHealth } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { useMetric, usePoll, useStream } from "../lib/hooks";
import { useAnchorSummary } from "../lib/anchor";
import { navigate } from "../lib/router";
import { openApp } from "../lib/apps";
import { api } from "../lib/api";
import { usePrefs } from "../lib/prefs";
import { BatteryCard, ClimateTile, MetricRow } from "../components/widgets/Cards";
import { PageHeader } from "../components/Shell";
import { Button, Card, DemoBadge, Dot, KeyValue, LoadingRows, Meter, Pill, StatusAlert } from "../components/common";

export function OverviewPage() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const { data: health } = usePoll(() => api.system(), 15_000);
  const cards = boot.layouts.overview.widgets.filter((w) => w.enabled).map((w) => w.options?.card as OverviewCard);
  const render: Record<OverviewCard, () => ReactNode> = {
    vessel: () => <VesselCard key="vessel" />,
    quickActions: () => <QuickActions key="quickActions" />,
    energy: () => (
      <Card key="energy" title="Energy" icon={<BatteryMedium size={16} />} tone={prefs.demo ? "demo" : undefined}>
        <BatteryCard />
      </Card>
    ),
    climate: () => <ClimateCard key="climate" />,
    anchor: () => <AnchorCard key="anchor" />,
    connectivity: () => <ConnectivityCard key="connectivity" health={health} />,
    system: () => <SystemCard key="system" health={health} />,
  };
  return (
    <div className="mx-auto max-w-[1500px] p-3 sm:p-5">
      <PageHeader
        title={`Good ${greeting()}, ${boot.vessel.name}`}
        subtitle={`${boot.vessel.type} · ${VESSEL_MODE_LABEL[boot.mode.mode]}`}
        actions={prefs.demo ? <DemoBadge className="demo-stripes" /> : undefined}
      />
      <div className="grid gap-3 sm:gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 340px), 1fr))" }} data-testid="overview-grid">
        {cards.map((c) => render[c]?.())}
      </div>
    </div>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
}

function VesselCard() {
  const boot = useBootstrap();
  const stream = useStream();
  const prefs = usePrefs();
  const pos = useMetric("navigation.position");
  const sk = stream.sources.find((s) => s.id === "signalk");
  return (
    <Card title="Vessel" icon={<Ship size={16} />} tone={prefs.demo ? "demo" : undefined} action={<Pill tone="accent">{VESSEL_MODE_LABEL[boot.mode.mode]}</Pill>}>
      <MetricRow id="navigation.position" label="Position" />
      <MetricRow id="navigation.speedOverGround" />
      <MetricRow id="navigation.courseOverGroundTrue" />
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span>Last position {pos.ageSec !== null ? formatAge(pos.ageSec) : "never"}</span>
        {stream.feed === "demo" ? (
          <span className="text-demo">Simulated voyage</span>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <Dot state={sk?.state === "connected" ? "ok" : sk?.state === "not_configured" ? "off" : "warn"} /> Signal K {sk?.state.replace("_", " ") ?? "—"}
          </span>
        )}
      </div>
    </Card>
  );
}

function QuickActions() {
  const boot = useBootstrap();
  const anchorApp = boot.apps.find((a) => a.id === "anchor-alarm");
  const a = (icon: ReactNode, label: string, hint: string, onClick: () => void, disabled = false) => (
    <Button
      size="lg"
      onClick={onClick}
      disabled={disabled}
      className="h-auto min-h-16 justify-start gap-3 whitespace-normal px-3 py-2.5 text-left last:odd:col-span-full"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary [&_svg]:size-5">{icon}</span>
      <span className="flex min-w-0 flex-col">
        <span className="text-[15px] font-semibold leading-tight">{label}</span>
        <span className="text-xs font-normal text-muted-foreground">{hint}</span>
      </span>
    </Button>
  );
  return (
    <Card title="Quick actions" icon={<Activity size={16} />}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {a(<Navigation />, "Navigation", "Chart and instruments", () => navigate("/helm"))}
        {a(<Anchor />, "Anchor alarm", anchorApp ? "Open the alarm app" : "Not configured", () => anchorApp && openApp(anchorApp), !anchorApp)}
        {a(<Gauge />, "Boat systems", "Energy, tanks, health", () => navigate("/systems"))}
        {a(<Monitor />, "Remote desktop", boot.capabilities.vnc ? "Boat computer screen" : "Not configured", () => navigate("/apps/desktop"), !boot.capabilities.vnc)}
        {a(<LayoutGrid />, "Applications", "Signal K, Home Assistant and more", () => navigate("/apps"))}
      </div>
      <p className="mt-3 text-[11px] text-faint">Navigation shortcuts only. James does not control equipment in this version.</p>
    </Card>
  );
}

function ClimateCard() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const extra = boot.metrics.filter((m) => m.category === "climate" && !m.id.startsWith("climate.saloon."));
  return (
    <Card title="Climate" icon={<Thermometer size={16} />} tone={prefs.demo ? "demo" : undefined}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <ClimateTile id="climate.saloon.temperature" kind="temperature" />
        <ClimateTile id="climate.saloon.humidity" kind="humidity" />
        {extra.map((m) => (
          <ClimateTile key={m.id} id={m.id} kind={m.quantity === "temperature" ? "temperature" : "humidity"} />
        ))}
      </div>
      <p className="mt-3 text-[11px] text-faint">Zigbee sensors via Home Assistant. They report on change, so a few minutes between updates is normal.</p>
    </Card>
  );
}

function AnchorCard() {
  const boot = useBootstrap();
  const s = useAnchorSummary();
  const anchorApp = boot.apps.find((a) => a.id === "anchor-alarm");
  return (
    <Card title="Anchor" icon={<Anchor size={16} />} tone={s.tone === "crit" ? "crit" : s.tone === "warn" ? "warn" : undefined}>
      <StatusAlert
        className="mb-2"
        tone={s.tone === "ok" || s.tone === "warn" || s.tone === "crit" ? s.tone : "neutral"}
        icon={s.tone === "ok" ? <ShieldCheck /> : s.tone === "warn" || s.tone === "crit" ? <TriangleAlert /> : <Info />}
        title={s.headline}
        data-testid="anchor-headline"
      />
      <MetricRow id="navigation.anchor.currentRadius" />
      <MetricRow id="navigation.anchor.maxRadius" />
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={() => navigate("/anchor")}>
          Details
        </Button>
        {anchorApp && (
          <Button size="sm" onClick={() => openApp(anchorApp)}>
            <ExternalLink size={14} /> Anchor alarm app
          </Button>
        )}
      </div>
    </Card>
  );
}

function ConnectivityCard({ health }: { health: SystemHealth | null }) {
  const stream = useStream();
  const pos = useMetric("navigation.position");
  const row = (label: string, state: "ok" | "warn" | "crit" | "off", text: string) => (
    <KeyValue label={label}>
      <span className="inline-flex items-center gap-2">
        <Dot state={state} /> {text}
      </span>
    </KeyValue>
  );
  const src = (id: string) => stream.sources.find((s) => s.id === id);
  const srcRow = (id: string, label: string) => {
    const s = src(id);
    if (stream.feed === "demo") return row(label, "off", "not used in demo");
    if (!s || s.state === "not_configured") return row(label, "off", "Not configured");
    return row(label, s.state === "connected" ? "ok" : "warn", s.state === "connected" ? `Connected${s.version ? ` · ${s.version}` : ""}` : s.state.replace("_", " "));
  };
  return (
    <Card title="Connectivity" icon={<Network size={16} />}>
      <dl>
        {row("James server", stream.link === "open" ? "ok" : "crit", stream.link === "open" ? "Connected" : "Not connected")}
        {srcRow("signalk", "Signal K")}
        {srcRow("homeassistant", "Home Assistant")}
        {row("Navigation data", pos.availability === "live" ? "ok" : pos.availability === "stale" ? "warn" : "off", pos.availability === "live" ? "GPS live" : pos.availability === "stale" ? "GPS stale" : "No GPS")}
        {row("Internet", health?.internet.state === "up" ? "ok" : health?.internet.state === "down" ? "warn" : "off", health ? (health.internet.state === "disabled" ? "Not checked" : health.internet.state === "up" ? "Reachable" : health.internet.state === "down" ? "Offline" : "Unknown") : "…")}
        {row("Remote access", health?.remoteAccess.tailscale === "up" ? "ok" : "off", health ? (health.remoteAccess.tailscale === "up" ? "Tailscale connected" : health.remoteAccess.tailscale === "down" ? "No Tailscale address" : "Not checked") : "…")}
      </dl>
      <p className="mt-2 text-[11px] text-faint">James works without internet on the boat network.</p>
    </Card>
  );
}

export function SystemCard({ health }: { health: SystemHealth | null }) {
  if (!health) {
    return (
      <Card title="System health" icon={<Cpu size={16} />}>
        <LoadingRows rows={5} />
      </Card>
    );
  }
  const temp = health.cpu.temperatureC;
  const down = health.services.filter((s) => s.state === "down");
  return (
    <Card
      title="System health"
      icon={<Cpu size={16} />}
      tone={down.length || health.power.underVoltageNow ? "warn" : undefined}
      action={
        <a href="/reliability" onClick={(e) => { e.preventDefault(); navigate("/reliability"); }} className="text-xs font-semibold text-primary">
          Details
        </a>
      }
    >
      <dl>
        <KeyValue label="CPU temperature">{temp !== null ? <span className={temp > 75 ? "text-warn" : ""}>{temp.toFixed(1)} °C</span> : "not available"}</KeyValue>
        <KeyValue label="CPU load">{health.cpu.usagePct !== null ? `${health.cpu.usagePct.toFixed(0)} %` : `${health.cpu.load1.toFixed(2)} (1 min)`}</KeyValue>
        <Meter label="Memory" pct={health.memory.usedPct} warnAbove={90} value={`${health.memory.usedPct.toFixed(0)} % of ${(health.memory.totalBytes / 1024 ** 3).toFixed(1)} GB`} />
        {health.storage.map((s) => (
          <Meter key={s.mount} label={s.label} pct={s.usedPct} warnAbove={90} value={`${s.usedPct.toFixed(0)} % used · ${(s.freeBytes / 1024 ** 3).toFixed(1)} GB free`} />
        ))}
        <KeyValue label="Uptime">{formatDuration(health.host.uptimeSec)}</KeyValue>
        {health.power.source && (
          <KeyValue label="Power supply">
            {health.power.underVoltageNow ? <span className="text-warn">Under-voltage now</span> : health.power.underVoltageSinceBoot ? <span className="text-warn">Under-voltage since boot</span> : "OK"}
          </KeyValue>
        )}
      </dl>
      {health.services.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {health.services.map((s) => (
            <Pill key={s.id} tone={s.state === "up" ? "ok" : s.state === "down" ? "warn" : "neutral"}>
              {s.name}
            </Pill>
          ))}
        </div>
      )}
    </Card>
  );
}
