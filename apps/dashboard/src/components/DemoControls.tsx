import type { PublicConfig, ScenarioActionId, ScenarioId, StateSnapshot } from "@james/shared";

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
    <section className="j-demo" aria-labelledby="j-demo-title">
      <div className="j-demo-inner">
        <h2 className="j-demo-label" id="j-demo-title" style={{ margin: 0 }}>
          Demo scenario · simulated data for a fictional boat
        </h2>
        <div className="j-seg" role="group" aria-label="Choose a scenario">
          {config.demo.scenarios.map((s) => (
            <button key={s.id} type="button" aria-pressed={s.id === sc.id} disabled={busy} onClick={() => s.id !== sc.id && onScenario(s.id)}>
              {s.title}
            </button>
          ))}
        </div>
        <p className="j-demo-setting">
          <strong>Starting point:</strong> {sc.setting}
        </p>
        <div className="j-demo-actions">
          {sc.actions.map((a) => (
            <button
              key={a.id}
              type="button"
              className="j-btn j-btn-primary"
              disabled={busy || !a.enabled}
              title={a.description}
              onClick={() => onAction(a.id)}
            >
              {a.label}
            </button>
          ))}
          <button type="button" className="j-btn j-btn-secondary" disabled={busy} onClick={() => onAdvance(60)}>
            Skip ahead 1 min
          </button>
          <button type="button" className="j-btn j-btn-secondary" disabled={busy} onClick={() => onAdvance(300)}>
            Skip ahead 5 min
          </button>
          <button type="button" className="j-btn j-btn-ghost" disabled={busy} onClick={onReset}>
            Reset scenario
          </button>
        </div>
        {error && (
          <p className="j-error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}
        <details className="j-demo-guide">
          <summary>How to explore this scenario</summary>
          <ol>
            {sc.guide.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ol>
          {sc.skippedSec > 0 && <p>Simulated time has been moved ahead by {Math.round(sc.skippedSec / 60)} min.</p>}
        </details>
      </div>
    </section>
  );
}
