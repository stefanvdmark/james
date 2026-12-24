import { useCallback, useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { fromView, markerFor, topOutline, toView, zoneAtTop, type BoatTemplate, type Installation } from "@james/marine/boat";
import { cn } from "@/lib/utils";
import { Button } from "../../components/common";
import { useMediaQuery } from "../../lib/hooks";
import { Interior, mastRoom, SideDrawing, svgPath as path, type At } from "./BoatDrawing";
import { KindIcon, type Highlight } from "./parts";

export type PlaceTap = { view: "top"; x: number; y: number; zoneId: string | null } | { view: "side"; x: number; z: number };
interface Props {
  inst: Installation;
  template: BoatTemplate;
  selected: string | null;
  highlight: Highlight;
  /** Device being placed; the next tap on a drawing sets its marker. */
  placing: string | null;
  onSelect: (id: string) => void;
  onZone: (zoneId: string) => void;
  onPlace: (t: PlaceTap) => void;
}
type Pt = { u: number; v: number };
const round = (n: number) => Math.round(n * 100) / 100;

/** Same drawing in two views. Metres come from the calibration of each view, never from pixels. */
export function PlanView(p: Props) {
  const phone = useMediaQuery("(max-width: 639px)");
  return (
    <div className="grid gap-4">
      <TopView {...p} upright={phone} />
      <SideView {...p} />
      <p className="text-xs text-muted-foreground"><strong>Approximate layout.</strong> {p.template.accuracyNote} A dashed marker is only a guess from the room; a solid marker was placed by you.</p>
    </div>
  );
}

function useMarkers(inst: Installation, t: BoatTemplate) {
  return useMemo(() => inst.devices.filter((d) => !d.technical).flatMap((d) => {
    const m = markerFor(t, d);
    return m ? [{ d, m }] : [];
  }), [inst, t]);
}

/** Spread guesses that share a room, so they can be tapped. Drawing only; nothing is stored. */
function fan<T extends { m: { tentative: { x: boolean; y: boolean; z: boolean } }; at: Pt }>(list: T[]): (T & { at: Pt })[] {
  const used: Pt[] = list.filter((i) => !i.m.tentative.x).map((i) => i.at);
  return list.map((i) => {
    if (!i.m.tentative.x) return i;
    let at = i.at;
    for (let n = 1; n < 12 && used.some((q) => Math.hypot(q.u - at.u, q.v - at.v) < 52); n++) at = { u: i.at.u + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 54, v: i.at.v + (n > 4 ? 40 : 0) };
    used.push(at);
    return { ...i, at };
  });
}

function svgPoint(e: PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>): Pt {
  const svg = e.currentTarget;
  const r = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM()!.inverse());
  return { u: r.x, v: r.y };
}
const press = (f: () => void) => (e: KeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    f();
  }
};

function Marker({ at, d, tentative, selected, hit, faded, onSelect, passive }: { at: Pt; d: Installation["devices"][number]; tentative: boolean; selected: boolean; hit: boolean; faded: boolean; onSelect: () => void; passive: boolean }) {
  return (
    <g
      role="button" tabIndex={passive ? -1 : 0} aria-label={`${d.name}${tentative ? ", place is a guess" : ""}`} aria-pressed={selected} data-marker={d.id}
      transform={`translate(${at.u} ${at.v})`} className={cn("cursor-pointer outline-none [&:focus-visible>circle]:stroke-ring", faded && "opacity-35", passive && "pointer-events-none")}
      onClick={(e) => { e.stopPropagation(); onSelect(); }} onKeyDown={press(onSelect)}
    >
      <circle r={36} fill="transparent" />
      <circle r={24} className={cn(selected ? "fill-primary stroke-primary" : hit ? "fill-card stroke-warn" : "fill-card stroke-foreground")} strokeWidth={selected || hit ? 5 : 3} strokeDasharray={tentative ? "7 6" : undefined} />
      <g transform="translate(-14 -14)" className={selected ? "text-primary-foreground" : "text-foreground"}><KindIcon kind={d.kind} size={28} /></g>
    </g>
  );
}

