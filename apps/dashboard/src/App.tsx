import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { HistoryResponse, PublicConfig, ScenarioActionId, ScenarioId, StateSnapshot } from "@james/shared";
import { api, ApiError } from "./api";
import { useLive, useNow, type LinkStatus } from "./live";
import { Overview } from "./components/Overview";
import { Energy, Water } from "./components/Energy";
import { Events } from "./components/Events";
import { Health } from "./components/Health";
import { Assistant } from "./components/Assistant";
import { DemoControls } from "./components/DemoControls";
import { Alert, AlertDescription } from "@james/ui/alert";
import { Badge } from "@james/ui/badge";
import { Button } from "@james/ui/button";
import { Input } from "@james/ui/input";
import { Label } from "@james/ui/label";
import { cn } from "@james/ui/utils";
import { BrandMark, Icon, Panel } from "./components/ui";

type Tab = "overview" | "energy" | "water" | "events" | "health" | "assistant";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "energy", label: "Energy" },
  { id: "water", label: "Water" },
  { id: "events", label: "Events" },
  { id: "health", label: "System health" },
  { id: "assistant", label: "Ask James" },
];

function tabFromHash(): Tab {
  const h = location.hash.replace("#", "") as Tab;
  return TABS.some((t) => t.id === h) ? h : "overview";
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="j-app">
      <main className="j-center">{children}</main>
    </div>
  );
}

