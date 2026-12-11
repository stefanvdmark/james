import { ExternalLink, Monitor, PanelsTopLeft, Wrench } from "lucide-react";
import type { AppDefinition, AppStatus } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { appUrl, openApp } from "../lib/apps";
import { navigate } from "../lib/router";
import { setPrefs, usePrefs } from "../lib/prefs";
import { AppIcon } from "../components/icons";
import { PageHeader } from "../components/Shell";
import { Button, cx, Dot, Pill, Toggle } from "../components/ui";

const CATEGORY: Record<string, string> = { navigation: "Navigation", monitoring: "Monitoring", "smart-boat": "Smart boat", system: "System" };

export function AppsPage() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const everyday = boot.apps.filter((a) => a.tier === "everyday");
  const advanced = boot.apps.filter((a) => a.tier === "advanced");
  return (
    <div className="mx-auto max-w-[1400px] p-3 sm:p-5">
      <PageHeader title="Applications" subtitle="The boat's existing applications. James opens them; it does not replace them." />
      <Grid apps={everyday} status={boot.appStatus} />
      <div className="mt-8 rounded-2xl border border-line bg-surface p-4">
        <Toggle
          checked={prefs.showAdvancedApps}
          onChange={(v) => setPrefs({ showAdvancedApps: v })}
          label="Show advanced tools"
          description="Configuration and administration interfaces (Signal K server, Zigbee2MQTT, OpenPlotter). Changes there affect the whole boat."
        />
      </div>
      {prefs.showAdvancedApps && (
        <section className="mt-4" data-testid="advanced-apps">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted">
            <Wrench size={15} /> Advanced
          </h2>
          <Grid apps={advanced} status={boot.appStatus} />
        </section>
      )}
    </div>
  );
}

function Grid({ apps, status }: { apps: AppDefinition[]; status: Map<string, AppStatus> }) {
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))" }}>
      {apps.map((a) => (
        <AppCard key={a.id} app={a} status={status.get(a.id)} />
      ))}
    </div>
  );
}

function AppCard({ app, status }: { app: AppDefinition; status: AppStatus | undefined }) {
  const av = status?.availability ?? "unknown";
  const url = appUrl(app);
  const embedHint = app.embed === "vnc" ? "Opens in James (remote desktop)" : app.embed === "iframe" ? "Can be shown inside James" : "Opens in a new tab";
  return (
    <article className="flex flex-col rounded-2xl border border-line bg-surface p-4" data-testid={`app-${app.id}`} data-availability={av}>
      <div className="flex items-start gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-accent">
          <AppIcon name={app.icon} size={24} />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{app.name}</h3>
          <p className="text-xs text-muted">{CATEGORY[app.category]}</p>
        </div>
        <span className={cx("inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider", av === "available" ? "text-ok" : av === "unavailable" ? "text-warn" : "text-faint")} title={status?.detail ?? undefined}>
          <Dot state={av === "available" ? "ok" : av === "unavailable" ? "warn" : "off"} />
          {av === "available" ? "Available" : av === "unavailable" ? "Unavailable" : "Unknown"}
        </span>
      </div>
      <p className="mt-3 flex-1 text-sm text-muted">{app.description}</p>
      <p className="mt-2 text-[11px] text-faint">{embedHint}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {app.launch.type === "desktop" || app.embed === "vnc" ? (
          <Button variant="primary" onClick={() => navigate("/apps/desktop")}>
            <Monitor size={16} /> Open
          </Button>
        ) : (
          <Button variant="primary" onClick={() => openApp(app)}>
            <ExternalLink size={16} /> Open
          </Button>
        )}
        {app.embed === "iframe" && url && (
          <Button onClick={() => navigate(`/apps/view/${app.id}`)}>
            <PanelsTopLeft size={16} /> Inside James
          </Button>
        )}
        {app.alternateUrl && (
          <Button onClick={() => window.open(app.alternateUrl, "_blank", "noopener")}>
            <ExternalLink size={16} /> {app.alternateLabel ?? "Alternative"}
          </Button>
        )}
      </div>
      {app.launch.type === "desktop" && app.launch.note && <Pill className="mt-3 self-start">{app.launch.note}</Pill>}
    </article>
  );
}
