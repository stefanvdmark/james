import { useEffect } from "react";
import { ExternalLink, MapPinned } from "lucide-react";
import { resolveAppUrl, type ChartProviderId } from "@james/marine";
import { useBootstrap } from "../lib/bootstrap";
import { getPrefs } from "../lib/prefs";
import { VncView, type VncStatus } from "./VncView";
import { Button } from "./common";

export interface ChartProviderInfo {
  id: ChartProviderId;
  name: string;
  /** Short label for the source indicator. */
  sourceLabel: string;
  supportsInteraction: boolean;
}

export const CHART_PROVIDERS: Record<ChartProviderId, ChartProviderInfo> = {
  "opencpn-vnc": { id: "opencpn-vnc", name: "OpenCPN", sourceLabel: "OpenCPN · live boat desktop", supportsInteraction: true },
  "freeboard-sk": { id: "freeboard-sk", name: "Freeboard-SK", sourceLabel: "Freeboard-SK · Signal K", supportsInteraction: true },
};

export type ChartStatus = { state: "connected" | "connecting" | "disconnected" | "password" | "external" | "unavailable"; detail: string | null };

/**
 * Pluggable chartplotter. The Helm dashboard only knows this component; adding
 * a provider means adding a case here, nothing else changes.
 */
export function Chartplotter({
  provider,
  interactive,
  keypad,
  dim,
  onStatus,
}: {
  provider: ChartProviderId;
  interactive: boolean;
  keypad: boolean;
  dim: boolean;
  onStatus?: (s: ChartStatus) => void;
}) {
  const boot = useBootstrap();
  if (provider === "opencpn-vnc") {
    if (!boot.capabilities.vnc) {
      return <Unavailable title="Remote desktop is disabled" body="Enable the vnc section in james.config.json to show OpenCPN here." />;
    }
    return (
      <VncView
        interactive={interactive}
        keypad={keypad}
        dim={dim}
        quality={getPrefs().vncQuality}
        onStatus={(s: VncStatus) =>
          onStatus?.({
            state: s.state === "connected" ? "connected" : s.state === "password" || s.state === "auth_failed" ? "password" : s.state === "connecting" ? "connecting" : "disconnected",
            detail: s.detail,
          })
        }
      />
    );
  }
  return <FreeboardFrame onStatus={onStatus} />;
}

function FreeboardFrame({ onStatus }: { onStatus?: (s: ChartStatus) => void }) {
  const boot = useBootstrap();
  const app = boot.apps.find((a) => a.id === "freeboard-sk");
  const url = app && app.launch.type === "url" ? resolveAppUrl(app.launch.url, location) : null;
  const mixed = location.protocol === "https:" && Boolean(url?.startsWith("http:"));
  const embeddable = app?.embed === "iframe" && !mixed;
  useEffect(() => {
    onStatus?.(url === null ? { state: "unavailable", detail: null } : { state: embeddable ? "connected" : "external", detail: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, embeddable]);
  if (url === null) {
    return <Unavailable title="Freeboard-SK is not configured" body="Add the freeboard-sk application to james.config.json." />;
  }
  if (!embeddable) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-6">
        <div className="max-w-md rounded-2xl border border-border bg-card p-6 text-center">
          <MapPinned className="mx-auto mb-3 text-muted-foreground" size={30} />
          <h3 className="mb-2 text-base font-semibold">Open Freeboard-SK</h3>
          <p className="mb-4 text-sm text-muted-foreground">
            {mixed
              ? "James is open over HTTPS but Freeboard-SK is served over plain HTTP by Signal K, so the browser will not show it inside this page. Open it in its own tab, or expose Signal K over HTTPS (see DEPLOYMENT.md)."
              : "Embedding is turned off for Freeboard-SK in the configuration."}
          </p>
          <Button variant="primary" onClick={() => window.open(url, "_blank", "noopener")}>
            <ExternalLink size={16} /> Open Freeboard-SK
          </Button>
        </div>
      </div>
    );
  }
  return (
    <iframe
      title="Freeboard-SK chartplotter"
      src={url}
      className="h-full w-full border-0 bg-background"
      // Freeboard runs in its own (Signal K) origin; it cannot reach James's cookies or DOM.
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
      referrerPolicy="no-referrer"
      allow="fullscreen; geolocation"
    />
  );
}

function Unavailable({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full items-center justify-center bg-background p-6 text-center">
      <div>
        <p className="font-medium">{title}</p>
        <p className="mt-1 text-sm text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}
