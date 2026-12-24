import { describe, expect, it } from "vitest";
import { applyOps, demoInstallation, diffInstallation, draftCounts, nextQuestion, allQuestions, RULES, runRules, undoChange, UndoConflict, whatDependsOn, type ChangeEntry, type Op } from "../src/boat/index.js";
import { InstallationSchema } from "../src/boat/schema.js";
import { build, ctx, empty, find } from "./boat-helpers.js";

const add = (id: string, kind: string, extra: object = {}): Op => ({ op: "addDevice", id, kind, ...extra }) as Op;
const solar = [add("pv", "solar_panels", { quantity: 5 }), add("mppt", "solar_controller"), add("bank", "house_battery")];

describe("rule engine", () => {
  it("has stable, unique rule ids and explains every suggestion", () => {
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
    expect(RULES.map((r) => r.id)).toMatchInlineSnapshot(`
      [
        "solar.panels-to-controller",
        "solar.controller-to-battery",
        "shore.charger-to-battery",
        "inverter.from-battery",
        "panel.from-battery",
        "panel.to-loads",
        "network.backbone-members",
        "internet.router-uplink",
        "internet.camera-access",
        "water.tank-to-pump",
        "import.cable-path",
        "import.backbone-tap",
      ]
    `);
    for (const s of runRules(build(...solar))) expect(s.why.length).toBeGreaterThan(20);
  });

  it("suggests solar charging through the controller, never confirmed and never a cable", () => {
    const i = build(...solar);
    expect(find(i, "charge", "pv", "mppt")?.review).toBe("suggested");
    expect(find(i, "charge", "mppt", "bank")?.review).toBe("suggested");
    expect(find(i, "charge", "pv", "bank")).toBeUndefined();
    expect(i.cables).toEqual([]);
  });

  it("asks what manages charging when there is no controller", () => {
    const i = build(add("pv", "solar_panels"), add("bank", "house_battery"));
    expect(i.connections).toEqual([]);
    expect(i.devices.some((d) => d.kind === "solar_controller")).toBe(false);
    const q = nextQuestion(i).question!;
    expect(q.id).toBe("solar.manager");
    const after = applyOps(i, q.options[0]!.ops, ctx());
    expect(after.connections.map((c) => c.review)).toEqual(["suggested", "suggested"]);
  });

  it("asks how Starlink gets power instead of assuming the inverter", () => {
    const i = build(add("inv", "inverter"), add("bank", "house_battery"), add("sl", "starlink"), add("cam", "cameras", { quantity: 2 }));
    expect(i.connections.some((c) => c.kind === "power" && c.to === "sl")).toBe(false);
    const q = allQuestions(i).find((x) => x.id === "power:sl")!;
    expect(q.text).toBe("How does Starlink get power?");
    expect(q.options.map((o) => o.label)).toEqual(["Through the inverter", "Directly from DC", "Another way"]);
    // Internet for the cameras says nothing about their power.
    expect(find(i, "internet", "sl", "cam")?.review).toBe("suggested");
    expect(i.connections.some((c) => c.kind === "power" && c.to === "cam")).toBe(false);
    // It settles more than one thing, so it goes before the camera question.
    const ids = allQuestions(i).map((x) => x.id);
    expect(ids.indexOf("power:sl")).toBeLessThan(ids.indexOf("power:cam"));
  });

  it("keeps ambiguity with two house batteries", () => {
    const i = build(...solar, add("bank2", "house_battery"), add("chg", "shore_charger"));
    expect(i.connections.filter((c) => c.kind === "charge").map((c) => c.to)).toEqual(["mppt"]);
    const q = allQuestions(i).find((x) => x.id === "charges:mppt")!;
    expect(q.options.map((o) => o.label)).toEqual(["House battery", "House battery 2", "Both"]);
  });

  it("keeps water, power, network and internet apart", () => {
    const i = build(add("tank", "water_tank"), add("pump", "water_pump"), add("n2k", "nmea_backbone"), add("ais", "ais"));
    expect(find(i, "water", "tank", "pump")).toBeTruthy();
    expect(find(i, "network", "n2k", "ais")).toBeTruthy();
    expect(i.connections.some((c) => c.kind === "power")).toBe(false);
    expect(draftCounts(i).unknown).toBe(2);
  });

  it("preserves confirmed, rejected and hand-made facts when rules run again, and supersedes stale ones", () => {
    let i = build(...solar, add("panel", "distribution_panel"), add("fridge", "fridge"));
    const pf = find(i, "power", "panel", "fridge")!;
    const bp = find(i, "power", "bank", "panel")!;
    i = applyOps(i, [{ op: "review", id: pf.id, review: "rejected" }, { op: "review", id: bp.id, review: "confirmed" }, { op: "setDiagram", positions: { fridge: { x: 7, y: 9 } } }], ctx());
    i = applyOps(i, [add("bank2", "house_battery")], ctx());
    expect(find(i, "power", "panel", "fridge")!.review).toBe("rejected");
    expect(find(i, "power", "bank", "panel")!.review).toBe("confirmed");
    expect(find(i, "charge", "mppt", "bank")!.review).toBe("superseded");
    expect(i.devices.find((d) => d.id === "fridge")!.diagram).toEqual({ x: 7, y: 9 });
    // The reason returns, so does the suggestion; the rejected one does not.
    i = applyOps(i, [{ op: "removeDevice", id: "bank2" }], ctx());
    expect(find(i, "charge", "mppt", "bank")!.review).toBe("suggested");
    expect(find(i, "power", "panel", "fridge")!.review).toBe("rejected");
    expect(allQuestions(i).some((q) => q.id === "power:fridge")).toBe(true);
  });

  it("is stable: running again without changes changes nothing", () => {
    const i = build(...solar, add("cam", "cameras"), add("sl", "starlink"));
    expect(diffInstallation(i, applyOps(i, [{ op: "setWizard", step: "draft" }], ctx({ now: "2027-01-01T00:00:00.000Z" })))).toEqual([]);
  });

  it("defers a skipped question until its answers change", () => {
    let i = build(add("inv", "inverter"), add("bank", "house_battery"), add("sl", "starlink"));
    const q = allQuestions(i).find((x) => x.id === "power:sl")!;
    i = applyOps(i, [{ op: "deferQuestion", id: q.id, signature: q.signature }], ctx());
    const n = nextQuestion(i);
    expect(n.question?.id).not.toBe("power:sl");
    expect(n.skipped).toBe(1);
    i = applyOps(i, [add("inv2", "inverter")], ctx());
    expect(nextQuestion(i).skipped).toBe(0);
  });
});

