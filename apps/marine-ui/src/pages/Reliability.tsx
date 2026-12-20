import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Activity,
  ArchiveRestore,
  Bell,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  History,
  Lock,
  Network,
  Radar,
  Server,
  ShieldCheck,
  Table2,
  Thermometer,
  Zap,
} from "lucide-react";
import { HEALTH_LABEL, MODE_POLICY_LABEL, type ConnectivityLink, type HealthLevel, type HistoryRange, type ReliabilityOverview, type ServiceStatus } from "@james/marine";
import { api } from "../lib/api";
import { usePoll, useTick } from "../lib/hooks";
import { navigate } from "../lib/router";
import { PageHeader } from "../components/Shell";
import { Button, Card, cx, EmptyState, KeyValue, LoadingRows, Meter, Pill, Segmented, StatusAlert } from "../components/common";
import { Ago, EventRow, fmtBytes, fmtDuration, HealthBadge, HealthIcon, HEALTH_TONE, SeverityIcon } from "../components/health";
import { HistoryChart, HistoryTable, latestValue, seriesMean } from "../components/HistoryChart";

const go = (link: string | null) => {
  if (!link) return;
  const [path, hash] = link.split("#");
  if (path && path !== location.pathname) navigate(path);
  if (hash) setTimeout(() => document.getElementById(hash)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
};

export function ReliabilityPage() {
  const { data: o, error } = usePoll(() => api.reliability(), 15_000);
  const now = Date.now();
  useTick();

  // Jump to a section linked from a notification (#service-signalk, #connectivity…).
  const [jumped, setJumped] = useState(false);
  useEffect(() => {
    if (!o || jumped || !location.hash) return;
    setJumped(true);
    setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "start" }), 50);
  }, [o, jumped]);

  return (
    <div className="mx-auto max-w-[1500px] p-3 sm:p-5">
      <PageHeader
        title="Boat server health"
        subtitle={
          <span className="inline-flex items-center gap-1.5">
            <Lock size={13} /> Read-only monitoring. James checks; it never restarts services or controls equipment.
          </span>
        }
        actions={
          <Button size="sm" onClick={() => navigate("/notifications")}>
            <Bell size={16} /> Notifications
          </Button>
        }
      />
      {error && (
        <StatusAlert tone="crit" title="Cannot reach the James server" className="mb-4">
          {o ? `Showing the last answer from ${new Date(o.generatedAt).toLocaleTimeString()}. It may be out of date.` : error}
        </StatusAlert>
      )}
      {!o ? (
        <Card>
          <LoadingRows rows={6} />
        </Card>
      ) : (
        <div className={cx("grid grid-cols-[minmax(0,1fr)] gap-4", error && "opacity-60")}>
          <Hero o={o} now={now} />
          <QuickStats o={o} now={now} />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
            <ServicesCard services={o.services} now={now} />
            <div className="grid content-start gap-4">
              <ConnectivityCard links={o.connectivity} now={now} />
              <BackupCard o={o} now={now} />
              <ExternalCard o={o} now={now} />
            </div>
          </div>
          <HistorySection />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
            <SystemCard o={o} now={now} />
            <Timeline now={now} />
          </div>
        </div>
      )}
    </div>
  );
}

