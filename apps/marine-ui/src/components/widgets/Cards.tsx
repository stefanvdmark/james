import { BatteryCharging, BatteryFull, BatteryLow, BatteryMedium, Droplets, PlugZap, Sun, Thermometer } from "lucide-react";
import { formatAge } from "@james/marine";
import { useMetric, type MetricView } from "../../lib/hooks";
import { Progress } from "@/components/ui/progress";
import { AvailabilityTag, cx, Pill } from "../common";

const shown = (m: MetricView) => (m.availability === "live" || m.availability === "stale") && m.formatted !== null;

/** One labelled reading in a list, with explicit "Not connected"/"Not configured" states. */
export function MetricRow({ id, label, hideWhenUnconfigured }: { id: string; label?: string; hideWhenUnconfigured?: boolean }) {
  const m = useMetric(id);
  if (hideWhenUnconfigured && m.availability === "not_configured") return null;
  const f = m.formatted;
  return (
    <div className="flex min-h-11 items-center gap-3 border-b border-border/60 py-1.5 last:border-0" data-metric={id} data-availability={m.availability}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{label ?? m.def?.label ?? id}</div>
        <div className="truncate text-[11px] text-faint">
          {m.point ? `${m.feed === "demo" ? "Demo" : m.sourceLabel} · ${m.point.ref.replace(/^demo:/, "")}` : m.availability === "not_configured" ? "No source mapped" : (m.reason ?? "")}
        </div>
      </div>
      <div className="text-right">
        {shown(m) ? (
          <div className={cx("tnum text-lg font-semibold", m.availability === "stale" && "text-muted-foreground line-through", f?.side === "port" && "text-port", f?.side === "starboard" && "text-stbd")}>
            {f!.qualifier && f!.side ? `${f!.qualifier} ` : ""}
            {f!.text}
            <span className="ml-1 text-xs font-medium text-muted-foreground">
              {f!.unit}
              {f!.qualifier && !f!.side ? f!.qualifier : ""}
            </span>
          </div>
        ) : (
          <div className="text-lg font-semibold text-faint">—</div>
        )}
        <AvailabilityTag availability={m.availability} ageSec={m.ageSec} />
      </div>
    </div>
  );
}

export function BatteryCard() {
  const soc = useMetric("energy.battery.house.stateOfCharge");
  const v = useMetric("energy.battery.house.voltage");
  const a = useMetric("energy.battery.house.current");
  const ttg = useMetric("energy.battery.house.timeRemaining");
  const solar = useMetric("energy.solar.power");
  const shore = useMetric("energy.shore.connected");
  const pct = shown(soc) && soc.value !== null ? Math.round(soc.value * 100) : null;
  const charging = shown(a) && a.value !== null ? a.value > 0.05 : null;
  const Icon = charging ? BatteryCharging : pct === null ? BatteryMedium : pct > 70 ? BatteryFull : pct > 30 ? BatteryMedium : BatteryLow;
  const nothing = [soc, v, a].every((m) => m.availability === "not_configured" || m.availability === "waiting");
  return (
    <div className="flex flex-col gap-3" data-widget="battery">
      <div className="flex items-center gap-4">
        <Icon size={40} strokeWidth={1.5} className={cx(pct !== null && pct < 25 ? "text-warn" : "text-muted-foreground")} />
        <div>
          <div className="tnum text-4xl font-bold leading-none">
            {pct !== null ? (
              <span className={soc.availability === "stale" ? "text-muted-foreground line-through" : ""}>
                {pct}
                <span className="text-lg text-muted-foreground">%</span>
              </span>
            ) : (
              <span className="text-faint">—</span>
            )}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">House bank state of charge</div>
        </div>
        <div className="ml-auto text-right">
          {charging !== null && <Pill tone={charging ? "ok" : "neutral"}>{charging ? "Charging" : "Discharging"}</Pill>}
        </div>
      </div>
      {pct !== null && (
        <Progress value={pct} aria-hidden className={cx("h-2.5", soc.availability === "stale" && "opacity-50")} indicatorClassName={pct < 25 ? "bg-warn" : "bg-primary"} />
      )}
      {nothing ? (
        <p className="text-sm text-muted-foreground">
          Battery monitor <strong>not connected</strong>. The Victron BMV-712 will appear here once it publishes to Signal K.
        </p>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          <Mini label="Voltage" m={v} />
          <Mini label="Current" m={a} signed />
          <Mini label="Remaining" m={ttg} emptyText={charging ? "Charging" : "—"} />
        </div>
      )}
      <div className="flex flex-wrap gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <Sun size={14} /> Solar{" "}
          <b className="tnum text-foreground">{shown(solar) ? `${solar.formatted!.text} W` : solar.availability === "not_configured" ? "not configured" : "—"}</b>
        </span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <PlugZap size={14} /> Shore{" "}
          <b className="text-foreground">{shore.availability === "not_configured" ? "no source" : shown(shore) ? (shore.point?.value ? "connected" : "not connected") : "—"}</b>
        </span>
      </div>
    </div>
  );
}

function Mini({ label, m, signed, emptyText = "—" }: { label: string; m: MetricView; signed?: boolean; emptyText?: string }) {
  const f = m.formatted;
  return (
    <div className="rounded-xl bg-muted px-2.5 py-2" data-metric={m.id} data-availability={m.availability}>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={cx("tnum text-lg font-semibold", m.availability === "stale" && "text-muted-foreground line-through")}>
        {shown(m) ? (
          <>
            {signed && m.value !== null && m.value > 0 ? "+" : ""}
            {f!.text}
            <span className="ml-0.5 text-xs text-muted-foreground">{f!.unit}</span>
          </>
        ) : (
          <span className="text-faint">{m.availability === "not_configured" ? "n/c" : emptyText}</span>
        )}
      </div>
    </div>
  );
}

export function ClimateTile({ id, kind }: { id: string; kind: "temperature" | "humidity" }) {
  const m = useMetric(id);
  const Icon = kind === "temperature" ? Thermometer : Droplets;
  return (
    <div className="flex items-center gap-3 rounded-xl bg-muted px-3 py-2.5" data-widget={kind} data-metric={id} data-availability={m.availability}>
      <Icon size={22} className="text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs text-muted-foreground">{m.def?.label ?? id}</div>
        <div className={cx("tnum text-2xl font-semibold leading-tight", m.availability === "stale" && "text-muted-foreground line-through")}>
          {shown(m) ? (
            <>
              {m.formatted!.text}
              <span className="ml-0.5 text-sm text-muted-foreground">{m.formatted!.unit}</span>
            </>
          ) : (
            <span className="text-faint">—</span>
          )}
        </div>
        <div className="text-[11px] text-faint">
          {m.availability === "live" && m.ageSec !== null ? `Updated ${formatAge(m.ageSec)}` : m.availability === "not_configured" ? "Not configured" : (m.reason ?? "")}
        </div>
      </div>
      <AvailabilityTag availability={m.availability} ageSec={m.ageSec} compact />
    </div>
  );
}
