/** Runtime validation for "My Boat" (server and maintainer tools only, so zod stays out of the browser). */
import { z } from "zod";
import { EQUIPMENT_KINDS } from "./equipment.js";
import { BOAT_SCHEMA, BOAT_SCHEMA_VERSION, CONNECTION_KINDS, WIZARD_STEPS, type ChangeEntry, type Installation } from "./model.js";
import type { Op } from "./ops.js";
import { SPECS_SCHEMA, type BoatSpecs } from "./specs.js";
import { FIXTURE_KINDS, TEMPLATE_SCHEMA, type BoatTemplate } from "./template.js";
import type { WiringBackbone, WiringDevice, WiringRun } from "./importer.js";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:.-]{0,199}$/);
const text = (max: number) => z.string().max(max);
const name = z.string().trim().min(1).max(80);
const metres = z.number().finite().min(-100).max(100);
const kind = z.enum(EQUIPMENT_KINDS);
const connectionKind = z.enum(CONNECTION_KINDS);
const xyzNullable = z.object({ x: metres.nullable(), y: metres.nullable(), z: metres.nullable() });

const Evidence = z.object({ source: z.enum(["owner", "rule", "import", "text", "demo"]), ref: text(300).nullable(), note: text(500).nullable(), at: text(40) });
const Fields = z.object({ name: text(200), model: text(200).nullable(), place: text(200).nullable() });
const RoutePoint = z.object({ x: metres, y: metres, z: metres.nullable() });

const DeviceSchema = z.object({
  id,
  kind,
  name: text(200),
  quantity: z.number().int().min(1).max(99),
  model: text(200).nullable(),
  notes: text(1000).nullable(),
  review: z.enum(["suggested", "confirmed"]),
  evidence: z.array(Evidence).max(50),
  source: z.object({ system: z.literal("signalk-wiring"), type: z.enum(["device", "backbone"]), id: text(200), fields: Fields, lastSeenAt: text(40), missingSince: text(40).nullable() }).nullable(),
  technical: z.boolean(),
  location: z.object({ zoneId: text(60).nullable(), text: text(200).nullable(), review: z.enum(["suggested", "confirmed"]), evidence: z.array(Evidence).max(50), unresolved: z.boolean().optional() }).nullable(),
  position: xyzNullable.extend({ frame: z.enum(["vessel", "unknown"]), evidence: z.array(Evidence).max(50), raw: xyzNullable.optional(), needsReview: z.boolean().optional() }).nullable(),
  diagram: z.object({ x: z.number().finite(), y: z.number().finite() }).nullable(),
});

export const InstallationSchema: z.ZodType<Installation> = z
  .object({
    schema: z.literal(BOAT_SCHEMA),
    version: z.literal(BOAT_SCHEMA_VERSION),
    id,
    dataset: z.enum(["owner", "demo"]),
    revision: z.number().int().min(0),
    createdAt: text(40),
    updatedAt: text(40),
    vessel: z.object({ name: text(80), modelText: text(120).nullable(), year: z.number().int().nullable() }),
    template: z.object({ id: text(80), version: z.number().int().min(1), certainty: z.enum(["confirmed", "unsure"]) }).nullable(),
    devices: z.array(DeviceSchema).max(2000),
    connections: z.array(z.object({ id, kind: connectionKind, from: id.nullable(), to: id, detail: text(200).nullable(), review: z.enum(["suggested", "confirmed", "rejected", "superseded"]), evidence: z.array(Evidence).max(50) })).max(5000),
    cables: z
      .array(z.object({ id, sourceId: text(420), from: id, to: id, label: text(200).nullable(), protocol: text(40).nullable(), conductors: z.array(text(40)).max(50).nullable(), route: z.array(RoutePoint).max(500), rawRoute: z.array(RoutePoint).max(500), frame: z.enum(["vessel", "unknown"]), lastSeenAt: text(40), missingSince: text(40).nullable() }))
      .max(5000),
    conflicts: z.array(z.object({ id: text(260), deviceId: id, field: z.enum(["name", "model", "place"]), mine: text(200).nullable(), theirs: text(200).nullable(), at: text(40) })).max(5000),
    alignment: z.object({ yPositive: z.enum(["port", "starboard"]), zAboveWaterline: metres.nullable() }).nullable(),
    notes: z.array(z.object({ id, text: text(500), at: text(40) })).max(1000),
    ignoredSources: z.array(text(260)).max(5000),
    modelRequests: z.array(z.object({ id, model: text(120), variant: text(120).nullable(), at: text(40) })).max(100),
    wizard: z.object({ step: z.enum(WIZARD_STEPS), startedAt: text(40).nullable(), finishedAt: text(40).nullable(), dismissed: z.boolean() }),
    deferred: z.record(text(500), text(5000)),
    lastImportAt: text(40).nullable(),
  })
  .superRefine((inst, ctx) => {
    const ids = new Set(inst.devices.map((d) => d.id));
    if (ids.size !== inst.devices.length) ctx.addIssue({ code: "custom", message: "device ids must be unique" });
    for (const c of inst.connections) if (!ids.has(c.to) || (c.from !== null && !ids.has(c.from))) ctx.addIssue({ code: "custom", message: `connection ${c.id} points to a missing device` });
  });

