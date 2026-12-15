import { ArrowLeft, ExternalLink } from "lucide-react";
import { useBootstrap } from "../lib/bootstrap";
import { appUrl } from "../lib/apps";
import { navigate } from "../lib/router";
import { Button, IconButton } from "../components/common";

/** Shows an application inside James when configuration allows and the browser can (same scheme). */
export function AppViewPage({ id }: { id: string }) {
  const boot = useBootstrap();
  const app = boot.apps.find((a) => a.id === id);
  const url = app ? appUrl(app) : null;
  const mixed = Boolean(url && location.protocol === "https:" && url.startsWith("http:"));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-2">
        <IconButton label="Back to applications" onClick={() => navigate("/apps")} className="h-9 min-w-9">
          <ArrowLeft size={17} />
        </IconButton>
        <span className="text-sm font-semibold">{app?.name ?? "Unknown application"}</span>
        {url && (
          <Button size="sm" className="ml-auto" onClick={() => window.open(url, "_blank", "noopener")}>
            <ExternalLink size={14} /> Open in new tab
          </Button>
        )}
      </div>
      {!app || !url || app.embed !== "iframe" ? (
        <p className="p-6 text-sm text-muted-foreground">This application cannot be shown inside James.</p>
      ) : mixed ? (
        <p className="p-6 text-sm text-muted-foreground">James is open over HTTPS and {app.name} over plain HTTP, so the browser blocks showing it here. Use “Open in new tab”.</p>
      ) : (
        <iframe title={app.name} src={url} className="min-h-0 flex-1 border-0" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" referrerPolicy="no-referrer" />
      )}
    </div>
  );
}
