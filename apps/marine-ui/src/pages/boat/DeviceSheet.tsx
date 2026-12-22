import { useEffect, useState } from "react";
import { MapPin, Minus, Network, Plus, Trash2 } from "lucide-react";
import { describeConnection, EQUIPMENT, EQUIPMENT_BY_KIND, isActive, whatDependsOn, type BoatTemplate, type ConnectionKind, type DependencyReport, type Device, type EquipmentKind, type Evidence, type Installation } from "@james/marine/boat";
import { Input } from "@/components/ui/input";
import { Button, IconButton, KeyValue, Sheet, StatusAlert } from "../../components/common";
import { MetricRow } from "../../components/widgets/Cards";
import { useBootstrap } from "../../lib/bootstrap";
import { useStream } from "../../lib/hooks";
import { ModelField } from "./Equipment";
import { NoticeBar } from "./NoticeBar";
import { deviceOf, KindIcon, selectClass, SOURCE_LABEL, StateTag, VERBS } from "./parts";
import type { Boat } from "./useBoat";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function placeText(d: Device, t: BoatTemplate | null): string {
  if (!d.location) return "Not known";
  const zone = t?.zones.find((z) => z.id === d.location!.zoneId)?.label;
  return d.location.text ? (zone && !d.location.text.toLowerCase().includes(zone.toLowerCase()) ? `${d.location.text} (${zone})` : d.location.text) : (zone ?? "A place that is not on this drawing");
}