describe("what depends on this?", () => {
  const base = () => {
    const i = build(add("bank", "house_battery"), add("inv", "inverter"), add("sl", "starlink"), add("cam", "cameras", { quantity: 2 }));
    return applyOps(i, [
      { op: "connect", kind: "power", from: "inv", to: "sl", replace: true },
      { op: "connect", kind: "internet", from: "sl", to: "cam", replace: true },
      { op: "connect", kind: "power", from: null, to: "cam", detail: "Their own power supply", replace: true },
    ], ctx());
  };
  it("explains lost remote viewing without claiming the cameras lost power", () => {
    const r = whatDependsOn(base(), "inv");
    expect(r.effects.map((e) => [e.deviceId, e.loses, e.certainty])).toEqual([["sl", "power", "confirmed"], ["cam", "internet", "confirmed"]]);
    expect(r.effects[1]!.text).toMatch(/may not be viewable remotely/);
    expect(r.keeps[0]!.text).toMatch(/Cameras have a separate power supply/);
    expect(r.effects.some((e) => e.deviceId === "cam" && e.loses === "power")).toBe(false);
  });
  it("marks unconfirmed paths and alternative supplies as possible", () => {
    let i = base();
    expect(whatDependsOn(i, "bank").effects[0]).toMatchObject({ deviceId: "inv", certainty: "possible" });
    i = applyOps(i, [add("panel", "distribution_panel"), { op: "connect", kind: "power", from: "panel", to: "sl" }], ctx());
    const e = whatDependsOn(i, "inv").effects.find((x) => x.deviceId === "sl")!;
    expect(e.certainty).toBe("possible");
    expect(e.text).toMatch(/another supply, so it may keep working/);
  });
  it("survives cycles and stops at a battery that only loses its charger", () => {
    const i = applyOps(build(...solar, add("inv", "inverter"), add("chg", "shore_charger")), [{ op: "connect", kind: "power", from: "inv", to: "chg" }], ctx());
    const r = whatDependsOn(i, "bank");
    expect(r.effects.map((e) => e.deviceId).sort()).toEqual(["chg", "inv"]);
    const s = whatDependsOn(i, "pv");
    expect(s.effects.map((e) => e.deviceId)).toEqual(["mppt"]);
    expect(whatDependsOn(i, "mppt").effects.map((e) => e.deviceId)).toEqual(["bank"]);
  });
  it("says where knowledge ends", () => {
    const i = build(add("bank", "house_battery"), add("inv", "inverter"), add("r", "router"));
    expect(whatDependsOn(i, "bank").unknown.map((u) => u.deviceId)).toEqual(["r"]);
  });
});

describe("undo", () => {
  const entry = (before: ReturnType<typeof empty>, after: ReturnType<typeof empty>): ChangeEntry => ({ id: "e", at: "", revision: 1, summary: "", client: null, undone: false, diffs: JSON.parse(JSON.stringify(diffInstallation(before, after))) });
  it("restores a removed device with its connections", () => {
    const a = applyOps(build(...solar), [{ op: "connect", kind: "charge", from: "mppt", to: "bank" }], ctx());
    const b = applyOps(a, [{ op: "removeDevice", id: "bank" }], ctx());
    expect(b.connections.some((c) => c.to === "bank")).toBe(false);
    const c = undoChange(b, entry(a, b), ctx());
    expect(find(c, "charge", "mppt", "bank")!.review).toBe("confirmed");
    expect(c.devices).toHaveLength(3);
  });
  it("refuses when the same record was changed again", () => {
    const a = build(...solar);
    const b = applyOps(a, [{ op: "updateDevice", id: "bank", name: "Service bank" }], ctx());
    const c = applyOps(b, [{ op: "updateDevice", id: "bank", name: "Lithium bank" }], ctx());
    expect(() => undoChange(c, entry(a, b), ctx())).toThrow(UndoConflict);
  });
});

describe("example boat", () => {
  it("is a valid demo dataset with tentative places and wiring", () => {
    const i = demoInstallation(ctx());
    expect(InstallationSchema.safeParse(i).success).toBe(true);
    expect(i.dataset).toBe("demo");
    expect(i.devices.find((d) => d.kind === "solar_panels")).toMatchObject({ quantity: 5 });
    expect(i.devices.every((d) => d.location?.review !== "confirmed" && !d.position)).toBe(true);
    expect(i.connections.filter((c) => c.review === "confirmed")).toHaveLength(1);
    expect(nextQuestion(i).question!.id).toBe("power:demo-starlink");
  });
});
