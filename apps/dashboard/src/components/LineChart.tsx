import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export interface LineChartProps {
  title: string;
  /** [timestamp ms, value or null for a gap] */
  points: [number, number | null][];
  format: (v: number) => string;
  /** Fixed y-domain (e.g. 0..100 for percentages); otherwise derived from data. */
  yDomain?: [number, number];
  /** Include zero in the derived domain (for quantities like power). */
  includeZero?: boolean;
  height?: number;
}

const W = 440;
const PAD = { top: 10, right: 10, bottom: 24, left: 50 };

function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  // Extend until the top tick is at or above the maximum so the line never runs above the grid.
  for (let v = start; ticks.length === 0 || ticks[ticks.length - 1]! < max - step * 0.001; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/**
 * Single-series time chart: 2px line, hairline grid, crosshair + tooltip on hover
 * and keyboard (arrow keys), gaps for missing/stale samples and a table view.
 */
export function LineChart({ title, points, format, yDomain, includeZero, height = 180 }: LineChartProps) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const H = height;
  const values = points.map((p) => p[1]).filter((v): v is number => v !== null);

  const geo = useMemo(() => {
    if (points.length < 2 || values.length === 0) return null;
    const t0 = points[0]![0];
    const t1 = points[points.length - 1]![0];
    let lo = yDomain ? yDomain[0] : Math.min(...values);
    let hi = yDomain ? yDomain[1] : Math.max(...values);
    if (!yDomain && includeZero) {
      lo = Math.min(lo, 0);
      hi = Math.max(hi, 0);
    }
    const ticks = niceTicks(lo, hi);
    lo = Math.min(lo, ticks[0]!);
    hi = Math.max(hi, ticks[ticks.length - 1]!);
    const x = (t: number) => PAD.left + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo || 1)) * (H - PAD.top - PAD.bottom);
    // Split into segments at gaps so stale/missing data is never interpolated.
    const segments: string[] = [];
    let cur = "";
    for (const [t, v] of points) {
      if (v === null) {
        if (cur) segments.push(cur);
        cur = "";
        continue;
      }
      cur += `${cur ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
    }
    if (cur) segments.push(cur);
    const xTicks = [t0, t0 + (t1 - t0) / 2, t1];
    return { x, y, ticks, segments, xTicks, lo, hi };
  }, [points, values, yDomain, includeZero, H]);

  if (!geo) {
    return (
      <div className="j-chart">
        <p className="j-empty">Not enough data for “{title}” yet.</p>
      </div>
    );
  }

  const nearest = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect();
    const sx = ((clientX - rect.left) / rect.width) * W;
    let best = 0;
    let bestD = Infinity;
    points.forEach(([t], i) => {
      const d = Math.abs(geo.x(t) - sx);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };
  const onMove = (e: PointerEvent<SVGRectElement>) => setHover(nearest(e.clientX));
  const onKey = (e: KeyboardEvent<SVGRectElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const last = points.length - 1;
      setHover((h) => {
        const base = h ?? last;
        if (e.key === "Home") return 0;
        if (e.key === "End") return last;
        return Math.max(0, Math.min(last, base + (e.key === "ArrowLeft" ? -1 : 1)));
      });
    }
  };
  const hp = hover !== null ? points[hover] : null;
  const latest = [...points].reverse().find((p) => p[1] !== null);

  return (
    <div className="j-chart">
      <div className="j-chart-frame">
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${id}-desc`}>
          <desc id={`${id}-desc`}>
            {title}, {clock(points[0]![0])} to {clock(points[points.length - 1]![0])}.{" "}
            {latest ? `Latest value ${format(latest[1]!)}.` : "No current value."} Use the arrow keys to read values, or open the
            data table.
          </desc>
          {geo.ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={geo.y(t)} y2={geo.y(t)} stroke="var(--j-grid)" strokeWidth={1} />
              <text x={PAD.left - 8} y={geo.y(t) + 4} textAnchor="end" fontSize="12" fill="var(--j-ink-muted)">
                {format(t)}
              </text>
            </g>
          ))}
          {geo.xTicks.map((t, i) => (
            <text
              key={i}
              x={geo.x(t)}
              y={H - 6}
              textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}
              fontSize="12"
              fill="var(--j-ink-muted)"
            >
              {clock(t)}
            </text>
          ))}
          {geo.segments.map((d, i) => (
            <path key={i} d={d} fill="none" stroke="var(--j-teal-600)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {hp && (
            <g aria-hidden="true">
              <line x1={geo.x(hp[0])} x2={geo.x(hp[0])} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--j-ink-faint)" strokeWidth={1} />
              {hp[1] !== null && (
                <circle cx={geo.x(hp[0])} cy={geo.y(hp[1])} r={5} fill="var(--j-teal-600)" stroke="var(--j-surface)" strokeWidth={2} />
              )}
            </g>
          )}
          <rect
            className="j-chart-hit"
            x={PAD.left}
            y={0}
            width={W - PAD.left - PAD.right}
            height={H}
            fill="transparent"
            tabIndex={0}
            aria-label={`${title}: chart cursor. Use left and right arrow keys.`}
            onPointerMove={onMove}
            onPointerDown={onMove}
            onPointerLeave={() => setHover(null)}
            onFocus={() => setHover((h) => h ?? points.length - 1)}
            onBlur={() => setHover(null)}
            onKeyDown={onKey}
          />
        </svg>
      </div>
      {hp && (
        <div className="j-chart-tip" style={{ left: `${(geo.x(hp[0]) / W) * 100}%` }} role="status">
          <strong>{hp[1] === null ? "No fresh reading" : format(hp[1])}</strong>
          <br />
          <span className="j-key" />
          {clock(hp[0])}
        </div>
      )}
      <details className="j-chart-table">
        <summary>Show data table</summary>
        <div className="j-chart-scroll">
          <table>
            <caption className="j-sr-only">{title}</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map(([t, v]) => (
                <tr key={t}>
                  <td>{new Date(t).toLocaleTimeString("en-GB")}</td>
                  <td>{v === null ? "no fresh reading" : format(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
