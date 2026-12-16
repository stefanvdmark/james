import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { CheckCircle2, CircleHelp, CloudSun, ExternalLink, RefreshCw, Save, TriangleAlert, XCircle } from "lucide-react";
import {
  WEATHER_PRESET_FIELDS,
  WEATHER_PRESETS,
  type NavCommandResult,
  type NavigationState,
  type PlannedWeatherRoute,
  type WeatherCheck,
  type WeatherOverview,
  type WeatherPresetId,
} from "@james/marine";
import { fmtDuration, fmtKn, fmtLatLon, fmtNm, fmtTime, navApi, navCommand } from "../../lib/navigation";
import { Button, cx, EmptyState, Pill, Segmented } from "../common";
import { Input } from "@/components/ui/input";
import { ActionButton, ResultNote, Row, SectionTitle } from "./ui";
import { routeTitle } from "./RoutesPanel";

const STEPS = ["Plan", "Conditions", "Weather data", "Calculate", "Review", "Save"] as const;

interface Place {
  key: string;
  label: string;
  lat: number;
  lon: number;
  source: string;
}

function localInput(t: number) {
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/**
 * Weather routing wizard. James prepares and checks the passage from the
 * plugins' own files, the Weather Routing plugin computes it in OpenCPN, and
 * James reviews the exported result and saves it to OpenCPN's routes.
 */
export function WeatherPanel({ state }: { state: NavigationState }) {
  const [step, setStep] = useState(0);
  const [overview, setOverview] = useState<WeatherOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [fromKey, setFromKey] = useState<string>("");
  const [toKey, setToKey] = useState<string>("");
  const [manualTo, setManualTo] = useState({ lat: "", lon: "" });
  const [departure, setDeparture] = useState(() => localInput(Math.ceil(Date.now() / 3600_000) * 3600_000));
  const [speed, setSpeed] = useState("5");
  const [preset, setPreset] = useState<WeatherPresetId>("balanced");
  const [checks, setChecks] = useState<WeatherCheck[] | null>(null);
  const [result, setResult] = useState<NavCommandResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await navApi.weather());
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const places = useMemo<Place[]>(() => {
    const out: Place[] = [];
    if (state.fix) out.push({ key: "fix", label: "Current vessel position", lat: state.fix.lat, lon: state.fix.lon, source: "OpenCPN position" });
    for (const p of overview?.positions ?? []) out.push({ key: `wr:${p.name}`, label: p.name, lat: p.lat, lon: p.lon, source: "Weather Routing position" });
    for (const r of state.routes ?? []) {
      const a = r.points[0];
      const b = r.points.at(-1);
      if (a) out.push({ key: `rs:${r.guid}`, label: `Start of ${routeTitle(r)}`, lat: a.lat, lon: a.lon, source: "OpenCPN route" });
      if (b && r.points.length > 1) out.push({ key: `re:${r.guid}`, label: `End of ${routeTitle(r)}`, lat: b.lat, lon: b.lon, source: "OpenCPN route" });
    }
    return out;
  }, [state.fix, state.routes, overview?.positions]);

  const from = places.find((p) => p.key === fromKey) ?? null;
  const manual = { lat: Number(manualTo.lat), lon: Number(manualTo.lon) };
  const manualOk = manualTo.lat !== "" && manualTo.lon !== "" && Math.abs(manual.lat) <= 85 && Math.abs(manual.lon) <= 180;
  const to: Place | null = toKey === "manual" ? (manualOk ? { key: "manual", label: "Entered position", lat: manual.lat, lon: manual.lon, source: "Entered" } : null) : (places.find((p) => p.key === toKey) ?? null);
  const depMs = new Date(departure).getTime();
  const speedKn = Number(speed);
  const planOk = Boolean(from && to && Number.isFinite(depMs) && speedKn > 0 && speedKn < 40);
  const presetDef = WEATHER_PRESETS.find((p) => p.id === preset)!;

  useEffect(() => {
    if (!fromKey && places[0]) setFromKey(places[0].key);
  }, [places, fromKey]);

  const runCheck = async () => {
    if (!from || !to) return;
    setChecks(null);
    try {
      const r = await navApi.check({ from: { lat: from.lat, lon: from.lon, label: from.label }, to: { lat: to.lat, lon: to.lon, label: to.label }, departure: depMs, expectedSpeedKn: speedKn, preset });
      setChecks(r.checks);
      setOverview(r.overview);
    } catch (e) {
      setChecks([{ id: "error", label: "Check failed", state: "unknown", detail: (e as Error).message }]);
    }
  };
  useEffect(() => {
    if (step === 2 && planOk) void runCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const wrWindow = state.opencpn.windows.weather_routing;
  const blocking = checks?.some((c) => c.state === "fail") ?? false;

  return (
    <div>
      <ol className="mb-3 flex gap-1 overflow-x-auto pb-1" aria-label="Weather routing steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button
              type="button"
              onClick={() => (i <= 1 || planOk) && setStep(i)}
              aria-current={i === step ? "step" : undefined}
              className={cx(
                "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-semibold",
                i === step ? "border-primary bg-primary/15 text-primary" : "border-border text-muted-foreground",
                i > 1 && !planOk && "opacity-50",
              )}
            >
              <span className="tnum">{i + 1}</span> {s}
            </button>
          </li>
        ))}
      </ol>
      {loadError && <ResultNote result={{ outcome: "failed", message: `Cannot read the plugins' files: ${loadError}` }} />}

      {step === 0 && (
        <div className="space-y-3">
          <PlaceSelect label="Start" value={fromKey} onChange={setFromKey} places={places} />
          <PlaceSelect label="Destination" value={toKey} onChange={setToKey} places={places} allowManual />
          {toKey === "manual" && (
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs text-muted-foreground">
                Latitude (decimal, N +)
                <Input inputMode="decimal" value={manualTo.lat} onChange={(e) => setManualTo({ ...manualTo, lat: e.target.value })} className="mt-1 h-11 text-base" />
              </label>
              <label className="text-xs text-muted-foreground">
                Longitude (decimal, E +)
                <Input inputMode="decimal" value={manualTo.lon} onChange={(e) => setManualTo({ ...manualTo, lon: e.target.value })} className="mt-1 h-11 text-base" />
              </label>
            </div>
          )}
          <label className="block text-xs text-muted-foreground">
            Departure (this device's time zone)
            <Input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} className="mt-1 h-11 text-base" />
          </label>
          <label className="block text-xs text-muted-foreground">
            Your estimate of average speed (kn) — only used to check that the forecast is long enough
            <Input inputMode="decimal" value={speed} onChange={(e) => setSpeed(e.target.value)} className="mt-1 h-11 text-base" />
          </label>
          {!places.length && <p className="text-xs text-muted-foreground">No positions yet: OpenCPN has no fix, no routes and the Weather Routing plugin has no saved positions.</p>}
          <Button variant="primary" className="min-h-12 w-full" disabled={!planOk} onClick={() => setStep(1)}>
            Next: conditions
          </Button>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-3">
          <Segmented label="Preset" value={preset} onChange={setPreset} options={WEATHER_PRESETS.map((p) => ({ value: p.id, label: p.label }))} className="w-full" />
          <p className="text-sm text-muted-foreground">{presetDef.description}</p>
          <dl>
            {WEATHER_PRESET_FIELDS.map((f) => (
              <Row key={f.key} label={f.label}>
                {typeof presetDef.values[f.key] === "boolean" ? (presetDef.values[f.key] ? "On" : "Off") : `${presetDef.values[f.key]} ${f.unit}`}
              </Row>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            These are starting values for the plugin's Configuration dialog (same field names). They are planning limits applied to a forecast, not safety limits. The plugin has no setting for minimum wind angle or motoring; it uses the boat's polar.
          </p>
          <Button variant="primary" className="min-h-12 w-full" onClick={() => setStep(2)}>
            Next: check weather data
          </Button>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <SectionTitle>Pre-flight check</SectionTitle>
            <ActionButton size="sm" variant="ghost" onRun={runCheck}>
              <RefreshCw size={15} /> Recheck
            </ActionButton>
          </div>
          {checks === null ? <p className="text-sm text-muted-foreground">Checking…</p> : <CheckList checks={checks} />}
          <SectionTitle>GRIB files in OpenCPN</SectionTitle>
          <GribList overview={overview} />
          <div className="grid grid-cols-2 gap-2">
            <ActionButton onRun={async () => setResult(await navCommand("window.show", { name: "grib" }))}>Open GRIB plugin</ActionButton>
            <ActionButton onRun={load}>
              <RefreshCw size={15} /> Reload files
            </ActionButton>
          </div>
          {result && <ResultNote result={result} onDismiss={() => setResult(null)} />}
          <Button variant={blocking ? "outline" : "primary"} className="min-h-12 w-full" onClick={() => setStep(3)}>
            {blocking ? "Continue anyway" : "Next: calculate"}
          </Button>
        </div>
      )}

      {step === 3 && from && to && (
        <div className="space-y-3">
          <p className="text-sm">
            The Weather Routing plugin calculates in OpenCPN. It has no remote interface, so enter these values in its window and press <b>Compute</b>. James cannot see its progress.
          </p>
          <SectionTitle>Positions (Weather Routing → Position → New)</SectionTitle>
          <dl>
            <Row label={`Start: ${from.label}`}>{fmtLatLon(from.lat, from.lon)}</Row>
            <Row label={`Destination: ${to.label}`}>{fmtLatLon(to.lat, to.lon)}</Row>
          </dl>
          <SectionTitle>Configuration (Weather Routing → Configuration)</SectionTitle>
          <dl>
            <Row label="Start time (UTC)">{new Date(depMs).toISOString().replace("T", " ").slice(0, 16)}</Row>
            <Row label="Boat">{overview?.boats.find((b) => b.valid)?.name ?? "—"}</Row>
            {WEATHER_PRESET_FIELDS.map((f) => (
              <Row key={f.key} label={f.label}>
                {typeof presetDef.values[f.key] === "boolean" ? (presetDef.values[f.key] ? "On" : "Off") : `${presetDef.values[f.key]} ${f.unit}`}
              </Row>
            ))}
          </dl>
          {overview?.configurations.length ? (
            <p className="text-xs text-muted-foreground">
              The plugin last saved {overview.configurations.length} configuration{overview.configurations.length > 1 ? "s" : ""} ({overview.configurations.map((c) => `${c.start} → ${c.end}`).join(", ")}).
            </p>
          ) : null}
          <ActionButton variant="primary" className="w-full" onRun={async () => setResult(await navCommand("window.show", { name: "weather_routing" }))}>
            <ExternalLink size={16} /> Open Weather Routing in OpenCPN
          </ActionButton>
          <p className="text-xs text-muted-foreground">
            {wrWindow?.exists ? "The plugin window exists in this OpenCPN session." : "First time in this OpenCPN session: tap the Weather Routing toolbar button in OpenCPN once."} Use the Advanced Desktop or interactive chart to work in the plugin.
          </p>
          {result && <ResultNote result={result} onDismiss={() => setResult(null)} />}
          <p className="text-sm">
            When it has finished, choose <b>Export Route</b> in the plugin (right-click the configuration, or the Route menu). Then continue here.
          </p>
          <Button variant="primary" className="min-h-12 w-full" onClick={() => (setStep(4), void load())}>
            Next: review results
          </Button>
        </div>
      )}

      {(step === 4 || step === 5) && (
        <PlannedList overview={overview} loading={loading} reload={load} saveMode={step === 5} from={from} to={to} onSaveStep={() => setStep(5)} />
      )}
    </div>
  );
}

function PlaceSelect({ label, value, onChange, places, allowManual }: { label: string; value: string; onChange: (v: string) => void; places: Place[]; allowManual?: boolean }) {
  const id = useId();
  return (
    <div className="text-xs text-muted-foreground">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="mt-1 h-11 w-full rounded-md border border-input bg-background px-2 text-base text-foreground">
        <option value="">Choose…</option>
        {places.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label} ({p.source})
          </option>
        ))}
        {allowManual && <option value="manual">Enter coordinates…</option>}
      </select>
    </div>
  );
}

