/**
 * Offline rule engine. Every suggestion has a stable rule id and an explanation.
 * Rules describe what usually depends on what. They never propose cables, fuse
 * ratings, wire sizes, switch positions or whether something is on.
 */
import { EQUIPMENT_BY_KIND, type EquipmentKind } from "./equipment.js";
import { connectionKey, isActive, type Connection, type ConnectionKind, type Device, type Evidence, type Installation, type RecordedCable } from "./model.js";

export interface Suggestion {
  ruleId: string;
  kind: ConnectionKind;
  from: string;
  to: string;
  why: string;
  evidence?: "rule" | "import";
}

const of = (inst: Installation, kind: EquipmentKind) => inst.devices.filter((d) => d.kind === kind && !d.technical);
const only = <T>(l: T[]): T | null => (l.length === 1 ? l[0]! : null);

type Rule = { id: string; run(inst: Installation): Omit<Suggestion, "ruleId">[] };

export const PANEL_LOADS: EquipmentKind[] = ["fridge", "water_pump", "chartplotter", "instruments", "ais", "router"];

export const RULES: Rule[] = [
  {
    id: "solar.panels-to-controller",
    run(i) {
      const c = only(of(i, "solar_controller"));
      if (!c) return [];
      return of(i, "solar_panels").map((p) => ({ kind: "charge", from: p.id, to: c.id, why: "Solar panels normally feed a solar controller, which looks after the battery." }));
    },
  },
  {
    id: "solar.controller-to-battery",
    run(i) {
      const b = only(of(i, "house_battery"));
      const c = only(of(i, "solar_controller"));
      if (!b || !c || !of(i, "solar_panels").length) return [];
      return [{ kind: "charge", from: c.id, to: b.id, why: "You have solar panels, one controller and one house battery, so the controller most likely charges that battery." }];
    },
  },
  {
    id: "shore.charger-to-battery",
    run(i) {
      const b = only(of(i, "house_battery"));
      const c = only(of(i, "shore_charger"));
      return b && c ? [{ kind: "charge", from: c.id, to: b.id, why: "A shore charger normally charges the house battery." }] : [];
    },
  },
  {
    id: "inverter.from-battery",
    run(i) {
      const b = only(of(i, "house_battery"));
      return b ? of(i, "inverter").map((v) => ({ kind: "power", from: b.id, to: v.id, why: "An inverter makes AC power from a battery, normally the house battery." })) : [];
    },
  },
  {
    id: "panel.from-battery",
    run(i) {
      const b = only(of(i, "house_battery"));
      return b ? of(i, "distribution_panel").map((p) => ({ kind: "power", from: b.id, to: p.id, why: "The distribution panel is normally fed by the house battery." })) : [];
    },
  },
  {
    id: "panel.to-loads",
    run(i) {
      const p = only(of(i, "distribution_panel"));
      if (!p) return [];
      return PANEL_LOADS.flatMap((k) => of(i, k)).map((d) => ({ kind: "power", from: p.id, to: d.id, why: "Fixed 12 V equipment is normally switched from the distribution panel." }));
    },
  },
  {
    id: "network.backbone-members",
    run(i) {
      const b = only(of(i, "nmea_backbone"));
      if (!b) return [];
      return (["chartplotter", "instruments", "ais"] as const).flatMap((k) => of(i, k)).map((d) => ({ kind: "network", from: b.id, to: d.id, why: "Navigation equipment often shares data over the NMEA 2000 network. This says nothing about where it gets power." }));
    },
  },
  {
    id: "internet.router-uplink",
    run(i) {
      const s = only(of(i, "starlink"));
      const r = only(of(i, "router"));
      return s && r ? [{ kind: "internet", from: s.id, to: r.id, why: "A boat router often uses Starlink to get online." }] : [];
    },
  },
  {
    id: "internet.camera-access",
    run(i) {
      const routers = of(i, "router");
      const via = routers.length ? only(routers) : only(of(i, "starlink"));
      if (!via) return [];
      return of(i, "cameras").map((c) => ({ kind: "internet", from: via.id, to: c.id, why: `Cameras you can watch remotely need internet, probably from ${via.name}. This says nothing about how they get power.` }));
    },
  },
  {
    id: "water.tank-to-pump",
    run(i) {
      const t = only(of(i, "water_tank"));
      const p = only(of(i, "water_pump"));
      return t && p ? [{ kind: "water", from: t.id, to: p.id, why: "The fresh water pump draws from the water tank. The pump also needs power, which is a separate connection." }] : [];
    },
  },
  { id: "import.cable-path", run: cablePaths },
  {
    id: "import.backbone-tap",
    run: (i) =>
      i.cables
        .filter((c) => c.protocol === "nmea2000-tap" && !c.missingSince)
        .map((c) => ({ kind: "network", from: c.from, to: c.to, evidence: "import", why: "Signal K Wiring lists this device on the NMEA 2000 backbone." })),
  },
];

