/** The parts of a boat drawing that Plan and the preview share. */
import { memo, useMemo } from "react";
import { fixtureStrokes, rigLines, sideOutline, stationAt, toView, type BoatTemplate } from "@james/marine/boat";

export type At = (a: number, b: number) => { u: number; v: number };
export const svgPath = (p: { u: number; v: number }[]) => p.map((q) => `${q.u.toFixed(1)},${q.v.toFixed(1)}`).join(" ");

const TONE = { floor: "fill-foreground/6", soft: "fill-muted", furniture: "fill-card", wet: "fill-true/20", none: "fill-none" } as const;
const WEIGHT = { fine: 1.5, normal: 2.5, heavy: 6 } as const;

export const Interior = memo(function Interior({ t, at }: { t: BoatTemplate; at: At }) {
  const strokes = useMemo(() => (t.fixtures ?? []).flatMap((f) => fixtureStrokes(t, f).map((s) => ({ ...s, floor: f.kind === "floor" }))), [t]);
  return (
    <g className="pointer-events-none" aria-hidden data-testid="interior">
      {strokes.map((s, i) => {
        const p = { points: svgPath(s.pts.map(([x, y]) => at(x, y))), strokeWidth: WEIGHT[s.weight], strokeLinejoin: "round" as const, strokeDasharray: s.dashed ? "7 7" : undefined };
        return s.closed ? <polygon key={i} {...p} className={`${TONE[s.tone]} stroke-foreground/55`} /> : <polyline key={i} {...p} fill="none" className={s.floor ? "stroke-foreground/20" : s.weight === "heavy" ? "stroke-foreground/80" : "stroke-foreground/55"} />;
      })}
    </g>
  );
});

/** Hull, deck house, windows, keel and rig from the side. */
export const SideDrawing = memo(function SideDrawing({ t }: { t: BoatTemplate }) {
  const c = t.views.side;
  const at: At = (x, z) => toView(c, x, z);
  const pts = (p: [number, number][]) => svgPath(p.map(([x, z]) => at(x, z)));
  const { keel, mastX, coachroof } = t.hull;
  const rig = rigLines(t);
  const water = at(0, 0).v;
  const roof: [number, number][] | null = t.profile
    ? t.profile.deckhouse
    : coachroof && [[coachroof.x0, stationAt(t, coachroof.x0).sheer], [coachroof.x0 + 0.2, stationAt(t, coachroof.x0).sheer + coachroof.height], [coachroof.x1 - 1.6, stationAt(t, coachroof.x1).sheer + coachroof.height * 0.8], [coachroof.x1, stationAt(t, coachroof.x1).sheer]];
  return (
    <g className="pointer-events-none" aria-hidden>
      {rig?.sails.map((s, i) => <polygon key={i} points={pts(s)} className="fill-foreground/6 stroke-foreground/35" strokeWidth={2} strokeLinejoin="round" />)}
      {rig?.stays.map((s, i) => <polyline key={i} points={pts(s)} fill="none" className="stroke-foreground/50" strokeWidth={2.5} />)}
      {rig ? rig.spars.map((s, i) => <polyline key={i} points={pts(s)} fill="none" className="stroke-foreground/65" strokeWidth={i ? 14 : 12} />) : mastX !== null && <line x1={at(mastX, 0).u} x2={at(mastX, 0).u} y1={0} y2={at(mastX, 1.5).v} className="stroke-foreground/60" strokeWidth={10} />}
      <line x1={0} x2={c.width} y1={water} y2={water} className="stroke-true" strokeWidth={3} strokeDasharray="16 12" />
      {keel && <polygon points={pts([[keel.x0, -0.4], [keel.x1, -0.4], [keel.x1 - 0.3, keel.depth], [keel.x0 + 0.1, keel.depth]])} className="fill-background stroke-foreground/70" strokeWidth={4} strokeLinejoin="round" />}
      {roof && <polyline points={pts(roof)} className="fill-card stroke-foreground/70" strokeWidth={4} strokeLinejoin="round" />}
      <polygon points={pts(sideOutline(t))} className="fill-background stroke-foreground/70" strokeWidth={5} strokeLinejoin="round" />
      {t.profile?.windows.map((w, i) => {
        const p = at(w.x - w.width / 2, w.z + w.height / 2);
        const h = w.height * c.unitsPerMetre;
        return <rect key={i} x={p.u} y={p.v} width={w.width * c.unitsPerMetre} height={h} rx={h / 2} className="fill-true/20 stroke-foreground/60" strokeWidth={2.5} />;
      })}
    </g>
  );
});

/** Drawing units above the normal side view that are needed to show the whole mast. */
export const mastRoom = (t: BoatTemplate): number => (t.rig ? Math.max(0, Math.ceil(-toView(t.views.side, 0, t.rig.mastTop + 0.4).v)) : 0);
