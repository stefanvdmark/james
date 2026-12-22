import { describe, expect, it } from "vitest";
import { applyOps, offlineTell, type Installation, type TellResult } from "../src/boat/index.js";
import { OpSchema } from "../src/boat/schema.js";
import { bavaria, build, ctx, find, useBavaria } from "./boat-helpers.js";

let n = 0;
const tell = (i: Installation, text: string, choices?: Record<string, string>) => offlineTell.propose({ text, choices }, { installation: i, template: bavaria, newId: () => `new-${++n}` }) as TellResult;
const accept = (i: Installation, r: TellResult) => {
  if (r.status !== "proposal") throw new Error(`expected a proposal, got ${JSON.stringify(r)}`);
  for (const o of r.ops) expect(OpSchema.safeParse(o).error).toBeUndefined();
  return applyOps(i, r.ops, ctx({ source: "text" }));
};
const boat = () =>
  build(useBavaria, { op: "addDevice", id: "bank", kind: "house_battery" }, { op: "addDevice", id: "inv", kind: "inverter" }, { op: "addDevice", id: "sl", kind: "starlink" }, { op: "addDevice", id: "cam", kind: "cameras", quantity: 2 }, { op: "addDevice", id: "fridge", kind: "fridge" });

describe("Tell James (offline patterns)", () => {
  it("places a device: The inverter is under the chart table", () => {
    const i = accept(boat(), tell(boat(), "The inverter is under the chart table"));
    const inv = i.devices.find((d) => d.kind === "inverter")!;
    expect(inv.location).toMatchObject({ zoneId: "nav-table", text: "under the chart table", review: "confirmed" });
    expect(inv.position).toBeNull();
  });
  it.each([
    ["Starlink uses the inverter", "power", "inv", "sl"],
    ["The cameras use Starlink", "internet", "sl", "cam"],
    ["The fridge is connected to the inverter", "power", "inv", "fridge"],
  ] as const)("works out what is meant from the supplier: %s", (text, kind, from, to) => {
    const b = boat();
    const r = tell(b, text);
    expect(r).toMatchObject({ status: "proposal", notUnderstood: [] });
    expect(find(accept(b, r), kind, from, to)!.review).toBe("confirmed");
  });
  it("separates internet and power: cameras", () => {
    const b = boat();
    const r = tell(b, "The cameras use Starlink for internet but have their own power supply");
    expect(r).toMatchObject({ status: "proposal", notUnderstood: [] });
    const i = accept(b, r);
    expect(find(i, "internet", "sl", "cam")!.review).toBe("confirmed");
    expect(find(i, "power", null, "cam")).toMatchObject({ review: "confirmed", detail: "Their own power supply" });
  });
  it("corrects a dependency and shows what it replaces", () => {
    const b = applyOps(boat(), [{ op: "connect", kind: "power", from: "inv", to: "sl" }], ctx());
    const r = tell(b, "Starlink runs on 12V");
    expect(r).toMatchObject({ replaces: ["Starlink gets power from Inverter"] });
    const i = accept(b, r);
    expect(find(i, "power", "inv", "sl")!.review).toBe("rejected");
    expect(find(i, "power", null, "sl")!.detail).toBe("A direct DC supply");
  });
  it.each([
    ["Starlink is powered by the inverter", "power", "inv", "sl"],
    ["The fridge gets its power from the house battery.", "power", "bank", "fridge"],
    ["the camera gets internet through starlink", "internet", "sl", "cam"],
  ])("%s", (text, kind, from, to) => {
    expect(find(accept(boat(), tell(boat(), text)), kind, from, to)!.review).toBe("confirmed");
  });
  it("adds equipment, with a quantity and a place", () => {
    const i = accept(boat(), tell(boat(), "We have five solar panels on the arch"));
    expect(i.devices.find((d) => d.kind === "solar_panels")).toMatchObject({ quantity: 5, location: { zoneId: "stern" } });
    const j = accept(boat(), tell(boat(), "Add a router"));
    expect(j.devices.some((d) => d.kind === "router")).toBe(true);
  });
  it("rejects a dependency on a plain no", () => {
    const b = applyOps(boat(), [{ op: "connect", kind: "power", from: "inv", to: "sl" }], ctx());
    expect(find(accept(b, tell(b, "Starlink is not powered by the inverter")), "power", "inv", "sl")!.review).toBe("rejected");
  });
  it("asks which one when it is ambiguous, then uses the answer", () => {
    const b = applyOps(boat(), [{ op: "addDevice", id: "inv2", kind: "inverter" }], ctx());
    const r = tell(b, "The inverter is in the engine room");
    expect(r).toMatchObject({ status: "clarify", phrase: "inverter", options: [{ choice: "inv" }, { choice: "inv2" }] });
    const i = accept(b, tell(b, "The inverter is in the engine room", { inverter: "inv2" }));
    expect(i.devices.find((d) => d.id === "inv2")!.location!.zoneId).toBe("engine");
    expect(i.devices.find((d) => d.id === "inv")!.location).toBeNull();
  });
  it.each(["The weather is nice in Croatia", "The fridge is broken", "Turn off the inverter", "blah", "The inverter is probably older than the boat", ""])("never makes up an edit: %s", (text) => {
    const r = tell(boat(), text);
    expect(r.status).toBe("note");
    expect((r as { ops: { op: string }[] }).ops.every((o) => o.op === "addNote")).toBe(true);
  });
  it("reports the part it did not understand", () => {
    const r = tell(boat(), "The inverter is in the galley. The gizmo hums at night.");
    expect(r).toMatchObject({ status: "proposal", notUnderstood: ["the gizmo hums at night"] });
    expect((r as { ops: unknown[] }).ops).toHaveLength(1);
  });
});
