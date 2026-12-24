/**
 * "Tell James": turns a sentence into a proposed change. This provider is a small
 * offline pattern matcher, not an AI, and the interface says so. It never changes
 * anything itself: the owner sees the exact change and applies it through the same
 * validated operations as every other edit.
 */
import { EQUIPMENT, EQUIPMENT_BY_KIND, type EquipmentKind } from "./equipment.js";
import { connectionKey, describeConnection, isActive, type ConnectionKind, type Device, type Installation } from "./model.js";
import { describeOp, matchZone, uniqueName, type Op } from "./ops.js";
import type { BoatTemplate } from "./template.js";

export interface TellRequest {
  text: string;
  /** Answers to earlier follow-up questions: phrase → device id (or "new:<kind>"). */
  choices?: Record<string, string>;
}
export type TellResult =
  | { status: "proposal"; summary: string[]; replaces: string[]; ops: Op[]; notUnderstood: string[] }
  | { status: "clarify"; question: string; phrase: string; options: { label: string; choice: string }[] }
  | { status: "note"; message: string; ops: Op[] };

/** Interface for a future (opt-in) AI provider. It must return the same proposals; it can never apply them. */
export interface TellProvider {
  readonly id: string;
  readonly label: string;
  /** true when text leaves the boat; such a provider needs the owner's explicit consent. */
  readonly sendsDataOffBoat: boolean;
  propose(req: TellRequest, ctx: { installation: Installation; template: BoatTemplate | null; newId: () => string }): Promise<TellResult> | TellResult;
}

const clean = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'&/+. -]+/g, " ").replace(/\s+/g, " ").trim();
const words = (s: string) => clean(s).replace(/[^a-z0-9]+/g, " ").trim();
const strip = (s: string) => words(s).replace(/^(?:the|our|my|a|an|both|all|new|some|its|their) /, "").replace(/^(?:the|our|my|a|an) /, "");
const singular = (s: string) => s.replace(/ies$/, "y").replace(/s$/, "");
const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };

class Clarify extends Error {
  constructor(readonly result: TellResult) {
    super("clarify");
  }
}

function kindFor(phrase: string): EquipmentKind | null {
  const p = strip(phrase);
  const hits = EQUIPMENT.filter((e) => e.aliases.some((a) => words(a) === p || singular(words(a)) === singular(p)));
  return hits.length === 1 ? hits[0]!.kind : (hits[0]?.kind ?? null);
}

function candidates(inst: Installation, phrase: string): Device[] {
  const p = strip(phrase);
  if (!p) return [];
  const usable = inst.devices.filter((d) => !d.technical);
  const byName = usable.filter((d) => words(d.name) === p || singular(words(d.name)) === singular(p));
  if (byName.length) {
    // "the camera" with "Camera" and "Camera 2" on board is still a question.
    const family = usable.filter((d) => words(d.name).replace(/ \d+$/, "") === p);
    return family.length > 1 ? family : byName;
  }
  const kind = kindFor(phrase);
  const byKind = usable.filter((d) => d.kind === kind);
  if (byKind.length) return byKind;
  return usable.filter((d) => ` ${words(d.name)} ${words(d.model ?? "")} `.includes(` ${p} `));
}

interface Work {
  inst: Installation;
  template: BoatTemplate | null;
  newId: () => string;
  choices: Record<string, string>;
  ops: Op[];
}

/** Device for a phrase; adds it to the proposal when it is a known kind that is not on the map yet. */
function resolve(w: Work, phrase: string): Device | null {
  const key = strip(phrase);
  const chosen = w.choices[key];
  if (chosen) {
    const d = w.inst.devices.find((x) => x.id === chosen);
    if (d) return d;
  }
  const c = candidates(w.inst, phrase);
  if (c.length === 1) return c[0]!;
  if (c.length > 1) throw new Clarify({ status: "clarify", question: `Which one do you mean by “${key}”?`, phrase: key, options: c.slice(0, 8).map((d) => ({ label: d.name, choice: d.id })) });
  const kind = kindFor(phrase);
  return kind ? add(w, kind, null, 1) : null;
}

