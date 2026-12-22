/** One useful question at a time, most helpful first. Nothing here is mandatory. */
import { EQUIPMENT_BY_KIND } from "./equipment.js";
import { describeConnection, isActive, type Connection, type ConnectionKind, type Device, type Installation } from "./model.js";
import type { Op } from "./ops.js";
import { powerGaps } from "./rules.js";

export interface QuestionOption {
  id: string;
  label: string;
  ops: Op[];
  /** Which line on the diagram this answer would draw. */
  preview: { kind: ConnectionKind; from: string | null; to: string }[];
}
export interface Question {
  id: string;
  text: string;
  why: string;
  options: QuestionOption[];
  /** Items for "not all of them": the owner ticks the ones that are right. */
  checklist?: { connectionId: string; label: string }[];
  /** How many facts the answer settles. */
  resolves: number;
  subjects: string[];
  signature: string;
}

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const many = (d: Device) => d.quantity > 1 || EQUIPMENT_BY_KIND[d.kind].counted;
/** "the fridge", but "Starlink" and names the owner typed stay as they are. */
export const inSentence = (d: Device): string => {
  const def = EQUIPMENT_BY_KIND[d.kind];
  if (d.kind === "starlink" || d.kind === "ais" || d.name !== def.label) return d.kind === "ais" && d.name === def.label ? "the AIS" : d.name;
  return `the ${d.kind === "nmea_backbone" ? d.name : d.name.charAt(0).toLowerCase() + d.name.slice(1)}`;
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Everything that would be affected through active connections, used to rank questions. */
function downstream(inst: Installation, id: string): number {
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    const cur = queue.pop()!;
    for (const c of inst.connections) {
      if (!isActive(c) || c.from !== cur || seen.has(c.to)) continue;
      seen.add(c.to);
      queue.push(c.to);
    }
  }
  return seen.size - 1;
}

