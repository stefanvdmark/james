import type * as React from "react";
import {
  formatDuration,
  formatMeasurement,
  formatValue,
  type Measurement,
  type MeasurementId,
  type StateSnapshot,
} from "@james/shared";
import { Button } from "@james/ui/button";
import { Progress } from "@james/ui/progress";
import { cn } from "@james/ui/utils";
import { Icon, Panel, QualityBadge, SectionTitle, SeverityBadge, SimTag, type IconName } from "./ui";

const OVERALL = {
  ok: { title: "All systems normal", sub: "Nothing needs your attention right now.", icon: "check" as const, tone: "bg-ok-bg text-ok" },
  attention: { title: "", sub: "Have a look at the items below.", icon: "alert" as const, tone: "bg-warn-bg text-warn" },
  alarm: { title: "Alarm active", sub: "Something needs your attention now.", icon: "alarm" as const, tone: "bg-danger-bg text-destructive" },
  unknown: { title: "Waiting for data", sub: "James has not received readings from the boat yet.", icon: "question" as const, tone: "bg-neutral-bg text-muted-foreground" },
};

export function StatusHero({ snapshot }: { snapshot: StateSnapshot }) {
  const d = snapshot.derived;
  const o = OVERALL[d.overall];
  const title =
    d.overall === "attention" ? `${d.attention.length} ${d.attention.length === 1 ? "thing needs" : "things need"} attention` : o.title;
  return (
    <Panel className={cn(d.overall === "alarm" && "border-destructive/40")} aria-labelledby="j-status-title" role="region">
      <div className="flex items-center gap-3.5">
        <div className={cn("grid size-12 flex-none place-items-center rounded-xl", o.tone)}>
          <Icon name={o.icon} size={26} />
        </div>
        <div>
          <p className="m-0 text-xl font-bold" id="j-status-title">
            {title}
          </p>
          <p className="m-0 mt-0.5 text-[0.92rem] text-muted-foreground">{o.sub}</p>
        </div>
      </div>
      {d.attention.length > 0 && (
        <ul className="m-0 mt-3.5 grid list-none gap-2 p-0">
          {d.attention.map((a) => (
            <li key={a.id} className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1 rounded-lg border bg-sand px-3 py-2.5">
              <SeverityBadge severity={a.severity} />
              <div>
                <strong className="block">{a.title}</strong>
                <p className="m-0 text-[0.9rem] text-muted-foreground">{a.explanation}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function m(snapshot: StateSnapshot, id: MeasurementId): Measurement {
  return snapshot.measurements[id]!;
}

/** Card frame for one reading. `j-tile` / `j-tile-label` are stable hooks for tests. */
export function TileFrame({ label, icon, value, stale, children }: { label: string; icon?: IconName; value: string; stale?: boolean; children?: React.ReactNode }) {
  return (
    <Panel className={cn("j-tile gap-0.5", stale && "j-tile-stale")}>
      <span className="j-tile-label flex items-center gap-1.5 text-[0.85rem] text-muted-foreground">
        {icon && <Icon name={icon} size={15} />}
        {label}
      </span>
      <span
        className={cn(
          "text-[1.6rem] leading-tight font-bold tracking-tight tabular-nums [overflow-wrap:anywhere]",
          stale && "text-faint line-through decoration-input decoration-1",
        )}
      >
        {value}
      </span>
      {children}
    </Panel>
  );
}

function Tile({
  label,
  icon,
  measurement,
  value,
  sub,
  meter,
}: {
  label: string;
  icon: IconName;
  measurement: Measurement;
  value?: string;
  sub?: string;
  meter?: number | null;
}) {
  const q = measurement.quality;
  const stale = q !== "ok";
  return (
    <TileFrame label={label} icon={icon} stale={stale} value={q === "missing" || q === "unavailable" ? "—" : (value ?? formatMeasurement(measurement))}>
      {meter != null && q !== "missing" && (
        <Progress
          value={Math.max(0, Math.min(100, meter * 100))}
          aria-hidden="true"
          className="my-1.5 h-1.5 bg-[#ece7de] [&>[data-slot=progress-indicator]]:rounded-full"
          indicatorClassName={stale ? "bg-input" : "bg-[#00897b]"}
        />
      )}
      {sub && q === "ok" && <span className="text-[0.85rem] text-muted-foreground">{sub}</span>}
      <span className="text-[0.85rem] text-muted-foreground">
        {q === "ok" ? (
          <QualityBadge quality="ok" compact />
        ) : (
          <>
            <QualityBadge quality={q} />{" "}
            {q === "stale" && measurement.ageSec !== null ? `last reading ${formatDuration(measurement.ageSec)} ago` : ""}
          </>
        )}
      </span>
    </TileFrame>
  );
}

export function KeyTiles({ snapshot }: { snapshot: StateSnapshot }) {
  const d = snapshot.derived;
  const soc = m(snapshot, "energy.battery.house.soc");
  const current = m(snapshot, "energy.battery.house.current");
  const shore = m(snapshot, "energy.shore.connected");
  const solar = m(snapshot, "energy.solar.power");
  const loads = m(snapshot, "energy.dc.loads.power");
  const fresh = m(snapshot, "water.fresh.level");
  const fridge = m(snapshot, "environment.fridge.temperature");
  const anchor = m(snapshot, "navigation.anchor.currentRadius");
  const radius = m(snapshot, "navigation.anchor.maxRadius");

  const batterySub =
    current.quality === "ok" && typeof current.value === "number"
      ? d.batteryState === "charging"
        ? `Charging · ${formatValue(current.id, current.value)}`
        : d.batteryState === "discharging"
          ? `Discharging · ${formatValue(current.id, current.value)}`
          : "Idle"
      : undefined;

  const anchorValue =
    d.anchorWatch === "off" || anchor.quality === "missing"
      ? undefined
      : `${formatMeasurement(anchor)} of ${formatMeasurement(radius)}`;

  return (
    <div className="grid grid-cols-2 gap-3 min-[700px]:grid-cols-3">
      <Tile label="House battery" icon="battery" measurement={soc} sub={batterySub} meter={typeof soc.value === "number" ? soc.value : null} />
      <Tile label="Shore power" icon="plug" measurement={shore} sub={shore.value === true ? "Charger available" : "Running on battery and solar"} />
      <Tile label="Consumption" icon="bolt" measurement={loads} sub={solar.quality === "ok" ? `Solar ${formatMeasurement(solar)}` : undefined} />
      <Tile
        label="Fresh water"
        icon="drop"
        measurement={fresh}
        value={d.freshWaterLitres.value !== null ? `${d.freshWaterLitres.value} L` : undefined}
        sub={formatMeasurement(fresh)}
        meter={typeof fresh.value === "number" ? fresh.value : null}
      />
      <Tile label="Fridge" icon="thermo" measurement={fridge} />
      {d.anchorWatch === "off" ? (
        <TileFrame label="Anchor watch" icon="anchor" value="Not set">
          <span className="text-[0.85rem] text-muted-foreground">No anchor watch is active.</span>
        </TileFrame>
      ) : (
        <Tile
          label={d.anchorWatch === "alarm" ? "Anchor watch · ALARM" : "Anchor watch"}
          icon="anchor"
          measurement={anchor}
          value={anchorValue}
          sub={d.anchorWatch === "alarm" ? "Outside the alarm radius" : "Distance from anchor"}
        />
      )}
    </div>
  );
}

/** One event row. `j-event` is a stable hook for tests. */
export function EventRow({ highlight, children }: { highlight?: boolean; children: React.ReactNode }) {
  return (
    <li className={cn("j-event rounded-xl border bg-card px-4 py-3 shadow-xs", highlight && "border-primary/50 bg-accent")}>{children}</li>
  );
}

export function EventHead({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 [&>time]:ml-auto [&>time]:text-[0.85rem] [&>time]:text-muted-foreground [&>time]:tabular-nums">{children}</div>;
}

export function EmptyCard({ children }: { children: React.ReactNode }) {
  return <Panel className="items-center px-4 py-6 text-center text-muted-foreground">{children}</Panel>;
}

export function RecentEvents({ snapshot, limit = 3, onShowAll }: { snapshot: StateSnapshot; limit?: number; onShowAll?: () => void }) {
  const events = snapshot.events.slice(0, limit);
  return (
    <section aria-labelledby="j-recent-title">
      <SectionTitle id="j-recent-title">Recent events</SectionTitle>
      {events.length === 0 ? (
        <EmptyCard>No events yet. Events appear here when something changes on board.</EmptyCard>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0">
          {events.map((e) => (
            <EventRow key={e.id}>
              <EventHead>
                <SeverityBadge severity={e.severity} />
                <span className="font-semibold">{e.title}</span>
                {e.simulated && <SimTag />}
                <time dateTime={e.ts}>{new Date(e.ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time>
              </EventHead>
            </EventRow>
          ))}
        </ul>
      )}
      {onShowAll && snapshot.events.length > 0 && (
        <Button variant="link" className="mt-1 px-1.5" onClick={onShowAll}>
          All events <Icon name="arrow" size={14} />
        </Button>
      )}
    </section>
  );
}

export function Overview({ snapshot, onShowEvents }: { snapshot: StateSnapshot; onShowEvents?: () => void }) {
  return (
    <div>
      <h1>Overview</h1>
      <StatusHero snapshot={snapshot} />
      <SectionTitle>On board now</SectionTitle>
      <KeyTiles snapshot={snapshot} />
      <RecentEvents snapshot={snapshot} onShowAll={onShowEvents} />
    </div>
  );
}
