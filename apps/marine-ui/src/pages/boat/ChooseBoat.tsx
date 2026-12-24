import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Search } from "lucide-react";
import { templateImpact, toView, topOutline, type BoatTemplate, type CatalogueMatch, type Op } from "@james/marine/boat";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button, StatusAlert } from "../../components/common";
import { boatApi } from "../../lib/boatApi";
import { Interior, mastRoom, SideDrawing, svgPath, type At } from "./BoatDrawing";
import type { Boat } from "./useBoat";

/** Drawing of a template: from above and from the side, bow to the right. */
export function PlanThumb({ t }: { t: BoatTemplate }) {
  const { top, side } = t.views;
  const at: At = useCallback((x, y) => toView(t.views.top, x, y), [t]);
  const up = mastRoom(t);
  return (
    <div className={cn("grid items-center gap-4", up > 0 && "sm:grid-cols-[2fr_1fr]")} role="img" aria-label={`Drawing of ${t.model} from above and from the side, bow to the right`}>
      <svg viewBox={`0 0 ${top.width} ${top.height}`} className="w-full" aria-hidden>
        <polygon points={svgPath(topOutline(t).map(([x, y]) => at(x, y)))} className="fill-background stroke-foreground/70" strokeWidth={5} strokeLinejoin="round" />
        <Interior t={t} at={at} />
        {!t.fixtures?.length && t.zones.filter((z) => z.id !== "mast" && z.id !== "stern").map((z) => {
          const a = at(z.box.x0, z.box.y1);
          const b = at(z.box.x1, z.box.y0);
          return <rect key={z.id} x={a.u} y={a.v} width={b.u - a.u} height={b.v - a.v} rx={10} className="fill-primary/10 stroke-primary/60" strokeWidth={3} />;
        })}
      </svg>
      <svg viewBox={`0 ${-up} ${side.width} ${side.height + up}`} className={cn("w-full", up > 0 && "mx-auto max-w-56")} aria-hidden><SideDrawing t={t} /></svg>
    </div>
  );
}