export function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [phase, setPhase] = useState<"loading" | "login" | "ready" | "error" | "expired">("loading");
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(async () => {
    setPhase("loading");
    setError(null);
    try {
      const cfg = await api.config();
      setConfig(cfg);
      if (cfg.mode === "demo") {
        await api.ensureDemoSession();
        setPhase("ready");
      } else {
        const s = await api.authStatus();
        setPhase(s.authenticated ? "ready" : "login");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "James could not be reached.");
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    void start();
  }, [start]);

  if (phase === "loading")
    return (
      <Centered>
        <div role="status">
          <div className="j-spinner" />
          Connecting to James…
        </div>
      </Centered>
    );
  if (phase === "error")
    return (
      <Centered>
        <div>
          <p className="m-0 text-xl font-bold">James is not available right now</p>
          <p className="text-muted-foreground">{error}</p>
          <Button onClick={() => void start()}>Try again</Button>
        </div>
      </Centered>
    );
  if (phase === "expired")
    return (
      <Centered>
        <div>
          <p className="m-0 text-xl font-bold">Your demo session has ended</p>
          <p className="text-muted-foreground">Demo sessions end after a period of inactivity. Your simulated boat has been cleared.</p>
          <Button onClick={() => void start()}>Start a new demo session</Button>
        </div>
      </Centered>
    );
  if (phase === "login" && config) return <Login onDone={() => setPhase("ready")} />;
  if (!config) return null;
  return <Dashboard config={config} onExpired={() => setPhase(config.mode === "demo" ? "expired" : "login")} />;
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(password);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Centered>
      <Panel className="w-full max-w-[380px] gap-3 p-6 text-left">
        <form className="grid gap-3" onSubmit={submit} aria-labelledby="j-login-title">
          <div>
            <h1 id="j-login-title" className="m-0 text-xl font-bold">
              Sign in to James
            </h1>
            <p className="m-0 mt-1 text-sm text-muted-foreground">This boat's James is protected. Enter the onboard password set by the owner.</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="j-pw">Password</Label>
            <Input
              id="j-pw"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={error ? true : undefined}
              className="h-10 bg-card"
              required
            />
          </div>
          {error && (
            <p className="m-0 text-sm font-medium text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy || !password}>
            {busy ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </Panel>
    </Centered>
  );
}

const headerPill = "gap-1.5 rounded-full border-0 px-2.5 py-0.5 text-[0.8rem] font-semibold";

function LinkPill({ status, lastMessageAt, now }: { status: LinkStatus; lastMessageAt: number | null; now: number }) {
  const ago = lastMessageAt ? Math.max(0, Math.round((now - lastMessageAt) / 1000)) : null;
  if (status === "live")
    return (
      <Badge className={cn(headerPill, "bg-teal-glow/15 text-[#bff2ec]")} title="Live updates from James">
        <span className="size-2 flex-none rounded-full bg-current" aria-hidden="true" /> Live
      </Badge>
    );
  if (status === "connecting") return <Badge className={cn(headerPill, "bg-[#fbe3b4] text-[#4a2e00]")}>Connecting…</Badge>;
  return (
    <Badge className={cn(headerPill, "bg-[#f8d4cf] text-[#5c120b]")}>
      <Icon name="wifi-off" size={12} /> Offline{ago !== null ? ` · ${ago}s` : ""}
    </Badge>
  );
}

function Dashboard({ config, onExpired }: { config: PublicConfig; onExpired: () => void }) {
  const live = useLive(true, onExpired);
  const now = useNow(1000);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [eventsSeenAt, setEventsSeenAt] = useState<string | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const snap = live.snapshot;
  const scenarioKey = snap?.scenario ? `${snap.scenario.id}:${snap.scenario.startedAt}` : "onboard";
  const skipped = snap?.scenario?.skippedSec ?? 0;

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = (t: Tab) => {
    if (tab === "events") setEventsSeenAt(new Date().toISOString());
    window.history.replaceState(null, "", `#${t}`);
    setTab(t);
    mainRef.current?.focus({ preventScroll: true });
  };

  // History for charts: refresh periodically and whenever the scenario or simulated time jumps.
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .history(60)
        .then((h) => !cancelled && setHistory(h))
        .catch(() => {});
    void load();
    const t = window.setInterval(load, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [scenarioKey, skipped]);

  const run = async (fn: () => Promise<StateSnapshot>) => {
    setBusy(true);
    setActionError(null);
    try {
      live.setSnapshot(await fn());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onExpired();
      else setActionError(err instanceof ApiError ? err.message : "That did not work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!snap) {
    return (
      <Centered>
        <div role="status">
          <div className="j-spinner" />
          Loading boat data…
        </div>
      </Centered>
    );
  }

  const alarms = snap.derived.attention.filter((a) => a.severity === "alarm");
  const warnCount = snap.derived.attention.filter((a) => a.severity !== "info").length;
  const isDemo = config.mode === "demo";

  return (
    <div className="j-app">
      <a href="#j-main" className="j-skip">
        Skip to content
      </a>
      <header className="j-header">
        <a className="j-brand" href={isDemo ? "/" : "#overview"}>
          <BrandMark />
          <span>
            <span className="j-brand-name">James</span>
            <span className="j-brand-by">by Rumbline</span>
          </span>
        </a>
        {isDemo ? (
          <Badge className={cn(headerPill, "bg-[#f4d58d] text-[#3d2a00]")}>Simulated demo</Badge>
        ) : (
          <Badge className={cn(headerPill, "bg-[#1d4266] text-[#e6eef5]")}>Read-only · v{config.version}</Badge>
        )}
        <LinkPill status={live.status} lastMessageAt={live.lastMessageAt} now={now} />
        <span className="j-header-meta">
          {snap.profile.name} · updated {new Date(snap.generatedAt).toLocaleTimeString("en-GB")}
        </span>
        {config.openCpnUrl && (
          <a className="j-header-link" href={config.openCpnUrl} target="_blank" rel="noopener noreferrer">
            Chart plotter (OpenCPN)
          </a>
        )}
        {!isDemo && (
          <Button
            size="sm"
            variant="outline"
            className="border-white/30 bg-transparent text-white hover:border-white/60 hover:bg-white/10 hover:text-white"
            onClick={() => void api.logout().then(onExpired)}
          >
            Sign out
          </Button>
        )}
      </header>

      {live.status === "reconnecting" && (
        <Alert variant="warn" role="status" className="rounded-none border-x-0 border-t-0 px-4 [&>svg]:size-[18px]">
          <Icon name="wifi-off" size={18} />
          <AlertDescription className="text-[0.92rem] text-[#4a2e00]">
            <span>
              Connection to James lost — reconnecting. The values below were last received at{" "}
              {live.lastMessageAt ? new Date(live.lastMessageAt).toLocaleTimeString("en-GB") : "an unknown time"} and may be out of date.
            </span>
          </AlertDescription>
        </Alert>
      )}
      {alarms.length > 0 && (
        <Alert variant="danger" className="rounded-none border-x-0 border-t-0 px-4 [&>svg]:size-[18px]">
          <Icon name="alarm" size={18} />
          <AlertDescription className="text-[0.92rem] text-[#5c120b]">
            <span>
              <strong>{alarms[0]!.title}.</strong> {alarms[0]!.explanation}
            </span>
          </AlertDescription>
        </Alert>
      )}

      {isDemo && (
        <DemoControls
          config={config}
          snapshot={snap}
          busy={busy}
          error={actionError}
          onScenario={(id: ScenarioId) => void run(() => api.scenario(id))}
          onAction={(id: ScenarioActionId) => void run(() => api.action(id))}
          onAdvance={(s) => void run(() => api.advance(s))}
          onReset={() => void run(() => api.reset())}
        />
      )}

      <div className="j-body">
        <div className="j-main-col" style={{ minWidth: 0 }}>
          <nav className="j-nav mt-3 mb-1 flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl bg-muted p-1 [scrollbar-width:thin]" aria-label="Dashboard sections">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={cn(
                  "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[0.92rem] font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-sm",
                  t.id === "assistant" && "j-tab-assistant",
                )}
                aria-current={tab === t.id ? "page" : undefined}
                onClick={() => go(t.id)}
              >
                {t.label}
                {t.id === "overview" && warnCount > 0 && (
                  <Badge variant="warn" className="min-w-5 px-1.5 py-0 text-xs font-bold" aria-label={`${warnCount} items need attention`}>
                    {warnCount}
                  </Badge>
                )}
              </button>
            ))}
          </nav>
          <main id="j-main" className="j-main" ref={mainRef} tabIndex={-1} style={{ opacity: live.status === "reconnecting" ? 0.75 : 1 }}>
            {tab === "overview" && <Overview snapshot={snap} onShowEvents={() => go("events")} />}
            {tab === "energy" && <Energy snapshot={snap} history={history} />}
            {tab === "water" && <Water snapshot={snap} history={history} />}
            {tab === "events" && <Events snapshot={snap} newestSeen={eventsSeenAt} />}
            {tab === "health" && <Health snapshot={snap} linkStatus={live.status} />}
            {tab === "assistant" && (
              <div className="j-assistant-tab">
                <Assistant config={config} snapshot={snap} resetKey={scenarioKey} />
              </div>
            )}
          </main>
        </div>
        <aside className="j-aside" aria-label="Assistant">
          <div className="j-aside-inner">{tab !== "assistant" && <AsideAssistant config={config} snapshot={snap} resetKey={scenarioKey} />}</div>
        </aside>
      </div>

      <footer className="j-footer">
        James v{config.version} · A Rumbline product ·{" "}
        {isDemo ? (
          <>
            All data on this page is simulated for a fictional boat. <a href="/">About James</a> · <a href="/privacy/">Privacy</a>
          </>
        ) : (
          "Read-only: James shows information but does not control anything on board."
        )}
      </footer>
    </div>
  );
}

/** On wide screens the assistant lives in a side column; on narrow screens it is the "Ask James" tab. */
function AsideAssistant(props: { config: PublicConfig; snapshot: StateSnapshot; resetKey: string }) {
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1100px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1100px)");
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide ? <Assistant {...props} /> : null;
}