function Hero({ o, now }: { o: ReliabilityOverview; now: number }) {
  const level = o.overall.level;
  const real = o.overall.attention.filter((a) => !a.simulated);
  const sims = o.overall.attention.length - real.length;
  return (
    <Card tone={level === "healthy" ? "ok" : level === "unhealthy" ? "crit" : level === "degraded" ? "warn" : undefined} contentClassName="space-y-4">
      <div className="flex flex-wrap items-center gap-4" data-testid="health-hero">
        <span className={cx("grid size-14 shrink-0 place-items-center rounded-2xl", { ok: "bg-ok/15", warn: "bg-warn/15", crit: "bg-destructive/15", neutral: "bg-muted" }[HEALTH_TONE[level]])}>
          <HealthIcon level={level} size={30} />
        </span>
        <div className="min-w-[11rem] flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">Boat server</p>
          <h2 className="text-2xl font-semibold tracking-tight" data-testid="health-level">
            {HEALTH_LABEL[level]}
          </h2>
          <p className="text-sm text-muted-foreground">{o.overall.headline}</p>
        </div>
        <dl className="grid w-full grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-xs sm:w-auto sm:text-sm">
          <dt className="text-muted-foreground">Last check</dt>
          <dd className="tnum font-medium">
            <Ago at={o.lastCheckAt} now={now} />
          </dd>
          <dt className="text-muted-foreground">Last healthy</dt>
          <dd className="tnum font-medium">
            <Ago at={o.lastHealthyAt} now={now} />
          </dd>
          <dt className="text-muted-foreground">Policy</dt>
          <dd className="font-medium">{MODE_POLICY_LABEL[o.mode] ?? o.mode}</dd>
          <dt className="text-muted-foreground">Version</dt>
          <dd className="tnum font-medium">{o.version}</dd>
        </dl>
      </div>
      {level === "stale" && <p className="text-sm text-warn">The checks have not run recently. What you see is old information, not a sign that everything is fine.</p>}
      {o.overall.attention.length === 0 ? (
        level === "healthy" && <p className="flex items-center gap-2 text-sm text-ok"><ShieldCheck size={16} /> Nothing needs your attention.</p>
      ) : (
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">
            Needs attention ({real.length}
            {sims ? ` + ${sims} simulated` : ""})
          </h3>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 md:grid-cols-2">
            {o.overall.attention.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => go(a.link ?? (a.eventId ? "/notifications" : null))}
                  className={cx("flex min-h-12 w-full items-start gap-3 rounded-xl border p-3 text-left hover:bg-muted/40", a.simulated ? "demo-stripes-soft border-demo/40" : "border-border")}
                >
                  <SeverityIcon severity={a.severity} size={18} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">
                      {a.simulated && <span className="mr-1.5 rounded bg-demo-bg px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-demo">Simulation</span>}
                      {a.title}
                    </span>
                    {a.detail && <span className="block truncate text-xs text-muted-foreground">{a.detail}</span>}
                  </span>
                  <ChevronRight size={16} className="mt-0.5 shrink-0 text-faint" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function Stat({ label, value, sub, level, icon }: { label: string; value: ReactNode; sub?: ReactNode; level?: HealthLevel; icon: ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5">
        {icon} {label}
      </p>
      <p className="mt-1 flex items-center gap-1.5 text-xl font-semibold tracking-tight">
        {level && level !== "healthy" && <HealthIcon level={level} size={16} />}
        {value}
      </p>
      {sub && <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function QuickStats({ o, now }: { o: ReliabilityOverview; now: number }) {
  const s = o.system;
  const disk = s?.storage.reduce<(typeof s.storage)[number] | null>((w, d) => (!w || d.usedPct > w.usedPct ? d : w), null);
  const internet = o.connectivity.find((l) => l.id === "internet");
  const power = s?.power;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
      <Stat icon={<Server />} label="Pi uptime" value={fmtDuration(s?.hostUptimeSec)} sub={s?.bootAt ? <>Booted <Ago at={s.bootAt} now={now} /></> : "Boot time unknown"} />
      <Stat icon={<Activity />} label="James uptime" value={fmtDuration(s?.jamesUptimeSec)} sub={s ? `${fmtBytes(s.james.rssBytes)} RAM` : undefined} />
      <Stat icon={<Thermometer />} label="CPU temperature" value={s?.cpu.temperatureC != null ? `${s.cpu.temperatureC.toFixed(0)} °C` : "—"} level={s?.cpu.tempLevel} sub={s?.cpu.temperatureC == null ? "No sensor" : undefined} />
      <Stat icon={<Cpu />} label="CPU use" value={s?.cpu.usagePct != null ? `${s.cpu.usagePct.toFixed(0)} %` : "—"} level={s?.cpu.level} sub={s?.cpu.load1 != null ? `load ${s.cpu.load1.toFixed(2)}` : undefined} />
      <Stat icon={<Server />} label="Memory" value={s?.memory.usedPct != null ? `${s.memory.usedPct.toFixed(0)} %` : "—"} level={s?.memory.level} sub={s?.swap.usedPct != null && s.swap.totalBytes ? `swap ${s.swap.usedPct.toFixed(0)} %` : "no swap"} />
      <Stat icon={<HardDrive />} label="Storage" value={disk ? `${disk.usedPct.toFixed(0)} %` : "—"} level={disk?.level} sub={disk ? `${disk.label}, ${fmtBytes(disk.freeBytes)} free` : undefined} />
      <Stat
        icon={<Zap />}
        label="Power supply"
        value={!power?.source ? "—" : power.underVoltageNow ? "Under-voltage" : power.underVoltageSinceBoot ? "Dipped" : "OK"}
        level={power?.level}
        sub={!power?.source ? "Not readable here" : power.throttledNow ? "CPU throttled now" : power.underVoltageSinceBoot ? "Under-voltage since boot" : "No under-voltage"}
      />
      <Stat icon={<Network />} label="Internet" value={internet ? (internet.state === "up" ? "Online" : internet.state === "down" ? "Offline" : internet.state === "disabled" ? "Not checked" : "Unknown") : "—"} level={internet?.state === "disabled" ? undefined : internet?.level} sub={internet?.latencyMs != null ? `${internet.latencyMs} ms` : internet?.detail ?? undefined} />
    </div>
  );
}

function ServicesCard({ services, now }: { services: ServiceStatus[]; now: number }) {
  return (
    <Card title="Services" icon={<Server />} action={<span className="text-xs text-muted-foreground">{services.filter((s) => s.level === "healthy").length}/{services.length} working</span>}>
      <div id="services" className="scroll-mt-4" />
      {services.length === 0 ? (
        <EmptyState title="No services configured">Add read-only checks under system.services in james.config.json (see RELIABILITY.md).</EmptyState>
      ) : (
        <ul className="divide-y divide-border/60">
          {services.map((s) => (
            <ServiceRow key={s.id} s={s} now={now} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function ServiceRow({ s, now }: { s: ServiceStatus; now: number }) {
  const [open, setOpen] = useState(location.hash === `#service-${s.id}`);
  return (
    <li id={`service-${s.id}`} className="scroll-mt-4">
      <button type="button" onClick={() => setOpen((x) => !x)} className="flex min-h-14 w-full items-center gap-3 py-2 text-left" aria-expanded={open}>
        <HealthIcon level={s.level} size={18} className="shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{s.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{s.summary}</span>
        </span>
        <span className="hidden text-right text-xs text-muted-foreground sm:block">
          {s.uptimeSec !== null ? `up ${fmtDuration(s.uptimeSec)}` : ""}
          {s.responseMs !== null && <span className="block tnum">{s.responseMs} ms</span>}
        </span>
        <HealthBadge level={s.level} className="shrink-0" />
        <ChevronDown size={16} className={cx("shrink-0 text-faint transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="mb-3 rounded-lg bg-muted/40 p-3">
          <ul className="mb-2 space-y-1.5">
            {s.checks.map((c, i) => (
              <li key={i} className="flex items-start gap-2 text-xs">
                <HealthIcon level={c.level} size={14} className="mt-px shrink-0" />
                <span className="font-medium">{c.label}</span>
                <span className="text-muted-foreground">{c.detail}</span>
                {c.latencyMs !== null && <span className="tnum ml-auto text-muted-foreground">{c.latencyMs} ms</span>}
              </li>
            ))}
          </ul>
          <dl className="grid grid-cols-2 gap-x-4 text-xs sm:grid-cols-3">
            <KV label="Running since" value={s.startedAt ? new Date(s.startedAt).toLocaleString() : "—"} />
            <KV label="Restarts (systemd)" value={s.restarts ?? "—"} />
            <KV label="Last restart" value={<Ago at={s.lastRestartAt} now={now} />} />
            <KV label="Last check" value={<Ago at={s.lastCheckAt} now={now} />} />
            <KV label="Failures (24 h)" value={s.failures24h} />
            <KV label="Last failure" value={<Ago at={s.lastFailureAt} now={now} />} />
          </dl>
          {s.link && (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => go(s.link)}>
              Open <ChevronRight size={14} />
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function KV({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tnum font-medium">{value}</dd>
    </div>
  );
}

const LINK_STATE: Record<ConnectivityLink["state"], string> = { up: "Up", down: "Down", unknown: "Unknown", disabled: "Not checked", not_configured: "Not installed" };

function ConnectivityCard({ links, now }: { links: ConnectivityLink[]; now: number }) {
  const [showPlanned, setShowPlanned] = useState(false);
  const real = links.filter((l) => !l.planned);
  const planned = links.filter((l) => l.planned);
  return (
    <Card title="Connectivity" icon={<Network />}>
      <div id="connectivity" className="scroll-mt-4" />
      <ul className="divide-y divide-border/60">
        {real.map((l) => (
          <li key={l.id} className="flex min-h-12 items-center gap-3 py-2">
            {l.state === "disabled" ? <span className="size-[18px] shrink-0" /> : <HealthIcon level={l.level} size={18} className="shrink-0" />}
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{l.label}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {l.detail ?? (l.since ? <>since <Ago at={l.since} now={now} /></> : "")}
              </span>
            </span>
            <span className="text-right text-xs text-muted-foreground">
              {l.latencyMs !== null && <span className="tnum block">{l.latencyMs} ms</span>}
              {l.losses24h > 0 && <span className="block">{l.losses24h}× lost (24 h)</span>}
            </span>
            <Pill tone={l.state === "up" ? "ok" : l.state === "down" ? "crit" : "neutral"}>{LINK_STATE[l.state]}</Pill>
          </li>
        ))}
      </ul>
      {planned.length > 0 && (
        <button type="button" className="mt-2 inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary" onClick={() => setShowPlanned((x) => !x)} aria-expanded={showPlanned}>
          <ChevronDown size={14} className={cx(showPlanned && "rotate-180")} /> Future uplinks ({planned.map((l) => l.label).join(", ")})
        </button>
      )}
      {showPlanned && (
        <p className="mt-1 text-xs text-muted-foreground">
          Prepared, not installed: list the interface under connectivity.uplinks once a cellular router or Starlink is fitted. James does not assume the hardware exists.
        </p>
      )}
    </Card>
  );
}

function BackupCard({ o, now }: { o: ReliabilityOverview; now: number }) {
  const b = o.backup;
  return (
    <Card title="Backup" icon={<ArchiveRestore />} action={b.configured ? <HealthBadge level={b.level} /> : undefined}>
      {!b.configured ? (
        <EmptyState title="Backup status not configured">James only reads a status file or backup folder; it never starts or changes backups. See backup in james.config.json.</EmptyState>
      ) : (
        <dl>
          <KeyValue label="Last successful backup">{b.lastSuccessAt ? <><Ago at={b.lastSuccessAt} now={now} /></> : "None found"}</KeyValue>
          <KeyValue label="Last result">{b.lastResult === "unknown" ? "Unknown" : b.lastResult}</KeyValue>
          <KeyValue label="Remote copy verified">{b.remoteVerifiedAt ? <Ago at={b.remoteVerifiedAt} now={now} /> : "Not reported"}</KeyValue>
          <KeyValue label="Expected every">{b.maxAgeHours} h</KeyValue>
          {b.overdue && <p className="mt-2 text-sm text-warn">Overdue: no successful backup within {b.maxAgeHours} hours.</p>}
          {b.detail && <p className="mt-2 text-xs text-muted-foreground">{b.detail}</p>}
        </dl>
      )}
    </Card>
  );
}

const HB_TEXT: Record<ReliabilityOverview["heartbeat"]["state"], { label: string; tone: "ok" | "warn" | "crit" | "neutral" }> = {
  not_configured: { label: "Not configured", tone: "neutral" },
  disabled: { label: "Disabled", tone: "neutral" },
  pending: { label: "Waiting for first beat", tone: "neutral" },
  sending: { label: "Sending (receiver not tested)", tone: "warn" },
  failing: { label: "Failing", tone: "crit" },
  operational: { label: "Operational", tone: "ok" },
};

function ExternalCard({ o, now }: { o: ReliabilityOverview; now: number }) {
  const h = o.heartbeat;
  const t = HB_TEXT[h.state];
  return (
    <Card title="External monitoring" icon={<Radar />} action={<Pill tone={t.tone}>{t.label}</Pill>}>
      {h.state === "not_configured" || h.state === "disabled" ? (
        <p className="text-sm text-muted-foreground">
          No external heartbeat. If James or the boat's internet goes down, nobody ashore is told automatically. An authorised receiver can be configured under heartbeat (see RELIABILITY.md); nothing is sent until then.
        </p>
      ) : (
        <dl>
          <KeyValue label="Receiver">{h.endpointHost}</KeyValue>
          <KeyValue label="Last accepted beat">{h.lastSuccessAt ? <Ago at={h.lastSuccessAt} now={now} /> : "None yet"}</KeyValue>
          <KeyValue label="Interval">{h.intervalSec ? fmtDuration(h.intervalSec) : "—"}</KeyValue>
          <KeyValue label="Data use">{h.bytesPerDayEstimate ? `≈ ${fmtBytes(h.bytesPerDayEstimate)}/day` : "—"}</KeyValue>
          {h.lastError && <p className="mt-2 text-xs text-destructive">{h.lastError}</p>}
          {!h.receiverTested && <p className="mt-2 text-xs text-warn">Not shown as operational until the receiver has been tested (heartbeat.receiverTested).</p>}
        </dl>
      )}
    </Card>
  );
}

const SERIES_ORDER = ["cpu.usage", "cpu.temp", "memory.used", "swap.used", "services.up", "internet.up"];

function HistorySection() {
  const [range, setRange] = useState<HistoryRange>("24h");
  const [table, setTable] = useState(false);
  const [more, setMore] = useState(false);
  const { data, error } = usePoll(() => api.history(range), 300_000, [range]);
  const sorted = useMemo(() => {
    if (!data) return [];
    const rank = (id: string) => {
      const i = SERIES_ORDER.indexOf(id);
      return i >= 0 ? i : id.startsWith("disk:") ? 3.5 : 100;
    };
    return [...data.series].sort((a, b) => rank(a.id) - rank(b.id));
  }, [data]);
  const main = sorted.filter((s) => !s.id.startsWith("service:"));
  const perService = sorted.filter((s) => s.id.startsWith("service:"));
  return (
    <section aria-labelledby="history-h" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="history-h" className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          <History size={16} /> History
        </h2>
        <Segmented size="sm" label="History range" value={range} onChange={setRange} options={[{ value: "24h", label: "24 h" }, { value: "7d", label: "7 days" }, { value: "30d", label: "30 days" }]} />
        <Button size="sm" variant={table ? "primary" : "outline"} onClick={() => setTable((x) => !x)} aria-pressed={table}>
          <Table2 size={14} /> Table
        </Button>
        {data && <span className="text-xs text-muted-foreground">{data.stepSec >= 3600 ? "hourly" : `${data.stepSec / 60}-minute`} averages; gaps mean no measurements</span>}
      </div>
      {error && !data && <p className="text-sm text-destructive">{error}</p>}
      {!data ? (
        <Card>
          <LoadingRows rows={3} />
        </Card>
      ) : (
        <div className={cx("grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-3", error && "opacity-60")}>
          {[...main, ...(more ? perService : [])].map((s) => {
            const mean = seriesMean(s);
            const last = latestValue(s);
            const head = s.unit === "ratio" ? (mean === null ? "—" : `${mean.toFixed(mean >= 99.95 ? 0 : 1)} % available`) : last === null ? "—" : `${last.toFixed(s.unit === "°C" ? 1 : 0)} ${s.unit === "°C" ? "°C" : "%"} now`;
            return (
              <Card key={s.id} title={s.label} action={<span className="tnum text-sm font-semibold text-foreground">{head}</span>} contentClassName="px-3">
                {table ? <HistoryTable series={s} range={range} /> : <HistoryChart series={s} range={range} stepSec={data.stepSec} />}
              </Card>
            );
          })}
        </div>
      )}
      {perService.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => setMore((x) => !x)} aria-expanded={more}>
          <ChevronDown size={14} className={cx(more && "rotate-180")} /> {more ? "Hide" : "Show"} availability per service ({perService.length})
        </Button>
      )}
    </section>
  );
}

function SystemCard({ o, now }: { o: ReliabilityOverview; now: number }) {
  const s = o.system;
  const [more, setMore] = useState(false);
  if (!s) return <Card title="Boat server" icon={<Cpu />}><LoadingRows /></Card>;
  const flag = (v: boolean | null, yes: string, no: string) => (v === null ? "Not readable" : v ? yes : no);
  return (
    <Card title="Boat server" icon={<Cpu />} action={<HealthBadge level={s.level} />}>
      <div id="system" className="scroll-mt-4" />
      <dl>
        <KeyValue label="Host">{s.hostname}{s.model ? ` · ${s.model}` : ""}</KeyValue>
        <KeyValue label="Last boot">{s.bootAt ? new Date(s.bootAt).toLocaleString() : "Unknown"}</KeyValue>
        <Meter label="Memory" value={s.memory.usedPct != null ? `${s.memory.usedPct.toFixed(0)} % of ${fmtBytes(s.memory.totalBytes)}` : "—"} pct={s.memory.usedPct} warnAbove={90} />
        {s.swap.totalBytes ? <Meter label="Swap" value={`${s.swap.usedPct?.toFixed(0) ?? "—"} % of ${fmtBytes(s.swap.totalBytes)}`} pct={s.swap.usedPct} warnAbove={80} /> : null}
        {s.storage.map((d) => (
          <Meter key={d.mount} label={`${d.label} (${d.mount})`} value={d.level === "unknown" ? "Not found" : `${d.usedPct.toFixed(0)} % · ${fmtBytes(d.freeBytes)} free`} pct={d.level === "unknown" ? null : d.usedPct} warnAbove={85} />
        ))}
        <KeyValue label="Under-voltage">{flag(s.power.underVoltageNow, "Now", s.power.underVoltageSinceBoot ? "Not now (occurred since boot)" : "No")}</KeyValue>
        <KeyValue label="Throttling">{flag(s.power.throttledNow, "Throttled now", s.power.throttledSinceBoot ? "Not now (occurred since boot)" : "No")}</KeyValue>
        <KeyValue label="NVMe">
          {!s.nvme.present ? "Not detected" : <span className="inline-flex items-center gap-2"><HealthIcon level={s.nvme.level} size={14} /> {s.nvme.state ?? "?"}{s.nvme.temperatureC !== null ? ` · ${s.nvme.temperatureC.toFixed(0)} °C` : ""}</span>}
        </KeyValue>
      </dl>
      <button type="button" className="mt-2 inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary" onClick={() => setMore((x) => !x)} aria-expanded={more}>
        <ChevronDown size={14} className={cx(more && "rotate-180")} /> More details
      </button>
      {more && (
        <dl className="mt-1">
          <KeyValue label="NVMe model">{s.nvme.model ?? "—"}{s.nvme.firmware ? ` (fw ${s.nvme.firmware})` : ""}</KeyValue>
          <KeyValue label="NVMe SMART / error log">{s.nvme.smart === "not_accessible" ? "Needs root; not read by James" : "—"}</KeyValue>
          <KeyValue label="Power flag source">{s.power.source ?? "None (not a Raspberry Pi, or not readable)"}</KeyValue>
          <KeyValue label="CPU cores / load">{s.cpu.cores} · {s.cpu.load1?.toFixed(2) ?? "—"}</KeyValue>
          <KeyValue label="James process">{fmtBytes(s.james.rssBytes)} RAM · {s.james.cpuPct != null ? `${s.james.cpuPct.toFixed(1)} % CPU` : "—"} · loop lag {s.james.eventLoopLagMs != null ? `${s.james.eventLoopLagMs.toFixed(0)} ms` : "—"}</KeyValue>
          <KeyValue label="James started">{new Date(s.jamesStartedAt).toLocaleString()} (<Ago at={s.jamesStartedAt} now={now} />)</KeyValue>
          <KeyValue label="Vessel id">{o.vesselId}</KeyValue>
        </dl>
      )}
    </Card>
  );
}

function Timeline({ now }: { now: number }) {
  const [limit, setLimit] = useState(25);
  const [hideSynthetic, setHideSynthetic] = useState(false);
  const { data } = usePoll(() => api.timeline({ limit, simulated: !hideSynthetic }), 30_000, [limit, hideSynthetic]);
  return (
    <Card
      title="Event timeline"
      icon={<History />}
      action={
        <Button size="sm" variant={hideSynthetic ? "primary" : "ghost"} onClick={() => setHideSynthetic((x) => !x)} aria-pressed={hideSynthetic}>
          Hide tests
        </Button>
      }
    >
      {!data ? (
        <LoadingRows />
      ) : data.events.length === 0 ? (
        <EmptyState title="No events yet">Boots, restarts, failures, recoveries and alarms appear here.</EmptyState>
      ) : (
        <>
          <ul className="scroll-thin max-h-[640px] space-y-2 overflow-y-auto pr-1">
            {data.events.map((e) => (
              <EventRow key={e.id} e={e} now={now} />
            ))}
          </ul>
          {data.events.length >= limit && (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => setLimit((l) => Math.min(500, l + 50))}>
              Show older events
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
