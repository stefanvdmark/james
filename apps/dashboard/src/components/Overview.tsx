import {
  formatDuration,
  formatMeasurement,
  formatValue,
  type Measurement,
  type MeasurementId,
  type StateSnapshot,
} from "@james/shared";
import { Icon, QualityBadge, SeverityBadge, SimTag } from "./ui";

const OVERALL = {
  ok: { title: "All systems normal", sub: "Nothing needs your attention right now.", icon: "check" as const },
  attention: { title: "", sub: "Have a look at the items below.", icon: "alert" as const },
  alarm: { title: "Alarm active", sub: "Something needs your attention now.", icon: "alarm" as const },
  unknown: { title: "Waiting for data", sub: "James has not received readings from the boat yet.", icon: "question" as const },
};

export function StatusHero({ snapshot }: { snapshot: StateSnapshot }) {
  const d = snapshot.derived;
  const o = OVERALL[d.overall];
  const title =
    d.overall === "attention" ? `${d.attention.length} ${d.attention.length === 1 ? "thing needs" : "things need"} attention` : o.title;
  return (
    <section className={`j-card j-tone-${d.overall}`} aria-labelledby="j-status-title">
      <div className="j-hero">
        <div className="j-hero-icon">
          <Icon name={o.icon} size={26} />
        </div>
        <div>
          <p className="j-hero-title" id="j-status-title">
            {title}
          </p>
          <p className="j-hero-sub">{o.sub}</p>
        </div>
      </div>
      {d.attention.length > 0 && (
        <ul className="j-attention">
          {d.attention.map((a) => (
            <li key={a.id}>
              <SeverityBadge severity={a.severity} />
              <div>
                <strong>{a.title}</strong>
                <p>{a.explanation}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function m(snapshot: StateSnapshot, id: MeasurementId): Measurement {
  return snapshot.measurements[id]!;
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
  icon: Parameters<typeof Icon>[0]["name"];
  measurement: Measurement;
  value?: string;
  sub?: string;
  meter?: number | null;
}) {
  const q = measurement.quality;
  const stale = q !== "ok";
  return (
    <div className={`j-card j-tile${stale ? " j-tile-stale" : ""}`}>
      <span className="j-tile-label">
        <Icon name={icon} size={15} />
        {label}
      </span>
      <span className="j-tile-value">{q === "missing" || q === "unavailable" ? "—" : (value ?? formatMeasurement(measurement))}</span>
      {meter != null && q !== "missing" && (
        <div className="j-meter" aria-hidden="true">
          <span style={{ width: `${Math.max(0, Math.min(100, meter * 100))}%` }} />
        </div>
      )}
      {sub && q === "ok" && <span className="j-tile-sub">{sub}</span>}
      <span className="j-tile-sub">
        {q === "ok" ? (
          <QualityBadge quality="ok" compact />
        ) : (
          <>
            <QualityBadge quality={q} />{" "}
            {q === "stale" && measurement.ageSec !== null ? `last reading ${formatDuration(measurement.ageSec)} ago` : ""}
          </>
        )}
      </span>
    </div>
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
    <div className="j-grid">
      <Tile label="House battery" icon="battery" measurement={soc} sub={batterySub} meter={typeof soc.value === "number" ? soc.value : null} />
      <Tile
        label="Shore power"
        icon="plug"
        measurement={shore}
        sub={shore.value === true ? "Charger available" : "Running on battery and solar"}
       
      />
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
        <div className="j-card j-tile">
          <span className="j-tile-label">
            <Icon name="anchor" size={15} />
            Anchor watch
          </span>
          <span className="j-tile-value">Not set</span>
          <span className="j-tile-sub">No anchor watch is active.</span>
        </div>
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

export function RecentEvents({ snapshot, limit = 3, onShowAll }: { snapshot: StateSnapshot; limit?: number; onShowAll?: () => void }) {
  const events = snapshot.events.slice(0, limit);
  return (
    <section aria-labelledby="j-recent-title">
      <h2 className="j-section-title" id="j-recent-title">
        Recent events
      </h2>
      {events.length === 0 ? (
        <div className="j-card j-empty">No events yet. Events appear here when something changes on board.</div>
      ) : (
        <ul className="j-events">
          {events.map((e) => (
            <li key={e.id} className="j-event">
              <div className="j-event-head">
                <SeverityBadge severity={e.severity} />
                <span className="j-event-title">{e.title}</span>
                {e.simulated && <SimTag />}
                <time dateTime={e.ts}>{new Date(e.ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time>
              </div>
            </li>
          ))}
        </ul>
      )}
      {onShowAll && snapshot.events.length > 0 && (
        <button type="button" className="j-btn j-btn-ghost" onClick={onShowAll}>
          All events <Icon name="arrow" size={14} />
        </button>
      )}
    </section>
  );
}

export function Overview({ snapshot, onShowEvents }: { snapshot: StateSnapshot; onShowEvents?: () => void }) {
  return (
    <div>
      <h1>Overview</h1>
      <StatusHero snapshot={snapshot} />
      <h2 className="j-section-title">On board now</h2>
      <KeyTiles snapshot={snapshot} />
      <RecentEvents snapshot={snapshot} onShowAll={onShowEvents} />
    </div>
  );
}
