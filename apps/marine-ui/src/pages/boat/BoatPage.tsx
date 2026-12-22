import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, Boxes, FileInput, History, Loader2, Map as MapIcon, MessageCircle, Plus, Rotate3d, Ship, Workflow } from "lucide-react";
import { draftCounts, whatDependsOn, type Question, type WizardStep } from "@james/marine/boat";
import { PageHeader } from "../../components/Shell";
import { Button, DemoBadge, EmptyState, IconButton, LoadingRows, Segmented, StatusAlert } from "../../components/common";
import { useBootstrap } from "../../lib/bootstrap";
import { usePrefs } from "../../lib/prefs";
import { navigate, useQuery } from "../../lib/router";
import { ChooseBoat } from "./ChooseBoat";
import { ConnectForm, DependsPanel, DeviceSheet } from "./DeviceSheet";
import { DiagramSimple } from "./DiagramSimple";
import { Equipment, ImportChoices, useWiringImport } from "./Equipment";
import { HistorySheet, ImportSheet, TellSheet } from "./Panels";
import { NoticeBar } from "./NoticeBar";
import { displayName, KindIcon, Legend, NO_HIGHLIGHT, type Highlight } from "./parts";
import { PlanView, type PlaceTap } from "./PlanView";
import { QuestionCard } from "./Question";
import { useBoat, type Boat } from "./useBoat";

const DiagramFlow = lazy(() => import("./DiagramFlow"));
const View3D = lazy(() => import("./View3D"));
type View = "diagram" | "plan" | "3d";
type Preview = Question["options"][number]["preview"];
const wait = <div className="grid h-60 place-items-center text-muted-foreground"><Loader2 className="animate-spin" /></div>;

export function BoatPage() {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const query = useQuery();
  const example = query.get("example") === "1" && boot.demo.enabled;
  const dataset = (prefs.demo && boot.demo.enabled) || example ? "demo" : "owner";
  const enabled = Boolean(boot.experiments?.boatModel);
  if (!enabled) {
    return (
      <div className="p-5">
        <EmptyState title="My Boat is not switched on">Set <code>experiments.boatModel</code> to true in the James configuration and restart James.</EmptyState>
      </div>
    );
  }
  return <Loaded key={dataset} dataset={dataset} example={example} />;
}

function Loaded({ dataset, example }: { dataset: "owner" | "demo"; example: boolean }) {
  const { boat, error, reload } = useBoat(dataset);
  if (!boat) return <div className="mx-auto max-w-3xl p-5">{error ? <StatusAlert tone="warn" title="Your map cannot be shown">{error}<Button className="mt-2" onClick={reload}>Try again</Button></StatusAlert> : <LoadingRows />}</div>;
  return (
    <div className="mx-auto max-w-[1500px] p-3 pb-24 sm:p-5 sm:pb-24" data-dataset={dataset}>
      {boat.inst.wizard.step === "done" ? <Home boat={boat} example={example} /> : <Wizard boat={boat} example={example} />}
      {boat.inst.wizard.step === "done" && <NoticeBar boat={boat} />}
    </div>
  );
}