const carriesSupply = (c: RecordedCable) => !c.protocol && c.conductors !== null && c.conductors.some((x) => x === "positive" || x === "line");

/** Follow recorded supply cables through fuses and switches to the equipment an owner recognises. */
function cablePaths(i: Installation): Omit<Suggestion, "ruleId">[] {
  const dev = new Map(i.devices.map((d) => [d.id, d]));
  const out: Omit<Suggestion, "ruleId">[] = [];
  const cables = i.cables.filter((c) => carriesSupply(c) && !c.missingSince);
  for (const start of i.devices.filter((d) => !d.technical)) {
    const seen = new Set<string>([start.id]);
    let frontier = [start.id];
    while (frontier.length) {
      const next: string[] = [];
      for (const c of cables.filter((x) => frontier.includes(x.from))) {
        const to = dev.get(c.to);
        if (!to || seen.has(to.id)) continue;
        seen.add(to.id);
        if (to.technical) next.push(to.id);
        else if (!(isBattery(start) && isBattery(to)) && !(start.kind === "solar_panels" && to.kind === "solar_panels")) {
          const charge = start.kind === "solar_panels" || ((start.kind === "solar_controller" || start.kind === "shore_charger") && isBattery(to));
          out.push({ kind: charge ? "charge" : "power", from: start.id, to: to.id, evidence: "import", why: "Signal K Wiring has a cable recorded from one to the other." });
        }
      }
      frontier = next;
    }
  }
  return out;
}
const isBattery = (d: Device) => d.kind === "house_battery" || d.kind === "starter_battery";

/** Suggestions for the current inputs, one per relationship (the first rule wins; imports win over guesses). */
export function runRules(inst: Installation): Suggestion[] {
  const all = RULES.flatMap((r) => r.run(inst).map((s): Suggestion => ({ ...s, ruleId: r.id })));
  const seen = new Map<string, Suggestion>();
  for (const s of [...all.filter((s) => s.evidence === "import"), ...all.filter((s) => s.evidence !== "import")]) {
    if (s.from !== s.to && !seen.has(connectionKey(s))) seen.set(connectionKey(s), s);
  }
  return [...seen.values()];
}

/**
 * Bring stored suggestions in line with the rules. Confirmed and rejected facts are
 * never touched; suggestions whose reasons are gone become "superseded".
 */
export function reconcile(inst: Installation, now: string): Installation {
  const ids = new Set(inst.devices.map((d) => d.id));
  const kept = inst.connections.filter((c) => ids.has(c.to) && (c.from === null || ids.has(c.from)));
  const byKey = new Map(kept.map((c) => [connectionKey(c), c]));
  // Once the owner confirmed how something is supplied, rules stop guessing about it.
  const settled = new Set(kept.filter((c) => c.review === "confirmed" && c.evidence.some((e) => e.source !== "rule")).map((c) => `${c.kind}|${c.to}`));
  const wanted = new Map<string, Suggestion>();
  for (const s of runRules(inst)) {
    // Several sources may charge one battery, so a confirmed charger does not settle charging.
    const guessSettled = s.evidence !== "import" && s.kind !== "charge" && settled.has(`${s.kind}|${s.to}`);
    if (!guessSettled) wanted.set(connectionKey(s), s);
  }
  const out: Connection[] = kept.map((c) => {
    if (c.review === "confirmed" || c.review === "rejected") return c;
    const s = wanted.get(connectionKey(c));
    // A suggestion the owner or a text proposal made by hand has no rule to answer to.
    if (!s) return c.review === "suggested" && c.evidence.every((e) => e.source === "rule" || e.source === "import") ? { ...c, review: "superseded" } : c;
    const ev = evidenceOf(s, now);
    const same = c.evidence[0]?.ref === ev.ref && c.evidence[0]?.note === ev.note;
    return c.review === "suggested" && same ? c : { ...c, review: "suggested", evidence: [ev] };
  });
  for (const [key, s] of wanted) {
    if (byKey.has(key)) continue;
    out.push({ id: `sug-${s.kind}-${s.from}-${s.to}`.slice(0, 200), kind: s.kind, from: s.from, to: s.to, detail: null, review: "suggested", evidence: [evidenceOf(s, now)] });
  }
  return { ...inst, connections: out };
}
const evidenceOf = (s: Suggestion, at: string): Evidence => ({ source: s.evidence === "import" ? "import" : "rule", ref: s.ruleId, note: s.why, at });

/** Things that need power for which nothing is confirmed or suggested: shown as "Unknown". */
export function powerGaps(inst: Installation): Device[] {
  return inst.devices.filter((d) => !d.technical && EQUIPMENT_BY_KIND[d.kind].needsPower && !inst.connections.some((c) => c.kind === "power" && c.to === d.id && isActive(c)));
}
