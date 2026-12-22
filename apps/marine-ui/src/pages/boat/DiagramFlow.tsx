/** Detailed diagram. Loaded only when opened (React Flow). */
import { memo, useMemo, useState } from "react";
import { Background, Controls, Handle, MarkerType, Position as Side, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { CONNECTION_VERB, describeConnection, isActive, layoutDiagram, NODE_WIDTH, powerGaps, type Installation, type Question } from "@james/marine/boat";
import { cn } from "@/lib/utils";
import { Button, Toggle } from "../../components/common";
import { deviceOf, displayName, KindIcon, REVIEW, touches, type Highlight } from "./parts";
import type { Boat } from "./useBoat";

type BoxData = { label: string; kind: Installation["devices"][number]["kind"]; technical: boolean; selected: boolean; hit: string | undefined; dim: boolean; gap: boolean };
const Box = memo(function Box({ data }: NodeProps<Node<BoxData>>) {
  return (
    <div className={cn("flex min-h-14 items-center gap-2 rounded-lg border-2 bg-card px-3 py-2 text-sm font-medium text-foreground", data.gap && "border-dotted border-muted-foreground", data.selected && "border-primary", data.hit && "border-warn", data.dim && "opacity-35")} style={{ width: NODE_WIDTH }}>
      <Handle type="target" position={Side.Left} isConnectable={false} className="!opacity-0" />
      <KindIcon kind={data.kind} technical={data.technical} size={20} />
      <span className="min-w-0 break-words leading-tight">{data.label}{data.gap && <span className="block text-xs font-normal text-muted-foreground">Power: unknown</span>}</span>
      <Handle type="source" position={Side.Right} isConnectable={false} className="!opacity-0" />
    </div>
  );
});
const nodeTypes = { box: Box };

export default function DiagramFlow({ boat, selected, highlight, preview, onSelect }: { boat: Boat; selected: string | null; highlight: Highlight; preview: Question["options"][number]["preview"]; onSelect: (id: string) => void }) {
  const { inst } = boat;
  const [cables, setCables] = useState(false);
  const base = useMemo(() => layoutDiagram(inst, cables), [inst, cables]);
  // Position while a box is being dragged; saved when it is let go.
  const [moving, setMoving] = useState<Record<string, { x: number; y: number }>>({});
  const gaps = useMemo(() => new Set(powerGaps(inst).map((d) => d.id)), [inst]);
  const lit = highlight.devices.size > 0;
  const near = useMemo(() => new Set(inst.connections.filter((c) => isActive(c) && touches(c, selected)).flatMap((c) => [c.from, c.to])), [inst, selected]);
  const nodes: Node<BoxData>[] = Object.entries(base).map(([id, position]) => {
    const d = deviceOf(inst, id)!;
    return {
      id,
      type: "box",
      position: moving[id] ?? position,
      ariaLabel: d.name,
      data: { label: displayName(d), kind: d.kind, technical: d.technical, selected: id === selected, hit: highlight.devices.get(id), gap: gaps.has(id), dim: lit ? !highlight.devices.has(id) && id !== selected : selected !== null && id !== selected && !near.has(id) },
    };
  });
  const edge = (id: string, from: string, to: string, label: string, color: string, dash: string | undefined, faded: boolean, width = 2.5): Edge => ({
    id, source: from, target: to, label, focusable: false, type: "smoothstep", markerEnd: { type: MarkerType.ArrowClosed, color },
    style: { stroke: color, strokeWidth: width, strokeDasharray: dash, opacity: faded ? 0.25 : 1 },
    labelStyle: { fill: "var(--foreground)", fontSize: 11, opacity: faded ? 0.25 : 1 },
    labelBgStyle: { fill: "var(--background)", opacity: faded ? 0.2 : 0.85 },
  });
  const edges: Edge[] = [
    ...inst.connections.filter((c) => isActive(c) && c.from && base[c.from] && base[c.to]).map((c) =>
      edge(c.id, c.from!, c.to, `${CONNECTION_VERB[c.kind].past}${c.review === "suggested" ? "?" : ""}`, c.review === "confirmed" ? "var(--ok)" : "var(--primary)", REVIEW[c.review].dash, lit ? !highlight.connections.has(c.id) : selected !== null && !touches(c, selected))),
    ...preview.filter((p) => p.from && base[p.from] && base[p.to]).map((p, i) => edge(`preview-${i}`, p.from!, p.to, `${CONNECTION_VERB[p.kind].past}?`, "var(--warn)", "4 4", false, 4)),
    ...(cables ? inst.cables.filter((c) => base[c.from] && base[c.to]).map((c) => edge(c.id, c.from, c.to, `cable${c.label ? ` ${c.label}` : ""}${c.conductors ? "" : " (contents unknown)"}`, "var(--true)", undefined, lit, 1.5)) : []),
  ];
  return (
    <div className="grid gap-2">
      <div className="h-[62vh] min-h-96 overflow-hidden rounded-xl border bg-background" data-testid="diagram-detailed">
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ minZoom: 0.55, maxZoom: 1.2 }} minZoom={0.2} maxZoom={2} nodesConnectable={false} deleteKeyCode={null} proOptions={{ hideAttribution: false }}
          onNodeClick={(_e, n) => onSelect(n.id)}
          onNodeDrag={(_e, n) => setMoving((m) => ({ ...m, [n.id]: n.position }))}
          onNodeDragStop={(_e, n) => void boat.send([{ op: "setDiagram", positions: { [n.id]: n.position } }]).then(() => setMoving(({ [n.id]: _gone, ...rest }) => rest))}
        >
          <Background color="var(--border)" />
          <Controls showInteractive={false} className="boat-flow-controls" />
        </ReactFlow>
      </div>
      <div className="flex flex-wrap items-center gap-x-6">
        {inst.cables.length > 0 && <Toggle checked={cables} onChange={setCables} label={`Show ${inst.cables.length} recorded ${inst.cables.length === 1 ? "cable" : "cables"}`} description="Physical cables from Signal K Wiring, with fuses and switches" />}
        <Button size="md" variant="ghost" onClick={() => void boat.send([{ op: "resetDiagram" }], { say: "Boxes are back in their normal places." })}>Tidy up the boxes</Button>
        <p className="text-xs text-muted-foreground">Moving a box changes only this diagram, never the place on board.</p>
      </div>
      <ul className="sr-only">{inst.connections.filter(isActive).map((c) => <li key={c.id}>{describeConnection(inst, c)} ({REVIEW[c.review].label})</li>)}</ul>
    </div>
  );
}