export function ChooseBoat({ boat, onDone, changing }: { boat: Boat; onDone: () => void; changing?: boolean }) {
  const { inst } = boat;
  const [name, setName] = useState(inst.vessel.name);
  const [model, setModel] = useState(inst.vessel.modelText ?? "");
  const [year, setYear] = useState(inst.vessel.year ? String(inst.vessel.year) : "");
  const [matches, setMatches] = useState<CatalogueMatch[] | null>(null);
  const [preview, setPreview] = useState<{ t: BoatTemplate; match: CatalogueMatch | null } | null>(null);
  const [noOther, setNoOther] = useState(false);
  const y = /^\d{4}$/.test(year) ? Number(year) : null;

  useEffect(() => {
    if (model.trim().length < 2) return setMatches(null);
    let alive = true;
    const t = window.setTimeout(() => boatApi.search(model, y).then((r) => alive && setMatches(r.matches), () => alive && setMatches([])), 200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [model, y]);

  const details = (): Op[] => [{ op: "setVessel", ...(name.trim() ? { name: name.trim() } : {}), modelText: model.trim() || null, year: y }];
  const open = async (m: CatalogueMatch) => {
    setNoOther(false);
    setPreview({ t: await boatApi.template(m.template.id, m.template.version), match: m });
  };
  const finish = async (ops: Op[]) => {
    if (await boat.send([...details(), ...ops])) onDone();
  };
  const pickDrawing = (t: BoatTemplate, certainty: "confirmed" | "unsure") => finish([{ op: "chooseTemplate", template: { id: t.id, version: t.version }, certainty }]);
  const pickGeneral = async () => {
    const t = await boatApi.generic().catch(() => null);
    await finish(t ? [{ op: "chooseTemplate", template: { id: t.id, version: t.version }, certainty: "unsure" }] : [{ op: "chooseTemplate", template: null }]);
  };
  const others = (matches ?? []).filter((m) => m.template.id !== preview?.t.id);
  const impact = changing && preview ? templateImpact(inst, preview.t) : null;

  return (
    <div className="mx-auto grid max-w-3xl gap-5">
      <div className="grid gap-4 sm:grid-cols-[1fr_1.4fr_8rem]">
        <div className="grid gap-1.5">
          <Label htmlFor="boat-name">Boat name</Label>
          <Input id="boat-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="boat-model">Make and model</Label>
          <Input id="boat-model" value={model} maxLength={100} placeholder="For example Bavaria 39 Cruiser" autoComplete="off" onChange={(e) => { setModel(e.target.value); setPreview(null); }} />
        </div>
        {(matches?.length || inst.vessel.year) ? (
          <div className="grid gap-1.5">
            <Label htmlFor="boat-year">Year (optional)</Label>
            <Input id="boat-year" value={year} inputMode="numeric" maxLength={4} onChange={(e) => { setYear(e.target.value.replace(/\D/g, "")); setPreview(null); }} />
          </div>
        ) : null}
      </div>

      {!preview && matches && matches.length > 0 && (
        <ul className="grid gap-2" aria-label="Matching boats">
          {matches.map((m) => (
            <li key={m.template.id}>
              <button type="button" onClick={() => void open(m)} className="flex min-h-14 w-full items-center gap-3 rounded-lg border bg-card px-4 py-2 text-left hover:bg-accent">
                <Search size={18} className="shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{m.template.model}</span>
                  <span className="block text-sm text-muted-foreground">{[m.template.variant, m.template.years && `from ${m.template.years.from}`].filter(Boolean).join(" · ")}</span>
                  {m.reason && <span className="block text-sm text-warn">{m.reason}</span>}
                </span>
                <ArrowRight size={18} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!preview && matches && matches.length === 0 && (
        <StatusAlert title="James has no drawing of this boat yet">
          <p>That is fine: you can use a general outline, and everything else works the same.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button onClick={() => void boat.send([{ op: "requestModel", model: model.trim(), variant: null }], { say: "Saved on board. James keeps only the model name with this request." })} disabled={inst.modelRequests.some((r) => r.model.toLowerCase() === model.trim().toLowerCase())}>
              {inst.modelRequests.some((r) => r.model.toLowerCase() === model.trim().toLowerCase()) ? "Request saved on board" : "Remember that I want this drawing"}
            </Button>
          </div>
        </StatusAlert>
      )}

      {preview && (
        <section className="grid gap-4 rounded-xl border bg-card p-4" aria-label="Boat preview">
          <div>
            <h2 className="text-lg font-semibold">Does this look like your boat?</h2>
            <p className="text-sm text-muted-foreground">{[preview.t.model, preview.t.variant].filter(Boolean).join(", ")}</p>
          </div>
          <PlanThumb t={preview.t} />
          <p className="text-xs text-muted-foreground"><strong>Approximate layout.</strong> {preview.t.accuracyNote}</p>
          {preview.match?.reason && <StatusAlert tone="warn" title={preview.match.reason} />}
          {impact && (
            <StatusAlert title={`All ${impact.keep} items stay on your map`}>
              {impact.unresolvedZones.length > 0 && <p>Places to choose again: {impact.unresolvedZones.map((d) => d.name).join(", ")}.</p>}
              {impact.markersToReview.length > 0 && <p>Markers to check on the new drawing: {impact.markersToReview.map((d) => d.name).join(", ")}.</p>}
            </StatusAlert>
          )}
          {noOther && <StatusAlert title="There is only one layout of this boat so far">You can use a general outline instead.</StatusAlert>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void pickDrawing(preview.t, "confirmed")}>Yes, this is my boat</Button>
            <Button onClick={() => (others[0] ? void open(others[0]) : setNoOther(true))}>Different layout</Button>
            <Button onClick={() => void pickDrawing(preview.t, "unsure")}>I’m not sure</Button>
          </div>
        </section>
      )}

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void pickGeneral()}>Use a general outline</Button>
        <Button variant="ghost" onClick={() => void finish([{ op: "chooseTemplate", template: null }])}>Continue without a drawing</Button>
      </div>
    </div>
  );
}
