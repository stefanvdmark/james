import { formatMeasurement, type Estimate, type HistoryResponse, type Measurement, type StateSnapshot } from "@james/shared";
import { LineChart } from "./LineChart";
import { Icon, QualityBadge } from "./ui";

export function EstimateCard({ title, estimate, format }: { title: string; estimate: Estimate; format: (v: number) => string }) {
  return (
    <div className="j-card">
      <h3>{title}</h3>
      {estimate.available && estimate.value !== null ? (
        <>
          <div className="j-estimate-value">{format(estimate.value)}</div>
          {estimate.reason && <p className="j-small j-muted">{estimate.reason}</p>}
          <p className="j-small j-muted" style={{ margin: "6px 0 0" }}>
            Estimate calculated by James. Assumptions:
          </p>
          <ul className="j-assumptions">
            {estimate.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </>
      ) : (
        <div className="j-unavailable">
          <Icon name="info" size={18} />
          <div>
            <strong>Estimate unavailable</strong>
            <div>{estimate.reason}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function FlowNode({ name, m, active, valueText }: { name: string; m: Measurement; active: boolean; valueText?: string }) {
  return (
    <div className={`j-flow-node${active ? " j-active" : " j-dim"}`}>
      <div className="j-flow-name">{name}</div>
      <div className="j-flow-val">{m.quality === "ok" ? (valueText ?? formatMeasurement(m)) : "—"}</div>
      {m.quality !== "ok" && <QualityBadge quality={m.quality} />}
    </div>
  );
}

function Arrow({ active }: { active: boolean }) {
  return (
    <div className={`j-flow-arrow${active ? "" : " j-idle"}`} aria-hidden="true">
      <svg width="28" height="20" viewBox="0 0 28 20">
        <path d="M2 10h20M16 4l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={active ? undefined : "3 3"} />
      </svg>
    </div>
  );
}

export function PowerFlow({ snapshot }: { snapshot: StateSnapshot }) {
  const ms = snapshot.measurements;
  const charger = ms["energy.charger.power"]!;
  const solar = ms["energy.solar.power"]!;
  const loads = ms["energy.dc.loads.power"]!;
  const shore = ms["energy.shore.connected"]!;
  const bat = snapshot.derived.batteryPowerW;
  const num = (m: Measurement) => (m.quality === "ok" && typeof m.value === "number" ? m.value : 0);
  const inflow = num(charger) + num(solar) > 5;
  const batteryText =
    bat.value === null ? "—" : bat.value > 5 ? `Charging · ${bat.value} W in` : bat.value < -5 ? `Supplying ${Math.abs(bat.value)} W` : "Idle";
  const summary = `Power in: ${shore.value === true ? `${formatMeasurement(charger)} from the shore charger` : "no shore power"}, ${formatMeasurement(solar)} from solar. Consumption ${formatMeasurement(loads)}. Battery: ${batteryText}.`;
  return (
    <div className="j-card">
      <h3>Power flow now</h3>
      <p className="j-sr-only">{summary}</p>
      <div className="j-flow" aria-hidden="true">
        <div className="j-flow-col">
          <FlowNode
            name={shore.value === true ? "Shore charger" : "Shore power (not connected)"}
            m={charger}
            active={num(charger) > 5}
          />
          <FlowNode name="Solar" m={solar} active={num(solar) > 5} />
        </div>
        <Arrow active={inflow} />
        <div className="j-flow-col">
          <div className={`j-flow-node${bat.value !== null && Math.abs(bat.value) > 5 ? " j-active" : " j-dim"}`}>
            <div className="j-flow-name">House battery</div>
            <div className="j-flow-val">{batteryText}</div>
          </div>
        </div>
        <Arrow active={num(loads) > 5} />
        <div className="j-flow-col">
          <FlowNode name="Consumption" m={loads} active={num(loads) > 5} />
        </div>
      </div>
    </div>
  );
}

function series(history: HistoryResponse | null, id: string): [number, number | null][] {
  return (history?.series[id] ?? []) as [number, number | null][];
}

export function Energy({ snapshot, history }: { snapshot: StateSnapshot; history: HistoryResponse | null }) {
  const ms = snapshot.measurements;
  const soc = series(history, "energy.battery.house.soc").map(([t, v]) => [t, v === null ? null : v * 100] as [number, number | null]);
  const volt = series(history, "energy.battery.house.voltage");
  const curr = series(history, "energy.battery.house.current");
  const power = curr.map(([t, i], k) => {
    const v = volt[k]?.[1] ?? null;
    return [t, i === null || v === null ? null : Math.round(i * v)] as [number, number | null];
  });
  const rows: [string, Measurement][] = [
    ["State of charge", ms["energy.battery.house.soc"]!],
    ["Voltage", ms["energy.battery.house.voltage"]!],
    ["Current", ms["energy.battery.house.current"]!],
    ["Shore power draw", ms["energy.shore.power"]!],
    ["Charger output", ms["energy.charger.power"]!],
    ["Solar", ms["energy.solar.power"]!],
    ["Consumption", ms["energy.dc.loads.power"]!],
  ];
  return (
    <div>
      <h1>Energy</h1>
      <PowerFlow snapshot={snapshot} />
      <div className="j-grid-2" style={{ marginTop: 12 }}>
        <div className="j-card">
          <h3>House battery · {snapshot.profile.battery.capacityAh} Ah {snapshot.profile.battery.chemistry}</h3>
          <table className="j-readings">
            <tbody>
              {rows.map(([label, m]) => (
                <tr key={m.id}>
                  <th scope="row">{label}</th>
                  <td>{m.quality === "ok" || m.quality === "stale" ? formatMeasurement(m) : "—"}</td>
                  <td>
                    <QualityBadge quality={m.quality} compact />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <EstimateCard
          title={`Time until ${Math.round(snapshot.profile.battery.reserveSoc * 100)}% reserve`}
          estimate={snapshot.derived.batteryTimeToReserve}
          format={(v) => (v >= 48 ? `About ${Math.round(v / 24)} days` : `About ${v} hours`)}
        />
      </div>
      <h2 className="j-section-title">Last hour</h2>
      <div className="j-grid-2">
        <div className="j-card">
          <h3>Battery charge (%)</h3>
          <LineChart title="Battery charge" points={soc} format={(v) => `${Math.round(v)}%`} />
        </div>
        <div className="j-card">
          <h3>Battery power (W, positive = charging)</h3>
          <LineChart title="Battery power" points={power} format={(v) => `${Math.round(v)} W`} includeZero />
        </div>
      </div>
    </div>
  );
}

export function Water({ snapshot, history }: { snapshot: StateSnapshot; history: HistoryResponse | null }) {
  const cap = snapshot.profile.water.freshCapacityL;
  const fresh = snapshot.measurements["water.fresh.level"]!;
  const waste = snapshot.measurements["water.waste.level"]!;
  const litres = series(history, "water.fresh.level").map(([t, v]) => [t, v === null ? null : Math.round(v * cap)] as [number, number | null]);
  const d = snapshot.derived;
  return (
    <div>
      <h1>Water</h1>
      <div className="j-grid-2">
        <div className="j-card j-tile">
          <span className="j-tile-label">
            <Icon name="drop" size={15} />
            Fresh water · {cap} L tank
          </span>
          <span className="j-tile-value">{d.freshWaterLitres.value !== null ? `${d.freshWaterLitres.value} L` : "—"}</span>
          <span className="j-tile-sub">
            {formatMeasurement(fresh)} <QualityBadge quality={fresh.quality} compact />
          </span>
        </div>
        <div className="j-card j-tile">
          <span className="j-tile-label">Holding tank · {snapshot.profile.water.wasteCapacityL} L</span>
          <span className="j-tile-value">{waste.quality === "ok" || waste.quality === "stale" ? formatMeasurement(waste) : "—"}</span>
          <span className="j-tile-sub">
            <QualityBadge quality={waste.quality} compact />
          </span>
        </div>
        <EstimateCard title="Fresh water used in the last hour" estimate={d.waterUsedLastHour} format={(v) => `${v} L`} />
        <EstimateCard title="Fresh water remaining at current use" estimate={d.freshWaterDaysRemaining} format={(v) => `About ${v} days`} />
      </div>
      <h2 className="j-section-title">Last hour</h2>
      <div className="j-card">
        <h3>Fresh water in tank (L)</h3>
        <LineChart title="Fresh water in tank" points={litres} format={(v) => `${Math.round(v)} L`} />
      </div>
    </div>
  );
}
