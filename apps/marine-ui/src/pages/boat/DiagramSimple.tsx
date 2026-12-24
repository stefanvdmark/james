import { CONNECTION_VERB, describeConnection, groupConnections, powerGaps, type Connection, type Installation, type Question } from "@james/marine/boat";
import { cn } from "@/lib/utils";
import { EmptyState } from "../../components/common";
import { deviceOf, displayName, KindIcon, REVIEW, StateTag, touches, type Highlight } from "./parts";

/** Readable overview: one block per system, one line per relationship. */
export function DiagramSimple({ inst, selected, highlight, preview, onSelect }: { inst: Installation; selected: string | null; highlight: Highlight; preview: Question["options"][number]["preview"]; onSelect: (id: string) => void }) {
  const groups = groupConnections(inst);
  const gaps = powerGaps(inst);
  const active = highlight.devices.size > 0;
  const dim = (c: Connection) => (active ? !highlight.connections.has(c.id) : selected !== null && !touches(c, selected));
  const loose = inst.devices.filter((d) => !d.technical && !gaps.includes(d) && !groups.some((g) => g.connections.some((c) => touches(c, d.id))));
  const chip = (id: string | null, fallback: string) => {
    const d = deviceOf(inst, id);
    if (!d) return <span className="inline-flex min-h-11 items-center rounded-lg border border-dashed px-3 text-sm text-muted-foreground">{fallback}</span>;
    const hit = highlight.devices.get(d.id);
    return (
      <button type="button" onClick={() => onSelect(d.id)} aria-pressed={selected === d.id} className={cn("inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg border bg-background px-3 text-left text-sm font-medium hover:bg-accent", selected === d.id && "border-primary bg-primary/15", hit && "border-warn bg-warn/10")}>
        <KindIcon kind={d.kind} size={18} /> <span className="min-w-0 break-words">{displayName(d)}</span>
      </button>
    );
  };
  if (!inst.devices.length) return <EmptyState title="Nothing on the map yet">Add equipment to get a first diagram.</EmptyState>;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2" data-testid="diagram-simple">
      {preview.length > 0 && (
        <div role="status" className="rounded-xl border-2 border-dashed border-primary p-3 text-sm lg:col-span-2">
          This answer would add: {preview.map((p) => describeConnection(inst, { ...p, detail: null })).join("; ")}
        </div>
      )}
      {groups.map((g) => (
        <section key={g.kind} className="rounded-xl border bg-card p-3" aria-label={CONNECTION_VERB[g.kind].group}>
          <h3 className="mb-2 font-semibold">{CONNECTION_VERB[g.kind].group}</h3>
          <ul className="grid gap-2">
            {g.connections.map((c) => (
              <li key={c.id} data-connection={`${c.kind}:${c.review}`} aria-label={describeConnection(inst, c)} className={cn("flex flex-wrap items-center gap-2 border-l-4 py-1 pl-3 transition-opacity motion-reduce:transition-none", REVIEW[c.review].border, dim(c) && "opacity-35")}>
                {chip(c.from, c.detail ?? "Another supply")}
                <span className="text-xs text-muted-foreground" aria-hidden>→</span>
                {chip(c.to, "?")}
                <StateTag state={c.review} className="ml-auto" />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {gaps.length > 0 && (
        <section className="rounded-xl border bg-card p-3" aria-label="Not known yet">
          <h3 className="mb-2 font-semibold">Power supply not known yet</h3>
          <ul className="grid gap-2">
            {gaps.map((d) => (
              <li key={d.id} className={cn("flex flex-wrap items-center gap-2 border-l-4 py-1 pl-3", REVIEW.unknown.border, (active || (selected && selected !== d.id)) && "opacity-35")}>
                {chip(d.id, "?")}
                <StateTag state="unknown" className="ml-auto" />
              </li>
            ))}
          </ul>
        </section>
      )}
      {loose.length > 0 && (
        <section className="rounded-xl border bg-card p-3" aria-label="Also on board">
          <h3 className="mb-2 font-semibold">Also on board</h3>
          <div className="flex flex-wrap gap-2">{loose.map((d) => <span key={d.id}>{chip(d.id, "?")}</span>)}</div>
        </section>
      )}
    </div>
  );
}
