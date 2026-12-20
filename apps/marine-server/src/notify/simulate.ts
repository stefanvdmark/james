import type { JamesEvent, SimulationKind } from "@james/marine";
import type { NotificationEngine } from "./engine.js";

/**
 * Safe simulations for testing the notification pipeline. They only create
 * events, flagged `simulated: true` with their own dedup namespace (`sim:`):
 *  - no service is stopped, no network connection interrupted, nothing is sent
 *    to Signal K or Home Assistant except (optionally) the notification itself;
 *  - rules never see them, so they cannot change real alarms or the health verdict;
 *  - push channels are used only when `deliver` is true, with a [SIMULATION] prefix.
 * James has no equipment control at all; simulations cannot reach any.
 */
export function simulate(engine: NotificationEngine, kind: SimulationKind, opts: { deliver: boolean; serviceName?: string }): JamesEvent[] {
  const common = { source: "simulation", simulated: true, allowPush: opts.deliver, context: { simulated: true } };
  switch (kind) {
    case "service_failure": {
      const name = opts.serviceName ?? "Signal K";
      return [
        engine.raise({
          ...common,
          dedupKey: "sim:service.down",
          type: "service.down",
          category: "service",
          severity: "WARNING",
          title: `Simulated: ${name} is not working`,
          message: `SIMULATION — ${name}: process is running, but the API does not respond. No service was actually stopped.`,
          subject: { kind: "service", id: "simulated-service", label: name },
          link: "/reliability",
        }),
      ];
    }
    case "internet_interruption":
      return [
        engine.raise({
          ...common,
          dedupKey: "sim:connectivity.internet",
          type: "connectivity.internet_lost",
          category: "connectivity",
          severity: "WARNING",
          title: "Simulated: Internet connection lost",
          message: "SIMULATION — no internet target reachable. The real network connection was not touched.",
          subject: { kind: "link", id: "simulated-internet", label: "Internet" },
          link: "/reliability#connectivity",
        }),
      ];
    case "anchor_alarm":
      return [
        engine.raise({
          ...common,
          dedupKey: "sim:anchor.alarm",
          type: "anchor.alarm",
          category: "anchor",
          severity: "ALARM",
          title: "Simulated: Anchor alarm — boat outside the swing circle",
          message: "SIMULATION — this is not from the anchor alarm plugin. The real anchor watch in Signal K was not changed.",
          subject: { kind: "metric", id: "simulated-anchor", label: "Anchor alarm" },
          link: "/anchor",
        }),
      ];
    case "low_battery":
      return [
        engine.raise({
          ...common,
          dedupKey: "sim:battery.low",
          type: "battery.low",
          category: "battery",
          severity: "WARNING",
          title: "Simulated: Low battery voltage 11.8 V",
          message: "SIMULATION — simulated house battery voltage 11.8 V. No real battery reading was used and nothing was switched.",
          subject: { kind: "metric", id: "simulated-battery", label: "House battery" },
          link: "/systems",
          context: { ...common.context, voltage: 11.8 },
        }),
      ];
    case "system_recovery": {
      const out: JamesEvent[] = [];
      for (const e of engine.activeAlarms()) {
        if (!e.simulated) continue;
        const r = engine.resolve(e.dedupKey, { message: "Simulated recovery." });
        if (r) out.push(r);
      }
      return out;
    }
  }
}
