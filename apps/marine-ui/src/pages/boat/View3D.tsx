/** Rotatable cutaway. This file and three.js load only when the 3D view is opened. */
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { CABIN_FLOOR, FIXTURE_HEIGHT, insideHull, isActive, markerFor, rigLines, stationAt, toScene, type BoatTemplate, type Installation } from "@james/marine/boat";
import { cn } from "@/lib/utils";
import { IconButton, StatusAlert } from "../../components/common";
import { usePrefs } from "../../lib/prefs";
import { KindIcon, touches, type Highlight } from "./parts";

interface Props {
  inst: Installation;
  template: BoatTemplate;
  selected: string | null;
  highlight: Highlight;
  onSelect: (id: string) => void;
}
type Stage = { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; items: THREE.Group; render: () => void; home: () => void };

const RINGS = 32;
const RIBS = 22;
/** Hull surface from the same stations as the 2D outlines. */
function hullGeometry(t: BoatTemplate): THREE.BufferGeometry {
  const L = t.hull.stations[t.hull.stations.length - 1]!.x;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= RINGS; i++) {
    const s = stationAt(t, (L * i) / RINGS);
    for (let j = 0; j <= RIBS; j++) {
      const a = (Math.PI * j) / RIBS;
      const y = s.halfBeam * Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.7;
      pos.push(...toScene({ x: s.x, y, z: s.sheer - (s.sheer - s.bottom) * Math.sin(a) ** 0.8 }));
      if (i < RINGS && j < RIBS) {
        const k = i * (RIBS + 1) + j;
        idx.push(k, k + 1, k + RIBS + 1, k + 1, k + RIBS + 2, k + RIBS + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
/** A room, kept inside the hull so that the picture reads as a boat. */
function zoneGeometry(t: BoatTemplate, b: BoatTemplate["zones"][number]["box"]): THREE.BufferGeometry {
  const N = 8;
  const ribs = Array.from({ length: N + 1 }, (_, i) => {
    const x = b.x0 + ((b.x1 - b.x0) * i) / N;
    const s = stationAt(t, x);
    const w = s.halfBeam * 0.94;
    const y0 = Math.max(-w, Math.min(w, b.y0));
    const y1 = Math.max(-w, Math.min(w, b.y1));
    const z0 = Math.min(b.z1 - 0.1, Math.max(b.z0, s.bottom + (s.sheer - s.bottom) * 0.3));
    return [[y0, z0], [y1, z0], [y1, b.z1], [y0, b.z1]].map(([y, z]) => toScene({ x, y: y!, z: z! }));
  });
  const idx: number[] = [0, 1, 2, 0, 2, 3, 4 * N, 4 * N + 2, 4 * N + 1, 4 * N, 4 * N + 3, 4 * N + 2];
  for (let i = 0; i < N; i++) for (let j = 0; j < 4; j++) {
    const a = 4 * i + j;
    const c = 4 * i + ((j + 1) % 4);
    idx.push(a, a + 4, c, c, a + 4, c + 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(ribs.flat(2), 3));
  g.setIndex(idx);
  return g;
}
/** Inside of the hull at a point, for the same curve as hullGeometry. */
function hullHeightAt(t: BoatTemplate, x: number, y: number): number {
  const s = stationAt(t, x);
  const cos = Math.min(1, Math.abs(y) / Math.max(0.05, s.halfBeam)) ** (1 / 0.7);
  return s.sheer - (s.sheer - s.bottom) * Math.sqrt(1 - cos * cos) ** 0.8;
}

/** Furniture as low solids and bulkheads as see-through walls, all standing on the cabin floor. */
function interior(t: BoatTemplate, ink: THREE.Color, tint: THREE.Color): THREE.Object3D[] {
  const wood = new THREE.MeshStandardMaterial({ color: tint, transparent: true, opacity: 0.3, roughness: 0.9, side: THREE.DoubleSide, depthWrite: false });
  const wall = new THREE.MeshBasicMaterial({ color: ink, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false });
  const ink3 = new THREE.LineBasicMaterial({ color: ink, transparent: true, opacity: 0.45 });
  return (t.fixtures ?? []).flatMap((f): THREE.Object3D[] => {
    const height = FIXTURE_HEIGHT[f.kind];
    if (f.kind === "bulkhead") {
      return f.shape.slice(1).map((b, i) => {
        const a = f.shape[i]!;
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute([[a, 0], [b, 0], [b, height!], [a, height!]].flatMap(([p, h]) => toScene({ x: (p as number[])[0]!, y: (p as number[])[1]!, z: Math.max(CABIN_FLOOR, stationAt(t, (p as number[])[0]!).bottom) + (h as number) })), 3));
        g.setIndex([0, 1, 2, 0, 2, 3]);
        return new THREE.Mesh(g, wall);
      });
    }
    if (height === null && f.kind !== "floor") return [];
    const pts = insideHull(t, f.shape);
    const mid = [0, 1].map((k) => pts.reduce((n, p) => n + p[k]!, 0) / pts.length);
    // Near the hull side the hull is higher, so lockers stand on the hull instead of the floor.
    const base = Math.max(CABIN_FLOOR, hullHeightAt(t, mid[0]!, f.kind === "floor" ? 0 : mid[1]!));
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))), { depth: height === null ? 0.01 : Math.max(0.05, CABIN_FLOOR + height - base), bevelEnabled: false });
    // Drawn flat as (x, y) and raised along z: turn it so that z points up in the scene.
    g.rotateX(-Math.PI / 2);
    g.translate(0, base, 0);
    return [new THREE.Mesh(g, f.kind === "floor" ? wall : wood), new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), ink3)];
  });
}
const line = (pts: { x: number; y: number; z: number }[]) => new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...toScene(p))));
function dispose(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    m.geometry?.dispose();
    for (const x of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) x.dispose();
  });
}

