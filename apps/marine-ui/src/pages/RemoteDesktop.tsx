import { useState } from "react";
import { ArrowLeft, ExternalLink, Hand, Keyboard, Maximize } from "lucide-react";
import { useBootstrap } from "../lib/bootstrap";
import { navigate } from "../lib/router";
import { usePrefs } from "../lib/prefs";
import { VncView, type VncStatus } from "../components/VncView";
import { Button, Dot, IconButton, Pill } from "../components/common";

/** Full shared desktop (OpenPlotter, OpenCPN, settings) — separate from the Helm chart pane. */
export function RemoteDesktopPage() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const [interactive, setInteractive] = useState(false);
  const [keypad, setKeypad] = useState(false);
  const [status, setStatus] = useState<VncStatus | null>(null);
  const alt = boot.apps.find((a) => a.id === "remote-desktop")?.alternateUrl;
  const fullscreen = () => document.getElementById("desktop-pane")?.requestFullscreen?.().catch(() => {});
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-2">
        <IconButton label="Back to applications" onClick={() => navigate("/apps")} className="h-9 min-w-9">
          <ArrowLeft size={17} />
        </IconButton>
        <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold">
          <Dot state={status?.state === "connected" ? "ok" : "warn"} />
          <span className="truncate">{status?.desktopName ?? boot.vnc.label}</span>
        </span>
        <Pill tone={interactive ? "warn" : "neutral"} className="hidden sm:inline-flex">
          {interactive ? "Interactive" : "View only"}
        </Pill>
        <div className="ml-auto flex items-center gap-1.5">
          <IconButton label={interactive ? "Switch to view only" : "Enable interaction"} active={interactive} onClick={() => setInteractive(!interactive)} className="h-9 min-w-9">
            <Hand size={17} />
          </IconButton>
          {interactive && (
            <IconButton label="On-screen keys" active={keypad} onClick={() => setKeypad(!keypad)} className="h-9 min-w-9">
              <Keyboard size={17} />
            </IconButton>
          )}
          <IconButton label="Full screen" onClick={fullscreen} className="h-9 min-w-9">
            <Maximize size={17} />
          </IconButton>
          {alt && (
            <Button size="sm" className="hidden md:inline-flex" onClick={() => window.open(alt, "_blank", "noopener")}>
              <ExternalLink size={14} /> Existing noVNC page
            </Button>
          )}
        </div>
      </div>
      <div id="desktop-pane" className="relative min-h-0 flex-1 bg-background">
        <VncView interactive={interactive} keypad={keypad} quality={prefs.vncQuality} onStatus={setStatus} />
      </div>
      <p className="shrink-0 border-t border-border bg-card px-3 py-1.5 text-[11px] text-faint">
        This is the boat's one shared desktop. Everyone connected sees the same screen, and in interactive mode input from all viewers goes to the same mouse and keyboard.
      </p>
    </div>
  );
}