export const HistorySchema: z.ZodType<ChangeEntry[]> = z.array(
  z.object({ id, at: text(40), revision: z.number().int(), summary: text(1000), client: text(80).nullable(), diffs: z.array(z.object({ path: text(300), before: z.unknown(), after: z.unknown() })), undone: z.boolean() }),
) as z.ZodType<ChangeEntry[]>;

const quantity = z.number().int().min(1).max(50);
const nullableText = (max: number) => z.string().trim().max(max).nullable();
export const OpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("setVessel"), name: name.optional(), modelText: nullableText(120).optional(), year: z.number().int().min(1900).max(2100).nullable().optional() }),
  z.object({ op: z.literal("chooseTemplate"), template: z.object({ id: text(80), version: z.number().int().min(1) }).nullable(), certainty: z.enum(["confirmed", "unsure"]).optional() }),
  z.object({ op: z.literal("setWizard"), step: z.enum(WIZARD_STEPS).optional(), finished: z.boolean().optional(), dismissed: z.boolean().optional() }),
  z.object({ op: z.literal("addDevice"), id: id.optional(), kind, name: name.optional(), quantity: quantity.optional(), model: nullableText(120).optional() }),
  z.object({ op: z.literal("updateDevice"), id, name: name.optional(), quantity: quantity.optional(), model: nullableText(120).optional(), notes: nullableText(1000).optional(), kind: kind.optional() }),
  z.object({ op: z.literal("confirmDevice"), id }),
  z.object({ op: z.literal("removeDevice"), id }),
  z.object({ op: z.literal("setLocation"), id, zoneId: text(60).nullable(), text: nullableText(120).optional() }),
  z.object({ op: z.literal("setPosition"), id, x: metres.optional(), y: metres.optional(), z: metres.optional() }).refine((o) => o.x !== undefined || o.y !== undefined || o.z !== undefined, "a position needs at least one axis"),
  z.object({ op: z.literal("clearPosition"), id }),
  z.object({ op: z.literal("alignImported"), yPositive: z.enum(["port", "starboard"]), zAboveWaterline: metres.nullable() }),
  z.object({ op: z.literal("connect"), kind: connectionKind, from: id.nullable(), to: id, detail: nullableText(120).optional(), replace: z.boolean().optional() }),
  z.object({ op: z.literal("review"), id, review: z.enum(["confirmed", "rejected", "suggested"]) }),
  z.object({ op: z.literal("disconnect"), id }),
  z.object({ op: z.literal("deferQuestion"), id: text(500), signature: text(5000) }),
  z.object({ op: z.literal("clearDeferred") }),
  z.object({ op: z.literal("setDiagram"), positions: z.record(id, z.object({ x: z.number().finite().min(-20000).max(20000), y: z.number().finite().min(-20000).max(20000) })) }),
  z.object({ op: z.literal("resetDiagram") }),
  z.object({ op: z.literal("addNote"), text: z.string().trim().min(1).max(500) }),
  z.object({ op: z.literal("removeNote"), id }),
  z.object({ op: z.literal("requestModel"), model: name, variant: nullableText(120).optional() }),
  z.object({ op: z.literal("resolveConflict"), id: text(260), choice: z.enum(["mine", "theirs"]) }),
]);
export const OpsRequestSchema = z.object({
  baseRevision: z.number().int().min(0),
  ops: z.array(OpSchema).min(1).max(200) as unknown as z.ZodType<Op[]>,
  client: text(40).optional(),
  /** "text" when the change came from Tell James. */
  source: z.enum(["owner", "text"]).default("owner"),
});

// --- Signal K Wiring (resource API of the plugin, contract 0.9) -----------------

const opt = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional().transform((v) => v ?? null);
const str = z.string().max(200);
export const WiringDeviceSchema = z.object({
  id: str.min(1),
  name: str,
  type: opt(str),
  role: opt(str),
  zone: opt(str),
  makeModel: opt(str),
  purpose: opt(str),
  posX: opt(metres),
  posY: opt(metres),
  posZ: opt(metres),
  status: opt(str),
}) as unknown as z.ZodType<WiringDevice>;
export const WiringRunSchema = z.object({
  id: str.min(1),
  fromDeviceId: str.min(1),
  toDeviceId: str.min(1),
  cableLabel: opt(str),
  protocol: opt(str),
  route: opt(z.array(z.object({ x: metres, y: metres, z: opt(metres) })).max(500)),
  conductors: opt(z.array(z.object({ conductor: str })).max(50)).transform((v) => v ?? []),
  status: opt(str),
}) as unknown as z.ZodType<WiringRun>;
export const WiringBackboneSchema = z.object({
  id: str.min(1),
  name: str,
  taps: opt(z.array(z.object({ deviceId: str.min(1) })).max(500)).transform((v) => v ?? []),
  status: opt(str),
}) as unknown as z.ZodType<WiringBackbone>;

