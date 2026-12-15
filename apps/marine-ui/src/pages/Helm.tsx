import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Hand, Keyboard, Maximize, Minimize, RotateCcw, SlidersHorizontal } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  SPLIT_PRESETS,
  moveWidget,
  splitFractions,
  toggleWidget,
  type ChartProviderId,
  type Layout,
  type SplitPreset,
  type WidgetInstance,
} from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { useMediaQuery, useStream } from "../lib/hooks";
import { setPrefs, usePrefs } from "../lib/prefs";
import { CHART_PROVIDERS, Chartplotter, type ChartStatus } from "../components/Chartplotter";
import { NumericInstrument } from "../components/widgets/Numeric";
import { WindInstrument } from "../components/widgets/Wind";
import { Button, cx, DemoBadge, Dot, IconButton, Pill, Segmented, Sheet } from "../components/common";

const SPLIT_LABEL: Record<SplitPreset, string> = { "80/20": "80/20", "70/30": "70/30", "60/40": "60/40", chart: "Chart", instruments: "Instr." };

export function HelmPage({ immersive, setImmersive }: { immersive: boolean; setImmersive: (v: boolean) => void }) {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const stream = useStream();
  const layout = boot.layouts.helm;
  const split: SplitPreset = prefs.helmSplit ?? layout.helm?.split ?? "70/30";
  const provider: ChartProviderId = prefs.chartProvider ?? layout.helm?.chartProvider ?? "opencpn-vnc";
  const [interactive, setInteractive] = useState(false);
  const [keypad, setKeypad] = useState(false);
  const [chart, setChart] = useState<ChartStatus>({ state: "connecting", detail: null });
  const [configOpen, setConfigOpen] = useState(false);
  const portrait = useMediaQuery("(orientation: portrait)");
  const narrow = useMediaQuery("(max-width: 640px)");
  const fr = splitFractions(split);
  const info = CHART_PROVIDERS[provider];
  useEffect(() => {
    if (!interactive) setKeypad(false);
  }, [interactive]);

  const chartTone = chart.state === "connected" ? "ok" : chart.state === "external" ? "off" : chart.state === "password" || chart.state === "connecting" ? "warn" : "crit";
  const linkOk = stream.link === "open";
  const instrumentSource = stream.feed === "demo" ? null : stream.sources.find((s) => s.id === "signalk");

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="helm" data-split={split} data-orientation={portrait ? "portrait" : "landscape"}>
      {/* compact helm bar: sources + controls */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-card px-2 text-xs">
        {fr.chart > 0 && (
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-semibold" data-testid="chart-source">
            <Dot state={chartTone} />
            <span className="truncate">
              <span className="text-muted-foreground">Chart </span>
              {narrow ? info.name : info.sourceLabel}
            </span>
            {provider === "opencpn-vnc" && <span className={cx("ml-1 hidden sm:inline", interactive ? "text-warn" : "text-muted-foreground")}>{interactive ? "· Interactive" : "· View only"}</span>}
          </span>
        )}
        {fr.instruments > 0 && (
          <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="instrument-source">
            {stream.feed === "demo" ? (
              <DemoBadge className="demo-stripes" />
            ) : (
              <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-semibold">
                <Dot state={linkOk && instrumentSource?.state === "connected" ? "ok" : "warn"} />
                <span className="truncate">
                  <span className="hidden text-muted-foreground sm:inline">Instruments </span>
                  {instrumentSource?.state === "connected" ? "Signal K" : (instrumentSource?.state?.replace("_", " ") ?? "—")}
                </span>
              </span>
            )}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {!narrow ? (
            <Segmented size="sm" label="Chart / instrument split" value={split} options={SPLIT_PRESETS.map((s) => ({ value: s, label: SPLIT_LABEL[s] }))} onChange={(v) => setPrefs({ helmSplit: v })} />
          ) : (
            <Select value={split} onValueChange={(v) => setPrefs({ helmSplit: v as SplitPreset })}>
              <SelectTrigger size="sm" aria-label="Chart / instrument split" className="bg-muted/40 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {SPLIT_PRESETS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {SPLIT_LABEL[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {fr.chart > 0 && info.supportsInteraction && provider === "opencpn-vnc" && (
            <>
              <IconButton label={interactive ? "Switch to view only" : "Enable interaction with the chart"} active={interactive} onClick={() => setInteractive(!interactive)} className="h-9 min-w-9">
                <Hand size={17} />
              </IconButton>
              {interactive && (
                <IconButton label="On-screen keys" active={keypad} onClick={() => setKeypad(!keypad)} className="h-9 min-w-9">
                  <Keyboard size={17} />
                </IconButton>
              )}
            </>
          )}
          <IconButton label="Helm instruments and layout" onClick={() => setConfigOpen(true)} className="h-9 min-w-9">
            <SlidersHorizontal size={17} />
          </IconButton>
          <IconButton label={immersive ? "Leave immersive Helm Mode" : "Immersive Helm Mode"} active={immersive} onClick={() => setImmersive(!immersive)} className="h-9 min-w-9">
            {immersive ? <Minimize size={17} /> : <Maximize size={17} />}
          </IconButton>
        </div>
      </div>

      <div className={cx("flex min-h-0 flex-1", portrait ? "flex-col" : "flex-row")}>
        {fr.chart > 0 && (
          <div className="relative min-h-0 min-w-0" style={{ flex: `${fr.chart} 1 0` }} data-testid="chart-pane">
            <Chartplotter provider={provider} interactive={interactive} keypad={keypad} dim={prefs.dimChartAtNight && prefs.theme !== "day"} onStatus={setChart} />
            {interactive && (
              <div className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2">
                <Pill tone="warn">Interactive · input goes to the shared boat desktop</Pill>
              </div>
            )}
            {stream.feed === "demo" && fr.instruments > 0 && provider === "opencpn-vnc" && (
              <div className="pointer-events-none absolute bottom-2 left-2">
                <Pill tone="neutral" className="bg-card/90">
                  Chart: live boat desktop · Instruments: demo
                </Pill>
              </div>
            )}
          </div>
        )}
        {fr.instruments > 0 && (
          <aside
            className={cx("cqi scroll-thin min-h-0 min-w-0 overflow-y-auto bg-background p-2", fr.chart > 0 && (portrait ? "border-t border-border" : "border-l border-border"), stream.feed === "demo" && "ring-2 ring-inset ring-demo/40")}
            style={{ flex: `${fr.instruments} 1 0` }}
            data-testid="instrument-panel"
            aria-label="Sailing instruments"
          >
            <InstrumentGrid layout={layout} wide={portrait || fr.chart === 0} />
            <p className="px-1 pt-2 text-[10px] leading-snug text-faint">Supplementary display — not a certified primary navigation instrument.</p>
          </aside>
        )}
      </div>
      <HelmConfig open={configOpen} onClose={() => setConfigOpen(false)} />
    </div>
  );
}

function InstrumentGrid({ layout, wide }: { layout: Layout; wide: boolean }) {
  const enabled = layout.widgets.filter((w) => w.enabled);
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gridAutoRows: "minmax(104px, auto)" }}>
      {enabled.map((w) =>
        w.type === "wind" ? (
          <div key={w.id} className={cx(wide ? "col-span-2 row-span-3" : "col-span-full")} style={{ minHeight: wide ? undefined : 300 }}>
            <WindInstrument showTrue={w.options?.showTrue !== false} />
          </div>
        ) : w.type === "numeric" ? (
          <NumericInstrument key={w.id} widget={w} />
        ) : null,
      )}
      {enabled.length === 0 && <p className="col-span-full p-4 text-center text-sm text-muted-foreground">No instruments selected. Use the sliders button to add some.</p>}
    </div>
  );
}

