import { useEffect, useState } from "react";
import { RefreshCw, Undo2 } from "lucide-react";
import type { TellResult } from "@james/marine/boat";
import { Button, KeyValue, Sheet, StatusAlert } from "../../components/common";
import { boatApi } from "../../lib/boatApi";
import { ImportChoices, type WiringImport } from "./Equipment";
import { NoticeBar } from "./NoticeBar";
import type { Boat } from "./useBoat";

const EXAMPLES = ["The inverter is under the chart table", "The cameras use Starlink for internet but have their own power supply", "We have five solar panels on the arch"];

export function TellSheet({ boat, open, onClose }: { boat: Boat; open: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [result, setResult] = useState<TellResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async (t: string, c: Record<string, string>) => {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      setResult(await boatApi.tell(boat.dataset, t, c));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const change = (t: string) => {
    setText(t);
    setResult(null);
    setChoices({});
    setDone(false);
  };
  const apply = async () => {
    if (!result || result.status === "clarify") return;
    if (await boat.send(result.ops, { source: "text", say: "Saved what you told James." })) {
      change("");
      setDone(true);
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Tell James" description={boat.tellLabel}>
      {boat.notice?.tone === "warn" && <NoticeBar boat={boat} inline />}
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void ask(text, choices); }}>
        <p className="text-sm text-muted-foreground">Write in English what is where, or what depends on what. This is a simple text reader, not an AI. Nothing leaves the boat, and nothing changes until you agree.</p>
        <textarea aria-label="What do you want to tell James?" value={text} maxLength={500} rows={3} onChange={(e) => change(e.target.value)} className="rounded-md border border-input bg-transparent p-3 text-base" placeholder={EXAMPLES[0]} />
        <Button type="submit" variant="primary" disabled={!text.trim() || busy}>Show me the change</Button>
        {!text && !done && (
          <div className="grid gap-2">
            <p className="text-sm font-medium">For example</p>
            {EXAMPLES.map((e) => <Button key={e} className="h-auto min-h-11 justify-start whitespace-normal py-2 text-left" onClick={() => change(e)}>{e}</Button>)}
          </div>
        )}
        {error && <StatusAlert tone="warn" title={error} />}
        {done && <StatusAlert tone="ok" title="Saved on your map"><Button className="mt-2" onClick={() => void boat.undo().then(() => setDone(false))}><Undo2 size={16} /> Undo</Button></StatusAlert>}
        {result?.status === "clarify" && (
          <StatusAlert title={result.question}>
            <div className="mt-2 flex flex-wrap gap-2">
              {result.options.map((o) => <Button key={o.choice} onClick={() => { const c = { ...choices, [result.phrase]: o.choice }; setChoices(c); void ask(text, c); }}>{o.label}</Button>)}
            </div>
          </StatusAlert>
        )}
        {result?.status === "proposal" && (
          <section className="grid gap-3 rounded-xl border-2 border-primary/50 p-4" aria-label="Proposed change">
            <h3 className="font-semibold">James would change this</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm">{result.summary.map((s) => <li key={s}>{s}</li>)}</ul>
            {result.replaces.length > 0 && <p className="text-sm">No longer true: {result.replaces.join("; ")}.</p>}
            {result.notUnderstood.length > 0 && <p className="text-sm text-warn">Not understood, so left out: “{result.notUnderstood.join("”, “")}”.</p>}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => void apply()}>Yes, change it</Button>
              <Button onClick={() => setResult(null)}>No</Button>
            </div>
          </section>
        )}
        {result?.status === "note" && (
          <StatusAlert title="No change made">
            <p>{result.message}</p>
            {text.trim() && <Button className="mt-2" onClick={() => void apply()}>Save it as a note</Button>}
          </StatusAlert>
        )}
      </form>
    </Sheet>
  );
}

