/**
 * Small single-series history chart (inline SVG, no chart library).
 * One series per chart, so no legend: the card title names it. The line is the
 * bucket average; the faint band is the bucket min–max. Gaps (no samples, James
 * not running) break the line instead of being drawn as zero.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { HistoryRange, HistorySeries } from "@james/marine";

const H = 132;
const PAD = { l: 34, r: 8, t: 8, b: 22 };

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Values in display units: availability ratios become percent. */
export function displayValues(s: HistorySeries) {
  const k = s.unit === "ratio" ? 100 : 1;
  const f = (a: (number | null)[]) => a.map((v) => (v === null ? null : v * k));
  return { avg: f(s.avg), min: f(s.min), max: f(s.max), unit: s.unit === "ratio" ? "%" : s.unit };
}

function domain(s: HistorySeries, vals: (number | null)[]): [number, number] {
  if (s.unit !== "°C") return [0, 100];
  const nums = vals.filter((v): v is number => v !== null);
  if (!nums.length) return [20, 80];
  const lo = Math.floor((Math.min(...nums) - 5) / 10) * 10;
  const hi = Math.ceil((Math.max(...nums) + 5) / 10) * 10;
  return [Math.max(0, lo), Math.max(lo + 20, hi)];
}

const fmtTime = (t: number, range: HistoryRange) =>
  range === "24h" ? new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : new Date(t).toLocaleDateString([], { day: "numeric", month: "short" });

const fmtVal = (v: number | null, unit: string) => (v === null ? "no data" : `${v.toFixed(unit === "°C" ? 1 : v >= 99.95 || v < 10 ? 1 : 0)}${unit === "°C" ? " °C" : " %"}`);

