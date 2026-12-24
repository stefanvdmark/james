import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api, ApiError, type Bootstrap } from "./lib/api";
import { BootstrapProvider } from "./lib/bootstrap";
import { navigate, usePath, useQuery } from "./lib/router";
import { setPrefs, usePrefs } from "./lib/prefs";
import { store } from "./lib/store";
import { BottomNav, NavRail, StatusBar } from "./components/Shell";
import { Button } from "./components/common";
import { OverviewPage } from "./pages/Overview";
import { HelmPage } from "./pages/Helm";
import { AnchorPage } from "./pages/Anchor";
import { SystemsPage } from "./pages/Systems";
import { AppsPage } from "./pages/Apps";
import { RemoteDesktopPage } from "./pages/RemoteDesktop";
import { AppViewPage } from "./pages/AppView";
import { SettingsPage } from "./pages/Settings";
import { LoginPage } from "./pages/Login";
// Experimental: loaded only when someone opens the Navigation view.
const NavigationPage = lazy(() => import("./pages/Navigation").then((m) => ({ default: m.NavigationPage })));
// Experimental: My Boat (equipment map). The diagram and 3D libraries load later still, with their views.
const BoatPage = lazy(() => import("./pages/boat/BoatPage").then((m) => ({ default: m.BoatPage })));

type Phase = { kind: "loading" } | { kind: "login" } | { kind: "error"; message: string } | { kind: "ready"; boot: Bootstrap };

export function App() {
  const prefs = usePrefs();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });

  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", prefs.theme === "day" ? "#e9eef3" : prefs.theme === "red" ? "#000000" : "#050d17");
  }, [prefs.theme]);

  const load = useCallback(async () => {
    setPhase({ kind: "loading" });
    try {
      const s = await api.session();
      if (s.authRequired && !s.authenticated) return setPhase({ kind: "login" });
      setPhase({ kind: "ready", boot: await api.bootstrap() });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return setPhase({ kind: "login" });
      setPhase({ kind: "error", message: (e as Error).message });
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (phase.kind === "loading") {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <Loader2 className="animate-spin" />
      </div>
    );
  }
  if (phase.kind === "login") return <LoginPage onDone={() => void load()} />;
  if (phase.kind === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="font-semibold">Cannot reach the James server</p>
        <p className="text-sm text-muted-foreground">{phase.message}</p>
        <Button onClick={() => void load()}>
          <RefreshCw size={16} /> Try again
        </Button>
      </div>
    );
  }
  return (
    <BootstrapProvider initial={phase.boot}>
      <Shell demoAllowed={phase.boot.demo.enabled} />
    </BootstrapProvider>
  );
}

function Shell({ demoAllowed }: { demoAllowed: boolean }) {
  const prefs = usePrefs();
  const path = usePath();
  const query = useQuery();
  const kiosk = query.get("kiosk") === "1";
  const [immersive, setImmersiveState] = useState(kiosk);

  // One stream for the whole app; demo and live never share a dataset.
  useEffect(() => {
    store.connect(prefs.demo && demoAllowed ? "demo" : "live", prefs.scenario);
  }, [prefs.demo, prefs.scenario, demoAllowed]);

  useEffect(() => {
    if (kiosk && path !== "/helm") navigate("/helm?kiosk=1", true);
    const d = query.get("demo");
    if (d === "1" || d === "0") setPrefs({ demo: d === "1" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setImmersive = (v: boolean) => {
    setImmersiveState(v);
    if (v && document.fullscreenEnabled && !document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => {});
    if (!v && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
  const immersiveNow = immersive && path.startsWith("/helm");

  let page;
  let fill = false;
  if (path === "/" || path === "") page = <OverviewPage />;
  else if (path.startsWith("/helm")) {
    page = <HelmPage immersive={immersiveNow} setImmersive={setImmersive} />;
    fill = true;
  } else if (path.startsWith("/navigation")) {
    page = (
      <Suspense fallback={<div className="flex h-full items-center justify-center text-muted-foreground"><Loader2 className="animate-spin" /></div>}>
        <NavigationPage />
      </Suspense>
    );
    fill = true;
  } else if (path.startsWith("/anchor")) page = <AnchorPage />;
  else if (path === "/systems/boat") {
    page = (
      <Suspense fallback={<div className="flex h-full items-center justify-center text-muted-foreground"><Loader2 className="animate-spin" /></div>}>
        <BoatPage />
      </Suspense>
    );
  } else if (path.startsWith("/systems")) page = <SystemsPage />;
  else if (path === "/apps/desktop") {
    page = <RemoteDesktopPage />;
    fill = true;
  } else if (path.startsWith("/apps/view/")) {
    page = <AppViewPage id={decodeURIComponent(path.slice("/apps/view/".length))} />;
    fill = true;
  } else if (path.startsWith("/apps")) page = <AppsPage />;
  else if (path.startsWith("/settings")) page = <SettingsPage />;
  else page = <OverviewPage />;

  return (
    <div className="flex h-full flex-col overflow-hidden" data-feed={prefs.demo ? "demo" : "live"}>
      <StatusBar immersive={immersiveNow} onExitImmersive={() => setImmersive(false)} />
      <div className="flex min-h-0 flex-1">
        {!immersiveNow && <NavRail />}
        <main className={fill ? "min-h-0 min-w-0 flex-1 overflow-hidden" : "scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto"}>{page}</main>
      </div>
      {/* The Navigation view has its own bottom toolbar (with a way back under More). */}
      {!immersiveNow && !path.startsWith("/navigation") && <BottomNav />}
    </div>
  );
}