function TopView({ inst, template: t, selected, highlight, placing, onSelect, onZone, onPlace, upright }: Props & { upright: boolean }) {
  const c = t.views.top;
  // On a phone the boat is drawn with the bow up: a quarter turn of the finished drawing.
  const back = (q: Pt): Pt => (upright ? { u: c.width - q.v, v: q.u } : q);
  const at: At = useCallback((x, y) => {
    const q = toView(c, x, y);
    return upright ? { u: q.v, v: c.width - q.u } : q;
  }, [c, upright]);
  const w = upright ? c.height : c.width;
  const h = upright ? c.width : c.height;
  const markers = useMarkers(inst, t).map((i) => ({ ...i, at: at(i.m.x, i.m.y) }));
  const [zoneHover, setZoneHover] = useState<string | null>(null);
  const zoneOf = inst.devices.find((d) => d.id === (placing ?? selected))?.location?.zoneId;
  const bow = at(t.dimensions.length, 0);
  const active = highlight.devices.size > 0;
  const clip = useId();
  const furnished = Boolean(t.fixtures?.length);
  const hull = path(topOutline(t).map(([x, y]) => at(x, y)));
  return (
    <figure className="rounded-xl border bg-card p-3">
      <figcaption className="mb-2 flex items-baseline justify-between text-sm"><span className="font-semibold">From above</span><span className="text-xs text-muted-foreground">Bow {upright ? "at the top" : "to the right"}</span></figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} className={cn("mx-auto block w-full", upright && "max-w-[330px]", placing && "cursor-crosshair")} data-testid="plan-top" role="group" aria-label="Plan from above"
        onClick={(e) => {
          if (!placing) return;
          const q = back(svgPoint(e));
          const m = fromView(c, q.u, q.v);
          onPlace({ view: "top", x: round(m.u), y: round(m.v), zoneId: zoneAtTop(t, m.u, m.v)?.id ?? null });
        }}>
        <defs><clipPath id={clip}><polygon points={hull} /></clipPath></defs>
        <polygon points={hull} className="fill-background" />
        <Interior t={t} at={at} />
        {[...t.zones].sort((a, b) => (b.box.x1 - b.box.x0) * (b.box.y1 - b.box.y0) - (a.box.x1 - a.box.x0) * (a.box.y1 - a.box.y0)).map((z) => {
          const a = at(z.box.x0, z.box.y0);
          const b = at(z.box.x1, z.box.y1);
          const on = zoneOf === z.id || zoneHover === z.id;
          const bw = Math.abs(b.u - a.u);
          const words = z.label.replace(", ", " ").split(" ");
          const lines = z.id === "mast" ? [] : bw < 150 || words.length > 2 ? words : [z.label];
          const cx = (a.u + b.u) / 2;
          const cy = (a.v + b.v) / 2;
          return (
            <g key={z.id} role="button" tabIndex={placing ? -1 : 0} aria-label={z.label} data-zone={z.id} className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-ring" onPointerEnter={() => setZoneHover(z.id)} onPointerLeave={() => setZoneHover(null)} onClick={() => !placing && onZone(z.id)} onKeyDown={press(() => onZone(z.id))}>
              <rect x={Math.min(a.u, b.u)} y={Math.min(a.v, b.v)} width={bw} height={Math.abs(b.v - a.v)} rx={12} clipPath={z.box.x0 < 0 ? undefined : `url(#${clip})`} className={cn(on ? "fill-primary/25 stroke-primary" : furnished ? "fill-primary/0 stroke-primary/25" : "fill-primary/8 stroke-primary/50")} strokeWidth={3} strokeDasharray={furnished && !on ? "4 10" : undefined} />
              {lines.map((l, i) => <text key={i} x={cx} y={cy + (i - (lines.length - 1) / 2) * 23 + 7} textAnchor="middle" fontSize={20} className="pointer-events-none fill-foreground stroke-background font-medium select-none" strokeWidth={6} strokeLinejoin="round" paintOrder="stroke">{l}</text>)}
            </g>
          );
        })}
        <polygon points={hull} fill="none" className="pointer-events-none stroke-foreground/70" strokeWidth={5} strokeLinejoin="round" />
        {t.hull.mastX !== null && <circle cx={at(t.hull.mastX, 0).u} cy={at(t.hull.mastX, 0).v} r={10} className="pointer-events-none fill-foreground/60" />}
        <text x={upright ? bow.u : w - 4} y={upright ? bow.v - 12 : bow.v - 44} textAnchor={upright ? "middle" : "end"} fontSize={22} fontWeight={700} className="fill-foreground">Bow</text>
        <text x={upright ? 34 : 200} y={upright ? h - 14 : 26} fontSize={20} textAnchor="middle" className="fill-port">Port</text>
        <text x={upright ? w - 4 : 200} y={h - 14} fontSize={20} textAnchor={upright ? "end" : "middle"} className="fill-stbd">Starboard</text>
        {fan(markers).map(({ d, m, at: q }) => (
          <Marker key={d.id} d={d} at={q} tentative={m.tentative.x || m.tentative.y} selected={(placing ?? selected) === d.id} hit={highlight.devices.has(d.id)} faded={active && !highlight.devices.has(d.id) && selected !== d.id} passive={placing !== null} onSelect={() => onSelect(d.id)} />
        ))}
      </svg>
    </figure>
  );
}

function SideView({ inst, template: t, selected, highlight, placing, onSelect, onPlace }: Props) {
  const c = t.views.side;
  const at = (x: number, z: number) => toView(c, x, z);
  const markers = useMarkers(inst, t).map((i) => ({ ...i, at: at(i.m.x, i.m.z) }));
  const active = highlight.devices.size > 0;
  const [rig, setRig] = useState(false);
  const room = mastRoom(t);
  const up = rig ? room : 0;
  return (
    <figure className="rounded-xl border bg-card p-3">
      <figcaption className="mb-2 flex items-baseline justify-between text-sm"><span className="font-semibold">From the side</span><span className="text-xs text-muted-foreground">Bow to the right; the line is the water</span></figcaption>
      {room > 0 && <Button className="mb-2" aria-pressed={rig} onClick={() => setRig(!rig)}>{rig ? "Show the hull only" : "Show the whole mast"}</Button>}
      <div className="scroll-thin overflow-x-auto">
        <svg viewBox={`0 ${-up} ${c.width} ${c.height + up}`} className={cn("mx-auto block w-full", rig ? "max-w-md" : "min-w-[640px]", placing && "cursor-crosshair")} data-testid="plan-side" role="group" aria-label="Plan from the side"
          onClick={(e) => {
            if (!placing) return;
            const q = svgPoint(e);
            const m = fromView(c, q.u, q.v);
            onPlace({ view: "side", x: round(m.u), z: round(m.v) });
          }}>
          <SideDrawing t={t} />
          <text x={c.width - 8} y={at(0, 1.75).v} textAnchor="end" fontSize={22} fontWeight={700} className="fill-foreground">Bow</text>
          {fan(markers).map(({ d, m, at: q }) => (
            <Marker key={d.id} d={d} at={q} tentative={m.tentative.x || m.tentative.z} selected={(placing ?? selected) === d.id} hit={highlight.devices.has(d.id)} faded={active && !highlight.devices.has(d.id) && selected !== d.id} passive={placing !== null} onSelect={() => onSelect(d.id)} />
          ))}
        </svg>
      </div>
    </figure>
  );
}
