import { useEffect, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { EQUIPMENT, EQUIPMENT_GROUPS, type Device, type EquipmentDef, type ImportDecision, type ImportItem } from "@james/marine/boat";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button, LoadingRows, Pill, StatusAlert } from "../../components/common";
import { boatApi, type ImportAnswer } from "../../lib/boatApi";
import { KindIcon, selectClass } from "./parts";
import type { Boat } from "./useBoat";

const countOf = (e: EquipmentDef, ds: Device[]) => ds.filter((d) => d.kind === e.kind && !d.technical).reduce((n, d) => n + (e.counted ? d.quantity : 1), 0);

/** "What do you have on board?" Every tap is saved at once. */
export function Equipment({ boat, imports }: { boat: Boat; imports: React.ReactNode }) {
  const { inst, send } = boat;
  const [other, setOther] = useState("");
  const plus = (e: EquipmentDef) =>
    void send((i) => {
      const mine = i.devices.filter((d) => d.kind === e.kind && !d.technical);
      const last = mine[mine.length - 1];
      return e.counted && last ? [{ op: "updateDevice", id: last.id, quantity: Math.min(50, last.quantity + 1) }] : [{ op: "addDevice", kind: e.kind }];
    });
  const minus = (e: EquipmentDef) =>
    void send((i) => {
      // Take away what was added by hand before anything that was imported.
      const mine = i.devices.filter((d) => d.kind === e.kind && !d.technical).sort((a, b) => Number(Boolean(b.source)) - Number(Boolean(a.source)));
      const last = mine[mine.length - 1];
      if (!last) return [];
      return e.counted && last.quantity > 1 ? [{ op: "updateDevice", id: last.id, quantity: last.quantity - 1 }] : [{ op: "removeDevice", id: last.id }];
    });
  const addOther = async () => {
    const name = other.trim();
    if (name && (await send([{ op: "addDevice", kind: "other", name }]))) setOther("");
  };
  return (
    <div className="grid gap-6">
      {imports}
      {EQUIPMENT_GROUPS.filter((g) => g.id !== "other").map((g) => (
        <section key={g.id} aria-labelledby={`grp-${g.id}`}>
          <h2 id={`grp-${g.id}`} className="mb-2 text-lg font-semibold">{g.label}</h2>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {EQUIPMENT.filter((e) => e.group === g.id).map((e) => {
              const n = countOf(e, inst.devices);
              return (
                <li key={e.kind} data-kind={e.kind} className={cn("flex flex-col overflow-hidden rounded-xl border-2 bg-card", n ? "border-primary" : "border-border")}>
                  <button type="button" aria-pressed={n > 0} onClick={() => (n ? undefined : plus(e))} className={cn("flex flex-1 flex-col items-center gap-2 px-3 pt-4 pb-3 text-center", !n && "hover:bg-accent")}>
                    <span className={cn("grid size-16 place-items-center rounded-2xl", n ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground")}>
                      <KindIcon kind={e.kind} size={36} />
                    </span>
                    <span className="font-semibold leading-tight">{e.label}</span>
                    <span className="text-xs text-muted-foreground">{e.hint}</span>
                  </button>
                  {n > 0 && (
                    <div className="flex items-center justify-between border-t">
                      <button type="button" aria-label={`One ${e.label} less`} onClick={() => minus(e)} className="grid size-12 place-items-center hover:bg-accent"><Minus size={18} /></button>
                      <span className="tnum text-lg font-semibold" aria-live="polite">{n}</span>
                      <button type="button" aria-label={`One ${e.label} more`} onClick={() => plus(e)} className="grid size-12 place-items-center hover:bg-accent"><Plus size={18} /></button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <section aria-labelledby="grp-other">
        <h2 id="grp-other" className="mb-2 text-lg font-semibold">Something else</h2>
        <form className="flex max-w-lg gap-2" onSubmit={(e) => { e.preventDefault(); void addOther(); }}>
          <Input value={other} maxLength={60} onChange={(e) => setOther(e.target.value)} aria-label="Name of the equipment" placeholder="For example watermaker" />
          <Button type="submit" disabled={!other.trim()}>Add</Button>
        </form>
        <ul className="mt-2 flex flex-wrap gap-2">
          {inst.devices.filter((d) => d.kind === "other" && !d.technical).map((d) => (
            <li key={d.id} className="flex items-center rounded-lg border bg-card pl-3 text-sm">
              {d.name}
              <button type="button" aria-label={`Remove ${d.name}`} onClick={() => void send([{ op: "removeDevice", id: d.id }])} className="grid size-11 place-items-center"><Minus size={16} /></button>
            </li>
          ))}
        </ul>
      </section>
      <Models boat={boat} />
    </div>
  );
}

function Models({ boat }: { boat: Boat }) {
  const ds = boat.inst.devices.filter((d) => !d.technical && d.kind !== "other");
  if (!ds.length) return null;
  return (
    <details className="rounded-xl border bg-card">
      <summary className="flex min-h-12 cursor-pointer items-center px-4 font-medium">Add brand or model (optional)</summary>
      <div className="grid gap-3 p-4 pt-0 sm:grid-cols-2">
        {ds.map((d) => <ModelField key={d.id} boat={boat} d={d} />)}
      </div>
    </details>
  );
}
export function ModelField({ boat, d }: { boat: Boat; d: Device }) {
  const [v, setV] = useState(d.model ?? "");
  useEffect(() => setV(d.model ?? ""), [d.model]);
  const models = EQUIPMENT.find((e) => e.kind === d.kind)?.models ?? [];
  const save = () => (v.trim() || null) !== d.model && void boat.send([{ op: "updateDevice", id: d.id, model: v.trim() || null }]);
  return (
    <label className="grid gap-1 text-sm">
      <span className="text-muted-foreground">{d.name}: brand or model</span>
      <Input value={v} maxLength={100} list={`models-${d.kind}`} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} placeholder={models[0] ? `For example ${models[0]}` : ""} />
      <datalist id={`models-${d.kind}`}>{models.map((m) => <option key={m} value={m} />)}</datalist>
    </label>
  );
}

const keyOf = (i: ImportItem) => `${i.type}/${i.sourceId}`;

/** State of a refresh from Signal K Wiring, shared by the first-run step and the import panel. */
export function useWiringImport(boat: Boat, active: boolean) {
  const [answer, setAnswer] = useState<ImportAnswer | null>(null);
  const [decisions, setDecisions] = useState<Record<string, ImportDecision>>({});
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    const a = await boatApi.importPreview().catch((e: Error): ImportAnswer => ({ available: false, problem: "error", message: e.message }));
    setAnswer(a);
    setBusy(false);
  };
  const enabled = active && boat.wiring;
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled]);
  const items = answer?.available ? answer.preview.items : [];
  const open = items.filter((i) => i.status === "new" || i.status === "duplicate?");
  const undecided = open.filter((i) => i.status === "duplicate?" && !decisions[keyOf(i)]);
  const apply = async (): Promise<boolean> => {
    if (!answer?.available) return true;
    // Answers stay when the list is read again; only those that still fit are sent.
    const valid = Object.fromEntries(open.flatMap((i) => {
      const d = decisions[keyOf(i)];
      return d && (!d.startsWith("same:") || i.candidates.some((c) => `same:${c.id}` === d)) ? [[keyOf(i), d]] : [];
    }));
    const ok = await boat.applyImport(answer.snapshot, valid);
    if (ok) await refresh();
    return ok;
  };
  return { enabled, answer, busy, refresh, open, undecided, decisions, decide: (i: ImportItem, d: ImportDecision) => setDecisions((p) => ({ ...p, [keyOf(i)]: d })), apply };
}
export type WiringImport = ReturnType<typeof useWiringImport>;

export function ImportChoices({ imp }: { imp: WiringImport }) {
  if (!imp.enabled) return null;
  if (!imp.answer) return <LoadingRows rows={2} />;
  if (!imp.answer.available) {
    return imp.answer.problem === "not_installed" ? null : <StatusAlert title="Nothing could be read from Signal K Wiring">{imp.answer.message} Your map is not affected, and you can carry on without it.</StatusAlert>;
  }
  const visible = imp.open.filter((i) => !i.technical);
  const technical = imp.open.length - visible.length;
  if (!visible.length && !technical) return null;
  return (
    <section className="grid gap-3 rounded-xl border-2 border-primary/50 bg-card p-4" aria-label="Found in Signal K Wiring">
      <div>
        <h2 className="text-lg font-semibold">Already recorded on board</h2>
        <p className="text-sm text-muted-foreground">From Signal K Wiring. James reads these records and never changes them. They stay “not confirmed” until you say so.</p>
      </div>
      <ul className="grid gap-2 md:grid-cols-2">
        {visible.map((i) => {
          const d = imp.decisions[keyOf(i)];
          return (
            <li key={keyOf(i)} className="rounded-lg border p-3">
              <label className="flex min-h-11 items-center gap-3">
                {i.status === "new" ? (
                  <input type="checkbox" className="size-6 accent-[var(--primary)]" checked={d !== "skip"} onChange={(e) => imp.decide(i, e.target.checked ? "add" : "skip")} />
                ) : <KindIcon kind={i.kind} />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{i.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{[i.model, i.place, "Signal K Wiring"].filter(Boolean).join(" · ")}</span>
                </span>
              </label>
              {i.status === "duplicate?" && (
                <label className="mt-1 grid gap-1 text-sm">
                  <span className="text-warn">Is this something you already added?</span>
                  <select className={selectClass} value={d ?? ""} onChange={(e) => imp.decide(i, e.target.value as ImportDecision)}>
                    <option value="" disabled>Choose…</option>
                    {i.candidates.map((c) => <option key={c.id} value={`same:${c.id}`}>Yes, it is “{c.name}”</option>)}
                    <option value="add">No, it is another one</option>
                    <option value="skip">Leave it out for now</option>
                  </select>
                </label>
              )}
            </li>
          );
        })}
      </ul>
      {technical > 0 && <p className="text-xs text-muted-foreground">Also {technical} fuses, switches or bus bars. They stay in the background and show only in the detailed diagram.</p>}
      {imp.undecided.length > 0 && <Pill tone="warn" className="justify-self-start">{imp.undecided.length} to answer; left out until then</Pill>}
    </section>
  );
}