export function HistoryChart({ series, range, stepSec }: { series: HistorySeries; range: HistoryRange; stepSec: number }) {
  const [wrap, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const v = useMemo(() => displayValues(series), [series]);
  const [lo, hi] = useMemo(() => domain(series, [...v.min, ...v.max]), [series, v]);
  const n = series.t.length;
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (val: number) => PAD.t + ih - ((Math.min(hi, Math.max(lo, val)) - lo) / (hi - lo)) * ih;

  const { line, band, dots } = useMemo(() => {
    let line = "";
    let band = "";
    const dots: number[] = [];
    let seg: number[] = [];
    const flush = () => {
      if (!seg.length) return;
      if (seg.length === 1) dots.push(seg[0]!);
      line += seg.map((i, k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(v.avg[i]!).toFixed(1)}`).join("");
      band += seg.map((i, k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(v.max[i] ?? v.avg[i]!).toFixed(1)}`).join("");
      band += [...seg].reverse().map((i) => `L${x(i).toFixed(1)},${y(v.min[i] ?? v.avg[i]!).toFixed(1)}`).join("") + "Z";
      seg = [];
    };
    for (let i = 0; i < n; i++) {
      if (v.avg[i] === null) flush();
      else seg.push(i);
    }
    flush();
    return { line, band, dots };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, W, lo, hi, n]);

  const ticksY = series.unit === "°C" ? [lo, (lo + hi) / 2, hi] : [0, 50, 100];
  const ticksX = n > 1 ? [0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1] : [];
  const latestIdx = (() => {
    for (let i = n - 1; i >= 0; i--) if (v.avg[i] !== null) return i;
    return -1;
  })();
  const has = latestIdx >= 0;

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round(((px - PAD.l) / iw) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setHover((h) => Math.max(0, Math.min(n - 1, (h ?? latestIdx) + (e.key === "ArrowLeft" ? -1 : 1))));
  };

  const hi_ = hover !== null ? hover : null;
  const tipLeft = hi_ !== null ? Math.min(Math.max(x(hi_) - 70, 0), W - 140) : 0;

  return (
    <div ref={wrap} className="relative">
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby={`${id}-d`}
        tabIndex={0}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={key}
        className="block touch-pan-y select-none outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
      >
        <desc id={`${id}-d`}>
          {series.label}, {range}. {has ? `Latest ${fmtVal(v.avg[latestIdx]!, v.unit)}.` : "No data in this period."} Use the arrow keys to read values.
        </desc>
        {ticksY.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} />
            <text x={PAD.l - 6} y={y(t)} dy="0.32em" textAnchor="end" className="tnum fill-muted-foreground text-[10px]">
              {Math.round(t)}
            </text>
          </g>
        ))}
        {ticksX.map((i, k) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={k === 0 ? "start" : k === ticksX.length - 1 ? "end" : "middle"} className="tnum fill-muted-foreground text-[10px]">
            {fmtTime(series.t[i]!, range)}
          </text>
        ))}
        <path d={band} fill="var(--primary)" fillOpacity={0.12} />
        <path d={line} fill="none" stroke="var(--primary)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {dots.map((i) => (
          <circle key={i} cx={x(i)} cy={y(v.avg[i]!)} r={3} fill="var(--primary)" />
        ))}
        {has && hi_ === null && <circle cx={x(latestIdx)} cy={y(v.avg[latestIdx]!)} r={4} fill="var(--primary)" stroke="var(--card)" strokeWidth={2} />}
        {hi_ !== null && (
          <g pointerEvents="none">
            <line x1={x(hi_)} x2={x(hi_)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--muted-foreground)" strokeWidth={1} />
            {v.avg[hi_] !== null && <circle cx={x(hi_)} cy={y(v.avg[hi_]!)} r={4} fill="var(--primary)" stroke="var(--card)" strokeWidth={2} />}
          </g>
        )}
        {!has && (
          <text x={PAD.l + iw / 2} y={PAD.t + ih / 2} textAnchor="middle" className="fill-muted-foreground text-xs">
            No data in this period
          </text>
        )}
      </svg>
      {hi_ !== null && (
        <div className="pointer-events-none absolute top-0 z-10 w-[140px] rounded-lg border border-border bg-popover px-2.5 py-1.5 text-xs shadow-lg" style={{ left: tipLeft }} role="status">
          <p className="tnum text-sm font-semibold text-foreground">{fmtVal(v.avg[hi_] ?? null, v.unit)}</p>
          {v.avg[hi_] !== null && v.min[hi_] !== v.max[hi_] && (
            <p className="tnum text-muted-foreground">
              {fmtVal(v.min[hi_] ?? null, v.unit)} – {fmtVal(v.max[hi_] ?? null, v.unit)}
            </p>
          )}
          <p className="text-muted-foreground">
            {new Date(series.t[hi_]!).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit", day: range === "24h" ? undefined : "numeric", month: range === "24h" ? undefined : "short" })}
            {" · "}
            {stepSec >= 3600 ? `${stepSec / 3600} h` : `${stepSec / 60} min`} avg
          </p>
        </div>
      )}
    </div>
  );
}

/** Mean of the non-null bucket averages (for "99.2 % available" headlines). */
export function seriesMean(s: HistorySeries): number | null {
  const v = displayValues(s).avg.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export function latestValue(s: HistorySeries): number | null {
  const v = displayValues(s).avg;
  for (let i = v.length - 1; i >= 0; i--) if (v[i] !== null) return v[i]!;
  return null;
}

/** Table view of one series: every non-empty bucket, newest first. */
export function HistoryTable({ series, range }: { series: HistorySeries; range: HistoryRange }) {
  const v = displayValues(series);
  const rows = series.t.map((t, i) => ({ t, avg: v.avg[i]!, min: v.min[i] ?? null, max: v.max[i] ?? null })).filter((r) => r.avg !== null).reverse();
  if (!rows.length) return <p className="py-3 text-sm text-muted-foreground">No data in this period.</p>;
  return (
    <div className="scroll-thin max-h-56 overflow-y-auto">
      <table className="tnum w-full text-xs">
        <thead className="sticky top-0 bg-card text-muted-foreground">
          <tr>
            <th className="py-1 text-left font-medium">{range === "24h" ? "Time" : "Date"}</th>
            <th className="py-1 text-right font-medium">Average</th>
            <th className="py-1 text-right font-medium">Min</th>
            <th className="py-1 text-right font-medium">Max</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.t} className="border-t border-border/50">
              <td className="py-1">{new Date(r.t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
              <td className="py-1 text-right">{fmtVal(r.avg, v.unit)}</td>
              <td className="py-1 text-right">{fmtVal(r.min, v.unit)}</td>
              <td className="py-1 text-right">{fmtVal(r.max, v.unit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