function add(w: Work, kind: EquipmentKind, name: string | null, quantity: number): Device {
  const def = EQUIPMENT_BY_KIND[kind];
  const op: Op = { op: "addDevice", id: w.newId(), kind, name: uniqueName(w.inst, name ?? def.label), quantity };
  w.ops.push(op);
  const d: Device = { id: op.id!, kind, name: op.name!, quantity, model: null, notes: null, review: "confirmed", evidence: [], source: null, technical: false, location: null, position: null, diagram: null };
  w.inst = { ...w.inst, devices: [...w.inst.devices, d] };
  return d;
}

const PLACE = /^(.+?) (?:is|are|sits|sit|lives|live|is now|are now|moved to|has moved to|is located|are located|is mounted|are mounted|is installed|are installed) ?(under|underneath|below|behind|in|inside|at|on|near|next to|beside|above|by)? ?(?:the |our |my )?(.+)$/;

/** The one thing each of these provides, for sentences that do not say what for. */
const SUPPLIES: Partial<Record<EquipmentKind, ConnectionKind>> = {
  inverter: "power",
  house_battery: "power",
  starter_battery: "power",
  distribution_panel: "power",
  starlink: "internet",
  router: "internet",
  water_tank: "water",
};

type Clause = (w: Work, text: string, subject: Device | null) => Device | null;