// --- Templates ------------------------------------------------------------------

const zoneId = z.string().regex(/^[a-z0-9-]{1,60}$/);
const View = z.object({ originU: z.number(), originV: z.number(), unitsPerMetre: z.number().positive(), directionU: z.union([z.literal(1), z.literal(-1)]), directionV: z.union([z.literal(1), z.literal(-1)]), width: z.number().positive(), height: z.number().positive() });
const Pair = z.tuple([metres, metres]);
export const TemplateSchema: z.ZodType<BoatTemplate> = z
  .object({
    schema: z.literal(TEMPLATE_SCHEMA),
    id: z.string().regex(/^[a-z0-9-]{1,80}$/),
    version: z.number().int().min(1),
    make: text(80).nullable(),
    family: text(80).nullable(),
    model: name,
    generation: text(80).nullable(),
    variant: text(120).nullable(),
    aliases: z.array(text(80)).max(40),
    years: z.object({ from: z.number().int(), to: z.number().int().nullable() }).nullable(),
    generic: z.boolean(),
    accuracy: z.enum(["approximate", "verified"]),
    accuracyNote: text(500),
    dimensions: z.object({ length: z.number().positive(), beam: z.number().positive(), draft: z.number().positive().nullable() }),
    hull: z.object({
      stations: z.array(z.object({ x: metres, halfBeam: z.number().min(0), bottom: metres, sheer: metres })).min(3).max(60),
      keel: z.object({ x0: metres, x1: metres, depth: metres }).nullable(),
      mastX: metres.nullable(),
      coachroof: z.object({ x0: metres, x1: metres, halfWidth: z.number().positive(), height: z.number().positive() }).nullable(),
    }),
    zones: z.array(z.object({ id: zoneId, label: text(60), box: z.object({ x0: metres, x1: metres, y0: metres, y1: metres, z0: metres, z1: metres }), aliases: z.array(text(60)).max(30), landmark: text(120).optional() })).min(1).max(60),
    fixtures: z.array(z.object({ kind: z.enum(FIXTURE_KINDS), shape: z.array(Pair).min(2).max(60), facing: z.enum(["fore", "aft", "port", "starboard"]).optional() })).max(300).optional(),
    rig: z.object({ mastTop: metres, boom: z.object({ z: metres, endX: metres }), forestay: z.object({ top: Pair, foot: Pair }), backstay: Pair.nullable(), genoaClewX: metres }).nullable().optional(),
    profile: z.object({ deckhouse: z.array(Pair).max(60), windows: z.array(z.object({ x: metres, z: metres, width: z.number().positive(), height: z.number().positive() })).max(40) }).nullable().optional(),
    views: z.object({ top: View, side: View }),
    assets: z.array(z.object({ kind: text(40), ref: text(600), bundled: z.literal(false), rights: text(200) })),
    provenance: z.object({ author: text(120), method: text(500), sources: z.array(z.object({ url: text(600), used: text(300) })) }),
    review: z.object({ status: z.enum(["approved", "needs-review", "rejected"]), by: text(120).nullable(), at: text(40).nullable(), note: text(500).nullable() }),
  })
  .superRefine((t, ctx) => {
    if (new Set(t.zones.map((z) => z.id)).size !== t.zones.length) ctx.addIssue({ code: "custom", message: "zone ids must be unique" });
    for (let i = 1; i < t.hull.stations.length; i++) if (t.hull.stations[i]!.x <= t.hull.stations[i - 1]!.x) ctx.addIssue({ code: "custom", message: "hull stations must run from the transom to the bow" });
    t.fixtures?.forEach((f, i) => {
      const ok = f.kind === "door" ? f.shape.length === 3 : f.kind === "bulkhead" || f.kind === "line" || f.shape.length >= 3;
      if (!ok) ctx.addIssue({ code: "custom", path: ["fixtures", i], message: `a ${f.kind} cannot have ${f.shape.length} points` });
    });
    if (t.review.status === "approved" && (!t.review.by || !t.review.at)) ctx.addIssue({ code: "custom", message: "an approved template names its reviewer and date" });
  });

/** Main dimensions typed over by a person, or delivered under a licence. */
export const SpecsSchema: z.ZodType<BoatSpecs> = z.object({
  schema: z.literal(SPECS_SCHEMA),
  make: text(80).nullable(),
  model: name,
  variant: text(120).nullable(),
  years: z.object({ from: z.number().int(), to: z.number().int().nullable() }).nullable(),
  units: z.enum(["m", "ft"]),
  loa: z.number().positive().max(300),
  lwl: z.number().positive().max(300).nullable(),
  beam: z.number().positive().max(100),
  draft: z.number().positive().max(50).nullable(),
  rig: z.object({ i: z.number().positive().max(300), j: z.number().positive().max(100), p: z.number().positive().max(300), e: z.number().positive().max(100) }).nullable(),
  source: z.object({ name: name, url: z.string().url().max(600), obtained: z.enum(["typed-by-hand", "licensed"]), at: text(40) }),
}).strict();