export function ImportSheet({ boat, imp, open, onClose }: { boat: Boat; imp: WiringImport; open: boolean; onClose: () => void }) {
  const [side, setSide] = useState<"port" | "starboard" | "">("");
  const [z, setZ] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (open) setSaved(false);
  }, [open]);
  const unaligned = boat.inst.devices.some((d) => d.position?.frame === "unknown") || boat.inst.cables.some((c) => c.frame === "unknown" && c.rawRoute.length > 0);
  const a = imp.answer;
  const p = a?.available ? a.preview : null;
  const height = /^-?\d+([.,]\d+)?$/.test(z.trim()) ? Number(z.replace(",", ".")) : null;
  return (
    <Sheet open={open} onClose={onClose} title="Signal K Wiring" description="Records that James reads and never changes">
      {boat.notice?.tone === "warn" && <NoticeBar boat={boat} inline />}
      <div className="grid gap-5">
        <p className="text-sm text-muted-foreground">What you change in My Boat is saved in James only. It is not written back to Signal K Wiring.</p>
        <Button onClick={() => void imp.refresh()} disabled={imp.busy}><RefreshCw size={16} /> Check for changes</Button>
        {boat.inst.lastImportAt && <p className="text-xs text-muted-foreground">Last saved {new Date(boat.inst.lastImportAt).toLocaleString()}</p>}
        {a && !a.available && a.problem === "not_installed" && <StatusAlert title={a.message}>My Boat works without it.</StatusAlert>}
        <ImportChoices imp={imp} />
        {p && (
          <>
            {p.conflicts.length > 0 && <StatusAlert tone="warn" title="Changed in both places"><ul className="list-disc pl-4">{p.conflicts.map((c) => <li key={c.deviceId + c.field}>{c.name}: you have “{c.mine ?? "nothing"}”, Signal K Wiring has “{c.theirs ?? "nothing"}”. Your version stays.</li>)}</ul></StatusAlert>}
            {p.missing.length > 0 && <StatusAlert title="No longer in Signal K Wiring">{p.missing.map((m) => m.name).join(", ")}. James keeps {p.missing.length === 1 ? "it" : "them"} on your map.</StatusAlert>}
            <dl>
              <KeyValue label="Already on your map">{p.items.filter((i) => i.status === "linked").length}</KeyValue>
              {p.cables && <KeyValue label="Recorded cables">{p.cables.total}</KeyValue>}
              {p.cables && p.cables.unknownConductors > 0 && <KeyValue label="Cables with unknown contents">{p.cables.unknownConductors}</KeyValue>}
            </dl>
            {p.warnings.map((w) => <p key={w} className="text-xs text-muted-foreground">{w}</p>)}
            <Button variant="primary" onClick={() => void imp.apply().then(setSaved)}>Update my map</Button>
            {saved && <StatusAlert tone="ok" title="Your map is up to date" />}
          </>
        )}
        {unaligned && (
          <form className="grid gap-3 rounded-xl border p-4" onSubmit={(e) => { e.preventDefault(); if (side) void boat.send([{ op: "alignImported", yPositive: side, zAboveWaterline: height }], { say: "Imported positions are lined up." }); }}>
            <h3 className="font-semibold">Line up imported positions</h3>
            <p className="text-sm text-muted-foreground">Signal K Wiring measures from the stern, but does not say which side counts as plus. Pick something you know the side of and look at its number there.</p>
            <fieldset className="grid gap-1"><legend className="mb-1 text-sm font-medium">Numbers above zero are on</legend>
              {(["port", "starboard"] as const).map((s) => <label key={s} className="flex min-h-11 items-center gap-3"><input type="radio" name="yside" className="size-5 accent-[var(--primary)]" checked={side === s} onChange={() => setSide(s)} /> {s === "port" ? "Port (left, facing forward)" : "Starboard (right, facing forward)"}</label>)}
            </fieldset>
            <label className="grid gap-1 text-sm">Height zero is this many metres above the waterline (leave empty if you do not know)
              <input value={z} inputMode="decimal" maxLength={6} onChange={(e) => setZ(e.target.value)} className="h-11 rounded-md border border-input bg-transparent px-3 text-base" />
            </label>
            <Button type="submit" disabled={!side || (z.trim() !== "" && height === null)}>Line up</Button>
          </form>
        )}
      </div>
    </Sheet>
  );
}

export function HistorySheet({ boat, open, onClose }: { boat: Boat; open: boolean; onClose: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <Sheet open={open} onClose={onClose} title="Changes" description="Every change can be undone">
      <NoticeBar boat={boat} inline />
      {boat.history.length === 0 && <p className="text-sm text-muted-foreground">No changes yet.</p>}
      <ul className="grid gap-2">
        {boat.history.map((h) => (
          <li key={h.id} className="flex items-center gap-3 rounded-lg border p-3">
            <span className="min-w-0 flex-1">
              <span className="block text-sm">{h.summary}</span>
              <span className="block text-xs text-muted-foreground">{new Date(h.at).toLocaleString()}{h.client ? ` · ${h.client}` : ""}</span>
            </span>
            {!h.undone && <Button onClick={() => void boat.undo(h.id)} aria-label={`Undo: ${h.summary}`}><Undo2 size={16} /> Undo</Button>}
          </li>
        ))}
      </ul>
      <div className="mt-8 border-t pt-4">
        {asking ? (
          <StatusAlert tone="warn" title="Start again with an empty map?">
            <p>{boat.dataset === "demo" ? "The example goes back to how it was." : "James keeps a copy of the current map on the boat computer. Restoring it takes someone with access to that computer."}</p>
            <div className="mt-2 flex gap-2"><Button variant="danger" onClick={() => void boat.reset().then(() => { setAsking(false); onClose(); })}>Start again</Button><Button onClick={() => setAsking(false)}>Cancel</Button></div>
          </StatusAlert>
        ) : <Button variant="ghost" onClick={() => setAsking(true)}>Start again…</Button>}
      </div>
    </Sheet>
  );
}
