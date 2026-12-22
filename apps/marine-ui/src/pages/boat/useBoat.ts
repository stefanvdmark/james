import { useCallback, useEffect, useRef, useState } from "react";
import type { BoatTemplate, ImportDecision, Installation, Op } from "@james/marine/boat";
import { ApiError } from "../../lib/api";
import { boatApi, type BoatDataset, type BoatState, type HistoryItem } from "../../lib/boatApi";

export interface Notice {
  text: string;
  tone: "ok" | "warn";
  undo?: boolean;
  /** The change that lost to an edit on another device; the owner can apply it again. */
  retry?: () => void;
}
type OpsInput = Op[] | ((inst: Installation) => Op[]);

export interface Boat {
  dataset: BoatDataset;
  inst: Installation;
  template: BoatTemplate | null;
  history: HistoryItem[];
  tellLabel: string;
  wiring: boolean;
  notice: Notice | null;
  setNotice: (n: Notice | null) => void;
  /** Apply operations; resolves to true when saved. `say` shows a message with Undo. */
  send: (ops: OpsInput, o?: { say?: string; source?: "owner" | "text" }) => Promise<boolean>;
  undo: (changeId?: string) => Promise<void>;
  reset: () => Promise<void>;
  applyImport: (snapshot: string, decisions: Record<string, ImportDecision>) => Promise<boolean>;
}

export function useBoat(dataset: BoatDataset): { boat: Boat | null; error: string | null; reload: () => void } {
  const [state, setState] = useState<(BoatState & { tellLabel: string; wiring: boolean; ds: BoatDataset }) | null>(null);
  const [template, setTemplate] = useState<BoatTemplate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const latest = useRef<Installation | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const load = useCallback(async () => {
    try {
      const s = await boatApi.get(dataset);
      latest.current = s.installation;
      setState({ installation: s.installation, history: s.history, tellLabel: s.tell.label, wiring: s.wiring, ds: dataset });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [dataset]);
  useEffect(() => {
    latest.current = null;
    setNotice(null);
    void load();
  }, [load]);

  const put = useCallback((s: BoatState) => {
    latest.current = s.installation;
    setState((p) => (p ? { ...p, installation: s.installation, history: s.history } : p));
  }, []);

  // Pick up edits made on another device while this page is open.
  useEffect(() => {
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible" || !latest.current) return;
      boatApi.revision(dataset).then((r) => {
        if (latest.current && r.revision > latest.current.revision) void load();
      }, () => {});
    }, 10_000);
    return () => clearInterval(t);
  }, [dataset, load]);

  /** One request at a time, so quick taps never race each other. */
  const run = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const p = queue.current.then(job, job);
    queue.current = p.catch(() => {});
    return p;
  }, []);

  const guarded = useCallback(
    (job: (inst: Installation) => Promise<BoatState | null>, retry?: () => void): Promise<boolean> =>
      run(async () => {
        if (!latest.current) return false;
        try {
          const s = await job(latest.current);
          if (s) put(s);
          return true;
        } catch (e) {
          const body = e instanceof ApiError ? (e.body as { error?: string; installation?: Installation } | null) : null;
          if (body?.error === "conflict" && body.installation) {
            await load();
            setNotice({ tone: "warn", text: "Someone changed the map on another device. You now see their version; your last change was not saved.", retry });
          } else setNotice({ tone: "warn", text: e instanceof ApiError ? (e as Error).message : "Not saved: James cannot be reached. Check the connection and try again.", retry: e instanceof ApiError ? undefined : retry });
          return false;
        }
      }),
    [run, put, load],
  );

  const send = useCallback(
    async (input: OpsInput, o: { say?: string; source?: "owner" | "text" } = {}): Promise<boolean> => {
      const ok = await guarded(
        async (inst) => {
          const ops = typeof input === "function" ? input(inst) : input;
          return ops.length ? boatApi.ops(dataset, inst.revision, ops, o.source) : null;
        },
        () => void send(input, o),
      );
      if (ok) setNotice(o.say ? { tone: "ok", text: o.say, undo: true } : null);
      return ok;
    },
    [dataset, guarded],
  );
  const undo = useCallback(
    async (changeId?: string) => {
      let undid = "";
      const ok = await guarded(async (inst) => {
        const r = await boatApi.undo(dataset, inst.revision, changeId ?? null);
        undid = r.undid;
        return r;
      });
      if (ok) setNotice({ tone: "ok", text: `Undone: ${undid}` });
    },
    [dataset, guarded],
  );
  const reset = useCallback(async () => void (await guarded((inst) => boatApi.reset(dataset, inst.revision))), [dataset, guarded]);
  const applyImport = useCallback((snapshot: string, decisions: Record<string, ImportDecision>) => guarded((inst) => boatApi.importApply(inst.revision, snapshot, decisions)), [guarded]);

  const inst = state?.ds === dataset ? state.installation : null;
  const tid = inst?.template?.id;
  const tv = inst?.template?.version;
  useEffect(() => {
    let alive = true;
    if (!tid || !tv) setTemplate(null);
    else boatApi.template(tid, tv).then((t) => alive && setTemplate(t), () => alive && setTemplate(null));
    return () => void (alive = false);
  }, [tid, tv]);

  if (!inst || !state) return { boat: null, error, reload: () => void load() };
  return {
    error,
    reload: () => void load(),
    boat: { dataset, inst, template: template && template.id === tid && template.version === tv ? template : null, history: state.history, tellLabel: state.tellLabel, wiring: state.wiring, notice, setNotice, send, undo, reset, applyImport },
  };
}
