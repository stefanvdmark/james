import { useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, Loader2, MonitorX, RefreshCw, ShieldAlert } from "lucide-react";
import type RFB from "@novnc/novnc";
import { KEYSYM, keysymFor, vncSecret, vncUrl } from "../lib/vnc";
import { Button, cx } from "./ui";

export type VncState = "connecting" | "password" | "connected" | "disconnected" | "auth_failed" | "paused";
export interface VncStatus {
  state: VncState;
  detail: string | null;
  desktopName: string | null;
}

const QUALITY = { auto: { q: 6, c: 2 }, low: { q: 3, c: 7 }, high: { q: 8, c: 1 } } as const;

/**
 * The boat's shared X11 desktop (OpenCPN) through noVNC's RFB API, without the
 * noVNC toolbar. Connects through James's same-origin proxy to the existing
 * websockify/TigerVNC. Important properties:
 *  - shared session (never kicks other viewers off)
 *  - resizeSession=false: the Pi desktop resolution never follows this browser
 *  - view-only unless the user explicitly enables interaction
 *  - the VNC password is asked interactively and kept in memory only
 */
export function VncView({
  interactive,
  quality = "auto",
  keypad = false,
  dim = false,
  onStatus,
  className,
}: {
  interactive: boolean;
  quality?: keyof typeof QUALITY;
  keypad?: boolean;
  dim?: boolean;
  onStatus?: (s: VncStatus) => void;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatusState] = useState<VncStatus>({ state: "connecting", detail: null, desktopName: null });
  const failures = useRef(0);
  const authFailed = useRef(false);
  const credentialsPending = useRef(false);
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const setStatus = (s: Partial<VncStatus>) =>
    setStatusState((prev) => {
      const next = { ...prev, ...s };
      onStatusRef.current?.(next);
      return next;
    });

  useEffect(() => {
    let cancelled = false;
    let retry: number | undefined;
    let rfb: RFB | null = null;
    let ended = false;
    let reachedAuth = false;
    authFailed.current = false;
    credentialsPending.current = false;
    setStatus({ state: "connecting", detail: null });
    (async () => {
      const { default: RFBClass } = await import("@novnc/novnc");
      if (cancelled || !host.current) return;
      const pw = vncSecret.get();
      rfb = new RFBClass(host.current, vncUrl(), { shared: true, wsProtocols: ["binary"], ...(pw ? { credentials: { password: pw } } : {}) });
      rfb.scaleViewport = true;
      rfb.resizeSession = false;
      rfb.clipViewport = false;
      rfb.viewOnly = !interactiveRef.current;
      rfb.focusOnClick = interactiveRef.current;
      rfb.showDotCursor = interactiveRef.current;
      rfb.background = "transparent";
      rfb.qualityLevel = QUALITY[quality].q;
      rfb.compressionLevel = QUALITY[quality].c;
      rfbRef.current = rfb;
      rfb.addEventListener("connect", () => {
        reachedAuth = true;
        failures.current = 0;
        credentialsPending.current = false;
        setStatus({ state: "connected", detail: null });
      });
      rfb.addEventListener("desktopname", (e) => setStatus({ desktopName: (e as CustomEvent<{ name: string }>).detail.name }));
      rfb.addEventListener("credentialsrequired", () => {
        reachedAuth = true;
        const p = vncSecret.get();
        if (p && !credentialsPending.current) {
          credentialsPending.current = true;
          rfb!.sendCredentials({ password: p });
        } else {
          credentialsPending.current = true;
          setStatus({ state: "password", detail: null });
        }
      });
      rfb.addEventListener("securityfailure", (e) => {
        vncSecret.clear();
        authFailed.current = true;
        const reason = (e as CustomEvent<{ reason?: string }>).detail?.reason;
        setStatus({ state: "auth_failed", detail: reason && reason.length < 120 ? reason : "The VNC password was not accepted." });
      });
      rfb.addEventListener("disconnect", () => {
        ended = true;
        rfbRef.current = null;
        if (cancelled || authFailed.current) return;
        failures.current++;
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures.current, 5));
        const retryIn = `Reconnecting in ${Math.round(delay / 1000)} s.`;
        setStatus({
          state: "disconnected",
          // Closed before the password stage: VNC down, or TigerVNC briefly blocking new
          // connections after failed password attempts (its blacklist).
          detail: reachedAuth ? retryIn : `The boat desktop closed the connection before sign-in. After a wrong password the VNC server can refuse connections for a short while. ${retryIn}`,
        });
        retry = window.setTimeout(() => setAttempt((a) => a + 1), delay);
      });
    })().catch(() => setStatus({ state: "disconnected", detail: "The remote desktop client could not be loaded." }));
    return () => {
      cancelled = true;
      clearTimeout(retry);
      try {
        if (!ended) rfb?.disconnect();
      } catch {
        /* already closed */
      }
      rfbRef.current = null;
    };
  }, [attempt, quality]);

  // Interaction mode changes apply to the live connection.
  useEffect(() => {
    const rfb = rfbRef.current;
    if (!rfb) return;
    rfb.viewOnly = !interactive;
    rfb.focusOnClick = interactive;
    rfb.showDotCursor = interactive;
    if (!interactive) rfb.blur();
  }, [interactive, status.state]);

  // Pause the stream when the tab has been hidden for a while (saves bandwidth on remote links).
  useEffect(() => {
    let t: number | undefined;
    const onVis = () => {
      clearTimeout(t);
      if (document.visibilityState === "hidden") {
        t = window.setTimeout(() => {
          rfbRef.current?.disconnect();
          authFailed.current = true; // suppress auto-reconnect while hidden
          setStatus({ state: "paused", detail: "Paused while the page is hidden." });
        }, 30_000);
      } else if (authFailed.current && status.state === "paused") {
        authFailed.current = false;
        setAttempt((a) => a + 1);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [status.state]);

  const submitPassword = (pw: string) => {
    vncSecret.set(pw);
    authFailed.current = false;
    const rfb = rfbRef.current;
    if (rfb && status.state === "password") {
      rfb.sendCredentials({ password: pw });
      setStatus({ state: "connecting", detail: null });
    } else {
      setAttempt((a) => a + 1);
    }
  };

  const sendKey = (keysym: number, code: string | null) => {
    if (!interactive) return;
    rfbRef.current?.sendKey(keysym, code);
  };

  return (
    <div className={cx("relative h-full w-full overflow-hidden bg-bg", className)} data-vnc-state={status.state}>
      <div ref={host} className={cx("h-full w-full chart-tint", dim && "chart-dim")} />
      {status.state !== "connected" && (
        <div className="absolute inset-0 flex items-center justify-center bg-bg/85 p-4">
          {status.state === "password" || status.state === "auth_failed" ? (
            <PasswordForm failed={status.state === "auth_failed"} detail={status.detail} onSubmit={submitPassword} />
          ) : (
            <div className="flex max-w-sm flex-col items-center gap-3 text-center">
              {status.state === "connecting" ? <Loader2 className="animate-spin text-muted" size={28} /> : <MonitorX className="text-muted" size={28} />}
              <p className="text-sm font-medium">
                {status.state === "connecting" ? "Connecting to the boat desktop…" : status.state === "paused" ? "Remote desktop paused" : "Chart display disconnected"}
              </p>
              {status.detail && <p className="text-xs text-muted">{status.detail}</p>}
              {status.state !== "connecting" && (
                <Button size="sm" onClick={() => ((authFailed.current = false), (failures.current = 0), setAttempt((a) => a + 1))}>
                  <RefreshCw size={14} /> Reconnect now
                </Button>
              )}
              <p className="text-[11px] text-faint">Instruments keep working independently of the chart connection.</p>
            </div>
          )}
        </div>
      )}
      {keypad && interactive && status.state === "connected" && <KeyPad onKey={sendKey} />}
    </div>
  );
}

function PasswordForm({ failed, detail, onSubmit }: { failed: boolean; detail: string | null; onSubmit: (pw: string) => void }) {
  const [pw, setPw] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pw) onSubmit(pw);
    setPw("");
  };
  return (
    <form onSubmit={submit} className="w-full max-w-xs rounded-2xl border border-line bg-surface p-5 shadow-2xl" autoComplete="off">
      <div className="mb-3 flex items-center gap-2">
        {failed ? <ShieldAlert size={18} className="text-warn" /> : <KeyRound size={18} className="text-muted" />}
        <h3 className="text-sm font-semibold">{failed ? "Password not accepted" : "Boat desktop password"}</h3>
      </div>
      <p className="mb-3 text-xs text-muted">
        {failed && detail ? `${detail} ` : ""}Enter the VNC password of the boat desktop. It is kept in this page's memory only and is never stored.
      </p>
      <input
        type="password"
        name="vnc-pass"
        autoComplete="off"
        data-lpignore="true"
        autoFocus
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        aria-label="VNC password"
        className="mb-3 h-12 w-full rounded-xl border border-line-strong bg-surface-2 px-3 text-base outline-none focus:border-accent"
      />
      <Button type="submit" variant="primary" className="w-full" disabled={!pw}>
        Connect
      </Button>
    </form>
  );
}

