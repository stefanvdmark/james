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
import { BrandMark, Icon } from "./components/ui";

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
          <p className="j-hero-title">James is not available right now</p>
          <p className="j-muted">{error}</p>
          <button type="button" className="j-btn j-btn-primary" onClick={() => void start()}>
            Try again
          </button>
        </div>
      </Centered>
    );
  if (phase === "expired")
    return (
      <Centered>
        <div>
          <p className="j-hero-title">Your demo session has ended</p>
          <p className="j-muted">Demo sessions end after a period of inactivity. Your simulated boat has been cleared.</p>
          <button type="button" className="j-btn j-btn-primary" onClick={() => void start()}>
            Start a new demo session
          </button>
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
      <form className="j-card j-login" onSubmit={submit} aria-labelledby="j-login-title">
        <h1 id="j-login-title" style={{ fontSize: "1.2rem", marginTop: 0 }}>
          Sign in to James
        </h1>
        <p className="j-muted j-small">This boat's James is protected. Enter the onboard password set by the owner.</p>
        <div className="j-field">
          <label htmlFor="j-pw">Password</label>
          <input id="j-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        {error && (
          <p className="j-error" role="alert">
            {error}
          </p>
        )}
        <button className="j-btn j-btn-primary" type="submit" disabled={busy || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </Centered>
  );
}

function LinkPill({ status, lastMessageAt, now }: { status: LinkStatus; lastMessageAt: number | null; now: number }) {
  const ago = lastMessageAt ? Math.max(0, Math.round((now - lastMessageAt) / 1000)) : null;
  if (status === "live")
    return (
      <span className="j-pill j-pill-live" title="Live updates from James">
        <span className="j-dot" aria-hidden="true" /> Live
      </span>
    );
  if (status === "connecting") return <span className="j-pill j-pill-warn">Connecting…</span>;
  return (
    <span className="j-pill j-pill-off">
      <Icon name="wifi-off" size={12} /> Offline{ago !== null ? ` · ${ago}s` : ""}
    </span>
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
        {isDemo ? <span className="j-pill j-pill-sim">Simulated demo</span> : <span className="j-pill j-pill-ro">Read-only · v{config.version}</span>}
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
          <button type="button" className="j-btn j-btn-sm j-btn-secondary" onClick={() => void api.logout().then(onExpired)}>
            Sign out
          </button>
        )}
      </header>

      {live.status === "reconnecting" && (
        <div className="j-banner j-banner-warn" role="status">
          <Icon name="wifi-off" size={18} />
          <span>
            Connection to James lost — reconnecting. The values below were last received at{" "}
            {live.lastMessageAt ? new Date(live.lastMessageAt).toLocaleTimeString("en-GB") : "an unknown time"} and may be out of date.
          </span>
        </div>
      )}
      {alarms.length > 0 && (
        <div className="j-banner j-banner-alarm" role="alert">
          <Icon name="alarm" size={18} />
          <span>
            <strong>{alarms[0]!.title}.</strong> {alarms[0]!.explanation}
          </span>
        </div>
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
          <nav className="j-nav" aria-label="Dashboard sections">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={t.id === "assistant" ? "j-tab-assistant" : undefined}
                aria-current={tab === t.id ? "page" : undefined}
                onClick={() => go(t.id)}
              >
                {t.label}
                {t.id === "overview" && warnCount > 0 && (
                  <span className="j-nav-count" aria-label={`${warnCount} items need attention`}>
                    {warnCount}
                  </span>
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
