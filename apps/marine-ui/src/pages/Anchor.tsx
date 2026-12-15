import { Anchor as AnchorIcon, ExternalLink, Info } from "lucide-react";
import { degToRad, formatAge } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { useMetric, useStream } from "../lib/hooks";
import { useAnchorSummary } from "../lib/anchor";
import { openApp } from "../lib/apps";
import { MetricRow } from "../components/widgets/Cards";
import { PageHeader } from "../components/Shell";
import { Button, Card, cx, DemoBadge } from "../components/common";

export function AnchorPage() {
  const boot = useBootstrap();
  const s = useAnchorSummary();
  const demo = useStream().feed === "demo";
  const pos = useMetric("navigation.position");
  const app = boot.apps.find((a) => a.id === "anchor-alarm");
  return (
    <div className="mx-auto max-w-[1200px] p-3 sm:p-5">
      <PageHeader
        title="Anchor"
        subtitle={demo ? "Simulated anchor watch — demo data, not your boat" : "Status from the anchor alarm running in Signal K"}
        actions={
          <>
            {demo && <DemoBadge className="demo-stripes" />}
            {app && (
              <Button variant="primary" onClick={() => openApp(app)}>
                <ExternalLink size={16} /> Open {app.name}
              </Button>
            )}
          </>
        }
      />
      <div
        className={cx(
          "mb-4 flex items-center gap-3 rounded-2xl border p-4 text-base font-semibold",
          s.tone === "ok" ? "border-ok/50 bg-ok/10 text-ok" : s.tone === "warn" ? "border-warn/60 bg-warn/10 text-warn" : s.tone === "crit" ? "border-destructive bg-destructive/15 text-destructive" : "border-border bg-card text-muted-foreground",
        )}
        data-testid="anchor-status"
      >
        <AnchorIcon size={22} />
        {s.headline}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        <Card title="Anchor watch">
          <MetricRow id="navigation.anchor.state" label="Watch state" />
          <AlarmRow />
          <MetricRow id="navigation.anchor.currentRadius" />
          <MetricRow id="navigation.anchor.maxRadius" />
          <MetricRow id="navigation.anchor.bearingTrue" />
          <MetricRow id="navigation.anchor.position" />
          <MetricRow id="navigation.position" label="Vessel position" />
          <p className="mt-2 text-xs text-muted-foreground">Last GPS update: {pos.ageSec !== null ? formatAge(pos.ageSec) : "never"}</p>
        </Card>
        <Card title="Swing circle">
          <SwingPlot />
        </Card>
      </div>
      <p className="mt-4 flex gap-2 text-xs text-muted-foreground">
        <Info size={14} className="shrink-0" />
        James only displays the anchor alarm. It never drops, raises, activates, silences or resets it — use the anchor alarm app for that. Radius is shown only for circular watch zones.
      </p>
    </div>
  );
}

function AlarmRow() {
  const m = useMetric("notifications.navigation.anchor");
  const v = m.availability === "live" ? (m.point?.value as { state?: string; message?: string } | null) : null;
  return (
    <div className="flex min-h-11 items-center justify-between border-b border-border/60 py-1.5" data-metric="notifications.navigation.anchor" data-availability={m.availability}>
      <span className="text-sm">Alarm notification</span>
      <span className={cx("text-sm font-semibold", v?.state && !["normal", "nominal"].includes(v.state) ? "text-destructive" : "text-foreground")}>
        {v ? `${v.state}${v.message ? ` — ${v.message}` : ""}` : m.availability === "not_configured" ? "Not configured" : "—"}
      </span>
    </div>
  );
}

const R_EARTH = 6_371_000;

function SwingPlot() {
  const anchor = useMetric("navigation.anchor.position");
  const vessel = useMetric("navigation.position");
  const radius = useMetric("navigation.anchor.maxRadius");
  const heading = useMetric("navigation.headingTrue");
  const a = anchor.availability === "live" ? (anchor.point?.value as { latitude: number; longitude: number } | null) : null;
  const v = vessel.availability === "live" || vessel.availability === "stale" ? (vessel.point?.value as { latitude: number; longitude: number } | null) : null;
  if (!a || !v) {
    return <p className="py-10 text-center text-sm text-muted-foreground">The plot appears when the anchor watch publishes an anchor position and the GPS position is available.</p>;
  }
  const dN = degToRad(v.latitude - a.latitude) * R_EARTH;
  const dE = degToRad(v.longitude - a.longitude) * R_EARTH * Math.cos(degToRad(a.latitude));
  const dist = Math.hypot(dN, dE);
  const maxR = radius.availability === "live" && typeof radius.value === "number" ? radius.value : null;
  const scaleR = Math.max(maxR ?? 0, dist, 10) * 1.25;
  const k = 90 / scaleR;
  const bx = 100 + dE * k;
  const by = 100 - dN * k;
  const hdg = heading.availability === "live" && heading.value !== null ? (heading.value * 180) / Math.PI : null;
  return (
    <div>
      <svg viewBox="0 0 200 200" className="mx-auto aspect-square w-full max-w-[420px]" role="img" aria-label={`Vessel ${dist.toFixed(0)} metres from the anchor`}>
        <circle cx="100" cy="100" r="96" fill="var(--muted)" stroke="var(--border)" />
        {maxR !== null && <circle cx="100" cy="100" r={maxR * k} fill="none" stroke="var(--warn)" strokeDasharray="4 3" strokeWidth="1.5" />}
        <line x1="100" y1="6" x2="100" y2="16" stroke="var(--muted-foreground)" />
        <text x="100" y="24" textAnchor="middle" fontSize="8" fill="var(--muted-foreground)">
          N
        </text>
        <line x1="100" y1="100" x2={bx} y2={by} stroke="var(--border-strong)" strokeWidth="1" />
        <g transform="translate(100 100)">
          <circle r="4" fill="var(--primary)" />
        </g>
        <g transform={`translate(${bx} ${by}) rotate(${hdg ?? 0})`} opacity={vessel.availability === "stale" ? 0.4 : 1}>
          {hdg !== null ? <path d="M0 -8 L4 6 L0 4 L-4 6 Z" fill="var(--foreground)" /> : <circle r="4" fill="var(--foreground)" />}
        </g>
      </svg>
      <p className="mt-2 text-center text-xs text-muted-foreground">
        {dist.toFixed(0)} m from the anchor{maxR !== null ? ` · alarm radius ${maxR.toFixed(0)} m` : ""} · plotted from Signal K positions (display only)
      </p>
    </div>
  );
}
