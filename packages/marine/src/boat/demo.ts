/**
 * Example boat for the demo only: Lento y contento. It lives in its own data file
 * and is never copied into an owner's boat. Places and wiring nobody has checked
 * are left as suggestions.
 */
import { emptyInstallation, type Installation } from "./model.js";
import { applyOps, type Op, type OpContext } from "./ops.js";

export const DEMO_TEMPLATE = { id: "bavaria-39-cruiser-3c2h", version: 1 };

export function demoInstallation(ctx: OpContext): Installation {
  const base = emptyInstallation({ id: "demo-lento-y-contento", name: "Lento y contento", dataset: "demo", now: ctx.now });
  const ops: Op[] = [
    { op: "setVessel", modelText: "Bavaria 39 Cruiser", year: 2005 },
    { op: "chooseTemplate", template: DEMO_TEMPLATE, certainty: "confirmed" },
    { op: "addDevice", id: "demo-solar", kind: "solar_panels", quantity: 5, model: "100 W panel" },
    { op: "addDevice", id: "demo-mppt", kind: "solar_controller", model: "Victron SmartSolar 100/50" },
    { op: "addDevice", id: "demo-house", kind: "house_battery" },
    { op: "addDevice", id: "demo-inverter", kind: "inverter" },
    { op: "addDevice", id: "demo-starlink", kind: "starlink" },
    { op: "addDevice", id: "demo-cameras", kind: "cameras", quantity: 2 },
    { op: "addDevice", id: "demo-plotter", kind: "chartplotter", name: "Axiom plotter", model: "Raymarine Axiom" },
    { op: "connect", kind: "power", from: null, to: "demo-cameras", detail: "Their own power supply" },
    { op: "setWizard", step: "done", finished: true },
  ];
  return applyOps(base, ops, { ...ctx, source: "demo", note: "Part of the example boat." });
}
