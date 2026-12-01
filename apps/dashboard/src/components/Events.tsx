import { useState } from "react";
import { MEASUREMENTS, formatValue, type StateSnapshot, type VesselEvent } from "@james/shared";
import { SeverityBadge, SimTag } from "./ui";

type Filter = "all" | "alerts";

function EventItem({ e, highlight }: { e: VesselEvent; highlight: boolean }) {
  const d = new Date(e.ts);
  return (
    <li className={`j-event${highlight ? " j-event-highlight" : ""}`}>
      <div className="j-event-head">
        <SeverityBadge severity={e.severity} />
        <span className="j-event-title">{e.title}</span>
        {e.simulated && <SimTag />}
        <time dateTime={e.ts}>
          {d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} {d.toLocaleTimeString("en-GB")}
        </time>
      </div>
      <p>{e.detail}</p>
      {e.readings.length > 0 && (
        <details>
          <summary>Readings at the time ({e.readings.length})</summary>
          <div className="j-table-scroll">
            <table className="j-readings">
              <thead>
                <tr>
                  <th scope="col">Reading</th>
                  {e.readings.some((r) => r.before !== undefined) && <th scope="col">Before</th>}
                  <th scope="col">At the event</th>
                </tr>
              </thead>
              <tbody>
                {e.readings.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">{MEASUREMENTS[r.id].label}</th>
                    {e.readings.some((x) => x.before !== undefined) && <td>{r.before === undefined ? "—" : formatValue(r.id, r.before)}</td>}
                    <td>
                      {r.quality === "ok" ? formatValue(r.id, r.value) : r.quality === "stale" ? `${formatValue(r.id, r.value)} (not updating)` : "no data"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Source: {e.source.label ?? e.source.adapter}
          </p>
        </details>
      )}
    </li>
  );
}

export function Events({ snapshot, newestSeen }: { snapshot: StateSnapshot; newestSeen: string | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const events = snapshot.events.filter((e) => filter === "all" || e.severity === "warning" || e.severity === "alarm");
  return (
    <div>
      <h1>Events</h1>
      <div className="j-filters j-seg" role="group" aria-label="Filter events">
        <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
          All events
        </button>
        <button type="button" aria-pressed={filter === "alerts"} onClick={() => setFilter("alerts")}>
          Warnings and alarms
        </button>
      </div>
      {events.length === 0 ? (
        <div className="j-card j-empty">
          {filter === "alerts" ? "No warnings or alarms." : "No events yet. Changes on board, connection problems and alarms will appear here."}
        </div>
      ) : (
        <ul className="j-events">
          {events.map((e) => (
            <EventItem key={e.id} e={e} highlight={newestSeen !== null && e.ts > newestSeen} />
          ))}
        </ul>
      )}
      <p className="j-small j-muted">James keeps a bounded history of recent events. Times are shown in your browser's time zone.</p>
    </div>
  );
}