export function allQuestions(inst: Installation): Question[] {
  const out: Omit<Question, "signature">[] = [];
  const dev = new Map(inst.devices.map((d) => [d.id, d]));
  const active = inst.devices.filter((d) => !d.technical);
  const kind = (k: Device["kind"]) => active.filter((d) => d.kind === k);

  // Panels and a battery, but nothing that manages the charging.
  const panels = kind("solar_panels");
  if (panels.length && kind("house_battery").length && !kind("solar_controller").length && !inst.connections.some((c) => c.kind === "charge" && c.review === "confirmed" && c.from === null && panels.some((p) => c.to === p.id))) {
    out.push({
      id: "solar.manager",
      text: "What manages charging from the solar panels?",
      why: "There is normally a solar controller between the panels and the battery. James does not draw one until you say so.",
      options: [
        { id: "controller", label: "A solar controller", ops: [{ op: "addDevice", kind: "solar_controller" }], preview: [] },
        { id: "other", label: "Something else", ops: [{ op: "addDevice", kind: "other", name: "Solar charging equipment" }, { op: "deferQuestion", id: "solar.manager", signature: "answered" }], preview: [] },
      ],
      resolves: 2,
      subjects: panels.map((p) => p.id),
    });
  }

  // How does this get power?
  for (const d of powerGaps(inst)) {
    const options: QuestionOption[] = [];
    const add = (id: string, label: string, from: string | null, detail: string | null) =>
      options.push({ id, label, ops: [{ op: "connect", kind: "power", from, to: d.id, detail, replace: true }], preview: [{ kind: "power", from, to: d.id }] });
    const rejected = new Set(inst.connections.filter((c) => c.kind === "power" && c.to === d.id && c.review === "rejected").map((c) => c.from));
    if (d.kind !== "inverter") {
      const inverters = kind("inverter").filter((x) => !rejected.has(x.id));
      for (const v of inverters) add(`inverter:${v.id}`, inverters.length > 1 ? `Through ${v.name}` : "Through the inverter", v.id, null);
    } else for (const b of [...kind("house_battery"), ...kind("starter_battery")].filter((x) => !rejected.has(x.id))) add(`battery:${b.id}`, `From ${inSentence(b)}`, b.id, null);
    if (d.kind === "distribution_panel") for (const b of kind("house_battery").filter((x) => !rejected.has(x.id))) add(`battery:${b.id}`, `From ${inSentence(b)}`, b.id, null);
    else if (d.kind !== "inverter") for (const p of kind("distribution_panel").filter((x) => !rejected.has(x.id))) add(`panel:${p.id}`, `From ${inSentence(p)}`, p.id, null);
    if (d.kind !== "inverter" && d.kind !== "distribution_panel" && !rejected.has(null)) add("dc", "Directly from DC", null, "A direct DC supply");
    add("other", "Another way", null, "Another power supply");
    out.push({
      id: `power:${d.id}`,
      text: `How ${many(d) ? "do" : "does"} ${inSentence(d)} get power?`,
      why: downstream(inst, d.id) ? `${downstream(inst, d.id)} other ${downstream(inst, d.id) === 1 ? "item depends" : "items depend"} on ${inSentence(d)}.` : "James does not know this yet.",
      options,
      resolves: 1 + downstream(inst, d.id),
      subjects: [d.id],
    });
  }

  // More than one battery or charger: James asks instead of guessing.
  const banks = kind("house_battery");
  if (banks.length > 1) {
    for (const c of [...kind("solar_controller"), ...kind("shore_charger")]) {
      if (inst.connections.some((x) => x.kind === "charge" && x.from === c.id && isActive(x))) continue;
      out.push({
        id: `charges:${c.id}`,
        text: `Which battery does ${inSentence(c)} charge?`,
        why: `You have ${banks.length} house batteries, so James cannot tell.`,
        options: [
          ...banks.map((b): QuestionOption => ({ id: b.id, label: b.name, ops: [{ op: "connect", kind: "charge", from: c.id, to: b.id }], preview: [{ kind: "charge", from: c.id, to: b.id }] })),
          { id: "all", label: banks.length === 2 ? "Both" : "All of them", ops: banks.map((b) => ({ op: "connect", kind: "charge", from: c.id, to: b.id })), preview: banks.map((b) => ({ kind: "charge", from: c.id, to: b.id })) },
        ],
        resolves: 1,
        subjects: [c.id],
      });
    }
  }
  const providers = [...kind("router"), ...kind("starlink")];
  if (kind("router").length > 1) {
    for (const cam of kind("cameras")) {
      if (inst.connections.some((x) => x.kind === "internet" && x.to === cam.id && isActive(x))) continue;
      out.push({
        id: `internet:${cam.id}`,
        text: `How ${many(cam) ? "do" : "does"} ${inSentence(cam)} get online?`,
        why: "There is more than one possibility on board.",
        options: providers.map((p) => ({ id: p.id, label: `Through ${p.name}`, ops: [{ op: "connect", kind: "internet", from: p.id, to: cam.id, replace: true }], preview: [{ kind: "internet", from: p.id, to: cam.id }] })),
        resolves: 1,
        subjects: [cam.id],
      });
    }
  }

  // Suggestions: ask about several at once when they share a supply.
  const suggested = inst.connections.filter((c): c is Connection & { from: string } => c.review === "suggested" && c.from !== null && !dev.get(c.to)?.technical && !dev.get(c.from)?.technical);
  const groups = new Map<string, (Connection & { from: string })[]>();
  for (const c of suggested) groups.set(`${c.kind}|${c.from}`, [...(groups.get(`${c.kind}|${c.from}`) ?? []), c]);
  for (const [key, cs] of groups) {
    const from = dev.get(cs[0]!.from);
    if (!from) continue;
    const yes = cs.map((c): Op => ({ op: "review", id: c.id, review: "confirmed" }));
    const no = cs.map((c): Op => ({ op: "review", id: c.id, review: "rejected" }));
    const preview = cs.map((c) => ({ kind: c.kind, from: c.from, to: c.to }));
    const names = cs.map((c) => inSentence(dev.get(c.to)!));
    const pl = cs.length > 1 || many(dev.get(cs[0]!.to)!);
    const verb: Record<ConnectionKind, string> = {
      power: `${pl ? "Do" : "Does"} ${list(names)} get power from ${inSentence(from)}?`,
      charge: `${many(from) ? "Do" : "Does"} ${inSentence(from)} ${dev.get(cs[0]!.to)!.kind === "solar_controller" ? "connect to" : "charge"} ${list(names)}?`,
      internet: `${pl ? "Do" : "Does"} ${list(names)} get online through ${inSentence(from)}?`,
      network: `${pl ? "Do" : "Does"} ${list(names)} share data over ${inSentence(from)}?`,
      water: `${pl ? "Do" : "Does"} ${list(names)} take water from ${inSentence(from)}?`,
    };
    out.push({
      id: `confirm:${key}`,
      text: cap(verb[cs[0]!.kind]),
      why: cs[0]!.evidence[0]?.note ?? "",
      options: [
        { id: "yes", label: cs.length > 1 ? "Yes, all of them" : "Yes", ops: yes, preview },
        ...(cs.length > 1 ? [] : [{ id: "no", label: "No", ops: no, preview: [] }]),
      ],
      ...(cs.length > 1 ? { checklist: cs.map((c) => ({ connectionId: c.id, label: dev.get(c.to)!.name })) } : {}),
      resolves: cs.length + (cs.length === 1 && downstream(inst, cs[0]!.to) > 1 ? 1 : 0),
      subjects: cs.map((c) => c.to),
    });
  }
  return out
    .map((q) => ({ ...q, signature: q.options.map((o) => o.id).join(",") + (q.checklist ? `#${q.checklist.map((c) => c.connectionId).join(",")}` : "") }))
    .sort((a, b) => b.resolves - a.resolves || (a.id.startsWith("power:") ? -1 : 0) - (b.id.startsWith("power:") ? -1 : 0) || a.id.localeCompare(b.id));
}

/** A skipped question comes back only when its possible answers have changed. */
export const isDeferred = (inst: Installation, q: Question): boolean => inst.deferred[q.id] === "answered" || inst.deferred[q.id] === q.signature;

export function nextQuestion(inst: Installation): { question: Question | null; remaining: number; skipped: number } {
  const all = allQuestions(inst);
  const open = all.filter((q) => !isDeferred(inst, q));
  return { question: open[0] ?? null, remaining: open.length, skipped: all.length - open.length };
}

/** Counts for "You added 8 devices. James suggests 5 connections." */
export function draftCounts(inst: Installation) {
  const shown = inst.devices.filter((d) => !d.technical);
  const ids = new Set(shown.map((d) => d.id));
  const cs = inst.connections.filter((c) => ids.has(c.to) && (c.from === null || ids.has(c.from)));
  return {
    devices: shown.length,
    imported: shown.filter((d) => d.source).length,
    suggested: cs.filter((c) => c.review === "suggested").length,
    confirmed: cs.filter((c) => c.review === "confirmed").length,
    unknown: powerGaps(inst).length,
  };
}

export const describeActive = (inst: Installation): string[] => inst.connections.filter(isActive).map((c) => describeConnection(inst, c));