function KeyPad({ onKey }: { onKey: (keysym: number, code: string | null) => void }) {
  const [text, setText] = useState("");
  const keys: [string, number, string][] = [
    ["Esc", KEYSYM.Escape, "Escape"],
    ["Tab", KEYSYM.Tab, "Tab"],
    ["−", KEYSYM.minus, "Minus"],
    ["+", KEYSYM.plus, "Equal"],
    ["←", KEYSYM.Left, "ArrowLeft"],
    ["↑", KEYSYM.Up, "ArrowUp"],
    ["↓", KEYSYM.Down, "ArrowDown"],
    ["→", KEYSYM.Right, "ArrowRight"],
    ["PgUp", KEYSYM.PageUp, "PageUp"],
    ["PgDn", KEYSYM.PageDown, "PageDown"],
    ["F11", KEYSYM.F11, "F11"],
    ["⏎", KEYSYM.Return, "Enter"],
  ];
  return (
    <div className="absolute inset-x-2 bottom-2 rounded-2xl border border-line bg-surface/95 p-2 shadow-2xl backdrop-blur">
      <div className="flex flex-wrap gap-1.5">
        {keys.map(([label, sym, code]) => (
          <button key={label} type="button" onClick={() => onKey(sym, code)} className="h-11 min-w-12 rounded-lg border border-line bg-surface-2 px-2 text-sm font-semibold active:bg-raised">
            {label}
          </button>
        ))}
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          for (const ch of text) onKey(keysymFor(ch), null);
          onKey(KEYSYM.Return, "Enter");
          setText("");
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Type text to send…"
          autoComplete="off"
          autoCapitalize="off"
          className="h-11 flex-1 rounded-lg border border-line bg-surface-2 px-3 text-sm outline-none focus:border-accent"
        />
        <Button size="sm" type="submit" disabled={!text}>
          Send
        </Button>
      </form>
    </div>
  );
}
