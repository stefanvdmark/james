import type { PublicConfig, ScenarioActionId, ScenarioId, StateSnapshot } from "@james/shared";
import { Button } from "@james/ui/button";
import { Disclosure, ToggleRow, toggleButtonClass } from "./ui";

export function DemoControls({
  config,
  snapshot,
  busy,
  error,
  onScenario,
  onAction,
  onAdvance,
  onReset,
}: {
  config: PublicConfig;
  snapshot: StateSnapshot;
  busy: boolean;
  error: string | null;
  onScenario: (id: ScenarioId) => void;
  onAction: (id: ScenarioActionId) => void;
  onAdvance: (s: 60 | 300) => void;
  onReset: () => void;
}) {
  const sc = snapshot.scenario;
  if (!sc || !config.demo) return null;
  return (
    <section className="border-b bg-card px-4 py-3" aria-labelledby="j-demo-title">
      <div className="mx-auto grid max-w-[1360px] gap-2.5">
        <h2 className="m-0 text-xs font-bold tracking-[0.06em] text-muted-foreground uppercase" id="j-demo-title">
          Demo scenario · simulated data for a fictional boat
        </h2>
        <ToggleRow label="Choose a scenario">
          {config.demo.scenarios.map((s) => (
            <Button
              key={s.id}
              variant="outline"
              className={toggleButtonClass}
              aria-pressed={s.id === sc.id}
              disabled={busy}
              onClick={() => s.id !== sc.id && onScenario(s.id)}
            >
              {s.title}
            </Button>
          ))}
        </ToggleRow>
        <p className="m-0 text-[0.92rem] text-muted-foreground">
          <strong className="text-foreground">Starting point:</strong> {sc.setting}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {sc.actions.map((a) => (
            <Button key={a.id} disabled={busy || !a.enabled} title={a.description} onClick={() => onAction(a.id)}>
              {a.label}
            </Button>
          ))}
          <Button variant="outline" disabled={busy} onClick={() => onAdvance(60)}>
            Skip ahead 1 min
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onAdvance(300)}>
            Skip ahead 5 min
          </Button>
          <Button variant="link" className="px-1.5" disabled={busy} onClick={onReset}>
            Reset scenario
          </Button>
        </div>
        {error && (
          <p className="m-0 text-sm font-medium text-destructive" role="alert">
            {error}
          </p>
        )}
        <Disclosure summary="How to explore this scenario" className="text-[0.9rem] text-muted-foreground">
          <ol className="m-0 mt-1.5 list-decimal pl-5">
            {sc.guide.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ol>
          {sc.skippedSec > 0 && <p className="m-0 mt-1.5">Simulated time has been moved ahead by {Math.round(sc.skippedSec / 60)} min.</p>}
        </Disclosure>
      </div>
    </section>
  );
}