function ExampleBadge({ boat, example }: { boat: Boat; example: boolean }) {
  if (boat.dataset !== "demo") return null;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <DemoBadge className="demo-stripes" />
      {example && <Button onClick={() => navigate("/systems/boat")}>Back to my own boat</Button>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// First run
// ---------------------------------------------------------------------------

const STEPS: { id: WizardStep; title: string }[] = [
  { id: "boat", title: "Which boat is yours?" },
  { id: "equipment", title: "What do you have on board?" },
  { id: "draft", title: "Here’s what we think connects" },
  { id: "question", title: "One question at a time" },
];

function Wizard({ boat, example }: { boat: Boat; example: boolean }) {
  const { inst, send } = boat;
  const step = STEPS.findIndex((s) => s.id === inst.wizard.step);
  const cur = STEPS[step]!;
  const imp = useWiringImport(boat, cur.id === "equipment");
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview>([]);
  const [answered, setAnswered] = useState(false);
  const go = (s: WizardStep) => {
    window.scrollTo?.(0, 0);
    document.querySelector("main")?.scrollTo(0, 0);
    return send([{ op: "setWizard", step: s, ...(s === "done" ? { finished: true } : {}) }]);
  };
  const n = draftCounts(inst);
  const fromEquipment = async () => {
    if (imp.open.length && !(await imp.apply())) return;
    await go("draft");
  };
  const things = (k: number) => (k === 1 ? "1 item" : `${k} items`);
  return (
    <>
      <PageHeader
        title={cur.title}
        subtitle={cur.id === "equipment" ? "Tap what you recognise. You can add the rest any time." : cur.id === "boat" ? "A drawing helps to show where things are. You can also do without." : undefined}
        actions={<><ExampleBadge boat={boat} example={example} /><Button variant="ghost" onClick={() => navigate("/systems")}>Save and close</Button></>}
      />
      <ol className="mb-5 flex gap-1.5" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
        {STEPS.map((s, i) => <li key={s.id} aria-current={i === step ? "step" : undefined} className={`h-1.5 flex-1 rounded-full ${i <= step ? "bg-primary" : "bg-muted-foreground/25"}`}><span className="sr-only">{s.title}</span></li>)}
      </ol>

      {cur.id === "boat" && (
        <>
          <ChooseBoat boat={boat} onDone={() => void go("equipment")} />
          {boat.dataset === "owner" && <p className="mx-auto mt-6 max-w-3xl text-sm text-muted-foreground">Just looking? <button type="button" className="min-h-11 underline" onClick={() => navigate("/systems/boat?example=1")}>See an example boat</button></p>}
        </>
      )}
      {cur.id === "equipment" && <Equipment boat={boat} imports={<ImportChoices imp={imp} />} />}
      {(cur.id === "draft" || cur.id === "question") && (
        <div className="grid gap-4">
          {cur.id === "draft" ? (
            <p className="text-lg" data-testid="draft-counts">
              You added {n.imported ? things(n.devices - n.imported) : n.devices === 1 ? "1 device" : `${n.devices} devices`}{n.imported > 0 && ` and ${n.imported} came from Signal K Wiring`}. James suggests {n.suggested === 1 ? "1 connection" : `${n.suggested} connections`}.{n.unknown > 0 && ` For ${things(n.unknown)} the power supply is not known yet.`}
              <span className="mt-1 block text-sm text-muted-foreground">Suggestions stay suggestions until you confirm them. Saving does not confirm anything.</span>
            </p>
          ) : <QuestionCard boat={boat} onPreview={setPreview} onAnswered={() => setAnswered(true)} />}
          <Legend />
          <DiagramSimple inst={inst} selected={selected} highlight={NO_HIGHLIGHT} preview={preview} onSelect={(id) => setSelected((s) => (s === id ? null : id))} />
        </div>
      )}

      {cur.id === "boat" && <NoticeBar boat={boat} />}
      {cur.id !== "boat" && (
        <div className="sticky bottom-0 z-30 -mx-3 mt-6 flex flex-wrap items-center gap-2 border-t bg-background/95 px-3 py-3 sm:-mx-5 sm:px-5">
          {boat.notice && <div className="w-full [&>div]:mb-0"><NoticeBar boat={boat} inline /></div>}
          <Button onClick={() => void go(STEPS[step - 1]!.id)}><ArrowLeft size={16} /> Back</Button>
          <span className="flex-1" />
          {cur.id === "equipment" && (
            <>
              <span className="text-sm text-muted-foreground" aria-live="polite">{things(n.devices)}</span>
              <Button variant="primary" onClick={() => void fromEquipment()} disabled={!n.devices && !imp.open.length}>Show me the diagram</Button>
            </>
          )}
          {cur.id === "draft" && (
            <>
              <Button onClick={() => void go("done")}>Finish for now</Button>
              <Button variant="primary" className="max-sm:w-full" onClick={() => void go("question")}>Save and answer one question</Button>
            </>
          )}
          {cur.id === "question" && <Button variant={answered ? "primary" : "outline"} onClick={() => void go("done")}>Finish for now</Button>}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Returning owner
// ---------------------------------------------------------------------------

function Home({ boat, example }: { boat: Boat; example: boolean }) {
  const { inst, template, send } = boat;
  const query = useQuery();
  const v = query.get("view");
  const view: View = v === "plan" || v === "3d" ? v : "diagram";
  const [selected, setSelected] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"device" | "tell" | "import" | "history" | null>(null);
  const [panel, setPanel] = useState<"equipment" | "boat" | null>(null);
  const [detailed, setDetailed] = useState(false);
  const [depends, setDepends] = useState<string | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview>([]);
  const imp = useWiringImport(boat, sheet === "import" || panel === "equipment");
  const setView = (to: View) => {
    const q = new URLSearchParams(query);
    if (to === "diagram") q.delete("view");
    else q.set("view", to);
    navigate(`/systems/boat${q.size ? `?${q}` : ""}`, true);
  };
  const open = (id: string) => {
    setSelected(id);
    setSheet("device");
  };
  const highlight: Highlight = useMemo(() => {
    if (!depends) return NO_HIGHLIGHT;
    const r = whatDependsOn(inst, depends);
    return { devices: new Map(r.effects.map((e) => [e.deviceId, e.certainty])), connections: new Set(r.effects.flatMap((e) => e.path)) };
  }, [depends, inst]);
  const startPlacing = (id: string) => {
    setSheet(null);
    setZone(null);
    setSelected(id);
    setPlacing(id);
    setView("plan");
  };
  const place = async (tap: PlaceTap) => {
    const id = placing;
    if (!id) return;
    const d = inst.devices.find((x) => x.id === id);
    // A tap from above also says which room it is in; the side view says nothing about that.
    const ok = tap.view === "top"
      ? await send([{ op: "setPosition", id, x: tap.x, y: tap.y }, ...(tap.zoneId ? [{ op: "setLocation" as const, id, zoneId: tap.zoneId, text: d?.location?.zoneId === tap.zoneId ? d.location.text : null }] : [])], { say: `${d?.name} is on the plan.` })
      : await send([{ op: "setPosition", id, x: tap.x, z: tap.z }], { say: `Height of ${d?.name} saved.` });
    if (ok) setPlacing(null);
  };

  if (panel) {
    const close = async () => {
      if (panel === "equipment" && imp.open.length && !(await imp.apply())) return;
      setPanel(null);
    };
    return (
      <>
        <PageHeader title={panel === "equipment" ? "Add equipment" : "Your boat"} actions={<Button variant="primary" onClick={() => void close()}>Done</Button>} />
        {panel === "equipment" ? <Equipment boat={boat} imports={<ImportChoices imp={imp} />} /> : <ChooseBoat boat={boat} changing onDone={() => setPanel(null)} />}
      </>
    );
  }

  const things = inst.devices.filter((d) => !d.technical);
  const unplaced = things.filter((d) => !d.location && !d.position);
  const tentative = things.filter((d) => d.location?.review === "suggested" && !d.position);
  const review = things.filter((d) => d.location?.unresolved || d.position?.needsReview);
  const placingDevice = inst.devices.find((d) => d.id === placing);
  const zoneDef = template?.zones.find((z) => z.id === zone);
  const noDrawing = <EmptyState title="No boat drawing chosen">Choose your boat or a general outline to see where things are.<Button className="mt-3" onClick={() => setPanel("boat")}>Choose a drawing</Button></EmptyState>;

  let main: ReactNode;
  if (view === "diagram") {
    main = (
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Legend />
          <Segmented label="Amount of detail" value={detailed ? "detailed" : "simple"} onChange={(x) => setDetailed(x === "detailed")} options={[{ value: "simple", label: "Simple" }, { value: "detailed", label: "Detailed" }]} />
        </div>
        {detailed ? <Suspense fallback={wait}><DiagramFlow boat={boat} selected={selected} highlight={highlight} preview={preview} onSelect={open} /></Suspense> : <DiagramSimple inst={inst} selected={selected} highlight={highlight} preview={preview} onSelect={open} />}
      </div>
    );
  } else if (!template) main = inst.template ? wait : noDrawing;
  else if (view === "plan") {
    main = (
      <div className="grid gap-3">
        {placingDevice && (
          <StatusAlert title={`Tap where ${displayName(placingDevice)} is`} className="sticky top-0 z-30 bg-card">
            <p>From above you set the side, from the side you set the height. The other one stays as it was.</p>
            <Button className="mt-2" onClick={() => setPlacing(null)}>Cancel</Button>
          </StatusAlert>
        )}
        {zoneDef && !placing && (
          <section className="rounded-xl border-2 border-primary/50 bg-card p-4" aria-label={zoneDef.label}>
            <div className="flex items-start justify-between gap-2">
              <div><h2 className="text-lg font-semibold">{zoneDef.label}</h2>{zoneDef.landmark && <p className="text-sm text-muted-foreground">{zoneDef.landmark}</p>}</div>
              <Button variant="ghost" onClick={() => setZone(null)}>Close</Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {things.filter((d) => d.location?.zoneId === zoneDef.id).map((d) => <Button key={d.id} onClick={() => open(d.id)}><KindIcon kind={d.kind} size={18} /> {displayName(d)}</Button>)}
              {!things.some((d) => d.location?.zoneId === zoneDef.id) && <p className="text-sm text-muted-foreground">Nothing here yet.</p>}
            </div>
            {unplaced.length > 0 && (
              <>
                <h3 className="mt-3 mb-2 text-sm font-semibold">Is one of these here?</h3>
                <div className="flex flex-wrap gap-2">{unplaced.map((d) => <Button key={d.id} onClick={() => void send([{ op: "setLocation", id: d.id, zoneId: zoneDef.id }], { say: `${d.name}: ${zoneDef.label}.` })}><Plus size={16} /> {displayName(d)}</Button>)}</div>
              </>
            )}
          </section>
        )}
        <PlanView inst={inst} template={template} selected={selected} highlight={highlight} placing={placing} onSelect={open} onZone={(id) => setZone(id)} onPlace={(t) => void place(t)} />
      </div>
    );
  } else main = <div className="grid gap-3"><Suspense fallback={wait}><View3D inst={inst} template={template} selected={selected} highlight={highlight} onSelect={open} /></Suspense><Legend /></div>;

  return (
    <>
      <PageHeader
        title={inst.vessel.name}
        subtitle={[inst.vessel.modelText, inst.vessel.year, `${things.length} ${things.length === 1 ? "item" : "items"}`].filter(Boolean).join(" · ")}
        actions={
          <>
            <ExampleBadge boat={boat} example={example} />
            <Button onClick={() => setPanel("equipment")} aria-label="Add equipment"><Plus size={16} /> Add<span className="-ml-1 max-sm:hidden">equipment</span></Button>
            <Button variant="primary" onClick={() => setSheet("tell")}><MessageCircle size={16} /> Tell James</Button>
            {boat.wiring && <IconButton label="Signal K Wiring" onClick={() => setSheet("import")}><FileInput size={18} /></IconButton>}
            <IconButton label="Boat and drawing" onClick={() => setPanel("boat")}><Ship size={18} /></IconButton>
            <IconButton label="Changes and undo" onClick={() => setSheet("history")}><History size={18} /></IconButton>
          </>
        }
      />
      <Segmented<View> label="View" value={view} onChange={setView} className="mb-4" options={[{ value: "diagram", label: <><Workflow size={16} /> Diagram</> }, { value: "plan", label: <><MapIcon size={16} /> Plan</> }, { value: "3d", label: <><Rotate3d size={16} /> 3D</> }]} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid min-w-0 gap-4">
          {depends && <DependsPanel inst={inst} id={depends} onClose={() => setDepends(null)} onSelect={open} />}
          {main}
        </div>
        <aside className="grid gap-4">
          <QuestionCard boat={boat} onPreview={setPreview} />
          {review.length > 0 && <Places title="Please check the place" items={review} onOpen={open} />}
          {(unplaced.length > 0 || tentative.length > 0) && template && (
            <section className="rounded-xl border bg-card p-4" aria-label="No place yet">
              {unplaced.length > 0 && <><h2 className="mb-2 flex items-center gap-2 font-semibold"><Boxes size={16} aria-hidden /> No place yet</h2><div className="flex flex-wrap gap-2">{unplaced.map((d) => <Button key={d.id} onClick={() => startPlacing(d.id)} aria-label={`Place ${d.name}`}><KindIcon kind={d.kind} size={18} /> {displayName(d)}</Button>)}</div></>}
              {tentative.length > 0 && <><h2 className="mt-3 mb-2 text-sm font-semibold first:mt-0">James guesses these places</h2><div className="flex flex-wrap gap-2">{tentative.map((d) => <Button key={d.id} onClick={() => open(d.id)}><KindIcon kind={d.kind} size={18} /> {displayName(d)}: {template.zones.find((z) => z.id === d.location!.zoneId)?.label ?? d.location!.text}</Button>)}</div></>}
            </section>
          )}
          {things.length > 1 && <details className="rounded-xl border bg-card"><summary className="flex min-h-12 cursor-pointer items-center px-4 font-medium">Connect two things</summary><div className="p-3 pt-0"><ConnectForm boat={boat} /></div></details>}
          {inst.notes.length > 0 && (
            <section className="rounded-xl border bg-card p-4" aria-label="Notes"><h2 className="mb-2 font-semibold">Notes</h2>
              <ul className="grid gap-2">{inst.notes.map((n) => <li key={n.id} className="flex items-center justify-between gap-2 text-sm">{n.text}<Button variant="ghost" onClick={() => void send([{ op: "removeNote", id: n.id }], { say: "Note removed." })}>Remove</Button></li>)}</ul>
            </section>
          )}
          <p className="text-xs text-muted-foreground">My Boat is a map. It does not switch or control anything, and it does not check electrical safety.</p>
        </aside>
      </div>
      <DeviceSheet boat={boat} id={sheet === "device" ? selected : null} onClose={() => { setSheet(null); setSelected(null); }} onDepends={(id) => { setSheet(null); setSelected(null); setDepends(id); document.querySelector("main")?.scrollTo(0, 0); }} onPlace={startPlacing} />
      <TellSheet boat={boat} open={sheet === "tell"} onClose={() => setSheet(null)} />
      <ImportSheet boat={boat} imp={imp} open={sheet === "import"} onClose={() => setSheet(null)} />
      <HistorySheet boat={boat} open={sheet === "history"} onClose={() => setSheet(null)} />
    </>
  );
}

function Places({ title, items, onOpen }: { title: string; items: Boat["inst"]["devices"]; onOpen: (id: string) => void }) {
  return <section className="rounded-xl border border-warn/60 bg-card p-4" aria-label={title}><h2 className="mb-2 font-semibold">{title}</h2><div className="flex flex-wrap gap-2">{items.map((d) => <Button key={d.id} onClick={() => onOpen(d.id)}><KindIcon kind={d.kind} size={18} /> {d.name}</Button>)}</div></section>;
}
