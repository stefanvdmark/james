import { ExternalLink, Monitor, PanelsTopLeft, Wrench } from "lucide-react";
import type { AppDefinition, AppStatus } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { appUrl, openApp } from "../lib/apps";
import { navigate } from "../lib/router";
import { setPrefs, usePrefs } from "../lib/prefs";
import { AppIcon } from "../components/icons";
import { PageHeader } from "../components/Shell";
import { Card as UICard, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Button, Dot, Pill, Toggle } from "../components/common";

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
      <Separator className="my-6" />
      <div className="rounded-xl border border-border bg-card px-4 py-2">
        <Toggle
          checked={prefs.showAdvancedApps}
          onChange={(v) => setPrefs({ showAdvancedApps: v })}
          label="Show advanced tools"
          description="Configuration and administration interfaces (Signal K server, Zigbee2MQTT, OpenPlotter). Changes there affect the whole boat."
        />
      </div>
      {prefs.showAdvancedApps && (
        <section className="mt-4" data-testid="advanced-apps">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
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
    <UICard className="gap-4 py-4 shadow-none transition-colors hover:border-border-strong" data-testid={`app-${app.id}`} data-availability={av}>
      <CardHeader className="flex items-start gap-3 px-4">
        <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <AppIcon name={app.icon} size={24} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <CardTitle className="text-base">{app.name}</CardTitle>
          <CardDescription className="text-xs">{CATEGORY[app.category]}</CardDescription>
        </div>
        <span title={status?.detail ?? undefined}>
          <Pill tone={av === "available" ? "ok" : av === "unavailable" ? "warn" : "neutral"}>
            <Dot state={av === "available" ? "ok" : av === "unavailable" ? "warn" : "off"} />
            {av === "available" ? "Available" : av === "unavailable" ? "Unavailable" : "Unknown"}
          </Pill>
        </span>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-2 px-4">
        <p className="flex-1 text-sm text-muted-foreground">{app.description}</p>
        <p className="text-[11px] text-faint">{embedHint}</p>
        {app.launch.type === "desktop" && app.launch.note && <Pill className="self-start normal-case tracking-normal">{app.launch.note}</Pill>}
      </CardContent>
      <CardFooter className="flex-wrap gap-2 px-4">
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
      </CardFooter>
    </UICard>
  );
}