const CHECK_ICON = { ok: CheckCircle2, warn: TriangleAlert, fail: XCircle, unknown: CircleHelp } as const;
const CHECK_TONE = { ok: "text-ok", warn: "text-warn", fail: "text-destructive", unknown: "text-muted-foreground" } as const;

function CheckList({ checks }: { checks: WeatherCheck[] }) {
  return (
    <ul className="space-y-2">
      {checks.map((c) => {
        const Icon = CHECK_ICON[c.state];
        return (
          <li key={c.id} className="flex gap-2">
            <Icon size={18} className={cx("mt-0.5 shrink-0", CHECK_TONE[c.state])} />
            <div>
              <p className="text-sm font-medium">{c.label}</p>
              <p className="text-xs text-muted-foreground">{c.detail}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function GribList({ overview }: { overview: WeatherOverview | null }) {
  if (!overview) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!overview.grib.files.length) return <EmptyState icon={<CloudSun />} title="No GRIB files">Download a forecast with OpenCPN's GRIB plugin.</EmptyState>;
  return (
    <ul className="space-y-2">
      {overview.grib.files.map((f) => (
        <li key={f.name + f.mtime} className="rounded-lg border border-border p-2 text-xs">
          <p className="truncate text-sm font-medium">{f.name}</p>
          {f.status === "ok" ? (
            <p className="tnum text-muted-foreground">
              {f.centre ?? "Unknown centre"} · run {fmtTime(f.referenceTimes.at(-1) ?? null, true)} · {fmtTime(f.validFrom, true)} – {fmtTime(f.validTo, true)}
              {f.bbox && ` · ${f.bbox.latMin.toFixed(1)}…${f.bbox.latMax.toFixed(1)}°, ${f.bbox.lonMin.toFixed(1)}…${f.bbox.lonMax.toFixed(1)}°`}
              <br />
              {f.parameters.join(", ")}
            </p>
          ) : (
            <p className="text-muted-foreground">{f.detail}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

function PlannedList({
  overview,
  loading,
  reload,
  saveMode,
  onSaveStep,
}: {
  overview: WeatherOverview | null;
  loading: boolean;
  reload: () => Promise<void>;
  saveMode: boolean;
  from: Place | null;
  to: Place | null;
  onSaveStep: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [result, setResult] = useState<NavCommandResult | null>(null);
  const planned = overview?.planned ?? [];
  const p: PlannedWeatherRoute | undefined = planned.find((x) => x.file === picked) ?? planned[0];
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <SectionTitle>Exported weather routes</SectionTitle>
        <ActionButton size="sm" variant="ghost" onRun={reload}>
          <RefreshCw size={15} /> {loading ? "Loading…" : "Refresh"}
        </ActionButton>
      </div>
      {!planned.length ? (
        <EmptyState icon={<CloudSun />} title="No exported weather route yet">
          In the plugin, use Export Route after the calculation finished. James reads the plugin's PlannedRoutes folder.
        </EmptyState>
      ) : (
        <>
          <select value={p?.file ?? ""} onChange={(e) => setPicked(e.target.value)} className="h-11 w-full rounded-md border border-input bg-background px-2 text-base" aria-label="Exported route">
            {planned.map((x) => (
              <option key={x.file} value={x.file}>
                {x.name}
              </option>
            ))}
          </select>
          {p && (
            <>
              <dl>
                <Row label="From → To">
                  {p.start || "?"} → {p.end || "?"}
                </Row>
                <Row label="Distance (along the route)">{fmtNm(p.distanceNm)}</Row>
                <Row label="Planned departure">{fmtTime(p.departure, true)}</Row>
                <Row label="Arrival (last computed position)">{fmtTime(p.arrival, true)}</Row>
                <Row label="Duration">{fmtDuration(p.durationH)}</Row>
                <Row label="Average speed">{fmtKn(p.avgSpeedKn)}</Row>
                <Row label="Fastest leg">{fmtKn(p.maxLegSpeedKn)}</Row>
                <Row label="Points">{p.points.length}</Row>
              </dl>
              {p.warnings.map((w) => (
                <p key={w} className="text-xs text-muted-foreground">
                  {w}
                </p>
              ))}
              <p className="text-xs text-muted-foreground">Times and speeds are the plugin's results for the forecast; the forecast can be wrong. Check the route against the chart before using it.</p>
              {p.savedRouteGuid ? (
                <Pill tone="ok">Saved in OpenCPN</Pill>
              ) : saveMode ? (
                <ActionButton
                  variant="primary"
                  className="w-full"
                  onRun={async () => setResult(await navCommand("weather.saveRoute", { file: p.file }))}
                >
                  <Save size={16} /> Save to OpenCPN routes
                </ActionButton>
              ) : (
                <Button variant="primary" className="min-h-12 w-full" onClick={onSaveStep}>
                  Next: save
                </Button>
              )}
              {saveMode && <p className="text-xs text-muted-foreground">Saving adds the route to OpenCPN's route list. It does not start navigation.</p>}
              {result && <ResultNote result={result} onDismiss={() => setResult(null)} />}
            </>
          )}
        </>
      )}
    </div>
  );
}
