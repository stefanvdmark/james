/**
 * Debounce for rule conditions. A condition must hold for `raiseAfterMs`
 * before it is raised and be absent for `clearAfterMs` before it clears, so a
 * single bad sample or a short blip does not create (or clear) an alarm.
 * Hysteresis (different raise/clear thresholds) is the caller's job: it asks
 * `isRaised(key)` to pick the threshold.
 */
export type Transition = { kind: "raise"; since: number } | { kind: "hold"; since: number } | { kind: "clear" } | null;

interface CondState {
  since: number | null;
  raised: boolean;
  raisedSince: number | null;
  clearSince: number | null;
}

export class Conditions {
  private s = new Map<string, CondState>();

  isRaised(key: string): boolean {
    return this.s.get(key)?.raised ?? false;
  }

  /** Mark a condition as already raised (an alarm that survived a restart). */
  restore(key: string, since: number): void {
    this.s.set(key, { since, raised: true, raisedSince: since, clearSince: null });
  }

  keys(): string[] {
    return [...this.s.keys()];
  }

  /**
   * `value` true = condition present, false = absent, null = unknown (no data):
   * unknown changes nothing, so missing data neither raises nor clears.
   */
  update(key: string, value: boolean | null, now: number, raiseAfterMs: number, clearAfterMs = raiseAfterMs): Transition {
    let st = this.s.get(key);
    if (!st) this.s.set(key, (st = { since: null, raised: false, raisedSince: null, clearSince: null }));
    if (value === null) return st.raised ? { kind: "hold", since: st.raisedSince ?? now } : null;
    if (value) {
      st.clearSince = null;
      if (st.raised) return { kind: "hold", since: st.raisedSince ?? now };
      st.since ??= now;
      if (now - st.since >= raiseAfterMs) {
        st.raised = true;
        st.raisedSince = st.since;
        return { kind: "raise", since: st.since };
      }
      return null;
    }
    st.since = null;
    if (!st.raised) return null;
    st.clearSince ??= now;
    if (now - st.clearSince >= clearAfterMs) {
      st.raised = false;
      st.raisedSince = null;
      st.clearSince = null;
      return { kind: "clear" };
    }
    return { kind: "hold", since: st.raisedSince ?? now };
  }

  forget(key: string): void {
    this.s.delete(key);
  }
}