/** The same sheet opens from Diagram, Plan and 3D. */
export function DeviceSheet({ boat, id, onClose, onDepends, onPlace }: { boat: Boat; id: string | null; onClose: () => void; onDepends: (id: string) => void; onPlace: (id: string) => void }) {
  const { inst, template, send } = boat;
  const d = deviceOf(inst, id);
  // Keep the last item while the panel slides away.
  const [last, setLast] = useState<Device | undefined>(d);
  useEffect(() => {
    if (d) setLast(d);
  }, [d]);
  const x = d ?? last;
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    setName(x?.name ?? "");
    setNotes(x?.notes ?? "");
    setRemoving(false);
  }, [x?.id, x?.name, x?.notes]);
  if (!x) return null;
  const links = inst.connections.filter((c) => isActive(c) && (c.to === x.id || c.from === x.id));
  const cables = inst.cables.filter((c) => c.from === x.id || c.to === x.id);
  const conflicts = inst.conflicts.filter((c) => c.deviceId === x.id);
  return (
    <Sheet open={Boolean(d)} onClose={onClose} title={x.name} description={[EQUIPMENT_BY_KIND[x.kind].label, x.model].filter(Boolean).join(" · ")}>
      <NoticeBar boat={boat} inline />
      <div className="grid gap-6" data-testid="device-sheet">
        {x.review === "suggested" && (
          <StatusAlert title="Not confirmed yet">
            <p>{x.source ? "This comes from Signal K Wiring." : "James suggested this."} Is it on board?</p>
            <Button className="mt-2" onClick={() => void send([{ op: "confirmDevice", id: x.id }], { say: `${x.name} is confirmed.` })}>Yes, it is on board</Button>
          </StatusAlert>
        )}
        {x.source?.missingSince && <StatusAlert tone="warn" title="No longer listed in Signal K Wiring">Since {day(x.source.missingSince)}. James keeps it on your map.</StatusAlert>}
        {conflicts.map((c) => (
          <StatusAlert key={c.id} tone="warn" title={`Signal K Wiring now has another ${c.field}`}>
            <p>You have “{c.mine ?? "nothing"}”, the other record says “{c.theirs ?? "nothing"}”.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button onClick={() => void send([{ op: "resolveConflict", id: c.id, choice: "mine" }])}>Keep mine</Button>
              <Button onClick={() => void send([{ op: "resolveConflict", id: c.id, choice: "theirs" }])}>Use the other</Button>
            </div>
          </StatusAlert>
        ))}

        <section className="grid gap-2">
          <h3 className="font-semibold">Connected with</h3>
          {links.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
          <ul className="grid gap-2">
            {links.map((c) => (
              <li key={c.id} className="rounded-lg border p-3" data-link={`${c.kind}:${c.review}`}>
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-medium">{describeConnection(inst, c)}</span>
                  <StateTag state={c.review} />
                </div>
                <Why evidence={c.evidence} />
                <div className="mt-2 flex flex-wrap gap-2">
                  {c.review === "suggested" && <Button onClick={() => void send([{ op: "review", id: c.id, review: "confirmed" }], { say: "Confirmed." })}>That’s right</Button>}
                  <Button variant="ghost" onClick={() => void send([{ op: "disconnect", id: c.id }], { say: "Removed from the map." })}>{c.review === "suggested" ? "Not true" : "Remove"}</Button>
                </div>
              </li>
            ))}
          </ul>
          {cables.length > 0 && <p className="text-xs text-muted-foreground">{cables.length} recorded {cables.length === 1 ? "cable" : "cables"} in Signal K Wiring{cables.some((c) => !c.conductors) ? "; for some it is not recorded what they carry" : ""}.</p>}
          <ConnectForm key={x.id} boat={boat} subject={x.id} />
          <Button onClick={() => onDepends(x.id)}><Network size={16} /> What depends on this?</Button>
        </section>

        <section className="grid gap-2">
          <h3 className="font-semibold">Place on board</h3>
          <p className="flex items-center justify-between gap-2 text-sm">{placeText(x, template)} <StateTag state={x.location?.review ?? "unknown"} /></p>
          {x.location?.unresolved && <p className="text-sm text-warn">This place is not on the drawing you use now. Please choose again.</p>}
          {x.position?.needsReview && <p className="text-sm text-warn">The drawing changed after you placed the marker. Please check it.</p>}
          {x.position?.frame === "unknown" && <p className="text-sm text-muted-foreground">Signal K Wiring has a position for this. Line it up with your boat first, under Signal K Wiring.</p>}
          {x.position?.frame === "vessel" && <p className="tnum text-xs text-muted-foreground">Marker: {axis(x.position.x, "m from the stern")}, {side(x.position.y)}, {height(x.position.z)}</p>}
          {template ? (
            <>
              <select className={selectClass} aria-label="Room or area" value={x.location?.zoneId ?? ""} onChange={(e) => void send([{ op: "setLocation", id: x.id, zoneId: e.target.value || null, text: null }], { say: "Place saved." })}>
                <option value="">Not known</option>
                {template.zones.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
              </select>
              <div className="flex flex-wrap gap-2">
                {x.location?.review === "suggested" && <Button onClick={() => void send([{ op: "setLocation", id: x.id, zoneId: x.location!.zoneId, text: x.location!.text }], { say: "Place confirmed." })}>Yes, it is there</Button>}
                <Button onClick={() => onPlace(x.id)}><MapPin size={16} /> {x.position ? "Move the marker" : "Point to it on the plan"}</Button>
                {x.position && <Button variant="ghost" onClick={() => void send([{ op: "clearPosition", id: x.id }], { say: "Marker removed." })}>Remove the marker</Button>}
              </div>
            </>
          ) : <p className="text-xs text-muted-foreground">Choose a boat drawing to point to a place.</p>}
        </section>

        <Now d={x} boat={boat} />

        <section className="grid gap-3">
          <h3 className="font-semibold">Details</h3>
          <label className="grid gap-1 text-sm"><span className="text-muted-foreground">Name</span>
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== x.name && void send([{ op: "updateDevice", id: x.id, name: name.trim() }], { say: "Name changed." })} />
          </label>
          {EQUIPMENT_BY_KIND[x.kind].counted && (
            <div className="flex items-center justify-between text-sm">Number
              <span className="flex items-center gap-3">
                <IconButton label="One less" disabled={x.quantity <= 1} onClick={() => void send([{ op: "updateDevice", id: x.id, quantity: x.quantity - 1 }])}><Minus size={16} /></IconButton>
                <span className="tnum text-base font-semibold">{x.quantity}</span>
                <IconButton label="One more" disabled={x.quantity >= 50} onClick={() => void send([{ op: "updateDevice", id: x.id, quantity: x.quantity + 1 }])}><Plus size={16} /></IconButton>
              </span>
            </div>
          )}
          <ModelField key={x.id} boat={boat} d={x} />
          <label className="grid gap-1 text-sm"><span className="text-muted-foreground">What it is</span>
            <select className={selectClass} value={x.kind} onChange={(e) => void send([{ op: "updateDevice", id: x.id, kind: e.target.value as EquipmentKind }], { say: "Changed." })}>
              {EQUIPMENT.map((e) => <option key={e.kind} value={e.kind}>{e.label}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm"><span className="text-muted-foreground">Notes</span>
            <textarea value={notes} maxLength={1000} rows={3} className="rounded-md border border-input bg-transparent p-3 text-base md:text-sm" onChange={(e) => setNotes(e.target.value)} onBlur={() => (notes.trim() || null) !== x.notes && void send([{ op: "updateDevice", id: x.id, notes: notes.trim() || null }])} />
          </label>
        </section>

        <section>
          <h3 className="mb-1 font-semibold">Where this comes from</h3>
          <dl>{x.evidence.map((e, i) => <KeyValue key={i} label={SOURCE_LABEL[e.source]}>{day(e.at)}</KeyValue>)}{x.source && <KeyValue label="Last seen in Signal K Wiring">{day(x.source.lastSeenAt)}</KeyValue>}</dl>
        </section>
        {removing ? (
          <StatusAlert tone="warn" title={`Take ${x.name} off the map?`}>
            <p>Its connections go too. You can undo this.</p>
            <div className="mt-2 flex gap-2">
              <Button variant="danger" onClick={() => void send([{ op: "removeDevice", id: x.id }], { say: `${x.name} was removed.` }).then((ok) => ok && onClose())}>Remove</Button>
              <Button onClick={() => setRemoving(false)}>Keep</Button>
            </div>
          </StatusAlert>
        ) : <Button variant="ghost" className="justify-self-start text-destructive" onClick={() => setRemoving(true)}><Trash2 size={16} /> Remove from the map</Button>}
      </div>
    </Sheet>
  );
}
const axis = (v: number | null, unit: string) => (v === null ? `length unknown` : `${v.toFixed(1)} ${unit}`);
const side = (v: number | null) => (v === null ? "side unknown" : Math.abs(v) < 0.05 ? "on the centreline" : `${Math.abs(v).toFixed(1)} m to ${v > 0 ? "port" : "starboard"}`);
const height = (v: number | null) => (v === null ? "height unknown" : `${Math.abs(v).toFixed(1)} m ${v >= 0 ? "above" : "below"} the waterline`);

function Why({ evidence }: { evidence: Evidence[] }) {
  const e = evidence[evidence.length - 1];
  if (!e) return null;
  return <p className="mt-1 text-xs text-muted-foreground">{SOURCE_LABEL[e.source]}{e.note ? `: ${e.note}` : `, ${day(e.at)}`}</p>;
}

/** Live values next to the map. They carry their own time and never change the map. */
function Now({ d, boat }: { d: Device; boat: Boat }) {
  const boot = useBootstrap();
  const { feed } = useStream();
  const ids = EQUIPMENT_BY_KIND[d.kind].metrics ?? [];
  const alone = boat.inst.devices.filter((x) => x.kind === d.kind).length === 1;
  const matches = (feed === "demo") === (boat.dataset === "demo");
  const shown = ids.filter((id) => feed === "demo" || boot.bindings[id]);
  if (!alone || !matches || !shown.length) return null;
  return (
    <section>
      <h3 className="mb-1 font-semibold">Now</h3>
      {shown.map((id) => <MetricRow key={id} id={id} />)}
    </section>
  );
}

/** Two things and an everyday verb. */
export function ConnectForm({ boat, subject }: { boat: Boat; subject?: string }) {
  const { inst, send } = boat;
  const [open, setOpen] = useState(!subject);
  const [to, setTo] = useState(subject ?? "");
  const [kind, setKind] = useState<ConnectionKind>("power");
  const [from, setFrom] = useState("");
  const things = inst.devices.filter((d) => !d.technical);
  if (!open) return <Button onClick={() => setOpen(true)}><Plus size={16} /> Add or change a connection</Button>;
  const current = inst.connections.filter((c) => isActive(c) && c.kind === kind && c.to === to && (c.from ?? "other") !== from);
  const save = async (replace: boolean) => {
    const ok = await send([{ op: "connect", kind, from: from === "other" ? null : from, to, detail: from === "other" ? "Another supply" : null, replace }], { say: "Connection saved." });
    if (ok) {
      setFrom("");
      if (subject) setOpen(false);
      else setTo("");
    }
  };
  return (
    <form className="grid gap-2 rounded-lg border bg-muted/40 p-3" onSubmit={(e) => { e.preventDefault(); void save(current.length === 0 || kind !== "charge"); }} aria-label="Add or change a connection">
      <select className={selectClass} aria-label="This" value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="" disabled>Choose equipment…</option>
        {things.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
      <select className={selectClass} aria-label="Relationship" value={kind} onChange={(e) => setKind(e.target.value as ConnectionKind)}>
        {VERBS.map((v) => <option key={v.kind} value={v.kind}>{v.label}</option>)}
      </select>
      <select className={selectClass} aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)}>
        <option value="" disabled>Choose equipment…</option>
        {things.filter((d) => d.id !== to).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        <option value="other">Something else, not on the map</option>
      </select>
      {current.length > 0 && from && kind !== "charge" && <p className="text-xs text-warn">This replaces: {current.map((c) => describeConnection(inst, c)).join("; ")}.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={!to || !from}>Save</Button>
        {current.length > 0 && from && kind !== "charge" && <Button onClick={() => void save(false)}>Keep both</Button>}
        {subject && <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>}
      </div>
    </form>
  );
}

export function DependsPanel({ inst, id, onClose, onSelect }: { inst: Installation; id: string; onClose: () => void; onSelect: (id: string) => void }) {
  const d = deviceOf(inst, id);
  if (!d) return null;
  const r: DependencyReport = whatDependsOn(inst, id);
  const sure = r.effects.filter((e) => e.certainty === "confirmed");
  const maybe = r.effects.filter((e) => e.certainty === "possible");
  const row = (deviceId: string, text: string, key: string) => {
    const x = deviceOf(inst, deviceId)!;
    return (
      <li key={key} className="flex items-start gap-3">
        <button type="button" onClick={() => onSelect(deviceId)} aria-label={`Open ${x.name}`} className="grid size-11 shrink-0 place-items-center rounded-lg border bg-background"><KindIcon kind={x.kind} /></button>
        <p className="pt-1 text-sm">{text}</p>
      </li>
    );
  };
  return (
    <section className="grid gap-4 rounded-xl border-2 border-warn/60 bg-card p-4" aria-label={`What depends on ${d.name}`} data-testid="depends">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">If {d.name} stopped working</h2>
          <p className="text-sm text-muted-foreground">Worked out from your map. James has not checked whether anything is on or off.</p>
        </div>
        <Button onClick={onClose}>Close</Button>
      </div>
      {r.effects.length === 0 && <p className="text-sm">Nothing on the map depends on it, as far as James knows.</p>}
      {sure.length > 0 && <div><h3 className="mb-2 flex items-center gap-2 font-semibold">You confirmed these <StateTag state="confirmed" /></h3><ul className="grid gap-2">{sure.map((e) => row(e.deviceId, e.text, `${e.deviceId}${e.loses}`))}</ul></div>}
      {maybe.length > 0 && <div><h3 className="mb-2 flex items-center gap-2 font-semibold">Possibly also <StateTag state="suggested" /></h3><ul className="grid gap-2">{maybe.map((e) => row(e.deviceId, e.text, `${e.deviceId}${e.loses}`))}</ul></div>}
      {r.keeps.length > 0 && <div><h3 className="mb-2 font-semibold">Has its own supply</h3><ul className="grid gap-2">{r.keeps.map((k) => row(k.deviceId, k.text, k.deviceId))}</ul></div>}
      {r.unknown.length > 0 && <div><h3 className="mb-2 flex items-center gap-2 font-semibold">What James does not know <StateTag state="unknown" /></h3><ul className="grid gap-2">{r.unknown.map((k) => row(k.deviceId, k.text, k.deviceId))}</ul></div>}
    </section>
  );
}