/** Each pattern returns the subject when it understood the clause, or null. */
const CLAUSES: Clause[] = [
  // (they) have their own power supply / separate power
  (w, t, subject) => {
    const m = /^(?:(.+?) )?(?:has|have|got|with|on|uses|use) (?:its|their|a|an)? ?(?:own|separate|independent) (?:power|electricity|electrical|battery|power supply|supply)(?: supply| source)?$/.exec(t);
    if (!m) return null;
    const d = subjectOf(w, m[1], subject);
    return d && supply(w, "power", null, d, "Their own power supply");
  },
  // not powered by
  (w, t, subject) => {
    const m = /^(?:(.+?) )?(?:is|are|does|do|has|have)(?: not|n't) (?:powered by|get power from|run on|run off|use|connected to|need) (.+?)(?: for (?:power|internet|water))?$/.exec(t.replace(/(is|are|does|do)n't/, "$1 not"));
    if (!m) return null;
    const d = subjectOf(w, m[1], subject);
    const other = d && resolve(w, m[2]!);
    if (!d || !other) return null;
    const wanted: ConnectionKind | null = / for internet$/.test(t) ? "internet" : / for water$/.test(t) ? "water" : /power|run/.test(t) ? "power" : null;
    const hits = w.inst.connections.filter((c) => isActive(c) && c.to === d.id && c.from === other.id && (!wanted || c.kind === wanted));
    if (!hits.length) return null;
    for (const c of hits) w.ops.push({ op: "review", id: c.id, review: "rejected" });
    return d;
  },
  // X charges Y
  (w, t, subject) => {
    const m = /^(?:(.+?) )?(?:charges|charge) (.+)$/.exec(t);
    if (!m) return null;
    const from = subjectOf(w, m[1], subject);
    const to = from && resolve(w, m[2]!);
    if (!from || !to || from.id === to.id) return null;
    w.ops.push({ op: "connect", kind: "charge", from: from.id, to: to.id });
    return from;
  },
  // internet
  (w, t, subject) => {
    const m =
      /^(?:(.+?) )?(?:use|uses|using) (.+?) (?:for|as) (?:the |their |its )?(?:internet|internet access|online access|connection to the internet)$/.exec(t) ??
      /^(?:(.+?) )?(?:gets?|has|have) (?:its |their )?internet (?:from|through|via|over) (.+)$/.exec(t) ??
      /^(?:(.+?) )?(?:goes|go|gets?|is|are) online (?:through|via|with|using|over) (.+)$/.exec(t);
    if (!m) return null;
    return link(w, "internet", m[1], m[2]!, subject);
  },
  // water
  (w, t, subject) => {
    const m = /^(?:(.+?) )?(?:takes?|gets?|draws?|pumps?) (?:its |their )?water (?:from|out of) (.+)$/.exec(t);
    return m && link(w, "water", m[1], m[2]!, subject);
  },
  // network
  (w, t, subject) => {
    const m = /^(?:(.+?) )?(?:is|are) (?:connected to|on|part of) (.+)$/.exec(t);
    if (!m) return null;
    const c = candidates(w.inst, m[2]!);
    if (kindFor(m[2]!) !== "nmea_backbone" && !(c.length === 1 && c[0]!.kind === "nmea_backbone")) return null;
    return link(w, "network", m[1], m[2]!, subject);
  },
  // power
  (w, t, subject) => {
    const m =
      /^(?:(.+?) )?(?:is|are) (?:now )?(?:powered|supplied|fed) (?:by|from|through|via) (.+)$/.exec(t) ??
      /^(?:(.+?) )?(?:gets?|takes?|has|have|draws?) (?:its |their )?(?:power|electricity) (?:from|through|via) (.+)$/.exec(t) ??
      /^(?:(.+?) )?(?:runs?|works?) (?:on|off|from|through|via) (.+)$/.exec(t) ??
      /^(?:(.+?) )?(?:use|uses) (.+?) for (?:power|electricity)$/.exec(t);
    if (!m) return null;
    if (/^(?:the )?(?:12 ?v|24 ?v|dc|direct dc)(?: supply| system)?$/.test(m[2]!)) {
      const d = subjectOf(w, m[1], subject);
      return d && supply(w, "power", null, d, "A direct DC supply");
    }
    return link(w, "power", m[1], m[2]!, subject);
  },
  // "Starlink uses the inverter": what is meant follows from what the target supplies
  (w, t, subject) => {
    const m = /^(?:(.+?) )?(?:use|uses|needs?|depends? on|(?:is|are) (?:connected to|plugged into|wired to|on)) (.+)$/.exec(t);
    if (!m) return null;
    const c = candidates(w.inst, m[2]!);
    const k = c[0]?.kind ?? kindFor(m[2]!);
    const kind = k && SUPPLIES[k];
    return kind ? link(w, kind, m[1], m[2]!, subject) : null;
  },
  // add
  (w, t) => {
    const m = /^(?:please )?(?:(?:we|i)(?:'ve| have)?(?: also| now| just)* ?(?:have|got|added|installed|bought|fitted)?|there (?:is|are)(?: also)?|add|added|installed)(?: also)? (a|an|one|two|three|four|five|six|seven|eight|\d{1,2})?\s*(?:new |extra |more )*(.+)$/.exec(t);
    if (!m) return null;
    let what = m[2]!;
    let place: { prep: string; where: string } | null = null;
    const loc = /^(.+?) (under|underneath|below|behind|in|inside|at|on|near|next to|beside|above|by) (?:the |our |my )?(.+)$/.exec(what);
    if (loc && kindFor(loc[1]!)) {
      what = loc[1]!;
      place = { prep: loc[2]!, where: loc[3]! };
    }
    const kind = kindFor(what);
    if (!kind) return null;
    const n = m[1] ? (NUMBERS[m[1]] ?? Number(m[1])) : 1;
    if (n < 1 || n > 50) return null;
    const def = EQUIPMENT_BY_KIND[kind];
    let first: Device | null = null;
    if (def.counted) first = add(w, kind, null, n);
    else for (let i = 0; i < Math.min(n, 8); i++) first = add(w, kind, null, 1) && (first ?? w.inst.devices[w.inst.devices.length - 1]!);
    if (place && first) locate(w, first, place.prep, place.where);
    return first;
  },
  // place
  (w, t, subject) => {
    const m = PLACE.exec(t) ?? (subject ? PLACE.exec(`it ${t}`) : null);
    if (!m) return null;
    const where = m[3]!;
    // Without a preposition or a known place this is just a description ("the fridge is broken").
    const zone = matchZone(w.template, where);
    if (!zone && !m[2]) return null;
    if (!zone && !/(cabin|locker|table|room|saloon|galley|cockpit|berth|head|deck|mast|arch|bilge|lazarette|bunk|settee|companionway|stern|bow|engine|seat|floor)/.test(where)) return null;
    const d = subjectOf(w, m[1], subject);
    if (!d) return null;
    locate(w, d, m[2] ?? "in", where);
    return d;
  },
];

function locate(w: Work, d: Device, prep: string, where: string): void {
  w.ops.push({ op: "setLocation", id: d.id, zoneId: matchZone(w.template, where), text: `${prep} the ${where}`.replace("underneath", "under") });
}
function subjectOf(w: Work, phrase: string | undefined, carried: Device | null): Device | null {
  const p = phrase?.trim();
  if (!p || /^(?:it|they|them|this|that|these|those|but|and|also)$/.test(p)) return carried;
  return resolve(w, p);
}
function link(w: Work, kind: ConnectionKind, subject: string | undefined, target: string, carried: Device | null): Device | null {
  const to = subjectOf(w, subject, carried);
  const from = to && resolve(w, target);
  if (!to || !from || to.id === from.id) return null;
  return supply(w, kind, from.id, to, null);
}
function supply(w: Work, kind: ConnectionKind, from: string | null, to: Device, detail: string | null): Device {
  const many = to.quantity > 1 || EQUIPMENT_BY_KIND[to.kind].counted;
  w.ops.push({ op: "connect", kind, from, to: to.id, detail: detail === "Their own power supply" ? (many ? detail : "Its own power supply") : detail, replace: true });
  return to;
}

/** Split on "but", "and" and punctuation, but keep "and" inside a list of names out of trouble by trying the whole first. */
const split = (s: string) => s.split(/\s*(?:[.;!]+(?:\s|$)|, but |, and |,| but | while | and (?=(?:they|it|the|have|has|get|gets|use|uses|is|are|we|there)\b))\s*/).map((x) => x.replace(/^(?:and|but|also|then) /, "").trim()).filter(Boolean);

export const offlineTell: TellProvider = {
  id: "offline-patterns",
  label: "Works offline with simple sentences",
  sendsDataOffBoat: false,
  propose(req, ctx) {
    const original = req.text.trim();
    const w: Work = { inst: ctx.installation, template: ctx.template, newId: ctx.newId, choices: req.choices ?? {}, ops: [] };
    const asNote = (message: string): TellResult => ({ status: "note", message, ops: [{ op: "addNote", text: original.slice(0, 500) }] });
    if (!original) return asNote("Type a sentence first.");
    const notUnderstood: string[] = [];
    let subject: Device | null = null;
    try {
      for (const part of split(clean(original))) {
        const before = { ops: w.ops.length, inst: w.inst };
        let hit: Device | null = null;
        for (const c of CLAUSES) {
          hit = c(w, part, subject);
          if (hit) break;
          // A pattern that gave up halfway must not leave a half-made change behind.
          w.ops.length = before.ops;
          w.inst = before.inst;
        }
        if (hit) subject = hit;
        else notUnderstood.push(part);
      }
    } catch (e) {
      if (e instanceof Clarify) return e.result;
      throw e;
    }
    if (!w.ops.length) return asNote("James could not turn this into a change. You can save it as a note, or try a sentence like “The inverter is under the chart table”.");
    const replaces = w.ops.flatMap((o) => (o.op === "connect" && o.replace ? ctx.installation.connections.filter((c) => c.kind === o.kind && c.to === o.to && isActive(c) && connectionKey(c) !== connectionKey(o)).map((c) => describeConnection(ctx.installation, c)) : []));
    return { status: "proposal", summary: w.ops.map((o) => describeOp(w.inst, o, ctx.template)).filter((s): s is string => Boolean(s)), replaces, ops: w.ops, notUnderstood };
  },
};