function widgetLabel(w: WidgetInstance, labels: Map<string, string>): string {
  if (w.type === "wind") return "Wind instrument";
  return w.label ?? (w.metric ? (labels.get(w.metric) ?? w.metric) : w.type);
}

function HelmConfig({ open, onClose }: { open: boolean; onClose: () => void }) {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const [draft, setDraft] = useState<Layout>(boot.layouts.helm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) setDraft(boot.layouts.helm);
  }, [open, boot.layouts.helm]);
  const labels = new Map(boot.metrics.map((m) => [m.id, `${m.short} — ${m.label}`]));
  const save = async (l: Layout) => {
    setDraft(l);
    setSaving(true);
    setError(null);
    try {
      await boot.saveLayout(l);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const split = draft.helm?.split ?? "70/30";
  const provider = draft.helm?.chartProvider ?? "opencpn-vnc";
  return (
    <Sheet open={open} onClose={onClose} title="Helm layout">
      <section className="mb-6">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Default split (all displays)</h3>
        <Segmented label="Default split" value={split} options={SPLIT_PRESETS.map((s) => ({ value: s, label: SPLIT_LABEL[s] }))} onChange={(v) => void save({ ...draft, helm: { split: v, chartProvider: provider } })} />
        {prefs.helmSplit && (
          <p className="mt-2 text-xs text-muted-foreground">
            This display uses its own split ({SPLIT_LABEL[prefs.helmSplit]}).{" "}
            <button type="button" className="font-semibold text-primary underline" onClick={() => setPrefs({ helmSplit: null })}>
              Follow the default
            </button>
          </p>
        )}
      </section>
      <section className="mb-6">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Chartplotter</h3>
        <Segmented
          label="Chartplotter provider"
          value={provider}
          options={(Object.keys(CHART_PROVIDERS) as ChartProviderId[]).map((p) => ({ value: p, label: CHART_PROVIDERS[p].name }))}
          onChange={(v) => {
            setPrefs({ chartProvider: null });
            void save({ ...draft, helm: { split, chartProvider: v } });
          }}
        />
      </section>
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Instruments (all displays)</h3>
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-muted/20">
          {draft.widgets.map((w, i) => (
            <li key={w.id} className="flex items-center gap-2 px-3 py-2" data-testid={`helm-widget-${w.id}`}>
              <Label htmlFor={`helm-w-${w.id}`} className="flex min-h-11 flex-1 cursor-pointer items-center gap-3 font-normal">
                <Switch id={`helm-w-${w.id}`} checked={w.enabled} onCheckedChange={(v) => void save(toggleWidget(draft, w.id, v))} />
                <span className={cx("text-sm", !w.enabled && "text-muted-foreground")}>{widgetLabel(w, labels)}</span>
              </Label>
              <IconButton label="Move up" disabled={i === 0 || saving} onClick={() => void save(moveWidget(draft, w.id, -1))} className="h-10 min-w-10">
                <ArrowUp size={16} />
              </IconButton>
              <IconButton label="Move down" disabled={i === draft.widgets.length - 1 || saving} onClick={() => void save(moveWidget(draft, w.id, 1))} className="h-10 min-w-10">
                <ArrowDown size={16} />
              </IconButton>
            </li>
          ))}
        </ul>
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
        <p className="mt-2 text-xs text-muted-foreground">Saved on the boat server as versioned JSON and shared by every display.</p>
        <Button className="mt-4" size="sm" onClick={() => void boot.resetLayout("helm")}>
          <RotateCcw size={14} /> Reset to default layout
        </Button>
      </section>
    </Sheet>
  );
}
