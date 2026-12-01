import type { Mode, ScenarioState, StateSnapshot } from "@james/shared";
import { computeDerived } from "./derived.js";
import type { VesselStateStore } from "./store.js";

export interface ConversationTurn {
  question: string;
  answer: string;
}

/**
 * One vessel context: a demo visitor's private simulated boat, or the real boat
 * in onboard mode. Everything request-scoped (REST, WebSocket, assistant) is
 * resolved to exactly one context.
 */
export interface VesselContext {
  key: string;
  mode: Mode;
  store: VesselStateStore;
  scenario: () => ScenarioState | null;
  conversation: ConversationTurn[];
}

export function buildSnapshot(ctx: VesselContext, eventLimit = 50): StateSnapshot {
  const store = ctx.store;
  return {
    mode: ctx.mode,
    simulated: store.simulated,
    generatedAt: new Date(store.clock()).toISOString(),
    profile: store.profile,
    measurements: store.allMeasurements(),
    derived: computeDerived(store),
    events: store.recentEvents(eventLimit),
    connections: store.getConnections(),
    scenario: ctx.scenario(),
  };
}
