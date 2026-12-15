import { useRef } from "react";
import { formatValue, normalize180, radToDeg } from "@james/marine";
import { useMetric, type MetricView } from "../../lib/hooks";
import { AvailabilityTag, cx } from "../common";

/** Keep rotation continuous (359° → 1° rotates 2°, not −358°). */
function useUnwrapped(deg: number | null): number | null {
  const prev = useRef<number | null>(null);
  if (deg === null) return prev.current;
  if (prev.current === null) prev.current = deg;
  else prev.current = prev.current + normalize180(deg - prev.current);
  return prev.current;
}

const CX = 100;
const CY = 100;
const R = 92;

function polar(angleDeg: number, r: number): [number, number] {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

function arc(from: number, to: number, r: number): string {
  const [x1, y1] = polar(from, r);
  const [x2, y2] = polar(to, r);
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
}

const usable = (m: MetricView) => m.availability === "live" || m.availability === "stale";

/**
 * Graphical wind instrument: bow up, port red / starboard green, apparent wind
 * pointer (solid) and optional true wind pointer (hollow, labelled T). Angles
 * come straight from Signal K (radians, negative = port) — nothing is derived.
 */
export function WindInstrument({ showTrue = true }: { showTrue?: boolean }) {
  const awa = useMetric("environment.wind.angleApparent");
  const aws = useMetric("environment.wind.speedApparent");
  const twa = useMetric("environment.wind.angleTrueWater");
  const tws = useMetric("environment.wind.speedTrue");

  const awaDeg = usable(awa) && awa.value !== null ? normalize180(radToDeg(awa.value)) : null;
  const twaDeg = showTrue && usable(twa) && twa.value !== null ? normalize180(radToDeg(twa.value)) : null;
  const awaRot = useUnwrapped(awaDeg);
  const twaRot = useUnwrapped(twaDeg);
  const awaStale = awa.availability === "stale";
  const side = awaDeg === null ? null : awaDeg < 0 ? "port" : "starboard";
  const awaF = awaDeg === null ? null : formatValue("relativeAngle", awa.value);
  const awsF = usable(aws) ? aws.formatted : null;

  const ticks = [];
  for (let d = 0; d < 360; d += 10) {
    const major = d % 30 === 0;
    const [x1, y1] = polar(d, R - 2);
    const [x2, y2] = polar(d, R - (major ? 12 : 7));
    ticks.push(<line key={d} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--muted-foreground)" strokeWidth={major ? 1.6 : 0.8} opacity={major ? 0.9 : 0.55} />);
  }
  const labels = [30, 60, 90, 120, 150].flatMap((d) => [d, -d]).map((d) => {
    const [x, y] = polar(d, R - 22);
    return (
      <text key={d} x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize="8.5" fontWeight="600" fill="var(--faint)">
        {Math.abs(d)}
      </text>
    );
  });

  return (
    <div
      className="cq relative flex h-full min-h-[220px] flex-col rounded-2xl border border-border bg-card p-2"
      data-widget="wind"
      data-availability={awa.availability}
      aria-label={`Wind instrument. Apparent wind ${awaF ? `${awaF.text} degrees ${side}` : "unavailable"}, ${awsF ? `${awsF.text} knots` : "speed unavailable"}`}
      role="img"
    >
      <div className="flex items-center gap-2 px-1">
        <span className="text-[12px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Wind</span>
        <span className="ml-auto">
          <AvailabilityTag availability={awa.availability} ageSec={awa.ageSec} compact />
        </span>
      </div>
      <div className="relative mx-auto aspect-square w-full max-w-[min(100%,62cqh)] flex-1">
        <svg viewBox="0 0 200 200" className="h-full w-full">
          <circle cx={CX} cy={CY} r={R} fill="var(--muted)" stroke="var(--border-strong)" strokeWidth="1.5" />
          {/* port / starboard halves */}
          <path d={arc(-180, 0, R - 4)} stroke="var(--port)" strokeWidth="3" fill="none" opacity="0.35" />
          <path d={arc(0, 180, R - 4)} stroke="var(--stbd)" strokeWidth="3" fill="none" opacity="0.35" />
          {/* close-hauled sectors */}
          <path d={arc(-60, -20, R - 4)} stroke="var(--port)" strokeWidth="6" fill="none" />
          <path d={arc(20, 60, R - 4)} stroke="var(--stbd)" strokeWidth="6" fill="none" />
          {ticks}
          {labels}
          {/* boat, bow up */}
          <path
            d="M100 52 C 112 66 115 86 113 112 C 112 128 110 140 106 148 L 94 148 C 90 140 88 128 87 112 C 85 86 88 66 100 52 Z"
            fill="var(--accent)"
            stroke="var(--border-strong)"
            strokeWidth="1.5"
          />
          <line x1={CX} y1={58} x2={CX} y2={145} stroke="var(--border)" strokeWidth="1" />
          {/* true wind (hollow) */}
          {twaRot !== null && (
            <g className="wind-rot" style={{ transform: `rotate(${twaRot}deg)`, transformOrigin: "100px 100px" }} opacity={twa.availability === "stale" ? 0.45 : 1}>
              <path d={`M100 ${CY - R + 3} L 107 ${CY - R + 19} L 93 ${CY - R + 19} Z`} fill="none" stroke="var(--true)" strokeWidth="2" />
              <text x="100" y={CY - R + 30} textAnchor="middle" fontSize="8" fontWeight="700" fill="var(--true)">
                T
              </text>
            </g>
          )}
          {/* apparent wind (solid) */}
          {awaRot !== null && (
            <g className="wind-rot" style={{ transform: `rotate(${awaRot}deg)`, transformOrigin: "100px 100px" }} opacity={awaStale ? 0.4 : 1}>
              <path d={`M100 ${CY - R + 1} L 109 ${CY - R + 24} L 91 ${CY - R + 24} Z`} fill={awaStale ? "var(--muted-foreground)" : "var(--primary)"} />
              <line x1="100" y1={CY - R + 24} x2="100" y2={CY - 36} stroke={awaStale ? "var(--muted-foreground)" : "var(--primary)"} strokeWidth="2.5" strokeLinecap="round" />
            </g>
          )}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <div className={cx("tnum font-bold leading-none", side === "port" ? "text-port" : side === "starboard" ? "text-stbd" : "text-faint", awaStale && "text-muted-foreground")} style={{ fontSize: "clamp(1.4rem, 15cqi, 3.6rem)" }}>
            {awaF ? (
              <>
                <span className="mr-0.5 text-[0.5em]">{awaF.qualifier}</span>
                {awaF.text}°
              </>
            ) : (
              "—"
            )}
          </div>
          <div className="mt-1 rounded-md bg-card/80 px-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">AWA</div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1 px-1 pt-1 text-center">
        <Readout label="AWS" m={aws} />
        {showTrue ? <Readout label="TWS" m={tws} tone="true" /> : <Readout label="AWA" m={awa} />}
        {showTrue && (
          <>
            <Readout label="TWA" m={twa} tone="true" />
            <Readout label="AWA" m={awa} />
          </>
        )}
      </div>
    </div>
  );
}

function Readout({ label, m, tone }: { label: string; m: MetricView; tone?: "true" }) {
  const ok = m.availability === "live";
  const f = m.formatted;
  return (
    <div className="flex items-baseline justify-center gap-1.5 rounded-lg bg-muted/60 px-1 py-0.5" data-metric={m.id} data-availability={m.availability}>
      <span className={cx("text-[10px] font-bold tracking-wider", tone === "true" ? "text-true" : "text-muted-foreground")}>{label}</span>
      <span className={cx("tnum text-lg font-semibold", ok ? "text-foreground" : "text-faint", m.availability === "stale" && "line-through")}>
        {f && (ok || m.availability === "stale") ? `${f.qualifier && f.side ? f.qualifier + " " : ""}${f.text}` : "—"}
      </span>
      <span className="text-[10px] text-muted-foreground">{f?.unit ?? (label.endsWith("S") ? "kn" : "°")}</span>
    </div>
  );
}
