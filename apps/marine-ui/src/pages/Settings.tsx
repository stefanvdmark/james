import { useState } from "react";
import { ArrowDown, ArrowUp, LogOut, Search } from "lucide-react";
import { DEMO_SCENARIOS, VESSEL_MODE_LABEL, moveWidget, toggleWidget, type DemoScenario, type Layout } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { useMetric } from "../lib/hooks";
import { setPrefs, usePrefs } from "../lib/prefs";
import { api, type DiscoveredEntity } from "../lib/api";
import { PageHeader } from "../components/Shell";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AvailabilityTag, Button, Card, cx, IconButton, Segmented, Toggle } from "../components/common";

const CARD_LABEL: Record<string, string> = {
  vessel: "Vessel status",
  quickActions: "Quick actions",
  energy: "Energy",
  climate: "Climate",
  anchor: "Anchor",
  connectivity: "Connectivity",
  system: "System health",
};

export function SettingsPage() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  return (
    <div className="mx-auto max-w-[1100px] p-3 sm:p-5">
      <PageHeader title="Settings" subtitle={`James ${boot.version} · ${boot.vessel.name}`} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Display (this device)">
          <div className="mb-4">
            <p className="mb-2 text-sm font-medium">Theme</p>
            <Segmented
              label="Theme"
              value={prefs.theme}
              options={[
                { value: "day", label: "Day" },
                { value: "night", label: "Night" },
                { value: "red", label: "Red night" },
              ]}
              onChange={(v) => setPrefs({ theme: v })}
            />
          </div>
          <Toggle checked={prefs.dimChartAtNight} onChange={(v) => setPrefs({ dimChartAtNight: v })} label="Dim the chart at night" description="Darkens the OpenCPN picture in the night themes (James only; OpenCPN is unchanged)." />
          <div className="mt-3">
            <p className="mb-2 text-sm font-medium">Remote desktop quality</p>
            <Segmented
              label="Remote desktop quality"
              value={prefs.vncQuality}
              options={[
                { value: "low", label: "Low bandwidth" },
                { value: "auto", label: "Balanced" },
                { value: "high", label: "High" },
              ]}
              onChange={(v) => setPrefs({ vncQuality: v })}
            />
          </div>
        </Card>

        <Card title="Demo mode (this device)" tone={prefs.demo ? "demo" : undefined}>
          <Toggle
            checked={prefs.demo}
            onChange={(v) => setPrefs({ demo: v })}
            label="Show simulated data"
            description="Replaces every instrument value on this device with a simulation. Nothing is sent to Signal K, NMEA 2000 or Home Assistant, and simulated values never drive alarms."
          />
          {prefs.demo && (
            <div className="mt-3">
              <p className="mb-2 text-sm font-medium">Scenario</p>
              <Segmented label="Demo scenario" value={prefs.scenario} options={DEMO_SCENARIOS.map((s) => ({ value: s.id, label: s.label }))} onChange={(v: DemoScenario) => setPrefs({ scenario: v })} />
              <p className="mt-2 text-xs text-muted-foreground">{DEMO_SCENARIOS.find((s) => s.id === prefs.scenario)?.description}</p>
            </div>
          )}
          {!boot.demo.enabled && <p className="mt-2 text-xs text-warn">Demo mode is disabled in the server configuration.</p>}
        </Card>

        <Card title="Vessel operating mode">
          <p className="mb-2 text-sm">
            Current: <strong>{VESSEL_MODE_LABEL[boot.mode.mode]}</strong>
            {boot.mode.changedAt && <span className="text-muted-foreground"> · since {new Date(boot.mode.changedAt).toLocaleString()}</span>}
          </p>
          <p className="mb-3 text-xs text-muted-foreground">Change it from the status bar. Modes are stored on the boat server and never control equipment.</p>
          {boot.mode.history.length > 0 && (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {boot.mode.history.slice(0, 6).map((h) => (
                <li key={h.at}>
                  {new Date(h.at).toLocaleString()} — {h.from ? `${VESSEL_MODE_LABEL[h.from]} → ` : ""}
                  {VESSEL_MODE_LABEL[h.mode]}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <OverviewLayoutCard />
        <SourcesCard />
        {boot.capabilities.homeassistant && <DiscoveryCard />}

        <Card title="About">
          <p className="text-sm">
            James {boot.version} — the onboard interface by Rumbline. Built on Signal K, Home Assistant, OpenCPN and noVNC, which keep running independently.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            Supplementary display only: not a certified navigation instrument. No autopilot or equipment control. Third-party licences: see LICENSES.md in the installation.
          </p>
          {boot.auth.mode === "password" && (
            <Button className="mt-4" onClick={() => void api.logout().then(() => location.reload())}>
              <LogOut size={16} /> Sign out
            </Button>
          )}
        </Card>
      </div>
    </div>
  );
}

function OverviewLayoutCard() {
  const boot = useBootstrap();
  const [error, setError] = useState<string | null>(null);
  const layout = boot.layouts.overview;
  const save = (l: Layout) => boot.saveLayout(l).catch((e: Error) => setError(e.message));
  return (
    <Card title="Overview cards (all displays)">
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-muted/20">
        {layout.widgets.map((w, i) => (
          <li key={w.id} className="flex items-center gap-2 px-3 py-1.5">
            <Label htmlFor={`card-${w.id}`} className="flex min-h-11 flex-1 cursor-pointer items-center gap-3 font-normal">
              <Switch id={`card-${w.id}`} checked={w.enabled} onCheckedChange={(v) => void save(toggleWidget(layout, w.id, v))} />
              <span className={cx("text-sm", !w.enabled && "text-muted-foreground")}>{CARD_LABEL[String(w.options?.card)] ?? w.id}</span>
            </Label>
            <IconButton label="Move up" disabled={i === 0} onClick={() => void save(moveWidget(layout, w.id, -1))} className="h-10 min-w-10">
              <ArrowUp size={16} />
            </IconButton>
            <IconButton label="Move down" disabled={i === layout.widgets.length - 1} onClick={() => void save(moveWidget(layout, w.id, 1))} className="h-10 min-w-10">
              <ArrowDown size={16} />
            </IconButton>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <Button className="mt-3" size="sm" onClick={() => void boot.resetLayout("overview")}>
        Reset to default
      </Button>
    </Card>
  );
}

function SourcesCard() {
  const boot = useBootstrap();
  const ids = Object.keys(boot.bindings).sort();
  return (
    <Card title="Data mapping" className="lg:col-span-2">
      <p className="mb-3 text-xs text-muted-foreground">Every value has exactly one configured source (mapping in james.config.json). Freshness thresholds are per metric.</p>
      <div className="scroll-thin overflow-hidden rounded-xl border border-border">
        <Table className="min-w-[640px]">
          <TableHeader className="bg-muted/40 text-xs uppercase tracking-wider">
            <TableRow>
              <TableHead className="text-muted-foreground">Metric</TableHead>
              <TableHead className="text-muted-foreground">Source</TableHead>
              <TableHead className="text-muted-foreground">Path / entity</TableHead>
              <TableHead className="text-muted-foreground">Stale after</TableHead>
              <TableHead className="text-muted-foreground">Now (live feed)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ids.map((id) => (
              <SourceRow key={id} id={id} />
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}

function SourceRow({ id }: { id: string }) {
  const boot = useBootstrap();
  const b = boot.bindings[id]!;
  const m = useMetric(id);
  return (
    <TableRow>
      <TableCell>{boot.metricMap.get(id)?.label ?? id}</TableCell>
      <TableCell className="text-muted-foreground">{b.source === "signalk" ? "Signal K" : "Home Assistant"}</TableCell>
      <TableCell className="font-mono text-xs">{b.ref}</TableCell>
      <TableCell className="tnum text-muted-foreground">{b.staleAfterSec} s</TableCell>
      <TableCell>{m.feed === "demo" ? <span className="text-xs text-demo">demo active</span> : <AvailabilityTag availability={m.availability} ageSec={m.ageSec} />}</TableCell>
    </TableRow>
  );
}

function DiscoveryCard() {
  const [rows, setRows] = useState<DiscoveredEntity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setRows((await api.haEntities()).entities);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Home Assistant sensors" className="lg:col-span-2">
      <p className="mb-3 text-xs text-muted-foreground">Lists sensor entities once (read-only) to help you add explicit mappings. James does not subscribe to anything that is not mapped.</p>
      <Button size="sm" onClick={() => void run()} disabled={busy}>
        <Search size={14} /> Discover sensors
      </Button>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      {rows && (
        <ScrollArea className="mt-3 h-80 rounded-xl border border-border">
          <Table className="text-xs">
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.entityId}>
                  <TableCell className="py-1.5 font-mono">{r.entityId}</TableCell>
                  <TableCell className="py-1.5">{r.name}</TableCell>
                  <TableCell className="py-1.5 text-muted-foreground">{r.deviceClass}</TableCell>
                  <TableCell className="tnum py-1.5">
                    {r.state} {r.unit}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollArea>
      )}
    </Card>
  );
}
