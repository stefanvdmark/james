import { BatteryMedium, Droplets, Lightbulb, Lock, Network, Plug, Thermometer, Wrench } from "lucide-react";
import { useBootstrap } from "../lib/bootstrap";
import { usePoll, useStream } from "../lib/hooks";
import { api } from "../lib/api";
import { usePrefs } from "../lib/prefs";
import { BatteryCard, ClimateTile, MetricRow } from "../components/widgets/Cards";
import { PageHeader } from "../components/Shell";
import { Card, DemoBadge, Dot, EmptyState, KeyValue, Pill } from "../components/common";
import { MyBoatCard } from "../components/MyBoatCard";
import { SystemCard } from "./Overview";

export function SystemsPage() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const stream = useStream();
  const { data: health } = usePoll(() => api.system(), 15_000);
  const climate = boot.metrics.filter((m) => m.category === "climate");
  return (
    <div className="mx-auto max-w-[1500px] p-3 sm:p-5">
      <PageHeader
        title="Boat systems"
        subtitle={
          <span className="inline-flex items-center gap-1.5">
            <Lock size={13} /> Read-only — James shows these systems but does not control them in this version.
          </span>
        }
        actions={prefs.demo ? <DemoBadge className="demo-stripes" /> : undefined}
      />
      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 360px), 1fr))" }}>
        {boot.experiments?.boatModel && <MyBoatCard />}
        <Card title="Energy" icon={<BatteryMedium size={16} />}>
          <BatteryCard />
          <div className="mt-3">
            <MetricRow id="energy.battery.house.voltage" />
            <MetricRow id="energy.battery.house.current" />
            <MetricRow id="energy.battery.house.timeRemaining" />
            <MetricRow id="energy.solar.power" />
            <MetricRow id="energy.shore.connected" />
          </div>
        </Card>
        <Card title="Climate" icon={<Thermometer size={16} />}>
          <div className="grid gap-2">
            {climate.map((m) => (
              <ClimateTile key={m.id} id={m.id} kind={m.quantity === "temperature" ? "temperature" : "humidity"} />
            ))}
          </div>
          <div className="mt-3">
            <MetricRow id="environment.water.temperature" />
          </div>
        </Card>
        <Card title="Water" icon={<Droplets size={16} />}>
          <MetricRow id="water.fresh.level" />
          <MetricRow id="water.waste.level" />
        </Card>
        <Card title="Lighting" icon={<Lightbulb size={16} />}>
          <EmptyState title="Not configured">
            No lighting integration is mapped. Control of equipment will arrive later through explicit capabilities and permissions; this version is read-only.
          </EmptyState>
        </Card>
        <Card title="Other equipment" icon={<Wrench size={16} />}>
          <EmptyState title="Not connected">
            Victron (BMV-712, MPPT, Cerbo GX) and NMEA 2000 devices appear automatically once they publish to Signal K and are listed in the mapping.
          </EmptyState>
        </Card>
        <Card title="Connectivity" icon={<Network size={16} />}>
          <dl>
            <KeyValue label="James server">
              <span className="inline-flex items-center gap-2">
                <Dot state={stream.link === "open" ? "ok" : "crit"} /> {stream.link === "open" ? "Connected" : "Not connected"}
              </span>
            </KeyValue>
            {stream.sources.map((s) => (
              <KeyValue key={s.id} label={s.label}>
                <span className="inline-flex items-center gap-2" title={s.detail ?? undefined}>
                  <Dot state={s.state === "connected" ? "ok" : s.state === "not_configured" ? "off" : "warn"} />
                  {s.state === "connected" ? `Connected${s.version ? ` · v${s.version}` : ""}` : s.state.replace("_", " ")}
                </span>
              </KeyValue>
            ))}
          </dl>
          {health && health.services.length > 0 && (
            <>
              <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Services on the boat server</h3>
              <dl>
                {health.services.map((s) => (
                  <KeyValue key={s.id} label={s.name}>
                    <span className="inline-flex items-center gap-2" title={s.detail ?? undefined}>
                      <Pill tone={s.state === "up" ? "ok" : s.state === "down" ? "warn" : "neutral"}>{s.state}</Pill>
                    </span>
                  </KeyValue>
                ))}
              </dl>
            </>
          )}
        </Card>
        <SystemCard health={health} />
        <Card title="Shore power" icon={<Plug size={16} />}>
          <MetricRow id="energy.shore.connected" />
          <p className="mt-2 text-xs text-muted-foreground">Shown only from a mapped source (for example a Victron inverter/charger or a Zigbee AC sensor). James never infers shore power from other readings.</p>
        </Card>
      </div>
    </div>
  );
}
