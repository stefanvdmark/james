import { formatMeasurement, type Estimate, type HistoryResponse, type Measurement, type StateSnapshot } from "@james/shared";
import { Alert, AlertDescription, AlertTitle } from "@james/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@james/ui/table";
import { LineChart } from "./LineChart";
import { TileFrame } from "./Overview";
import { CardHeading, Icon, Panel, QualityBadge, SectionTitle } from "./ui";

export function EstimateCard({ title, estimate, format }: { title: string; estimate: Estimate; format: (v: number) => string }) {
  return (
    <Panel>
      <CardHeading>{title}</CardHeading>
      {estimate.available && estimate.value !== null ? (
        <>
          <div className="text-[1.6rem] leading-tight font-bold tabular-nums">{format(estimate.value)}</div>
          {estimate.reason && <p className="m-0 mt-1 text-sm text-muted-foreground">{estimate.reason}</p>}
          <p className="m-0 mt-1.5 text-sm text-muted-foreground">Estimate calculated by James. Assumptions:</p>
          <ul className="m-0 mt-1 list-disc pl-5 text-sm text-muted-foreground">
            {estimate.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </>
      ) : (
        <Alert variant="neutral" role="note" className="mt-1">
          <Icon name="info" size={18} />
          <AlertTitle>Estimate unavailable</AlertTitle>
          <AlertDescription className="text-muted-foreground">{estimate.reason}</AlertDescription>
        </Alert>
      )}
    </Panel>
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
    <Panel>
      <CardHeading>Power flow now</CardHeading>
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
    </Panel>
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
      <div className="mt-3 grid grid-cols-1 gap-3 min-[760px]:grid-cols-2">
        <Panel>
          <CardHeading>
            House battery · {snapshot.profile.battery.capacityAh} Ah {snapshot.profile.battery.chemistry}
          </CardHeading>
          <Table>
            <TableBody>
              {rows.map(([label, m]) => (
                <TableRow key={m.id}>
                  <TableHead scope="row" className="h-auto py-2 pl-0 font-normal text-muted-foreground">
                    {label}
                  </TableHead>
                  <TableCell className="py-2 font-semibold tabular-nums">{m.quality === "ok" || m.quality === "stale" ? formatMeasurement(m) : "—"}</TableCell>
                  <TableCell className="py-2 pr-0 text-right">
                    <QualityBadge quality={m.quality} compact />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
        <EstimateCard
          title={`Time until ${Math.round(snapshot.profile.battery.reserveSoc * 100)}% reserve`}
          estimate={snapshot.derived.batteryTimeToReserve}
          format={(v) => (v >= 48 ? `About ${Math.round(v / 24)} days` : `About ${v} hours`)}
        />
      </div>
      <SectionTitle>Last hour</SectionTitle>
      <div className="grid grid-cols-1 gap-3 min-[760px]:grid-cols-2">
        <Panel>
          <CardHeading>Battery charge (%)</CardHeading>
          <LineChart title="Battery charge" points={soc} format={(v) => `${Math.round(v)}%`} />
        </Panel>
        <Panel>
          <CardHeading>Battery power (W, positive = charging)</CardHeading>
          <LineChart title="Battery power" points={power} format={(v) => `${Math.round(v)} W`} includeZero />
        </Panel>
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
      <div className="grid grid-cols-1 gap-3 min-[760px]:grid-cols-2">
        <TileFrame label={`Fresh water · ${cap} L tank`} icon="drop" value={d.freshWaterLitres.value !== null ? `${d.freshWaterLitres.value} L` : "—"}>
          <span className="text-[0.85rem] text-muted-foreground">
            {formatMeasurement(fresh)} <QualityBadge quality={fresh.quality} compact />
          </span>
        </TileFrame>
        <TileFrame
          label={`Holding tank · ${snapshot.profile.water.wasteCapacityL} L`}
          value={waste.quality === "ok" || waste.quality === "stale" ? formatMeasurement(waste) : "—"}
        >
          <span className="text-[0.85rem] text-muted-foreground">
            <QualityBadge quality={waste.quality} compact />
          </span>
        </TileFrame>
        <EstimateCard title="Fresh water used in the last hour" estimate={d.waterUsedLastHour} format={(v) => `${v} L`} />
        <EstimateCard title="Fresh water remaining at current use" estimate={d.freshWaterDaysRemaining} format={(v) => `About ${v} days`} />
      </div>
      <SectionTitle>Last hour</SectionTitle>
      <Panel>
        <CardHeading>Fresh water in tank (L)</CardHeading>
        <LineChart title="Fresh water in tank" points={litres} format={(v) => `${Math.round(v)} L`} />
      </Panel>
    </div>
  );
}