export default function View3D({ inst, template: t, selected, highlight, onSelect }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const labels = useRef(new Map<string, HTMLElement>());
  const points = useRef(new Map<string, THREE.Vector3>());
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(0);
  const { theme } = usePrefs();
  const markers = useMemo(() => inst.devices.filter((d) => !d.technical).flatMap((d) => {
    const m = markerFor(t, d);
    return m ? [{ d, m }] : [];
  }), [inst, t]);
  // Guesses in one room would sit on top of each other; spread them in the picture only.
  const placed = useMemo(() => {
    const perZone = new Map<string, number>();
    return markers.map(({ d, m }) => {
      const key = `${m.x}|${m.y}`;
      const n = m.tentative.x ? (perZone.get(key) ?? 0) : 0;
      if (m.tentative.x) perZone.set(key, n + 1);
      const off = Math.ceil(n / 2) * 0.42 * (n % 2 ? 1 : -1);
      return { d, guess: m.tentative.x || m.tentative.y || m.tentative.z, at: { x: m.x + off, y: m.y, z: m.z } };
    });
  }, [markers]);

  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      setFailed(true);
      return;
    }
    const css = getComputedStyle(document.documentElement);
    const color = (v: string) => new THREE.Color(css.getPropertyValue(v).trim() || "#888888");
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.prepend(renderer.domElement);
    renderer.domElement.setAttribute("aria-hidden", "true");
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.minDistance = 3;
    controls.maxDistance = 45;
    controls.maxPolarAngle = Math.PI * 0.62;

    const L = t.dimensions.length;
    const boat = new THREE.Group();
    boat.add(new THREE.Mesh(hullGeometry(t), new THREE.MeshStandardMaterial({ color: color("--foreground"), transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, roughness: 0.8 })));
    const edge = new THREE.LineBasicMaterial({ color: color("--foreground"), transparent: true, opacity: 0.75 });
    const xs = Array.from({ length: 41 }, (_, i) => (L * i) / 40);
    for (const side of [1, -1]) boat.add(new THREE.Line(line(xs.map((x) => { const s = stationAt(t, x); return { x, y: side * s.halfBeam, z: s.sheer }; })), edge));
    boat.add(new THREE.Line(line(xs.map((x) => ({ x, y: 0, z: stationAt(t, x).bottom }))), edge));
    boat.add(new THREE.Line(line([1, -1].map((s) => ({ x: 0, y: s * stationAt(t, 0).halfBeam, z: stationAt(t, 0).sheer }))), edge));
    const { keel, mastX } = t.hull;
    if (keel) {
      const k = new THREE.Mesh(new THREE.BoxGeometry(keel.x1 - keel.x0, Math.abs(keel.depth) - 0.45, 0.16), new THREE.MeshStandardMaterial({ color: color("--foreground"), transparent: true, opacity: 0.22, depthWrite: false }));
      k.position.set(...toScene({ x: (keel.x0 + keel.x1) / 2, y: 0, z: (keel.depth - 0.45) / 2 }));
      boat.add(k);
    }
    const rig = rigLines(t);
    if (rig) for (const l of [...rig.spars, ...rig.stays]) boat.add(new THREE.Line(line(l.map(([x, z]) => ({ x, y: 0, z }))), edge));
    else if (mastX !== null) boat.add(new THREE.Line(line([{ x: mastX, y: 0, z: -0.3 }, { x: mastX, y: 0, z: 3.6 }]), edge));
    boat.add(...interior(t, color("--foreground"), color("--primary")));
    for (const z of t.zones.filter((q) => q.id !== "mast" && q.id !== "stern" && !t.fixtures?.length)) {
      const g = zoneGeometry(t, z.box);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: color("--primary"), transparent: true, opacity: 0.05, depthWrite: false }));
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({ color: color("--primary"), transparent: true, opacity: 0.35 }));
      boat.add(m, e);
    }
    points.current.set("#bow", new THREE.Vector3(...toScene({ x: L + 0.25, y: 0, z: stationAt(t, L).sheer + 0.2 })));
    scene.add(boat, new THREE.HemisphereLight(0xffffff, 0x445566, 2.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(4, 10, 6);
    scene.add(sun);
    const items = new THREE.Group();
    scene.add(items);

    const v = new THREE.Vector3();
    const render = () => {
      renderer.render(scene, camera);
      const { clientWidth: w, clientHeight: h } = el;
      for (const [id, node] of labels.current) {
        const p = points.current.get(id);
        if (!p) continue;
        v.copy(p).project(camera);
        node.style.transform = `translate(-50%, -50%) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px)`;
        node.style.visibility = v.z < 1 ? "visible" : "hidden";
      }
    };
    const home = () => {
      // Seen from the starboard bow quarter, far enough back for the whole boat to fit.
      const fit = (L * 0.6) / Math.tan((camera.fov * Math.PI) / 360) / Math.min(1.35, camera.aspect);
      const dir = new THREE.Vector3(0.35, 0.75, 1).normalize();
      controls.target.set(L / 2, 0.3, 0);
      camera.position.copy(controls.target).addScaledVector(dir, Math.min(42, fit));
      controls.update();
      render();
    };
    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    controls.addEventListener("change", render);
    const lost = (e: Event) => {
      e.preventDefault();
      setFailed(true);
    };
    renderer.domElement.addEventListener("webglcontextlost", lost);
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    stage.current = { renderer, scene, camera, controls, items, render, home };
    resize();
    home();
    setReady((n) => n + 1);
    return () => {
      stage.current = null;
      ro.disconnect();
      controls.dispose();
      dispose(scene);
      renderer.domElement.removeEventListener("webglcontextlost", lost);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [t, theme]);

  // Equipment and connectors. Nothing moves along them: James does not measure flow.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    dispose(s.items);
    s.items.clear();
    const css = getComputedStyle(document.documentElement);
    const color = (v: string) => new THREE.Color(css.getPropertyValue(v).trim() || "#888888");
    const bow = points.current.get("#bow");
    points.current = new Map(bow ? [["#bow", bow]] : []);
    const at = new Map(placed.map((p) => [p.d.id, p.at]));
    for (const p of placed) points.current.set(p.d.id, new THREE.Vector3(...toScene(p.at)));
    const lit = highlight.devices.size > 0;
    for (const c of inst.connections.filter(isActive)) {
      const a = c.from ? at.get(c.from) : undefined;
      const b = at.get(c.to);
      if (!a || !b) continue;
      const on = lit ? highlight.connections.has(c.id) : touches(c, selected);
      const faded = (lit || selected !== null) && !on;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: Math.max(a.z, b.z) + 0.35 };
      const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(...toScene(a)), new THREE.Vector3(...toScene(mid)), new THREE.Vector3(...toScene(b)));
      const opts = { color: color(on && lit ? "--warn" : c.review === "confirmed" ? "--ok" : "--primary"), transparent: true, opacity: faded ? 0.18 : 0.95 };
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(30)), c.review === "confirmed" ? new THREE.LineBasicMaterial(opts) : new THREE.LineDashedMaterial({ ...opts, dashSize: 0.18, gapSize: 0.12 }));
      l.computeLineDistances();
      s.items.add(l);
    }
    for (const c of routes(inst)) {
      const curve = new THREE.CurvePath<THREE.Vector3>();
      const pts = c.route.map((p) => new THREE.Vector3(...toScene({ x: p.x, y: p.y, z: p.z! })));
      for (let i = 1; i < pts.length; i++) curve.add(new THREE.LineCurve3(pts[i - 1]!, pts[i]!));
      s.items.add(new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 6, 0.025, 6), new THREE.MeshBasicMaterial({ color: color("--true") })));
    }
    s.render();
  }, [placed, inst, selected, highlight, ready]);

  if (failed) {
    return (
      <StatusAlert title="3D does not work in this browser">
        <p>Diagram and Plan show the same equipment and do everything the 3D view does.</p>
      </StatusAlert>
    );
  }
  const zoom = (f: number) => {
    const s = stage.current;
    if (!s) return;
    const d = s.camera.position.clone().sub(s.controls.target);
    s.camera.position.copy(s.controls.target).add(d.setLength(Math.min(45, Math.max(3, d.length() * f))));
    s.controls.update();
    s.render();
  };
  const lit = highlight.devices.size > 0;
  const shown = routes(inst).length;
  const hidden = inst.cables.filter((c) => c.route.length > 1).length - shown;
  return (
    <div className="grid gap-2">
      <div ref={host} className="relative h-[62vh] min-h-96 touch-none overflow-hidden rounded-xl border bg-background [&>canvas]:absolute [&>canvas]:inset-0" data-testid="view-3d" data-ready={ready > 0}>
        <span ref={(n) => void (n ? labels.current.set("#bow", n) : labels.current.delete("#bow"))} className="pointer-events-none absolute top-0 left-0 text-sm font-bold">Bow</span>
        {placed.map(({ d, guess }) => {
          const on = selected === d.id;
          const hit = highlight.devices.has(d.id);
          return (
            <button key={d.id} type="button" ref={(n) => void (n ? labels.current.set(d.id, n) : labels.current.delete(d.id))} onClick={() => onSelect(d.id)} aria-label={`${d.name}${guess ? ", place is partly a guess" : ""}`} aria-pressed={on} title={d.name} data-marker={d.id} className={cn("absolute top-0 left-0 grid size-11 place-items-center", lit && !hit && !on && "opacity-40", (on || hit) && "z-10")}>
              <span className={cn("grid size-9 place-items-center rounded-full border-2 bg-card", guess ? "border-dashed border-foreground/70" : "border-foreground", hit && "border-warn text-warn", on && "border-solid border-primary bg-primary text-primary-foreground")}><KindIcon kind={d.kind} size={18} /></span>
              {(on || hit) && <span className="absolute top-10 rounded bg-card px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-foreground">{d.name}</span>}
            </button>
          );
        })}
        <div className="absolute top-2 right-2 z-20 grid gap-2">
          <IconButton label="Zoom in" className="bg-card" onClick={() => zoom(0.8)}><ZoomIn size={18} /></IconButton>
          <IconButton label="Zoom out" className="bg-card" onClick={() => zoom(1.25)}><ZoomOut size={18} /></IconButton>
          <IconButton label="Reset view" className="bg-card" onClick={() => stage.current?.home()}><RotateCcw size={18} /></IconButton>
        </div>
      </div>
      <p className="text-xs text-muted-foreground"><strong>Approximate layout.</strong> Drag to turn, pinch or scroll to zoom. The lines show what depends on what. They are not cable routes.{shown > 0 && ` The thick blue ${shown === 1 ? "line is a recorded cable route" : "lines are recorded cable routes"}.`}{hidden > 0 && ` ${hidden} recorded ${hidden === 1 ? "route is" : "routes are"} not shown, because the position or height is not known.`}</p>
    </div>
  );
}
const routes = (inst: Installation) => inst.cables.filter((c) => c.frame === "vessel" && c.route.length > 1 && c.route.every((p) => p.z !== null));
