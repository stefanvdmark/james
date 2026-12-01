import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerMessage, StateSnapshot } from "@james/shared";
import { api, ApiError } from "./api";

export type LinkStatus = "connecting" | "live" | "reconnecting" | "expired";

export interface Live {
  snapshot: StateSnapshot | null;
  status: LinkStatus;
  /** Client receipt time of the last message from James (ms). */
  lastMessageAt: number | null;
  setSnapshot: (s: StateSnapshot) => void;
}

const WATCHDOG_MS = 25_000;

/**
 * Live state over a WebSocket. The server pushes full snapshots (≤ 1/s) plus a
 * heartbeat every 10 s; a silent connection is treated as dead and reopened.
 */
export function useLive(enabled: boolean, onExpired?: () => void): Live {
  const [snapshot, setSnapshotState] = useState<StateSnapshot | null>(null);
  const [status, setStatus] = useState<LinkStatus>("connecting");
  const [lastMessageAt, setLastMessageAt] = useState<number | null>(null);
  const expiredRef = useRef(onExpired);
  expiredRef.current = onExpired;

  const setSnapshot = useCallback((s: StateSnapshot) => {
    setSnapshotState(s);
    setLastMessageAt(Date.now());
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let retryTimer: number | undefined;
    let watchdog: number | undefined;

    const arm = () => {
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(() => ws?.close(), WATCHDOG_MS);
    };

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/api/v1/ws`);
      ws.onopen = () => {
        attempt = 0;
        arm();
      };
      ws.onmessage = (ev) => {
        arm();
        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerMessage;
        } catch {
          return;
        }
        setLastMessageAt(Date.now());
        if (msg.type === "snapshot") {
          setSnapshotState(msg.data);
          setStatus("live");
        } else if (msg.type === "heartbeat") {
          setStatus("live");
        } else if (msg.type === "session_expired") {
          closed = true;
          setStatus("expired");
          expiredRef.current?.();
        }
      };
      ws.onclose = () => {
        window.clearTimeout(watchdog);
        if (closed) return;
        setStatus("reconnecting");
        const delay = [1000, 2000, 5000, 10_000][Math.min(attempt, 3)]!;
        attempt++;
        retryTimer = window.setTimeout(async () => {
          // Check whether the session is still valid before reopening the socket.
          try {
            const s = await api.state();
            setSnapshotState(s);
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              closed = true;
              setStatus("expired");
              expiredRef.current?.();
              return;
            }
          }
          if (!closed) connect();
        }, delay);
      };
    };

    api
      .state()
      .then((s) => {
        setSnapshotState(s);
        setLastMessageAt(Date.now());
      })
      .catch(() => {});
    connect();
    return () => {
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearTimeout(watchdog);
      ws?.close();
    };
  }, [enabled]);

  return { snapshot, status, lastMessageAt, setSnapshot };
}

/** Re-render periodically so relative times ("12 s ago") stay correct. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}
